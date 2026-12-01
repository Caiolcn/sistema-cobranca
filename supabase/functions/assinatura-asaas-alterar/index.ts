// Edge Function: assinatura-asaas-alterar
// Mexe na assinatura de CARTÃO do Asaas do Mensalli.
// Usuário logado mexe na própria; admin pode passar user_id.
//
// POST { acao: 'trocar_plano', plano }   → vale NA PRÓXIMA COBRANÇA, sem cobrança
//        extra no meio do mês (decisão do dono). Valor e tabela pela cotação do
//        banco: upgrade → tabela nova; downgrade → mantém a tabela da conta.
//        O plano da conta muda quando essa próxima cobrança for paga.
// POST { acao: 'cancelar' }               → cancela a cobrança automática.
//        NÃO tira o acesso (a conta segue paga até o vencimento) e NÃO muda a
//        tabela de preço. Conta 2025 que cancela e paga por Pix em dia continua 2025.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cotarPlano, planoValido } from '../_shared/mensalli-planos.ts'
import { asaas, ambienteAsaasMensalli, ErroAsaas } from '../_shared/asaas-mensalli.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const NOME_PLANO: Record<string, string> = { starter: 'Starter', pro: 'Pro', premium: 'Premium' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const ambiente = ambienteAsaasMensalli()

  try {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
    if (!jwt) return json({ error: 'Faça login' }, 401)
    const { data: auth } = await admin.auth.getUser(jwt)
    const quem = auth?.user?.id
    if (!quem) return json({ error: 'Faça login' }, 401)

    let body: any = {}
    try { body = await req.json() } catch { /* vazio */ }

    // Conta alvo: a própria; outra só para admin
    let userId = quem
    if (body?.user_id && body.user_id !== quem) {
      const { data: perfil } = await admin.from('usuarios').select('role').eq('id', quem).maybeSingle()
      if (perfil?.role !== 'admin' || !UUID.test(String(body.user_id))) return json({ error: 'Sem permissão' }, 403)
      userId = String(body.user_id)
    }

    const { data: sub } = await admin.from('mensalli_asaas_assinaturas')
      .select('id, asaas_subscription_id, status, plano, tabela_preco, valor')
      .eq('user_id', userId).eq('ambiente', ambiente).in('status', ['aguardando_cartao', 'ativa'])
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (!sub?.asaas_subscription_id) return json({ error: 'Nenhum cartão ativo no Asaas' }, 404)

    if (body?.acao === 'cancelar') {
      await asaas(`/subscriptions/${encodeURIComponent(sub.asaas_subscription_id)}`, { method: 'DELETE' })
      await admin.from('mensalli_asaas_assinaturas').update({
        status: 'cancelada', cancelada_em: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', sub.id)
      await admin.rpc('mensalli_registrar_evento', {
        p_user_id: userId, p_gateway: 'asaas', p_tipo: 'renovacao_cancelada',
        p_detalhe: { subscription_id: sub.asaas_subscription_id, por: quem === userId ? 'cliente' : 'admin',
                     obs: 'acesso mantido até o vencimento; tabela não muda' },
      })
      return json({ ok: true })
    }

    if (body?.acao === 'trocar_plano') {
      const plano = planoValido(body?.plano)
      if (!plano) return json({ error: 'Plano inválido' }, 400)
      if (plano === sub.plano) return json({ ok: true, sem_mudanca: true })
      const cot = await cotarPlano(admin, userId, plano)
      // updatePendingPayments: a cobrança em aberto (a próxima) já sai no plano
      // novo. Nada é cobrado agora.
      await asaas(`/subscriptions/${encodeURIComponent(sub.asaas_subscription_id)}`, {
        method: 'PUT',
        body: {
          value: cot.valor,
          description: `Mensalli - Plano ${NOME_PLANO[cot.plano] || cot.plano}`,
          externalReference: JSON.stringify({ user_id: userId, plano: cot.plano, tabela: cot.tabela, tipo: 'cartao' }),
          updatePendingPayments: true,
        },
      })
      await admin.from('mensalli_asaas_assinaturas').update({
        plano: cot.plano, tabela_preco: cot.tabela, valor: cot.valor, updated_at: new Date().toISOString(),
      }).eq('id', sub.id)
      // Cobranças em aberto desta assinatura passam a ser do plano novo
      await admin.from('pagamentos_saas').update({
        plano: cot.plano, tabela_preco: cot.tabela, valor: cot.valor, updated_at: new Date().toISOString(),
      }).eq('ambiente', ambiente).eq('asaas_subscription_id', sub.asaas_subscription_id).eq('status', 'PENDING')
      await admin.rpc('mensalli_registrar_evento', {
        p_user_id: userId, p_gateway: 'asaas', p_tipo: 'troca_de_plano',
        p_detalhe: { de: sub.plano, para: cot.plano, tabela: cot.tabela, valor: cot.valor, vale: 'próxima cobrança' },
      })
      return json({ ok: true, plano: cot.plano, valor: cot.valor, tabela: cot.tabela })
    }

    return json({ error: 'Ação inválida' }, 400)
  } catch (error) {
    const e = error as Error
    console.error('❌ assinatura-asaas-alterar:', e.message)
    if (e instanceof ErroAsaas) {
      return json({ error: e.temporario ? 'O Asaas não respondeu. Tente de novo em instantes.' : e.message }, e.temporario ? 502 : 400)
    }
    return json({ error: e.message }, 400)
  }
})
