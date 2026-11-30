// Edge Function: lembrete das tarefas do Planejamento (/admin/planejamento?aba=tarefas)
// ---------------------------------------------------------------------------
// Todo dia às 7:30 (Brasília) o pg_cron chama esta função. Ela lê
// planejamento_tarefas e manda UMA mensagem pelo WhatsApp master para o número
// do dono (planejamento_config.lembrete_whatsapp) com o que está atrasado, o
// que vence hoje, amanhã e daqui a 3 dias. Sem nada nesses grupos, não manda.
//
// Body:
//   {}                 -> envio do dia (no máximo um por dia)
//   { "teste": true }  -> manda agora, mesmo que já tenha mandado hoje ou que
//                         não haja tarefa (botão "Enviar teste" do painel)
//
// Quem pode chamar: o cron (x-cron-secret) ou um admin logado.
// Publicar com --no-verify-jwt.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const CRON_SECRET = Deno.env.get('CRON_SECRET') || ''

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
}
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// Mesma regra do _shared/cron-auth.ts, copiada para a função ser um arquivo só.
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

// Data de hoje em Brasília, como 'AAAA-MM-DD'.
function hojeBrasilia(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
}
function somarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

interface Tarefa { titulo: string; prazo: string; status: string }

// A mensagem é só um empurrão para abrir a aba: conta o que há, sem listar
// títulos nem detalhes (os detalhes ficam na tarefa). As tarefas de conteúdo
// criadas pelo Claude começam com "Conteúdo · Gravar…", "Conteúdo · Stories…"
// ou "Conteúdo · Gerar no Flow…"; o resto conta como tarefa comum.
type Tipo = 'gravar' | 'flow' | 'outra'
function tipoDa(t: Tarefa): Tipo {
  if (/^Conteúdo · (Gravar|Stories)/i.test(t.titulo)) return 'gravar'
  if (/^Conteúdo · Gerar no Flow/i.test(t.titulo)) return 'flow'
  return 'outra'
}
const qtd = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

function montarTexto(tarefas: Tarefa[], hoje: string): string | null {
  const atrasadas = tarefas.filter(t => t.prazo < hoje).length
  const deHoje = tarefas.filter(t => t.prazo === hoje)
  const proximas = tarefas.filter(t => t.prazo > hoje).length
  if (atrasadas + deHoje.length + proximas === 0) return null

  const conta = (tipo: Tipo) => deHoje.filter(t => tipoDa(t) === tipo).length
  const l: string[] = ['*Bom dia! Suas tarefas de hoje* ☀️', '']
  if (deHoje.length === 0) l.push('Hoje não tem nada com prazo.')
  if (conta('gravar')) l.push(`🎥 ${qtd(conta('gravar'), 'conteúdo para gravar', 'conteúdos para gravar')}`)
  if (conta('flow')) l.push(`🎨 ${qtd(conta('flow'), 'conteúdo para gerar no Flow', 'conteúdos para gerar no Flow')}`)
  if (conta('outra')) l.push(`📌 ${qtd(conta('outra'), 'tarefa', 'tarefas')}`)
  if (atrasadas) l.push(`⚠️ ${qtd(atrasadas, 'atrasada', 'atrasadas')}`)
  if (proximas) l.push(`🗓️ ${proximas} nos próximos 3 dias`)
  l.push('', 'Os detalhes estão em Planejamento › Tarefas.')
  return l.join('\n')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  if (!ehCron(req) && !(await ehAdmin(req, sb))) return json({ error: 'Unauthorized — admin ou cron' }, 401)

  const body = await req.json().catch(() => ({}))
  const teste = body?.teste === true
  const hoje = hojeBrasilia()

  const { data: cfgLinhas } = await sb.from('planejamento_config').select('chave, valor')
  const cfg: Record<string, string> = {}
  cfgLinhas?.forEach((c: { chave: string; valor: string }) => { cfg[c.chave] = c.valor })

  const destino = (cfg.lembrete_whatsapp || '').replace(/\D/g, '')
  if (!destino) return json({ enviado: false, motivo: 'Número do lembrete não cadastrado' })
  if (!teste && cfg.lembrete_ativo === 'false') return json({ enviado: false, motivo: 'Lembrete desligado' })
  if (!teste && cfg.lembrete_ultimo_envio === hoje) return json({ enviado: false, motivo: 'Já enviado hoje' })

  const { data: tarefas, error } = await sb
    .from('planejamento_tarefas').select('titulo, prazo, status')
    .neq('status', 'feito').not('prazo', 'is', null).lte('prazo', somarDias(hoje, 3))
    .order('prazo')
  if (error) return json({ enviado: false, motivo: error.message }, 500)

  let texto = montarTexto((tarefas || []) as Tarefa[], hoje)
  if (!texto && !teste) return json({ enviado: false, motivo: 'Nada para avisar hoje' })
  if (!texto) texto = '*Suas tarefas — Mensalli*\n\nTeste do lembrete: está funcionando. Hoje não há tarefa atrasada nem com prazo nos próximos 3 dias.'

  const { data: evo } = await sb.from('config').select('chave, valor')
    .in('chave', ['evolution_api_key', 'evolution_api_url', 'evolution_master_instance'])
  const m: Record<string, string> = {}
  evo?.forEach((c: { chave: string; valor: string }) => { m[c.chave] = c.valor })
  const apiUrl = m.evolution_api_url || 'https://service-evolution-api.tnvro1.easypanel.host'
  const master = m.evolution_master_instance || 'mensalli_master'
  if (!m.evolution_api_key) return json({ enviado: false, motivo: 'Evolution não configurada' }, 500)

  const numero = destino.startsWith('55') ? destino : `55${destino}`
  const resp = await fetch(`${apiUrl}/message/sendText/${master}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: m.evolution_api_key },
    body: JSON.stringify({ number: numero, text: texto }),
  })
  if (!resp.ok) {
    const corpo = await resp.text().catch(() => '')
    console.error('[tarefas-lembrete] sendText', resp.status, corpo.slice(0, 300))
    return json({ enviado: false, motivo: `WhatsApp master respondeu ${resp.status}` })
  }
  if (!teste) {
    await sb.from('planejamento_config').upsert({ chave: 'lembrete_ultimo_envio', valor: hoje, atualizado_em: new Date().toISOString() })
  }
  return json({ enviado: true, tarefas: tarefas?.length || 0 })
})
