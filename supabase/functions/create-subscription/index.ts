// Edge Function: Create Subscription
// Cria assinatura recorrente no Mercado Pago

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

    // Parse body. `plano` vazio = plano atual da conta. O VALOR sai do banco
    // (mensalli_cotacao: tabela de preço da conta, upgrade, data da virada),
    // nunca do navegador.
    let body: any = {}
    try { body = await req.json() } catch { /* body vazio = plano atual */ }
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

    console.log(`📦 Criando assinatura: ${plano} R$ ${valor} (tabela ${cotacao.tabela}, ${cotacao.motivo})`)

    // Buscar dados do usuário
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('email, nome_completo')
      .eq('id', user.id)
      .single()

    // Preparar dados da assinatura para o Mercado Pago
    // Para testes locais, usar uma URL pública dummy (MP não aceita localhost)
    const origin = req.headers.get('origin') || ''
    const isLocalhost = origin.includes('localhost') || origin.includes('127.0.0.1')
    const backUrl = isLocalhost
      ? 'https://www.google.com' // MP não aceita localhost, usa URL dummy
      : `${origin}/app/upgrade/success`

    // Data de início: agora + 1 minuto (MP exige data futura)
    const startDate = new Date()
    startDate.setMinutes(startDate.getMinutes() + 1)
    const startDateISO = startDate.toISOString()

    const subscriptionData = {
      reason: `MensalliZap - Plano ${plano.charAt(0).toUpperCase() + plano.slice(1)}`,
      auto_recurring: {
        frequency: 1,
        frequency_type: 'months',
        transaction_amount: valor,
        currency_id: 'BRL',
        start_date: startDateISO, // ✅ Campo obrigatório
      },
      // Só cartão de crédito: é o único método que sustenta o débito recorrente
      // automático. Débito/saldo MP não renovam de forma confiável e podem
      // fazer o checkout do preapproval recusar.
      payment_methods_allowed: {
        payment_types: [{ id: 'credit_card' }]
      },
      back_url: backUrl,
      payer_email: usuario?.email || user.email,
      external_reference: user.id, // CRUCIAL para identificar o usuário no webhook
      notification_url: WEBHOOK_URL,
    }

    console.log('🚀 Enviando para Mercado Pago...')
    console.log('📋 Dados enviados:', JSON.stringify(subscriptionData, null, 2))

    // Criar assinatura no Mercado Pago
    const mpResponse = await fetch('https://api.mercadopago.com/preapproval', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(subscriptionData),
    })

    if (!mpResponse.ok) {
      const errorData = await mpResponse.text()
      console.error('❌ Status MP:', mpResponse.status)
      console.error('❌ Resposta completa MP:', errorData)
      console.error('❌ Dados enviados:', JSON.stringify(subscriptionData, null, 2))
      throw new Error(`Erro ao criar assinatura no MP: ${mpResponse.status} - ${errorData}`)
    }

    const subscription = await mpResponse.json()

    console.log('✅ Assinatura criada no MP:', subscription.id)

    // Salvar assinatura pendente no banco (service_role: valores calculados aqui).
    // A coluna `plano` desta linha é a REFERÊNCIA do plano da assinatura: o
    // webhook, a confirmação e a conciliação leem daqui, não do valor.
    const { error: erroGravar } = await admin
      .from('assinaturas_mercadopago')
      .insert({
        user_id: user.id,
        subscription_id: subscription.id,
        preapproval_id: subscription.id,
        plano,
        // Tabela cobrada: o valor da preapproval fica FIXO no MP, então a
        // ativação passa esta tabela ao banco em vez de ele decidir pela data.
        tabela_preco: cotacao.tabela,
        status: 'pending',
        valor,
        payer_email: usuario?.email || user.email,
        external_reference: user.id,
        metadata: subscription,
      })
    if (erroGravar) console.error('❌ Assinatura criada no MP mas NÃO gravada no banco:', subscription.id, erroGravar.message)

    console.log('💾 Assinatura salva no banco')

    // Retornar init_point para redirecionar usuário
    return new Response(
      JSON.stringify({
        success: true,
        init_point: subscription.init_point,
        subscription_id: subscription.id,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )

  } catch (error) {
    console.error('❌ Erro ao criar assinatura:', error)
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})
