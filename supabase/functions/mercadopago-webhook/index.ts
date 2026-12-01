// Edge Function: Mercado Pago Webhook Receiver
// Recebe e processa webhooks do Mercado Pago (assinaturas e pagamentos)

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  LIMITE_POR_PLANO, planoValido, planoPorValorSemReferencia, tabelaDaReferencia, aplicarTabelaDoPagamento,
  cotarPlano,
} from '../_shared/mensalli-planos.ts'

// A mensalidade que este pagamento cobre já estava paga? Decide pela
// COBERTURA (vencimento antes/depois da baixa), não pela distância entre
// datas: cartão que não estendeu o vencimento, ou Pix com o mês já coberto
// por mais de 20 dias. Só registra no diário para o admin estornar
// (mensalli_checar_cobranca_dupla, sql-asaas-mensalli.sql).
async function checarCobrancaDupla(
  supabase: any, userId: string, paymentId: string, forma: 'pix' | 'cartao_mp',
  aprovadoEm: string | null, vencAnterior: string | null, vencNovo: string | null,
) {
  const { data, error } = await supabase.rpc('mensalli_checar_cobranca_dupla', {
    p_user_id: userId, p_gateway: 'mercadopago', p_ref: paymentId, p_forma: forma,
    p_pago_em: aprovadoEm || new Date().toISOString(),
    p_venc_anterior: vencAnterior, p_venc_novo: vencNovo,
  })
  if (error) console.error(`⚠️ Não conferi cobrança dupla do pagamento ${paymentId}:`, error.message)
  else if (data === true) {
    await registrarDivergencia(supabase, paymentId, { possivel_cobranca_dupla: true })
    console.warn(`⚠️ Possível cobrança dupla: pagamento ${paymentId} de ${userId}`)
  }
}

async function vencimentoDaConta(supabase: any, userId: string): Promise<string | null> {
  const { data } = await supabase.from('usuarios').select('plano_vencimento').eq('id', userId).maybeSingle()
  return data?.plano_vencimento || null
}

