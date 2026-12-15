// Edge Function: lembrete de aula 1 hora antes
//
// Bloco B da saída do n8n (docs/plano-disparos-sem-n8n.md). Substitui o
// workflow "Lembrete de Aulas (1h antes)" (n8n-workflows/agente-lembrete-aulas.json),
// que lia vw_aulas_lembrete_1hora a cada 15 min.
//
// Por que NÃO vai pela fila (mensagens_fila), como o aniversário:
//   - a fila só anda das 8:30 às 18:00, e ~60% destes lembretes são de aula
//     das 5h às 8h e das 18h às 22h;
//   - a fila manda 1 mensagem por conta a cada 4–6 min. Turma de 19h com 10
//     alunos levaria ~50 min — o último receberia "começa em 1 hora" com a
//     aula começando. Lembrete de 1h tem hora marcada; cobrança não.
// Mesmo molde do lembrete-aula-24h: pg_cron + esta função, carimbo na tabela
// de origem.
//
// Chamada:
//   - pg_cron a cada 5 min, sem body (cron lembrete-aula-1h)
//   - { dryRun: true } (admin) -> não envia e não carimba; devolve o texto
//
// Janela: aula entre 53 e 65 min à frente (vw_aulas_lembrete_1h), 12 min de
// largura. Com a cron a cada 5 min, cada aula passa por 2 ou 3 rodadas (3 para
// aula em horário redondo, de 5 em 5 min: a das 19:00 entra às 17:55, 18:00 e
// 18:05). Falha transitória (WhatsApp caído, Evolution 500) fica SEM carimbo e
// tenta de novo na seguinte; o carimbo é lido nos três ramos da view, então
// envio OK nunca se repete na rodada seguinte.
// Falha definitiva ou envio OK carimbam `lembrete_enviado_em` — a mesma coluna
// que o n8n carimbava, então os dois nunca mandam o mesmo lembrete duas vezes
// (só numa corrida no mesmo segundo, durante a virada).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cronOuAdmin, adminLogado, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'
import { montarMensagem, normalizarTelefone, type Linha } from './render.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}

const TIPO = 'class_reminder'          // mesmo tipo que o n8n gravava
const MAX_POR_RODADA = 150
// O runtime derruba a função por volta de 2 min. Quem não coube fica sem
// carimbo e sai na rodada seguinte (5 min depois, ainda dentro da janela).
const ORCAMENTO_MS = 90_000
const PAUSA_MS = 800
const TIMEOUT_ENVIO_MS = 20_000

interface Veredito {
  ok: boolean
  transitoria: boolean
  erroCodigo: string | null
}

/** Mesma classificação do lembrete-aula-24h e do mensagens-worker. Os códigos
 *  NÃO são livres: `classificar_falha` (trigger de logs_mensagens) lê
 *  `erro_codigo` de uma lista fechada para decidir `falha_classe`. */
