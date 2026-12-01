// Edge Function: Create Pix Payment
// Cria pagamento único via Pix no Mercado Pago

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cotarPlano, planoValido } from '../_shared/mensalli-planos.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
// assinaturas_mercadopago/pagamentos_mercadopago são gravadas só pelo servidor:
// a gravação é feita aqui com service_role, depois de autenticar o usuário.
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const MP_ACCESS_TOKEN = Deno.env.get('MERCADOPAGO_ACCESS_TOKEN')!
const WEBHOOK_URL = Deno.env.get('MERCADOPAGO_WEBHOOK_URL')!

// Pix vale 24 horas. Sem isso o QR fica a cargo do padrão do Mercado Pago.
// 24h dá o dia inteiro para quem gerou pelo lembrete do WhatsApp e, ao mesmo
// tempo, não deixa um QR com valor antigo "vivo" por dias — depois do D+4 a
// conta passa para a tabela nova, e um Pix velho pago tarde entraria com o
// valor de antes. O MP pede o horário com fuso: mandamos o de Brasília (-03:00).
const VALIDADE_PIX_HORAS = 24
function expiracaoPix(): string {
  const brasilia = new Date(Date.now() + VALIDADE_PIX_HORAS * 3600 * 1000 - 3 * 3600 * 1000)
  return brasilia.toISOString().replace('Z', '-03:00')
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // Autenticar usuário via Supabase
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      throw new Error('Authorization header missing')
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: {
        headers: { Authorization: authHeader },
      },
    })

    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) {
      throw new Error('Unauthorized')
    }

    console.log('👤 Usuário autenticado:', user.id)

    // Parse body. `plano` é opcional: sem ele (renovação), vale o plano atual
    // da conta. Com ele, é troca de plano. O VALOR nunca vem do navegador: sai
    // do banco (mensalli_cotacao), que sabe a tabela de preço da conta
    // (2025/2027), o upgrade e a data da virada.
    let body: any = {}
    try { body = await req.json() } catch { /* body vazio = renovação */ }
    if (body?.plano != null && body.plano !== '' && !planoValido(body.plano)) {
      throw new Error('Plano inválido. Use "starter", "pro" ou "premium"')
    }

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Com o Asaas ligado para esta conta (asaas_ativo ou conta de teste), todo
    // pagamento NOVO vai para o Asaas (assinatura-asaas-pagar). O MP segue
    // recebendo só o que já existia (Pix atrasado, cartões ainda não migrados).
    const { data: gateway, error: erroGateway } = await admin.rpc('mensalli_gateway', { p_user_id: user.id })
    if (!erroGateway && gateway === 'asaas') {
      return new Response(JSON.stringify({ error: 'gateway_asaas' }), {
        status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const cotacao = await cotarPlano(admin, user.id, planoValido(body?.plano))
    const plano = cotacao.plano
    const valor = cotacao.valor

    console.log(`📦 Criando pagamento Pix: ${plano} R$ ${valor} (tabela ${cotacao.tabela}, ${cotacao.motivo})`)

    // Buscar dados do usuário
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('email, nome_completo, cpf_cnpj')
      .eq('id', user.id)
      .single()

    // Limpar e validar CPF/CNPJ
    let cpfCnpj = usuario?.cpf_cnpj?.replace(/\D/g, '') || ''

    // Função para validar CPF
    const validarCPF = (cpf: string): boolean => {
      if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false
      let soma = 0
      for (let i = 0; i < 9; i++) soma += parseInt(cpf[i]) * (10 - i)
      let resto = (soma * 10) % 11
      if (resto === 10 || resto === 11) resto = 0
      if (resto !== parseInt(cpf[9])) return false
      soma = 0
      for (let i = 0; i < 10; i++) soma += parseInt(cpf[i]) * (11 - i)
      resto = (soma * 10) % 11
      if (resto === 10 || resto === 11) resto = 0
      return resto === parseInt(cpf[10])
    }

    // Se CPF inválido ou vazio, usar CPF de teste válido
    // CPF: 12345678909 passa na validação matemática
    if (!cpfCnpj || cpfCnpj.length < 11 || !validarCPF(cpfCnpj)) {
      cpfCnpj = '12345678909' // CPF válido matematicamente para teste
    }

    // Determinar tipo de documento
    const tipoDoc = cpfCnpj.length > 11 ? 'CNPJ' : 'CPF'

    // Dados do pagamento Pix
    const paymentData = {
      transaction_amount: valor,
      description: `MensalliZap - Plano ${plano.charAt(0).toUpperCase() + plano.slice(1)} (30 dias)`,
      payment_method_id: 'pix',
      date_of_expiration: expiracaoPix(),
      payer: {
        email: usuario?.email || user.email,
        first_name: usuario?.nome_completo?.split(' ')[0] || 'Cliente',
        last_name: usuario?.nome_completo?.split(' ').slice(1).join(' ') || 'MensalliZap',
        identification: {
          type: tipoDoc,
          number: cpfCnpj
        }
      },
      // `tabela` = tabela de preço cobrada. O webhook usa para saber se foi
      // upgrade na tabela nova (aí a conta passa para a nova, sem volta).
      external_reference: JSON.stringify({
        user_id: user.id,
        plano: plano,
        tipo: 'pix_mensal',
        tabela: cotacao.tabela,
      }),
      notification_url: WEBHOOK_URL,
    }

    console.log('🚀 Enviando para Mercado Pago...')
    console.log('📋 Dados enviados:', JSON.stringify(paymentData, null, 2))

    // Criar pagamento no Mercado Pago
    const mpResponse = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': `${user.id}-${Date.now()}`, // Evita pagamentos duplicados
      },
      body: JSON.stringify(paymentData),
    })

    if (!mpResponse.ok) {
      const errorData = await mpResponse.text()
      console.error('❌ Status MP:', mpResponse.status)
      console.error('❌ Resposta completa MP:', errorData)
      throw new Error(`Erro ao criar pagamento Pix: ${mpResponse.status} - ${errorData}`)
    }

    const payment = await mpResponse.json()

    console.log('✅ Pagamento Pix criado:', payment.id)

    // Extrair dados do Pix
    const pixData = payment.point_of_interaction?.transaction_data

    // Salvar pagamento no banco (service_role: valores calculados aqui)
    const { error: erroGravar } = await admin
      .from('pagamentos_mercadopago')
      .insert({
        user_id: user.id,
        payment_id: payment.id.toString(),
        subscription_id: null, // Não é assinatura
        valor: valor,
        status: payment.status,
        status_detail: payment.status_detail,
        payment_type_id: 'pix',
        payment_method_id: 'pix',
        data_pagamento: new Date().toISOString(),
        raw_webhook: {
          plano: plano,
          tabela: cotacao.tabela,
          tipo: 'pix_mensal',
          qr_code: pixData?.qr_code,
          ticket_url: pixData?.ticket_url,
        }
      })

    if (erroGravar) console.error('❌ Pix criado no MP mas NÃO gravado no banco:', payment.id, erroGravar.message)
    console.log('💾 Pagamento salvo no banco')

    // Retornar dados do Pix para o frontend
    return new Response(
      JSON.stringify({
        success: true,
        payment_id: payment.id,
        status: payment.status,
        pix: {
          qr_code: pixData?.qr_code, // Código copia-cola
          qr_code_base64: pixData?.qr_code_base64, // Imagem do QR Code
          ticket_url: pixData?.ticket_url, // Link alternativo
        },
        expiration: payment.date_of_expiration,
        valor: valor,
        plano: plano,
        tabela: cotacao.tabela,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )

  } catch (error) {
    console.error('❌ Erro ao criar pagamento Pix:', error)
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})
