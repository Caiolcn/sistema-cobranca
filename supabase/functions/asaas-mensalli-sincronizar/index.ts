// Edge Function: asaas-mensalli-sincronizar  (cron de hora em hora, minuto 50)
//
// -1. RESOLVE cartão travado em 'criando' há mais de 10 min (a criação no
//     Asaas não respondeu — timeout): pergunta ao Asaas se o cliente tem
//     assinatura de cartão ativa; se tiver, adota (vira 'aguardando_cartao');
//     se não, marca 'erro' e libera a vaga. Nunca cria assinatura.
//
// 0. ATIVA a assinatura que já teve cobrança paga COM CARTÃO mas ficou
//    'aguardando_cartao' (ex.: o aviso chegou antes de a assinatura estar
//    gravada). Cobrança paga por Pix (1ª convertida para Pix) NÃO ativa: a
//    pessoa não pôs o cartão. Precisa de billing_type = CREDIT_CARD e de não
//    ter a marca convertida_para_pix_em. Na dúvida, não ativa.
//
// 1. MIGRAÇÃO MP → ASAAS SEM DUPLA COBRANÇA
//    Conta com assinatura de cartão no Asaas E cartão ainda ativo no MP:
//      - Asaas 'ativa' (cartão aprovado)           → cancela o cartão do MP já;
//      - Asaas 'aguardando_cartao' e o próximo
//        débito do MP em até 3 dias               → cancela o cartão do MP antes
//        do débito. O ciclo fica com a cobrança do Asaas (vence no vencimento
//        da conta); se a pessoa não pagar, segue a inadimplência normal.
//    O webhook do Asaas também cancela na hora em que o cartão é aprovado;
//    isto aqui é a rede de segurança e o "antes do débito".
//    Cancelar o cartão do MP NÃO tira o acesso e NÃO muda a tabela.
//
// 2. VALOR DA ASSINATURA = VALOR QUE A CONTA PAGA HOJE
//    Para cada assinatura viva, compara com a cotação do banco para o plano
//    dela e ajusta o valor no Asaas (cobrança em aberto inclusive) quando
//    difere. Cobre:
//      - D+4: a conta passou para a tabela nova → valor da 2027;
//      - admin devolveu a conta para a 2025 (pagamento por fora no prazo ou
//        reversão) → valor volta para a 2025.
//    Troca de plano (upgrade/downgrade) já grava o valor certo; a cotação do
//    plano da assinatura dá o mesmo valor e nada muda.
//    Esta função NÃO muda tabela de ninguém: só acompanha a tabela da conta.
//
// Cada conta num try/catch: erro do Asaas em uma não para as outras; o erro
// vai para o diário (mensalli_eventos_assinatura).
// Chamada: pg_cron (x-cron-secret) ou admin logado. { dryRun: true } só lista.
// Publicar com --no-verify-jwt.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cronOuAdmin, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'
import { cotarPlano } from '../_shared/mensalli-planos.ts'
import { asaas, ambienteAsaasMensalli } from '../_shared/asaas-mensalli.ts'
import { cancelarCartoesMP } from '../_shared/mp-cancelar-cartao.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const DIAS_ANTES_DO_DEBITO_MP = 3
const NOME_PLANO: Record<string, string> = { starter: 'Starter', pro: 'Pro', premium: 'Premium' }
const PAGOS = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

