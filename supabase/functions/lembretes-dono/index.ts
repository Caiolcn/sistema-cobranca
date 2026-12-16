// Edge Function: lembretes do dono no WhatsApp pessoal
// ---------------------------------------------------------------------------
// O Claude grava em planejamento_tarefas uma linha com lembrar_em (dia e hora).
// O pg_cron 'lembretes-dono' (a cada minuto, sql-criar-lembretes-dono.sql) só
// chama esta função quando tem lembrete vencido. Ela manda cada um pelo
// WhatsApp master para planejamento_config.lembrete_whatsapp (o mesmo número
// do resumo das 7:30), marca lembrete_enviado_em e dá a tarefa por feita.
//
// Não sai duas vezes: a linha é "reservada" (lembrete_enviado_em preenchido
// só se ainda estava vazio) ANTES do envio. Se o envio falhar, a reserva é
// desfeita e lembrete_tentativas sobe.
//
// Espera entre tentativas: a próxima só sai depois de tentativas × 5 min desde
// a última falha (atualizado_em). Com o lembrar_em no minuto 0, as 5
// tentativas saem por volta dos minutos 0, 5, 15, 30 e 50. Na 5ª falha o
// título ganha "⚠ Lembrete não saiu · " (aparece na tela e no resumo das
// 7:30) e a tarefa continua a_fazer. O cron (sql-criar-lembretes-dono.sql)
// usa a mesma espera no EXISTS.
//
// Se a função cair entre a reserva e o envio, o lembrete fica como enviado
// sem ter saído. É o preço de nunca duplicar.
//
// Quem pode chamar: o cron (x-cron-secret) ou um admin logado.
// Publicar com --no-verify-jwt.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const CRON_SECRET = Deno.env.get('CRON_SECRET') || ''

const MAX_POR_RODADA = 10
const MAX_TENTATIVAS = 5
const ESPERA_POR_TENTATIVA_MIN = 5
const PREFIXO_DESISTIU = '⚠ Lembrete não saiu · '

/** Já pode tentar de novo? 0 tentativas: na hora; n: n × 5 min depois da última falha. */
export function podeTentar(tentativas: number, ultimaFalha: string | null, agora = new Date()): boolean {
  if (tentativas <= 0) return true
  if (!ultimaFalha) return true
  return agora.getTime() - new Date(ultimaFalha).getTime() >= tentativas * ESPERA_POR_TENTATIVA_MIN * 60 * 1000
}

/** A Evolution entrega e SÓ DEPOIS grava no banco dela. Pool do Prisma
 *  esgotado = 500 com a mensagem já entregue; reenviar duplicaria.
 *  Mesma regra do lembrete-aula-1h. */
export function entregueApesarDoErro(status: number, corpo: string): boolean {
  return status === 500 && /connection pool|PrismaClient|pris\.ly/i.test(corpo)
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
}
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// Mesma regra do _shared/cron-auth.ts, copiada para a função ser um arquivo só
// (igual à tarefas-lembrete).
function igualSemVazarTempo(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  if (ea.length !== eb.length) return false
  let dif = 0
  for (let i = 0; i < ea.length; i++) dif |= ea[i] ^ eb[i]
  return dif === 0
}
function ehCron(req: Request): boolean {
  if (CRON_SECRET.length < 32) return false
  const recebido = req.headers.get('x-cron-secret') || ''
  return recebido.length > 0 && igualSemVazarTempo(recebido, CRON_SECRET)
}
async function ehAdmin(req: Request, sb: ReturnType<typeof createClient>): Promise<boolean> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token || token.split('.').length !== 3) return false
  const { data } = await sb.auth.getUser(token)
  const uid = data?.user?.id
  if (!uid) return false
  const { data: perfil } = await sb.from('usuarios').select('role').eq('id', uid).maybeSingle()
  return perfil?.role === 'admin'
}

interface Lembrete {
  id: string
  titulo: string
  descricao: string | null
  lembrar_em: string
  lembrete_tentativas: number
  atualizado_em: string | null
}

const horaBrasilia = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

