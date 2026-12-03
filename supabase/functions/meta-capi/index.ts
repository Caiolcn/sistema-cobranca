// Edge Function: Meta Conversions API
//
// Manda eventos de conversão pro Meta pelo SERVIDOR. É o que faltava pro
// Facebook saber quem virou pagante — antes só o cadastro chegava lá (pelo
// pixel, no navegador), e o algoritmo otimizava pra cadastro barato em vez
// de cliente que paga.
//
// Duas portas de entrada:
//   1. front (Signup.js)  → CompleteRegistration, com o mesmo event_id do
//      pixel pra deduplicar
//   2. triggers do banco  → Purchase e AtivouWhatsApp, que acontecem sem
//      navegador nenhum aberto
//
// Segredos necessários (Supabase → Edge Functions → Secrets):
//   META_PIXEL_ID           id do pixel da conta de anúncios
//   META_CAPI_ACCESS_TOKEN  token de acesso da CAPI (Eventos → Configurar)
//   META_TEST_EVENT_CODE    opcional; enquanto validar em "Testar eventos"
//   CRON_SECRET             o mesmo das crons (ver _shared/cron-auth.ts)
//
// Quem chama:
//   - banco  → header x-cron-secret (Vault cron_secret), manda o user_id no corpo;
//   - front  → JWT de sessão validado no Auth (getUser); só fala de si mesmo.
// Publicar com --no-verify-jwt (o gateway não conhece o x-cron-secret).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cotarPlano, planoValido } from '../_shared/mensalli-planos.ts'
import { ehCron, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const META_PIXEL_ID = Deno.env.get('META_PIXEL_ID') ?? ''
const META_CAPI_ACCESS_TOKEN = Deno.env.get('META_CAPI_ACCESS_TOKEN') ?? ''
const META_TEST_EVENT_CODE = Deno.env.get('META_TEST_EVENT_CODE') ?? ''

const GRAPH_VERSION = 'v21.0'

// Valor da compra (o Meta usa pra calcular ROAS): sai do banco
// (mensalli_cotacao), o mesmo preço que a conta paga — tabela 2025 ou 2027,
// conforme a conta e a data da virada. Ver sql-precos-duas-tabelas.sql.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}

// O Meta só aceita evento com até 7 dias. O reenvio dos eventos perdidos manda
// o horário original; fora dessa janela, vale o horário de agora.
const SETE_DIAS_S = 7 * 24 * 60 * 60

// ============================================
// Normalização + hash (exigência do Meta)
// ============================================

async function sha256(valor: string): Promise<string> {
  const bytes = new TextEncoder().encode(valor)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const normalizarEmail = (email?: string | null) =>
  email ? email.trim().toLowerCase() : null

// O Meta espera E.164 sem o "+". O banco guarda só DDD+número (10 ou 11
// dígitos), então o 55 entra aqui.
function normalizarTelefone(telefone?: string | null): string | null {
  if (!telefone) return null
  const digitos = telefone.replace(/\D/g, '')
  if (!digitos) return null
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`
  if (digitos.startsWith('55') && (digitos.length === 12 || digitos.length === 13)) return digitos
  return digitos
}

// ============================================
// Handler
// ============================================

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const body = await req.json()
    const eventName: string = body.event_name
    const eventId: string = body.event_id

    if (!eventName || !eventId) {
      return json({ ok: false, erro: 'event_name e event_id são obrigatórios' }, 400)
    }

    // Se os segredos ainda não foram configurados, não é erro: só não há pra
    // onde mandar. Responder 200 evita que o trigger fique reenfileirando.
    if (!META_PIXEL_ID || !META_CAPI_ACCESS_TOKEN) {
      console.warn('⚠️ META_PIXEL_ID/META_CAPI_ACCESS_TOKEN ausentes — evento descartado')
      return json({ ok: false, pulado: 'segredos não configurados' })
    }

    // Banco (x-cron-secret) manda o user_id que quiser. Navegador só fala de
    // si mesmo: o user_id sai do token validado no Auth, nunca do corpo.
    const doBanco = ehCron(req)
    const userId = doBanco
      ? (typeof body.user_id === 'string' ? body.user_id : null)
      : await usuarioDoToken(supabase, req)
    if (!userId) {
      return json({ ok: false, erro: 'não autorizado' }, 401)
    }

    const agora = Math.floor(Date.now() / 1000)
    const eventTime =
      doBanco && Number.isFinite(body.event_time) &&
      body.event_time <= agora && agora - body.event_time < SETE_DIAS_S
        ? Math.floor(body.event_time)
        : agora

    const { data: usuario } = await supabase
      .from('usuarios')
      .select('email, telefone, plano')
      .eq('id', userId)
      .maybeSingle()

    // fbp/fbc vêm do corpo (chamada do front, dado fresco) ou da tabela de
    // atribuição (chamada do trigger, dias depois do clique).
    const { data: atribuicao } = await supabase
      .from('meta_atribuicao')
      .select('fbp, fbc, user_agent, landing_url')
      .eq('user_id', userId)
      .maybeSingle()

    const fbp = body.fbp || atribuicao?.fbp || null
    const fbc = body.fbc || atribuicao?.fbc || null
    const userAgent = body.user_agent || atribuicao?.user_agent || null
    const sourceUrl = body.event_source_url || atribuicao?.landing_url || 'https://mensalli.com.br'

    const userData: Record<string, unknown> = {
      external_id: [await sha256(userId)],
    }

    const email = normalizarEmail(body.email || usuario?.email)
    if (email) userData.em = [await sha256(email)]

    const telefone = normalizarTelefone(body.telefone || usuario?.telefone)
    if (telefone) userData.ph = [await sha256(telefone)]

    if (fbp) userData.fbp = fbp
    if (fbc) userData.fbc = fbc
    if (userAgent) userData.client_user_agent = userAgent

    const customData: Record<string, unknown> = {}
    const plano = body.plano || usuario?.plano
    let valor = body.valor ?? null
    if (valor == null && eventName === 'Purchase') {
      try {
        valor = (await cotarPlano(supabase, userId, planoValido(plano))).valor
      } catch (e) {
        // Sem preço o evento sai sem valor; não vale perder o Purchase.
        console.error('⚠️ meta-capi: não consegui o valor do plano:', (e as Error).message)
      }
    }
    if (valor != null) {
      customData.value = valor
      customData.currency = 'BRL'
    }
    if (plano) customData.content_name = plano

    const payload: Record<string, unknown> = {
      data: [
        {
          event_name: eventName,
          event_time: eventTime,
          event_id: eventId,
          action_source: 'website',
          event_source_url: sourceUrl,
          user_data: userData,
          custom_data: customData,
        },
      ],
    }
    if (META_TEST_EVENT_CODE) payload.test_event_code = META_TEST_EVENT_CODE

    const resposta = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${META_PIXEL_ID}/events?access_token=${META_CAPI_ACCESS_TOKEN}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    )

    const resultado = await resposta.json()
    const sucesso = resposta.ok && !resultado.error

    // Auditoria. O event_id é UNIQUE: se o trigger já criou a linha, isto só
    // completa com a resposta do Meta.
    await supabase
      .from('meta_capi_eventos')
      .upsert(
        {
          user_id: userId,
          event_name: eventName,
          event_id: eventId,
          valor,
          origem: doBanco ? (body.origem || 'trigger') : 'front',
          resposta: resultado,
          enviado_em: new Date().toISOString(),
        },
        { onConflict: 'event_id' }
      )

    if (!sucesso) {
      console.error('❌ Meta recusou o evento:', JSON.stringify(resultado))
      return json({ ok: false, resposta: resultado }, 200)
    }

    console.log(`✅ ${eventName} enviado — user=${userId} event_id=${eventId}`)
    return json({ ok: true, resposta: resultado })
  } catch (error) {
    console.error('❌ Erro na meta-capi:', error)
    // 200 de propósito: medição nunca derruba quem chamou (webhook de
    // pagamento, cadastro). O erro fica no log.
    return json({ ok: false, erro: String(error) }, 200)
  }
})

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

/**
 * Usuário logado do navegador: o JWT de sessão é validado no Auth (getUser),
 * porque a função roda com --no-verify-jwt. Token ausente, anônimo ou inválido
 * = null (a chamada é recusada).
 */
// deno-lint-ignore no-explicit-any
async function usuarioDoToken(supabase: any, req: Request): Promise<string | null> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token || token.split('.').length !== 3) return null
  try {
    const { data } = await supabase.auth.getUser(token)
    return data?.user?.id ?? null
  } catch {
    return null
  }
}
