// Edge Function: Asaas Cancel Payment
// Cancela no Asaas do GESTOR a cobrança de uma mensalidade que deixou de valer.
// Chamada pelo Financeiro em "Pular mês" e "Excluir mensalidade"
// (asaasService.cancelarBoleto) — sem esta função as duas ações ficavam
// bloqueadas com "Não foi possível cancelar a cobrança no Asaas".
//
// Entrada (POST, com login): { boleto_id: uuid }
// Quem pode: só o dono do boleto (boletos.user_id = auth.uid()). A chave do
// Asaas é a do dono, lida do banco — nada de chave ou id do Asaas no corpo.
//
// Antes de apagar, consulta o pagamento no Asaas:
//   - já pago  → NÃO cancela; marca o boleto como pago aqui e responde 409
//                (com mensalidade já baixada à mão = possível pagamento em dobro)
//   - apagado  → só marca CANCELED aqui
//   - aberto   → DELETE /payments/{id} e marca CANCELED
// Toda ação grava em log_auditoria.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const ASAAS_URLS: Record<string, string> = {
  sandbox: 'https://sandbox.asaas.com/api/v3',
  production: 'https://api.asaas.com/v3',
}

const STATUS_ABERTOS = ['PENDING', 'OVERDUE']
const STATUS_PAGOS = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function responder(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // 1. Login
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return responder({ error: 'Não autenticado' }, 401)

    const supabaseUser = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      global: { headers: { Authorization: authHeader } },
    })
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    const { data: { user }, error: userError } = await supabaseUser.auth.getUser()
    if (userError || !user) return responder({ error: 'Não autenticado' }, 401)

    // 2. Entrada: só o id do boleto no nosso banco
    let body: any = {}
    try { body = await req.json() } catch (_) { /* corpo vazio */ }
    const boletoId = typeof body?.boleto_id === 'string' ? body.boleto_id : ''
    if (!UUID_RE.test(boletoId)) return responder({ error: 'Informe um boleto_id válido' }, 400)

    // 3. Boleto do próprio usuário (boleto alheio responde igual a inexistente)
    const { data: b, error: erroBoleto } = await admin
      .from('boletos')
      .select('id, user_id, devedor_id, mensalidade_id, pedido_id, asaas_id, status, forma_pagamento, valor, data_vencimento, observacoes, mensalidade:mensalidades(status)')
      .eq('id', boletoId)
      .maybeSingle()
    if (erroBoleto) throw erroBoleto
    if (!b || b.user_id !== user.id) return responder({ error: 'Cobrança não encontrada' }, 404)

    if (b.pedido_id) return responder({ error: 'Cobrança da loja — cancele pelo pedido' }, 400)

    const statusAtual = String(b.status || '').toUpperCase()
    if (!b.asaas_id || !STATUS_ABERTOS.includes(statusAtual)) {
      return responder({ success: true, resultado: 'ja_cancelado', mensagem: `Cobrança já não está em aberto (${b.status})` })
    }

    // 4. Chave do Asaas do dono
    const { data: dono } = await admin
      .from('usuarios').select('asaas_api_key, asaas_ambiente').eq('id', user.id).maybeSingle()
    if (!dono?.asaas_api_key) return responder({ error: 'Asaas não configurado nesta conta' }, 400)

    const baseUrl = ASAAS_URLS[dono.asaas_ambiente || 'sandbox'] || ASAAS_URLS.sandbox
    const headers = { 'access_token': dono.asaas_api_key as string }
    const urlPagamento = `${baseUrl}/payments/${encodeURIComponent(b.asaas_id)}`
    const agoraIso = new Date().toISOString()
    const descricao = `Cobrança Asaas de R$ ${Number(b.valor || 0).toFixed(2)} (venc. ${b.data_vencimento || '-'})`

    const auditar = (acao: string, valorNovo: string, detalhes: string) =>
      admin.from('log_auditoria').insert({
        user_id: b.user_id,
        devedor_id: b.devedor_id,
        acao,
        campo: 'boletos.status',
        valor_anterior: b.status,
        valor_novo: valorNovo,
        detalhes,
      }).then(() => {}, (e: unknown) => console.error('Erro log_auditoria:', e))

    try {
      // 4a. Consulta antes de apagar
      const consulta = await fetch(urlPagamento, { headers, signal: AbortSignal.timeout(10000) })
      if (!consulta.ok) {
        await consulta.text().catch(() => '')
        const msg = consulta.status === 401 || consulta.status === 403
          ? 'Chave do Asaas recusada'
          : consulta.status === 404
            ? 'Cobrança não encontrada no Asaas desta conta'
            : `Asaas respondeu ${consulta.status}`
        return responder({ error: msg }, 502)
      }
      const payment = await consulta.json()
      if (!payment || payment.id !== b.asaas_id) {
        return responder({ error: 'Resposta do Asaas não bate com a cobrança' }, 502)
      }
      const statusApi = String(payment.status || '').toUpperCase()

      // 4b. Já apagada no Asaas: só acerta aqui
      if (payment.deleted === true) {
        await admin.from('boletos').update({ status: 'CANCELED', updated_at: agoraIso }).eq('id', b.id)
        await auditar('asaas_cobranca_cancelada', 'CANCELED', `${descricao} já estava apagada no Asaas; registro acertado`)
        return responder({ success: true, resultado: 'ja_cancelado', mensagem: 'Já estava cancelada no Asaas' })
      }

      // 4c. Já paga: NÃO cancela. Registra o pagamento no boleto.
      if (STATUS_PAGOS.has(statusApi)) {
        const mensalidadeJaPaga = (b as any).mensalidade?.status === 'pago'
        const nota = mensalidadeJaPaga
          ? `[${agoraIso.slice(0, 10)}] Pago no Asaas com a mensalidade já baixada — possível pagamento em dobro, conferir com o aluno.`
          : null
        await admin.from('boletos').update({
          status: statusApi,
          data_pagamento: payment.paymentDate || payment.confirmedDate || agoraIso,
          valor_pago: payment.value ?? b.valor,
          forma_pagamento: payment.billingType || b.forma_pagamento,
          updated_at: agoraIso,
          ...(nota ? { observacoes: [b.observacoes, nota].filter(Boolean).join(' ') } : {}),
        }).eq('id', b.id)
        await auditar('asaas_cobranca_ja_paga', 'pago', `${descricao} já estava paga no Asaas (${statusApi}); não cancelada${mensalidadeJaPaga ? ' — possível pagamento em dobro' : ''}`)
        return responder({
          error: mensalidadeJaPaga
            ? 'O aluno já pagou esta cobrança no Asaas — possível pagamento em dobro'
            : 'O aluno já pagou esta cobrança no Asaas',
          ja_pago: true,
        }, 409)
      }

      // 4d. Aberta: apaga no Asaas
      const del = await fetch(urlPagamento, { method: 'DELETE', headers, signal: AbortSignal.timeout(10000) })
      const delBody = await del.json().catch(() => null)
      if (!del.ok || delBody?.deleted !== true) {
        const msgAsaas = delBody?.errors?.[0]?.description
        return responder({ error: msgAsaas ? `Asaas recusou: ${msgAsaas}` : `Asaas recusou o cancelamento (${del.status})` }, 502)
      }

      await admin.from('boletos').update({ status: 'CANCELED', updated_at: agoraIso }).eq('id', b.id)
      await auditar('asaas_cobranca_cancelada', 'CANCELED', `${descricao} cancelada no Asaas`)
      console.log('✅ Cobrança cancelada no Asaas, boleto', b.id)
      return responder({ success: true, resultado: 'cancelado', mensagem: 'Cobrança cancelada no Asaas' })
    } catch (e) {
      const msg = (e as Error)?.name === 'TimeoutError' ? 'Asaas não respondeu a tempo' : 'Falha ao falar com o Asaas'
      console.error('Erro ao cancelar boleto', b.id, (e as Error)?.message)
      return responder({ error: msg }, 502)
    }
  } catch (error) {
    console.error('❌ Erro em asaas-cancel-payment:', (error as Error)?.message)
    return responder({ error: 'Erro ao cancelar cobrança' }, 500)
  }
})