export function montarTexto(l: Pick<Lembrete, 'titulo' | 'descricao' | 'lembrar_em'>, agora = new Date()): string {
  const titulo = l.titulo.replace(/^Lembrete\s*·\s*/i, '').trim()
  const linhas = ['⏰ *Lembrete*', '', titulo]
  const descricao = (l.descricao || '').trim()
  if (descricao) linhas.push('', descricao)
  // Saiu com mais de 4 min de atraso (2ª tentativa em diante, master fora do
  // ar): avisa a hora marcada
  if (agora.getTime() - new Date(l.lembrar_em).getTime() > 4 * 60 * 1000) {
    linhas.push('', `_Era para as ${horaBrasilia(l.lembrar_em)}._`)
  }
  return linhas.join('\n')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  if (!ehCron(req) && !(await ehAdmin(req, sb))) return json({ error: 'Unauthorized — admin ou cron' }, 401)

  const agora = new Date()
  const { data: vencidos, error } = await sb
    .from('planejamento_tarefas')
    .select('id, titulo, descricao, lembrar_em, lembrete_tentativas, atualizado_em')
    .lte('lembrar_em', agora.toISOString())
    .is('lembrete_enviado_em', null)
    .lt('lembrete_tentativas', MAX_TENTATIVAS)
    .neq('status', 'feito')
    .order('lembrar_em')
    .limit(50)
  if (error) return json({ enviados: 0, motivo: 'erro ao ler os lembretes' }, 500)
  // A espera entre tentativas não cabe no filtro da API: aplica aqui
  const pendentes = ((vencidos || []) as Lembrete[])
    .filter(l => podeTentar(l.lembrete_tentativas, l.atualizado_em, agora))
    .slice(0, MAX_POR_RODADA)
  if (!pendentes.length) return json({ enviados: 0, motivo: 'nada vencido' })

  // Só o status HTTP e um código curto no log: o corpo da Evolution pode
  // repetir o número do dono.
  const falhar = async (l: Lembrete, codigo: string) => {
    const tentativas = l.lembrete_tentativas + 1
    console.error('[lembretes-dono]', l.id, codigo, `tentativa ${tentativas}/${MAX_TENTATIVAS}`)
    const mudanca: Record<string, unknown> = {
      lembrete_enviado_em: null,
      lembrete_tentativas: tentativas,
      atualizado_em: new Date().toISOString(),
    }
    // Desistiu: deixa à vista na tela e no resumo das 7:30 (status segue a_fazer)
    if (tentativas >= MAX_TENTATIVAS && !l.titulo.startsWith(PREFIXO_DESISTIU)) {
      mudanca.titulo = PREFIXO_DESISTIU + l.titulo
    }
    await sb.from('planejamento_tarefas').update(mudanca).eq('id', l.id)
  }

  const { data: cfgLinhas } = await sb.from('planejamento_config').select('chave, valor').eq('chave', 'lembrete_whatsapp')
  const destino = (cfgLinhas?.[0]?.valor || '').replace(/\D/g, '')

  const { data: evo } = await sb.from('config').select('chave, valor')
    .in('chave', ['evolution_api_key', 'evolution_api_url', 'evolution_master_instance'])
  const m: Record<string, string> = {}
  evo?.forEach((c: { chave: string; valor: string }) => { m[c.chave] = c.valor })
  const apiUrl = m.evolution_api_url || 'https://service-evolution-api.tnvro1.easypanel.host'
  const master = m.evolution_master_instance || 'mensalli_master'

  let enviados = 0
  let falhas = 0
  for (const l of pendentes) {
    // Reserva: só segue se ninguém pegou esta linha antes
    const { data: reservado } = await sb.from('planejamento_tarefas')
      .update({ lembrete_enviado_em: new Date().toISOString() })
      .eq('id', l.id).is('lembrete_enviado_em', null)
      .select('id')
    if (!reservado?.length) continue

    if (!destino) { await falhar(l, 'sem_numero'); falhas++; continue }
    if (!m.evolution_api_key) { await falhar(l, 'sem_evolution'); falhas++; continue }

    const numero = destino.startsWith('55') ? destino : `55${destino}`
    try {
      const resp = await fetch(`${apiUrl}/message/sendText/${master}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: m.evolution_api_key },
        body: JSON.stringify({ number: numero, text: montarTexto(l, new Date()) }),
      })
      if (!resp.ok) {
        const corpo = await resp.text().catch(() => '')
        if (entregueApesarDoErro(resp.status, corpo)) {
          console.warn('[lembretes-dono]', l.id, 'http 500 evolution_db_pool: tratado como enviado')
        } else {
          await falhar(l, `http_${resp.status}`)
          falhas++
          continue
        }
      }
    } catch {
      await falhar(l, 'rede')
      falhas++
      continue
    }

    const fim = new Date().toISOString()
    await sb.from('planejamento_tarefas')
      .update({ status: 'feito', concluido_em: fim, atualizado_em: fim })
      .eq('id', l.id)
    enviados++
  }

  return json({ enviados, falhas })
})