function classificar(status: number, corpo: unknown, textoCru: string): Veredito {
  const s = `${textoCru} ${JSON.stringify(corpo ?? {})}`

  if (status >= 200 && status < 300) return { ok: true, transitoria: false, erroCodigo: null }

  // A Evolution entrega e SÓ DEPOIS grava no banco dela. Pool do Prisma
  // esgotado = 500 com a mensagem já entregue; reenviar duplicaria.
  if (status === 500 && /connection pool|PrismaClient|pris\.ly/i.test(s)) {
    return { ok: true, transitoria: false, erroCodigo: 'evolution_db_pool' }
  }

  if (status === 0) return { ok: false, transitoria: true, erroCodigo: 'exception' }
  if (/Connection Closed/i.test(s)) return { ok: false, transitoria: true, erroCodigo: 'connection_closed' }
  // Número que o WhatsApp diz não existir: definitiva (carimba), igual ao
  // classificar_falha do banco, que trata 'numero_inexistente' como permanente.
  if (/exists["\\\s:]*false/i.test(s)) return { ok: false, transitoria: false, erroCodigo: 'numero_inexistente' }
  if (status >= 500 || status === 429) return { ok: false, transitoria: true, erroCodigo: 'instance_500' }

  return { ok: false, transitoria: false, erroCodigo: 'bad_request' }
}

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  // Cron (x-cron-secret) ou admin logado. Publicar com --no-verify-jwt.
  if (!(await cronOuAdmin(req))) {
    return json({ error: 'Unauthorized — admin ou cron' }, 401)
  }

  // dryRun só para admin: o segredo do cron roda a rodada normal.
  let dryRun = false
  try {
    const body = await req.json()
    dryRun = body?.dryRun === true && !!(await adminLogado(req))
  } catch {
    // sem body — chamada do cron
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const { data: linhas, error: erroView } = await supabase
      .from('vw_aulas_lembrete_1h')
      .select('*')
      .order('horario', { ascending: true })
      .limit(MAX_POR_RODADA)

    if (erroView) throw erroView
    if (!linhas || linhas.length === 0) {
      return json({ enviados: 0, pulados: 0, falhas: 0, motivo: 'nada na janela', dryRun })
    }

    const { data: configs } = await supabase
      .from('config')
      .select('chave, valor')
      .in('chave', ['evolution_api_key', 'evolution_api_url'])

    const configMap: Record<string, string> = {}
    configs?.forEach((c: { chave: string; valor: string }) => { configMap[c.chave] = c.valor })
    const apiUrl = configMap.evolution_api_url
    const apiKey = configMap.evolution_api_key
    if (!apiKey || !apiUrl) return json({ erro: 'Evolution não configurada (config)' }, 500)

    // Modelo por conta: customizado > padrão > FALLBACK (render.ts)
    const templateCache = new Map<string, string | null>()
    async function templateDaConta(userId: string): Promise<string | null> {
      if (templateCache.has(userId)) return templateCache.get(userId)!
      const { data } = await supabase
        .from('templates')
        .select('mensagem, is_padrao')
        .eq('user_id', userId)
        .eq('tipo', TIPO)
        .eq('ativo', true)
      const customizado = data?.find((t: { is_padrao: boolean | null }) => t.is_padrao !== true)
      const padrao = data?.find((t: { is_padrao: boolean | null }) => t.is_padrao === true)
      const escolhido = customizado?.mensagem || padrao?.mensagem || null
      templateCache.set(userId, escolhido)
      return escolhido
    }

    async function carimbar(l: Linha) {
      const agora = new Date().toISOString()
      const { error } = await supabase
        .from(l.origem)
        .update({ lembrete_enviado_em: agora, updated_at: agora })
        .eq('id', l.registro_id)
      if (error) console.error('❌ carimbo não gravado:', l.origem, l.registro_id, error.message)
    }

    let enviados = 0, pulados = 0, falhas = 0, semTempo = 0
    const previa: unknown[] = []
    const problemas: unknown[] = []
    const inicio = Date.now()

    for (const l of linhas as Linha[]) {
      if (Date.now() - inicio > ORCAMENTO_MS) { semTempo++; continue }

      // WhatsApp caído: sem carimbo, tenta na próxima rodada (por isso
      // `conectado` é coluna e não filtro da view).
      if (l.conectado !== true || !l.evolution_instance_name) { pulados++; continue }

      const numero = normalizarTelefone(l.telefone)
      const mensagem = montarMensagem(await templateDaConta(l.user_id), l)

      if (dryRun) {
        previa.push({ origem: l.origem, registro_id: l.registro_id, conta: l.nome_empresa, horario: l.horario, numero, mensagem })
        continue
      }

      let status = 0
      let corpo: unknown = null
      let textoCru = ''

      if (numero.length < 12) {
        // Telefone inválido: o n8n tentava e a Evolution recusava. Aqui não
        // gasta chamada; registra a falha e carimba (não vai melhorar na janela).
        // Código 'numero_inexistente': classificar_falha o trata como
        // PERMANENTE. 'bad_request' viraria 'transitoria' e a Central
        // ofereceria reenvio para um número que nunca vai funcionar.
        textoCru = 'telefone inválido no cadastro'
      } else {
        try {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), TIMEOUT_ENVIO_MS)
          const resp = await fetch(`${apiUrl}/message/sendText/${l.evolution_instance_name}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: apiKey },
            body: JSON.stringify({ number: numero, text: mensagem }),
            signal: ctrl.signal,
          })
          status = resp.status
          textoCru = await resp.text()
          clearTimeout(timer)
          try { corpo = JSON.parse(textoCru) } catch { corpo = null }
        } catch (err) {
          status = 0
          textoCru = String(err)
        }
      }

      const veredito: Veredito = numero.length < 12
        ? { ok: false, transitoria: false, erroCodigo: 'numero_inexistente' }
        : classificar(status, corpo, textoCru)
      const vaiTentarDeNovo = !veredito.ok && veredito.transitoria

      // Log primeiro: a Central de Mensagens lê daqui.
      await supabase.from('logs_mensagens').insert({
        user_id: l.user_id,
        devedor_id: l.devedor_id,
        tipo: TIPO,
        telefone: numero || l.telefone,
        mensagem,
        status: veredito.ok ? 'enviado' : 'falha',
        erro: veredito.ok ? null : textoCru.slice(0, 300),
        erro_codigo: veredito.erroCodigo,
        http_status: status || null,
        response_api: corpo,
        enviado_em: new Date().toISOString(),
      })

      if (!vaiTentarDeNovo) await carimbar(l)

      if (veredito.ok) {
        enviados++
        // Uso do plano: 1 por lembrete entregue, como o n8n fazia. RPC atômica.
        const { error: erroUso } = await supabase.rpc('incrementar_uso', { p_user_id: l.user_id })
        if (erroUso) console.error('❌ incrementar_uso falhou:', l.user_id, erroUso.message)
      } else {
        falhas++
        problemas.push({ origem: l.origem, registro_id: l.registro_id, status, retentar: vaiTentarDeNovo, codigo: veredito.erroCodigo })
      }

      await new Promise(r => setTimeout(r, PAUSA_MS))
    }

    const resumo = {
      candidatos: linhas.length, enviados, pulados, falhas, semTempo, dryRun,
      segundos: Math.round((Date.now() - inicio) / 1000),
    }
    console.log('✅ lembrete-aula-1h:', JSON.stringify(resumo))
    return json({ ...resumo, ...(dryRun ? { previa } : {}), problemas: problemas.slice(0, 10) })
  } catch (err) {
    console.error('❌ erro lembrete-aula-1h:', err instanceof Error ? err.message : String(err))
    return json({ erro: String(err) }, 500)
  }
})
