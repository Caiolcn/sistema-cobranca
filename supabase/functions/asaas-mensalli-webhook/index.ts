// Edge Function: asaas-mensalli-webhook
// Avisos do Asaas DO MENSALLI (assinatura que o cliente paga ao Mensalli).
// NÃO é o asaas-webhook dos alunos — URL, token e chave próprios.
//
// Segurança:
//   - header asaas-access-token tem de bater com o segredo
//     ASAAS_MENSALLI_WEBHOOK_TOKEN (comparação em tempo constante); senão 401;
//   - do corpo só se usam o evento e o id: o pagamento/assinatura é lido de
//     novo na API do Asaas com a chave do Mensalli;
//   - o cliente Asaas tem de ser de uma conta nossa (mensalli_asaas_clientes);
//   - renova UMA vez por pagamento (mensalli_confirmar_pagamento_saas / renovou_em).
// Respostas: 500 só quando o Asaas está fora do ar (ele reenvia); o resto 200.
// Publicar com --no-verify-jwt.
//
// Tabela de preço: nada aqui muda tabela por cancelamento ou troca de
// gateway. Conta 2025 que paga no Asaas continua 2025.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { planoValido } from '../_shared/mensalli-planos.ts'
import { asaas, ambienteAsaasMensalli, contaDoClienteAsaas, ErroAsaas } from '../_shared/asaas-mensalli.ts'
import { cancelarCartoesMP } from '../_shared/mp-cancelar-cartao.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const PAGOS = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'])
const ESTORNOS = new Set(['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'])