// Soma uma anotação (divergência de valor/tabela) às que o pagamento já tem
// em `metadata`, sem apagar nada.
async function registrarDivergencia(supabase: any, paymentId: string, anotacao: Record<string, unknown>) {
  const { data: atual } = await supabase
    .from('pagamentos_mercadopago').select('metadata').eq('payment_id', paymentId).maybeSingle()
  const metadata = { ...((atual?.metadata && typeof atual.metadata === 'object') ? atual.metadata : {}), ...anotacao,
    divergencia_registrada_em: new Date().toISOString() }
  const { error } = await supabase.from('pagamentos_mercadopago').update({ metadata }).eq('payment_id', paymentId)
  if (error) console.error(`⚠️ Não gravei a divergência do pagamento ${paymentId}:`, error.message)
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const MP_ACCESS_TOKEN = Deno.env.get('MERCADOPAGO_ACCESS_TOKEN')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-signature, x-request-id',
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // Criar cliente Supabase com service_role para bypass RLS
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    // Parse request body
    const body = await req.json()
    const headers = Object.fromEntries(req.headers.entries())

    console.log('📥 Webhook recebido:', {
      type: body.type,
      action: body.action,
      resource: body.data?.id,
    })

    // O id vai direto na URL da API do MP: só letras e números (ids do MP são
    // numéricos ou hex). Evita "../" e afins montando outra rota.
    if (body?.data?.id != null && !/^[A-Za-z0-9]{1,64}$/.test(String(body.data.id))) {
      console.warn('⚠️ id com formato inválido — ignorado:', String(body.data.id).slice(0, 80))
      return new Response(JSON.stringify({ success: true, message: 'id inválido — ignorado' }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Log webhook no banco para auditoria
    const { data: logData } = await supabase
      .from('webhook_logs')
      .insert({
        event_type: body.type || 'unknown',
        resource_id: body.data?.id || null,
        payload: body,
        headers,
        ip_origem: headers['x-forwarded-for'] || 'unknown',
        processado: false,
      })
      .select()
      .single()

    const logId = logData?.id

    // Validar assinatura do webhook (IMPORTANTE para segurança)
    // Por enquanto vamos aceitar todos, mas em produção DEVE validar
    const isValid = true // TODO: Implementar validateMPSignature(req, body)

    if (logId) {
      await supabase
        .from('webhook_logs')
        .update({ signature_valida: isValid })
        .eq('id', logId)
    }

    // Processar webhook baseado no tipo
    // ⚠️ O MP nomeia os eventos de assinatura como `subscription_preapproval`
    // (mudança de status: pending→authorized→cancelled) e `subscription_authorized_payment`
    // (a cobrança mensal do cartão). NÃO é `subscription` puro — por isso o cartão
    // nunca ativava antes: caía no else "tipo não suportado".
    let result
    const tipo = body.type || ''

    if (tipo === 'subscription_preapproval' || tipo === 'subscription' || body.action?.includes('subscription')) {
      // Status da assinatura (authorized → ativa usuário; cancelled/paused → desativa)
      result = await handleSubscriptionWebhook(supabase, body)
    } else if (tipo === 'subscription_authorized_payment') {
      // Cobrança recorrente do cartão (1ª e renovações mensais) → estende +30 dias
      result = await handleAuthorizedPaymentWebhook(supabase, body)
    } else if (tipo === 'payment') {
      // Webhook de pagamento avulso (Pix)
      result = await handlePaymentWebhook(supabase, body)
    } else {
      console.warn('⚠️ Tipo de webhook não suportado:', body.type)
      result = { success: true, message: 'Webhook ignorado (tipo não suportado)' }
    }

    // Atualizar log com resultado
    if (logId) {
      await supabase
        .from('webhook_logs')
        .update({
          processado: true,
          sucesso: result.success,
          erro: result.error || null,
          processado_at: new Date().toISOString(),
        })
        .eq('id', logId)
    }

    console.log('✅ Webhook processado:', result)

    return new Response(
      JSON.stringify(result),
      {
        status: result.success ? 200 : 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )

  } catch (error) {
    console.error('❌ Erro ao processar webhook:', error)
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})

// ============================================
// Handler: Subscription Webhooks
// ============================================

async function handleSubscriptionWebhook(supabase: any, webhookData: any) {
  try {
    const subscriptionId = webhookData.data?.id
    // Só para log: o `action` do corpo não decide nada aqui.
    const action = webhookData.action

    console.log(`🔔 Processando subscription: ${action} - ${subscriptionId}`)

    if (!subscriptionId) {
      throw new Error('subscription_id não encontrado no webhook')
    }

    // Buscar dados completos da assinatura no Mercado Pago
    const mpResponse = await fetch(
      `https://api.mercadopago.com/preapproval/${subscriptionId}`,
      {
        headers: {
          'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
        },
      }
    )

    // 404 = id que não existe no MP (o "Simular notificação" do painel manda
    // id 123456). Responde 200 pra o MP não ficar reenviando.
    if (mpResponse.status === 404) {
      return { success: true, message: "Recurso não existe no Mercado Pago (simulação?) — ignorado" }
    }
    if (!mpResponse.ok) {
      throw new Error(`Erro ao buscar assinatura no MP: ${mpResponse.status}`)
    }

    const subscription = await mpResponse.json()

    // Dono da assinatura: o vínculo do nosso banco manda; o external_reference
    // do MP só vale para assinatura que ainda não conhecemos. A pessoa pode ter
    // assinado logada numa conta velha, e o admin corrige o vínculo em
    // /admin/assinaturas — o webhook não pode desfazer isso.
    const { data: existingSubscription } = await supabase
      .from('assinaturas_mercadopago')
      .select('id, user_id, status, plano, tabela_preco')
      .eq('subscription_id', subscriptionId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    // Status ANTES deste aviso (a linha é sobrescrita logo abaixo)
    const statusAnterior = existingSubscription?.status || null

    const userId = existingSubscription?.user_id || subscription.external_reference

    if (!userId) {
      throw new Error('external_reference (user_id) não encontrado na assinatura')
    }

    // Plano pela REFERÊNCIA: a linha que create-subscription gravou com o plano
    // escolhido. Com duas tabelas de preço o valor não diz mais o plano com
    // segurança; ele só decide quando a assinatura foi criada fora do sistema.
    const valor = parseFloat(subscription.transaction_amount || subscription.auto_recurring?.transaction_amount || 0)
    const plano = planoValido(existingSubscription?.plano) || planoPorValorSemReferencia(valor)

    // Atualizar ou criar registro de assinatura
    const subscriptionData = {
      user_id: userId,
      subscription_id: subscriptionId,
      preapproval_id: subscription.id,
      payer_id: subscription.payer_id,
      payer_email: subscription.payer_email,
      plano,
      status: subscription.status,
      valor,
      data_inicio: subscription.date_created,
      proxima_cobranca: subscription.next_payment_date,
      external_reference: subscription.external_reference,
      metadata: subscription,
      updated_at: new Date().toISOString(),
    }

    if (existingSubscription) {
      // Update existente (todas as linhas do mesmo preapproval)
      await supabase
        .from('assinaturas_mercadopago')
        .update(subscriptionData)
        .eq('subscription_id', subscriptionId)
    } else {
      // Insert novo
      await supabase
        .from('assinaturas_mercadopago')
        .insert(subscriptionData)
    }

    // O `action` não decide nada; vale o status que o MP devolve, e a
    // ativação acontece UMA vez, na virada pendente → authorized (mesma regra do
    // confirmar-assinatura-cartao). Renovação depois disso vem só de cobrança
    // aprovada (subscription_authorized_payment, payment, conciliar-cartao-mp).
    const primeiraAutorizacao = statusAnterior === null || statusAnterior === 'pending'
    if (subscription.status === 'authorized' && primeiraAutorizacao) {
      // Antes de gravar o plano: a tabela que o cartão COBRA (gravada por
      // create-subscription; o valor da preapproval é fixo no MP) define a
      // tabela da conta. Assinatura antiga sem tabela: o banco decide.
      await aplicarTabelaDoPagamento(supabase, userId, plano, existingSubscription?.tabela_preco ?? null)
      await supabase.rpc('ativar_assinatura_usuario', {
        p_user_id: userId,
        p_plano: plano,
      })
      console.log(`✅ Usuário ${userId} ativado com plano ${plano} (primeira autorização da preapproval)`)
    } else if (subscription.status === 'authorized') {
      console.log(`ℹ️ Preapproval ${subscriptionId} já estava ${statusAnterior} — não reativa; renovação só por cobrança aprovada`)
    } else if (subscription.status === 'cancelled') {
      // Status vindo do MP, não do corpo do aviso.
      // Cancelar o cartão NÃO tira o acesso nem muda a tabela (correção de
      // dez/2026): a conta segue paga até plano_vencimento. A função só
      // registra o cancelamento no diário (ver sql-asaas-mensalli.sql).
      await supabase.rpc('desativar_assinatura_usuario', {
        p_user_id: userId,
      })
      console.log(`🔕 Cartão MP de ${userId} cancelado — acesso mantido até o vencimento`)
    }

    return { success: true, message: `Subscription ${action} processada` }

  } catch (error) {
    console.error('❌ Erro ao processar subscription webhook:', error)
    return { success: false, error: error.message }
  }
}

// ============================================
// Handler: Cobrança recorrente do cartão (subscription_authorized_payment)
// ============================================
// Cada cobrança mensal de uma assinatura de cartão dispara este evento.
// data.id = id de um "authorized payment"; buscamos no MP pra achar a preapproval
// (assinatura) e o status do pagamento. Aprovado → renova (ativar_assinatura:
// maior entre o vencimento atual e agora + 30 dias).

async function handleAuthorizedPaymentWebhook(supabase: any, webhookData: any) {
  try {
    const authPaymentId = webhookData.data?.id
    if (!authPaymentId) {
      throw new Error('authorized_payment id não encontrado no webhook')
    }

    const mpResponse = await fetch(
      `https://api.mercadopago.com/authorized_payments/${authPaymentId}`,
      { headers: { 'Authorization': `Bearer ${MP_ACCESS_TOKEN}` } }
    )
    // 404 = id que não existe no MP (o "Simular notificação" do painel manda
    // id 123456). Responde 200 pra o MP não ficar reenviando.
    if (mpResponse.status === 404) {
      return { success: true, message: "Recurso não existe no Mercado Pago (simulação?) — ignorado" }
    }
    if (!mpResponse.ok) {
      throw new Error(`Erro ao buscar authorized_payment no MP: ${mpResponse.status}`)
    }

    const authPayment = await mpResponse.json()
    const preapprovalId = authPayment.preapproval_id
    const paymentStatus = authPayment.payment?.status || authPayment.status
    const paymentId = authPayment.payment?.id

    console.log(`🔁 Cobrança recorrente: preapproval=${preapprovalId} status=${paymentStatus}`)

    if (!preapprovalId) {
      throw new Error('preapproval_id não encontrado no authorized_payment')
    }

    // Localiza a assinatura (e o dono) pelo preapproval/subscription_id
    const { data: assinatura } = await supabase
      .from('assinaturas_mercadopago')
      .select('id, user_id, plano, status, tabela_preco')
      .eq('subscription_id', preapprovalId)
      .single()

    if (!assinatura?.user_id) {
      throw new Error(`Assinatura não encontrada para preapproval ${preapprovalId}`)
    }

    // Registra o pagamento (idempotente por payment_id quando houver)
    // Só renova na PRIMEIRA vez que esse pagamento aparece aprovado.
    let jaEstavaAprovado = false
    if (paymentId) {
      const { data: existing } = await supabase
        .from('pagamentos_mercadopago')
        .select('id, status')
        .eq('payment_id', paymentId.toString())
        .single()
      jaEstavaAprovado = existing?.status === 'approved'

      const paymentData = {
        user_id: assinatura.user_id,
        assinatura_id: assinatura.id,
        payment_id: paymentId.toString(),
        subscription_id: preapprovalId,
        valor: authPayment.payment?.transaction_amount ?? authPayment.transaction_amount,
        status: paymentStatus,
        payment_type_id: 'credit_card',
        payment_method_id: authPayment.payment?.payment_method_id || 'credit_card',
        data_pagamento: authPayment.date_created,
        raw_webhook: { ...webhookData, authPayment },
      }

      if (existing) {
        await supabase.from('pagamentos_mercadopago').update(paymentData).eq('id', existing.id)
      } else {
        await supabase.from('pagamentos_mercadopago').insert(paymentData)
      }
    }

    if (paymentStatus === 'approved' && (!paymentId || jaEstavaAprovado)) {
      // Sem payment_id não dá para garantir que é a primeira vez; repetido não renova.
      console.log(`⏩ Recorrência ${paymentId || '(sem payment_id)'} já processada ou sem id — não renova de novo`)
    } else if (paymentStatus === 'approved') {
      // Antes de gravar o plano: a tabela que o cartão COBRA (valor fixo no MP).
      await aplicarTabelaDoPagamento(supabase, assinatura.user_id, assinatura.plano,
        assinatura.tabela_preco ?? null, paymentId ? paymentId.toString() : null)
      const vencAntes = await vencimentoDaConta(supabase, assinatura.user_id)
      // Renova: ativar_assinatura_usuario grava maior(vencimento atual,
      // agora + 30 dias) — nunca encurta e não soma de novo se a autorização
      // já tinha dado os 30 dias (1º débito minutos depois).
      await supabase.rpc('ativar_assinatura_usuario', {
        p_user_id: assinatura.user_id,
        p_plano: assinatura.plano,
      })
      await checarCobrancaDupla(supabase, assinatura.user_id, paymentId.toString(), 'cartao_mp',
        authPayment.date_created || null, vencAntes, await vencimentoDaConta(supabase, assinatura.user_id))
      console.log(`✅ Recorrência aprovada — usuário ${assinatura.user_id} renovado +30 dias`)
    } else if (paymentStatus === 'rejected') {
      await supabase
        .from('usuarios')
        .update({
          grace_period_until: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', assinatura.user_id)
      console.log(`⚠️ Recorrência rejeitada — grace period 3 dias para ${assinatura.user_id}`)
    }

    return { success: true, message: `Authorized payment ${paymentStatus} processado` }

  } catch (error) {
    console.error('❌ Erro ao processar authorized_payment webhook:', error)
    return { success: false, error: error.message }
  }
}

// ============================================
// Handler: Payment Webhooks
// ============================================

async function handlePaymentWebhook(supabase: any, webhookData: any) {
  try {
    const paymentId = webhookData.data?.id
    const action = webhookData.action // created, updated

    console.log(`💳 Processando payment: ${action} - ${paymentId}`)

    if (!paymentId) {
      throw new Error('payment_id não encontrado no webhook')
    }

    // Buscar dados completos do pagamento no Mercado Pago
    const mpResponse = await fetch(
      `https://api.mercadopago.com/v1/payments/${paymentId}`,
      {
        headers: {
          'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
        },
      }
    )

    // 404 = id que não existe no MP (o "Simular notificação" do painel manda
    // id 123456). Responde 200 pra o MP não ficar reenviando.
    if (mpResponse.status === 404) {
      return { success: true, message: "Recurso não existe no Mercado Pago (simulação?) — ignorado" }
    }
    if (!mpResponse.ok) {
      throw new Error(`Erro ao buscar pagamento no MP: ${mpResponse.status}`)
    }

    const payment = await mpResponse.json()

    // Extrair user_id - pode vir como string ou JSON
    let userId = null
    let planoFromRef = null
    let tabelaFromRef: string | null = null
    let tipoPagamento = null

    try {
      // Tentar parsear como JSON (pagamento Pix)
      const refData = JSON.parse(payment.external_reference)
      userId = refData.user_id
      planoFromRef = planoValido(refData.plano)
      // Tabela de preço cobrada (Pix gerado depois do reajuste). Pix antigo
      // não tem: aí o banco decide.
      tabelaFromRef = tabelaDaReferencia(payment.external_reference)
      tipoPagamento = refData.tipo // 'pix_mensal'
    } catch {
      // Se não for JSON, é o user_id direto (assinatura)
      userId = payment.external_reference
    }

    // Cobrança de cartão recorrente traz o id da assinatura em
    // metadata.preapproval_id (ou point_of_interaction). Os dois primeiros
    // campos nunca vieram preenchidos — por isso a cobrança do cartão caía aqui
    // sem assinatura e não renovava nada.
    const subscriptionId =
      payment.metadata?.preapproval_id ||
      payment.point_of_interaction?.transaction_data?.subscription_id ||
      payment.metadata?.subscription_id ||
      payment.subscription_id ||
      null

    if (!userId) {
      throw new Error('external_reference (user_id) não encontrado no pagamento')
    }

    // Verificar se é pagamento Pix (pagamento único)
    const isPix = payment.payment_method_id === 'pix' || tipoPagamento === 'pix_mensal'

    // Buscar assinatura no banco (se existir)
    let assinatura = null
    if (subscriptionId) {
      const { data } = await supabase
        .from('assinaturas_mercadopago')
        .select('id, user_id, plano, status, tabela_preco')
        .eq('subscription_id', subscriptionId)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      assinatura = data
      // Cobrança de assinatura: o vínculo do banco manda (ver handleSubscriptionWebhook)
      if (data?.user_id) userId = data.user_id
    }

    // Atualizar pagamento existente ou inserir novo
    const { data: existingPayment } = await supabase
      .from('pagamentos_mercadopago')
      .select('id, status')
      .eq('payment_id', paymentId.toString())
      .single()

    // O MP manda payment.created e payment.updated do mesmo pagamento (e às
    // vezes repete). Só renova na PRIMEIRA vez que ele aparece aprovado.
    const jaEstavaAprovado = existingPayment?.status === 'approved'

    const paymentData = {
      user_id: userId,
      assinatura_id: assinatura?.id || null,
      payment_id: paymentId.toString(),
      subscription_id: subscriptionId,
      valor: payment.transaction_amount,
      status: payment.status,
      status_detail: payment.status_detail,
      payment_type_id: payment.payment_type_id,
      payment_method_id: payment.payment_method_id,
      data_pagamento: payment.date_created,
      data_aprovacao: payment.date_approved,
      // Mantém a tabela cobrada (create-pix-payment grava; o webhook não pode apagar)
      raw_webhook: {
        ...webhookData,
        plano: planoFromRef,
        tipo: tipoPagamento,
        tabela: tabelaFromRef,
      },
    }

    if (existingPayment) {
      await supabase
        .from('pagamentos_mercadopago')
        .update(paymentData)
        .eq('id', existingPayment.id)
    } else {
      await supabase
        .from('pagamentos_mercadopago')
        .insert(paymentData)
    }

    // Se pagamento aprovado
    if (payment.status === 'approved') {
      // Pagamento Pix aprovado - ativar usuário por 30 dias
      // Só na PRIMEIRA vez que este pagamento aparece aprovado.
      if (isPix && planoFromRef && jaEstavaAprovado) {
        console.log(`⏩ Pix ${paymentId} já estava aprovado — não renova de novo`)
      } else if (isPix && planoFromRef) {
        const limiteMensal = LIMITE_POR_PLANO[planoFromRef]

        // Antes de gravar o plano: conta sem tabela ganha a que pagou; upgrade
        // pago na tabela nova passa a conta para a nova (sem volta). O próprio
        // pagamento (já gravado como aprovado acima) é ignorado na pergunta
        // "já pagou antes?" — senão cliente novo pareceria ex-cliente.
        await aplicarTabelaDoPagamento(supabase, userId, planoFromRef, tabelaFromRef, paymentId.toString())

        // Pix pago com valor/tabela diferente do que a conta paga hoje (ex.: QR
        // antigo pago depois do D+4, ou Pix sem tabela na referência gerado
        // antes do reajuste). Decisão do dono: aceita como pagamento do ciclo,
        // sem cobrar diferença — só registra a divergência para conferência
        // (aparece em /admin/assinaturas → Tabela de preço).
        try {
          const cot = await cotarPlano(supabase, userId, planoFromRef)
          const valorPago = Number(payment.transaction_amount || 0)
          const valorDiverge = Math.abs(valorPago - cot.valor) >= 0.01
          const tabelaDiverge = !!tabelaFromRef && tabelaFromRef !== cot.tabela
          if (valorDiverge || tabelaDiverge) {
            const { data: linhaConta } = await supabase
              .from('mensalli_assinatura')
              .select('tabela_mudou_motivo')
              .eq('user_id', userId)
              .maybeSingle()
            const divergencia = linhaConta?.tabela_mudou_motivo === 'inadimplencia_d4' && valorPago < cot.valor
              ? 'valor_antigo_pos_d4'
              : 'valor_diferente_da_tabela'
            await registrarDivergencia(supabase, paymentId.toString(), {
              divergencia,
              tabela_paga: tabelaFromRef,
              tabela_conta: cot.tabela,
              valor_pago: valorPago,
              valor_tabela_conta: cot.valor,
              plano: planoFromRef,
            })
            console.warn(`⚠️ Pix ${paymentId}: pago R$ ${valorPago} (tabela ${tabelaFromRef ?? '?'}), conta paga R$ ${cot.valor} (tabela ${cot.tabela}) — ${divergencia}`)
          }
        } catch (e) {
          console.error(`⚠️ Não consegui conferir a divergência do Pix ${paymentId}:`, (e as Error).message)
        }

        // Calcular data de expiração (30 dias a partir da APROVAÇÃO do pagamento,
        // não de "agora": um aviso atrasado ou reenviado não empurra o vencimento)
        const aprovadoEm = payment.date_approved ? new Date(payment.date_approved) : new Date()
        const dataExpiracao = Number.isNaN(aprovadoEm.getTime()) ? new Date() : aprovadoEm
        dataExpiracao.setDate(dataExpiracao.getDate() + 30)

        // Ativar usuário com plano pago por 30 dias.
        //
        // NÃO gravar `trial_fim` aqui. Isso contaminava o slot do trial com uma
        // data de assinatura: depois disso, qualquer coisa que desligasse
        // `plano_pago` fazia a conta reaparecer como "trial expirado" com uma
        // data de plano dentro. Quem marca a conta como pagante agora é
        // `virou_pagante_em` (ver sql-ciclo-vida-conta.sql).
        const atualizacao: Record<string, unknown> = {
          plano_pago: true,
          plano: planoFromRef,
          limite_mensal: limiteMensal,
          plano_vencimento: dataExpiracao.toISOString(),
          // pagamento reabre uma conta que tinha sido marcada como expirada
          cancelado_em: null,
          cancelado_motivo: null,
          updated_at: new Date().toISOString(),
        }

        // virou_pagante_em é WRITE-ONCE: só grava na primeira vez, senão cada
        // renovação reescreveria a data e a conta pareceria cliente novo.
        const { data: contaAtual } = await supabase
          .from('usuarios')
          .select('virou_pagante_em, plano_vencimento')
          .eq('id', userId)
          .maybeSingle()

        if (!contaAtual?.virou_pagante_em) {
          atualizacao.virou_pagante_em = new Date().toISOString()
        }

        await supabase.from('usuarios').update(atualizacao).eq('id', userId)

        // Alterar plano exige as DUAS tabelas (usuarios + controle_planos).
        // Faltava aqui: era a origem das contas com controle_planos errado.
        const { error: erroControle } = await supabase.from('controle_planos').update({
          plano: planoFromRef,
          limite_mensal: limiteMensal,
          status: 'ativo',
          updated_at: new Date().toISOString(),
        }).eq('user_id', userId)
        if (erroControle) console.error(`⚠️ Pix ${paymentId}: usuarios renovado, controle_planos NÃO atualizado:`, erroControle.message)

        await checarCobrancaDupla(supabase, userId, paymentId.toString(), 'pix',
          payment.date_approved, contaAtual?.plano_vencimento || null, dataExpiracao.toISOString())

        console.log(`✅ Pix aprovado - usuário ${userId} ativado com plano ${planoFromRef} por 30 dias`)
      }
      // Cobrança de assinatura aprovada. Não exige assinatura.status ===
      // 'authorized' no nosso banco: o aviso de assinatura nunca chegou, então
      // todas estão 'pending' aqui — e cobrança aprovada já prova que está ativa.
      // Mesma janela do conciliar-cartao-mp: pagamento aprovado há mais de
      // 35 dias não renova.
      else if (assinatura && !jaEstavaAprovado && payment.date_approved &&
               Date.now() - new Date(payment.date_approved).getTime() > 35 * 24 * 60 * 60 * 1000) {
        console.log(`⏩ Cobrança ${paymentId} aprovada há mais de 35 dias — não renova`)
      }
      else if (assinatura && !jaEstavaAprovado) {
        // Antes de gravar o plano: a tabela que o cartão COBRA (gravada por
        // create-subscription; valor fixo no MP). Ex.: cartão assinado em
        // dezembro a 49,90 cria a linha 2025 — em janeiro tela e lembrete
        // seguem 49,90, igual ao débito. Este pagamento é ignorado em "já pagou".
        await aplicarTabelaDoPagamento(supabase, userId, assinatura.plano,
          assinatura.tabela_preco ?? null, paymentId.toString())
        const vencAntesCartao = await vencimentoDaConta(supabase, userId)
        await supabase.rpc('ativar_assinatura_usuario', {
          p_user_id: userId,
          p_plano: assinatura.plano,
        })
        await supabase
          .from('assinaturas_mercadopago')
          .update({ status: 'authorized', updated_at: new Date().toISOString() })
          .eq('subscription_id', subscriptionId)

        await checarCobrancaDupla(supabase, userId, paymentId.toString(), 'cartao_mp',
          payment.date_approved, vencAntesCartao, await vencimentoDaConta(supabase, userId))

        console.log(`✅ Cobrança do cartão aprovada - usuário ${userId} renovado +30 dias`)
      }
    }

    // Se pagamento rejeitado e é assinatura, definir grace period
    if (payment.status === 'rejected' && assinatura) {
      await supabase
        .from('usuarios')
        .update({
          grace_period_until: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId)
      console.log(`⚠️ Pagamento rejeitado - grace period de 3 dias definido para ${userId}`)
    }

    return { success: true, message: `Payment ${action} processado` }

  } catch (error) {
    console.error('❌ Erro ao processar payment webhook:', error)
    return { success: false, error: error.message }
  }
}