async function registrarErro(admin: any, userId: string, etapa: string, e: unknown) {
  console.error(`❌ asaas-mensalli-sincronizar (${etapa}) ${userId}:`, (e as Error).message)
  try {
    await admin.rpc('mensalli_registrar_evento', {
      p_user_id: userId, p_gateway: 'asaas', p_tipo: 'erro_sincronizar',
      p_detalhe: { etapa, erro: String((e as Error).message).slice(0, 300) },
    })
  } catch (_) { /* diário fora não derruba o resto */ }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (!(await cronOuAdmin(req))) return json({ error: 'Unauthorized — admin ou cron' }, 401)

  let body: any = {}
  try { body = await req.json() } catch { /* cron manda {} */ }
  const dryRun = body?.dryRun === true
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const ambiente = ambienteAsaasMensalli()

  try {
    // ---- -1. Cartão travado em 'criando'
    const recuperadas: unknown[] = []
    const dezMinAtras = new Date(Date.now() - 10 * 60000).toISOString()
    const { data: travadas } = await admin.from('mensalli_asaas_assinaturas')
      .select('id, user_id, plano, tabela_preco, valor')
      .eq('ambiente', ambiente).eq('status', 'criando').lt('created_at', dezMinAtras)
    for (const t of (travadas || [])) {
      try {
        const { data: cli } = await admin.from('mensalli_asaas_clientes')
          .select('asaas_customer_id').eq('user_id', t.user_id).eq('ambiente', ambiente).maybeSingle()
        let achada: any = null
        if (cli?.asaas_customer_id) {
          const r = await asaas(`/subscriptions?customer=${encodeURIComponent(cli.asaas_customer_id)}&status=ACTIVE&limit=10`)
          const { data: conhecidas } = await admin.from('mensalli_asaas_assinaturas')
            .select('asaas_subscription_id').eq('ambiente', ambiente).not('asaas_subscription_id', 'is', null)
          const ja = new Set((conhecidas || []).map((k: any) => k.asaas_subscription_id))
          achada = (r?.data || []).find((sub: any) => !sub.deleted && sub.billingType === 'CREDIT_CARD' && !ja.has(sub.id)) || null
        }
        if (dryRun) { recuperadas.push({ user_id: t.user_id, adotaria: achada?.id || null, simulado: true }); continue }
        if (achada) {
          await admin.from('mensalli_asaas_assinaturas').update({
            asaas_subscription_id: achada.id, status: 'aguardando_cartao', erro: null,
            proxima_cobranca: achada.nextDueDate || null, updated_at: new Date().toISOString(),
          }).eq('id', t.id)
          const lista = await asaas(`/subscriptions/${encodeURIComponent(achada.id)}/payments`)
          for (const pg of (lista?.data || [])) {
            await admin.from('pagamentos_saas').upsert({
              user_id: t.user_id, ambiente, asaas_payment_id: pg.id, asaas_subscription_id: achada.id, forma: 'cartao',
              plano: t.plano, tabela_preco: t.tabela_preco, valor: Number(pg.value ?? t.valor),
              status: pg.status || 'PENDING', vencimento: pg.dueDate || null, invoice_url: pg.invoiceUrl || null,
            }, { onConflict: 'ambiente,asaas_payment_id' })
          }
          await admin.rpc('mensalli_registrar_evento', {
            p_user_id: t.user_id, p_gateway: 'asaas', p_tipo: 'cartao_asaas_recuperado',
            p_detalhe: { subscription_id: achada.id, obs: 'criação sem resposta; assinatura achada no Asaas e adotada' },
          })
          recuperadas.push({ user_id: t.user_id, adotada: achada.id })
        } else {
          await admin.from('mensalli_asaas_assinaturas').update({
            status: 'erro', erro: 'criação sem resposta; não existe no Asaas', updated_at: new Date().toISOString(),
          }).eq('id', t.id)
          recuperadas.push({ user_id: t.user_id, erro: true })
        }
      } catch (e) { await registrarErro(admin, t.user_id, 'resolver_criando', e) }
    }

    const { data: vivas, error: errVivas } = await admin.from('mensalli_asaas_assinaturas')
      .select('id, user_id, status, asaas_subscription_id, plano, tabela_preco, valor, primeira_cobranca_paga_em')
      .eq('ambiente', ambiente).in('status', ['aguardando_cartao', 'ativa'])
    if (errVivas) throw new Error(errVivas.message)

    // ---- 0. Ativar quem já pagou
    const ativadas: string[] = []
    for (const s of (vivas || [])) {
      if (s.status !== 'aguardando_cartao' || !s.asaas_subscription_id) continue
      try {
        const { data: pagas } = await admin.from('pagamentos_saas')
          .select('pago_em, billing_type, metadata').eq('ambiente', ambiente).eq('asaas_subscription_id', s.asaas_subscription_id)
          .in('status', PAGOS).order('pago_em', { ascending: true })
        const paga = (pagas || []).find((x: any) => x.billing_type === 'CREDIT_CARD' && !x.metadata?.convertida_para_pix_em)
        if (!paga) continue
        if (!dryRun) {
          await admin.from('mensalli_asaas_assinaturas').update({
            status: 'ativa', primeira_cobranca_paga_em: s.primeira_cobranca_paga_em || paga.pago_em || new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq('id', s.id)
        }
        s.status = 'ativa'
        ativadas.push(s.user_id)
      } catch (e) { await registrarErro(admin, s.user_id, 'ativar', e) }
    }

    // ---- 1. Migração: cancelar cartão do MP
    const migracao: unknown[] = []
    const limite = Date.now() + DIAS_ANTES_DO_DEBITO_MP * 86400000
    for (const s of (vivas || [])) {
      try {
        const { data: mp } = await admin.from('assinaturas_mercadopago')
          .select('subscription_id, proxima_cobranca').eq('user_id', s.user_id).in('status', ['authorized', 'paused'])
        if (!mp?.length) continue
        const debitoPerto = mp.some((m: any) => m.proxima_cobranca && new Date(m.proxima_cobranca).getTime() <= limite)
        const motivo = s.status === 'ativa' ? 'asaas_ativo' : (debitoPerto ? 'antes_do_debito_mp' : null)
        if (!motivo) continue
        const r = await cancelarCartoesMP(admin, s.user_id, motivo, dryRun)
        migracao.push({ user_id: s.user_id, motivo, ...r })
      } catch (e) { await registrarErro(admin, s.user_id, 'cancelar_mp', e) }
    }

    // ---- 2. Valor da assinatura acompanha a tabela da conta
    const ajustes: unknown[] = []
    for (const s of (vivas || [])) {
      if (!s.asaas_subscription_id) continue
      try {
        const cot = await cotarPlano(admin, s.user_id, s.plano)
        if (Math.abs(cot.valor - Number(s.valor)) < 0.01 && cot.tabela === s.tabela_preco) continue
        if (dryRun) {
          ajustes.push({ user_id: s.user_id, de: s.valor, para: cot.valor, tabela: cot.tabela, simulado: true })
          continue
        }
        await asaas(`/subscriptions/${encodeURIComponent(s.asaas_subscription_id)}`, {
          method: 'PUT',
          body: {
            value: cot.valor,
            description: `Mensalli - Plano ${NOME_PLANO[cot.plano] || cot.plano}`,
            externalReference: JSON.stringify({ user_id: s.user_id, plano: cot.plano, tabela: cot.tabela, tipo: 'cartao' }),
            updatePendingPayments: true,
          },
        })
        await admin.from('mensalli_asaas_assinaturas').update({
          tabela_preco: cot.tabela, valor: cot.valor, updated_at: new Date().toISOString(),
        }).eq('id', s.id)
        await admin.from('pagamentos_saas').update({
          tabela_preco: cot.tabela, valor: cot.valor, updated_at: new Date().toISOString(),
        }).eq('ambiente', ambiente).eq('asaas_subscription_id', s.asaas_subscription_id).in('status', ['PENDING', 'OVERDUE'])
        await admin.rpc('mensalli_registrar_evento', {
          p_user_id: s.user_id, p_gateway: 'asaas', p_tipo: 'valor_ajustado_tabela',
          p_detalhe: { subscription_id: s.asaas_subscription_id, de: s.valor, para: cot.valor,
                       tabela_de: s.tabela_preco, tabela_para: cot.tabela },
        })
        ajustes.push({ user_id: s.user_id, de: s.valor, para: cot.valor, tabela: cot.tabela })
      } catch (e) { await registrarErro(admin, s.user_id, 'ajustar_valor', e) }
    }

    return json({ ok: true, dryRun, ambiente, assinaturas_vivas: (vivas || []).length, recuperadas, ativadas, migracao, ajustes })
  } catch (error) {
    console.error('❌ asaas-mensalli-sincronizar:', (error as Error).message)
    return json({ error: (error as Error).message }, 500)
  }
})