function resposta(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Comparação em tempo constante (não vaza o token pelo tempo de resposta)
function mesmoToken(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let diff = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return diff === 0
}

function lerReferencia(ref: unknown): Record<string, unknown> {
  try { const o = JSON.parse(String(ref ?? '')); return o && typeof o === 'object' ? o : {} } catch { return {} }
}

serve(async (req) => {
  if (req.method !== 'POST') return resposta({ ok: true })

  const esperado = Deno.env.get('ASAAS_MENSALLI_WEBHOOK_TOKEN') || ''
  const recebido = req.headers.get('asaas-access-token') || ''
  if (!esperado || !mesmoToken(recebido, esperado)) return resposta({ error: 'Unauthorized' }, 401)

  let body: any = {}
  try { body = await req.json() } catch { return resposta({ ok: true, ignorado: 'corpo inválido' }) }
  const evento = String(body?.event || '')
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const ambiente = ambienteAsaasMensalli()

  try {
    if (evento.startsWith('PAYMENT_') && body?.payment?.id) {
      return resposta(await tratarPagamento(admin, ambiente, String(body.payment.id), evento))
    }
    if (evento.startsWith('SUBSCRIPTION_') && body?.subscription?.id) {
      return resposta(await tratarAssinatura(admin, ambiente, String(body.subscription.id), evento))
    }
    return resposta({ ok: true, ignorado: evento || 'sem evento' })
  } catch (error) {
    const e = error as Error
    console.error('❌ asaas-mensalli-webhook:', evento, e.message)
    if (e instanceof ErroAsaas && e.temporario) return resposta({ error: 'Asaas indisponível' }, 500)
    return resposta({ ok: false, erro: e.message })
  }
})

async function tratarPagamento(admin: any, ambiente: string, paymentId: string, evento: string) {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(paymentId)) return { ok: true, ignorado: 'id inválido' }

  let p: any
  try {
    p = await asaas(`/payments/${encodeURIComponent(paymentId)}`)
  } catch (e) {
    if (e instanceof ErroAsaas && e.status === 404) return { ok: true, ignorado: 'pagamento não existe' }
    throw e
  }

  const userId = await contaDoClienteAsaas(admin, p.customer)
  if (!userId) return { ok: true, ignorado: 'cliente não é do Mensalli' }

  // Plano/tabela: a assinatura do nosso banco manda (cartão); no Pix, a referência.
  const { data: jaExiste } = await admin.from('pagamentos_saas')
    .select('id, plano, tabela_preco, forma, metadata').eq('ambiente', ambiente).eq('asaas_payment_id', p.id).maybeSingle()
  let plano = jaExiste?.plano || null
  let tabela = jaExiste?.tabela_preco || null
  let forma = jaExiste?.forma || (p.subscription ? 'cartao' : 'pix')
  let assinatura: any = null
  if (p.subscription) {
    const { data } = await admin.from('mensalli_asaas_assinaturas')
      .select('id, user_id, status, plano, tabela_preco, primeira_cobranca_paga_em')
      .eq('ambiente', ambiente).eq('asaas_subscription_id', p.subscription).maybeSingle()
    assinatura = data
    // Só acusa "desconhecida" em cobrança paga: o aviso de cobrança CRIADA pode
    // chegar antes de assinatura-asaas-pagar gravar o id da assinatura.
    if (!assinatura && PAGOS.has(String(p.status))) {
      await admin.rpc('mensalli_registrar_evento', {
        p_user_id: userId, p_gateway: 'asaas', p_tipo: 'assinatura_desconhecida',
        p_detalhe: { subscription_id: p.subscription, payment_id: p.id, obs: 'criada fora do sistema — conferir' },
      })
    } else if (assinatura && assinatura.user_id !== userId) {
      return { ok: true, ignorado: 'assinatura de outra conta' }
    }
    // Sem a linha ainda (aviso chegou antes de assinatura-asaas-pagar gravar o
    // id): o pagamento é gravado mesmo assim, como cartão, com plano/tabela da
    // referência ou da cotação; se já estiver pago, a baixa acontece aqui. A
    // ativação da assinatura e o cancelamento do cartão do MP ficam para o
    // asaas-mensalli-sincronizar (ele vê a cobrança paga e ativa).
    plano = plano || assinatura?.plano || null
    tabela = tabela || assinatura?.tabela_preco || null
    forma = 'cartao'
  }
  if (!plano || !tabela) {
    const ref = lerReferencia(p.externalReference)
    if (ref.user_id && ref.user_id !== userId) return { ok: true, ignorado: 'referência de outra conta' }
    plano = plano || planoValido(ref.plano)
    tabela = tabela || (/^[0-9]{4}$/.test(String(ref.tabela ?? '')) ? String(ref.tabela) : null)
  }
  if (!plano) {
    const { data: u } = await admin.from('usuarios').select('plano').eq('id', userId).maybeSingle()
    plano = planoValido(u?.plano) || 'starter'
  }
  if (!tabela) {
    const { data: cot } = await admin.rpc('mensalli_cotacao', { p_user_id: userId, p_plano: plano })
    // Sem cotação: fica vazia e a baixa (mensalli_confirmar_pagamento_saas →
    // mensalli_aplicar_tabela_paga) decide. Nunca chutar uma tabela.
    tabela = (Array.isArray(cot) ? cot[0] : cot)?.tabela || null
  }

  const pagoEm = p.confirmedDate || p.clientPaymentDate || p.paymentDate || null
  const { error: errUp } = await admin.from('pagamentos_saas').upsert({
    user_id: userId, ambiente, asaas_payment_id: p.id, asaas_subscription_id: p.subscription || null,
    forma, plano, tabela_preco: tabela, valor: Number(p.value || 0), status: String(p.status || ''),
    vencimento: p.dueDate || null,
    pago_em: pagoEm ? new Date(`${String(pagoEm).slice(0, 10)}T12:00:00-03:00`).toISOString() : null,
    invoice_url: p.invoiceUrl || null, billing_type: p.billingType ? String(p.billingType) : null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'ambiente,asaas_payment_id' })
  if (errUp) throw new Error('Não gravei o pagamento: ' + errUp.message)

  // ---- Pago: baixa (uma vez só)
  if (PAGOS.has(String(p.status))) {
    const { data: res, error } = await admin.rpc('mensalli_confirmar_pagamento_saas', {
      p_ambiente: ambiente, p_asaas_payment_id: p.id,
    })
    if (error) throw new Error('Baixa falhou: ' + error.message)

    // Só cobrança paga COM CARTÃO ativa a assinatura (e só ela cancela o
    // cartão do MP por esse motivo). Cobrança da assinatura paga por Pix — 1ª
    // cobrança convertida para Pix quando a pessoa não pôs o cartão — dá a
    // baixa do mês (acima), mas a assinatura continua 'aguardando_cartao':
    // o lembrete de Pix e o Pix da próxima cobrança seguem funcionando.
    // Defensivo: precisa do billingType CREDIT_CARD lido na API E da cobrança
    // não ter sido convertida para Pix. Na dúvida, NÃO ativa.
    const pagaComCartao = String(p.billingType || '') === 'CREDIT_CARD'
      && !jaExiste?.metadata?.convertida_para_pix_em
    if (forma === 'cartao' && assinatura && !pagaComCartao) {
      // Uma vez só por cobrança (o Asaas reenvia o mesmo aviso). A conversão
      // para Pix em assinatura-asaas-pagar grava outro evento
      // ('cobranca_convertida_para_pix'), antes de haver pagamento.
      const { data: jaTem } = await admin.from('mensalli_eventos_assinatura')
        .select('id').eq('user_id', userId).eq('tipo', 'cobranca_cartao_paga_por_pix')
        .eq('detalhe->>asaas_payment_id', p.id).limit(1).maybeSingle()
      if (!jaTem) {
        await admin.rpc('mensalli_registrar_evento', {
          p_user_id: userId, p_gateway: 'asaas', p_tipo: 'cobranca_cartao_paga_por_pix',
          p_detalhe: {
            asaas_payment_id: p.id, billing_type: p.billingType || null, status_assinatura: assinatura.status,
            obs: assinatura.status === 'ativa'
              ? 'cobrança do cartão paga por Pix; o cartão continua cadastrado para as próximas'
              : 'cobrança paga por Pix; a assinatura segue aguardando o cartão',
          },
        })
      }
    }
    if (forma === 'cartao' && assinatura && pagaComCartao) {
      if (assinatura.status !== 'ativa' || !assinatura.primeira_cobranca_paga_em) {
        await admin.from('mensalli_asaas_assinaturas').update({
          status: 'ativa',
          primeira_cobranca_paga_em: assinatura.primeira_cobranca_paga_em || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq('id', assinatura.id)
      }
      // Cartão do Asaas aprovado → o do MP desta conta sai na hora (sem dupla cobrança)
      await cancelarCartoesMP(admin, userId, 'asaas_ativo')
    }
    // Cobrança dupla (MP ou Asaas, Pix ou cartão, mesma competência) é
    // conferida dentro de mensalli_confirmar_pagamento_saas e vai para o diário.
    return { ok: true, evento, baixa: res }
  }

  // ---- Estorno/contestação: só registra (o admin decide)
  if (ESTORNOS.has(String(p.status))) {
    await admin.rpc('mensalli_registrar_evento', {
      p_user_id: userId, p_gateway: 'asaas', p_tipo: 'estorno_ou_contestacao',
      p_detalhe: { asaas_payment_id: p.id, status: p.status, valor: p.value },
    })
    return { ok: true, evento, estorno: true }
  }

  // ---- Recusado/vencido: só registra. NÃO desliga nem muda tabela; segue o
  // caminho normal de inadimplência (lembrete, D+4 pelo cron).
  if (evento === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED') {
    // Marca para liberar o Pix desta MESMA cobrança (assinatura-asaas-pagar)
    await anotar(admin, ambiente, p.id, { cartao_recusado: true, recusado_em: new Date().toISOString() })
  }
  if (evento === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' || p.status === 'OVERDUE') {
    await admin.rpc('mensalli_registrar_evento', {
      p_user_id: userId, p_gateway: 'asaas', p_tipo: evento === 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED' ? 'cartao_recusado' : 'cobranca_vencida',
      p_detalhe: { asaas_payment_id: p.id, vencimento: p.dueDate, valor: p.value },
    })
  }
  return { ok: true, evento, status: p.status }
}

async function tratarAssinatura(admin: any, ambiente: string, subId: string, evento: string) {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(subId)) return { ok: true, ignorado: 'id inválido' }
  const { data: linha } = await admin.from('mensalli_asaas_assinaturas')
    .select('id, user_id, status').eq('ambiente', ambiente).eq('asaas_subscription_id', subId).maybeSingle()
  if (!linha) return { ok: true, ignorado: 'assinatura não é nossa' }

  let s: any = null
  try { s = await asaas(`/subscriptions/${encodeURIComponent(subId)}`) } catch (e) {
    if (!(e instanceof ErroAsaas && e.status === 404)) throw e
  }
  const encerrada = !s || s.deleted === true || s.status === 'INACTIVE' || s.status === 'EXPIRED'
  if (encerrada && linha.status !== 'cancelada') {
    // Cancelar a cobrança automática NÃO tira o acesso nem muda a tabela.
    await admin.from('mensalli_asaas_assinaturas').update({
      status: 'cancelada', cancelada_em: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', linha.id)
    await admin.rpc('mensalli_registrar_evento', {
      p_user_id: linha.user_id, p_gateway: 'asaas', p_tipo: 'renovacao_cancelada',
      p_detalhe: { subscription_id: subId, evento, obs: 'acesso mantido até o vencimento; tabela não muda' },
    })
  }
  return { ok: true, evento, encerrada }
}

// Soma anotações ao metadata do pagamento, sem apagar as que já existem
async function anotar(admin: any, ambiente: string, paymentId: string, extra: Record<string, unknown>) {
  const { data } = await admin.from('pagamentos_saas').select('metadata')
    .eq('ambiente', ambiente).eq('asaas_payment_id', paymentId).maybeSingle()
  await admin.from('pagamentos_saas').update({
    metadata: { ...(data?.metadata || {}), ...extra }, updated_at: new Date().toISOString(),
  }).eq('ambiente', ambiente).eq('asaas_payment_id', paymentId)
}
