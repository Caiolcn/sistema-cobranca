// Edge Function: avisos automaticos do periodo de teste (Mensalli -> conta em trial)
// ---------------------------------------------------------------------------
// Dois marcos, pela instancia MASTER, assinados pelo Caio:
//
//  1. ATIVACAO 24h -- DESLIGADA POR PADRAO desde 03/10/2026. Esse toque agora e
//     manual: coluna "Sem conectar" do CRM (/admin > Leads > Funil), onde o gestor
//     manda um audio explicando. Para religar o automatico:
//     update config set valor = 'true' where chave = 'trial_ativacao_24h_ativo';
//     24h depois do cadastro, SO pra quem ainda nao conectou o
//     WhatsApp. Base (75 dias ate 01/10/2026): quem conecta vira pagante em ~50%,
//     quem nao conecta em ~7%; e 9 de 14 conexoes aconteceram nas primeiras 24h.
//     Quem passou de 24h sem conectar quase nunca conecta sozinho.
//       trial_24h_sem_alunos / trial_24h_com_alunos
//
//  2. FIM DO TESTE -- quando faltam <= 30h pro trial_fim (trial e de 3 dias).
//       trial_d1_sem_whatsapp / trial_d1_sem_alunos / trial_d1_ativo
//
//  3. BOAS-VINDAS 24h SEM RESPOSTA (02/11/2026, sql-boas-vindas-quero.sql) --
//     conta do fluxo "responde QUERO" que ficou calada 24h a 48h depois da
//     mensagem do cadastro. UMA mensagem, conforme o estado:
//       bv24_sem_nada / bv24_conectado_sem_alunos / bv24_alunos_sem_conexao
//     (conectou E tem alunos -> nao manda nada). Liga/desliga em
//     config.boas_vindas_followup_ativo. Carimba retencao_d_enviado_em (a mesma
//     flag do toque manual "Sem conectar" do CRM), entao manual e automatico
//     nao se repetem.
//
//  4. PAROU NA CONEXAO (onboarding novo, sql-onboarding-jogo-02-checklist.sql) --
//     recebeu a cobranca de teste pela master (evento teste_enviado) ha 3h ou
//     mais e o WhatsApp nao esta conectado. UMA vez por conta (evento
//     msg_sem_conexao, unico por conta, reservado antes do envio), so 8h-20h,
//     nunca com o teste vencido. Vale tambem pra quem nunca respondeu ao
//     master (fica fora da regra dos 2: e o passo que mais perde conta).
//       trial_parou_conexao
//     Rodada extra as 8h05 com { so: 'parou_conexao' } (so este marco), pra
//     quem passou das 3h depois das 20h.
//
// CONTA DO ONBOARDING NOVO (criada a partir de onboarding_lancamento()): so
// recebe o marco 4 e o marco 2 (fim do teste), respondendo ou nao ao master.
// Marco 1 e 3 sao do fluxo antigo (o 3 depende do QUERO, que acabou).
//
// REGRA DOS 2: quem nunca respondeu ao master (usuarios.boas_vindas_respondeu_em
// NULL) recebe no maximo 2 automaticas: a do cadastro e a do marco 3. Por isso
// os marcos 1 e 2 so saem pra quem ja respondeu.
//
// Textos em templates_admin (editaveis no /admin > Retencao > Editar mensagens).
// Template ausente = nao envia (melhor nada do que mensagem vazia).
//
// Dedup: carimba usuarios.retencao_d_enviado_em (marco 1) e
// retencao_a_enviado_em (marco 2) -- as MESMAS flags do painel manual de
// retencao, entao quem recebeu o automatico some de la e nao leva repetido.
// Log em retencao_saas_envios com canal 'trial_auto'.
//
// Chamada:
//  - pg_cron de hora em hora, 9h-20h BRT, sem body -> respeita config.trial_avisos_ativo
//  - admin/service_role com { dryRun:true } -> devolve quem receberia e o texto, nao envia
//  - admin/service_role com { force:true }  -> envia mesmo com a flag desligada

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cronOuAdmin, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'
import { telefoneTemOutraConta } from '../_shared/telefone-outra-conta.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Fallback de config.evolution_master_instance -- ver incidente da master renomeada.
const INSTANCIA_MASTER_FALLBACK = 'mensalli_master'

// Marco 1 so vale pra conta com 24h a 72h de vida. Fora disso a mensagem
// "criou sua conta ontem" fica mentirosa.
const ATIVACAO_MIN_H = 24
const ATIVACAO_MAX_H = 72
// Marco 2 abre quando faltam 30h pro fim (cobre o trial_fim de madrugada,
// ja que o cron so roda em horario comercial) e fecha 2h antes.
const FIM_JANELA_MAX_H = 30
const FIM_JANELA_MIN_H = 2
// Nao manda o aviso de fim colado no de ativacao.
const ESPACO_ENTRE_MARCOS_H = 6
// Marco 3 -- horas desde o "responde QUERO" sem resposta. Depois de 48h a
// mensagem perde o sentido; o cron so roda 9h-20h, entao 24h de janela cobre
// quem se cadastrou de madrugada.
const BV24_MIN_H = 24
const BV24_MAX_H = 48
// Marco 4 -- horas depois do teste pela master, e janela de horario (Brasilia).
const PAROU_CONEXAO_MIN_H = 3
const PAROU_CONEXAO_HORA_INI = 8
const PAROU_CONEXAO_HORA_FIM = 20
// Falhou isso tudo nas ultimas 24h? Para de tentar essa conta (numero invalido etc.).
const MAX_FALHAS_24H = 3

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const HORA = 3600000

// "amanha" / "hoje as 22h", no fuso de Brasilia. O cron so roda em horario
// comercial, entao um trial_fim de madrugada pode cair no "amanha" ou no "hoje".
function quandoTermina(trialFim: Date): string {
  const brt = (d: Date) => new Date(d.getTime() - 3 * HORA)
  const fim = brt(trialFim)
  const hoje = brt(new Date())
  const mesmoDia = fim.toISOString().slice(0, 10) === hoje.toISOString().slice(0, 10)
  return mesmoDia ? `hoje às ${fim.getUTCHours()}h` : 'amanhã'
}

function interpolar(template: string, vars: Record<string, string>): string {
  let out = template
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{{${k}}}`, v)
  return out
}

// ---------------------------------------------------------------------------
// Numero -- mesmo porte do signup-boas-vindas: conta BR antiga pode existir no
// WhatsApp sem o nono digito.
// ---------------------------------------------------------------------------
function variantes(telefone: string): string[] {
  let n = (telefone || '').replace(/\D/g, '')
  if (!n) return []
  // 10/11 dígitos = DDD + número sem DDI. Não dá pra decidir só por startsWith('55'):
  // o DDD 55 (RS) também começa com 55 e o DDI nunca entrava.
  if (n.length === 10 || n.length === 11 || !n.startsWith('55')) n = '55' + n

  const lista = [n]
  if (n.length >= 12) {
    const ddd = n.substring(2, 4)
    const resto = n.substring(4)
    if (resto.length === 9 && resto.startsWith('9')) lista.push('55' + ddd + resto.substring(1))
    else if (resto.length === 8) lista.push('55' + ddd + '9' + resto)
  }
  return lista
}

async function resolverJid(apiUrl: string, apiKey: string, instancia: string, telefone: string) {
  const lista = variantes(telefone)
  if (lista.length === 0) return null
  if (lista.length === 1) return lista[0] + '@s.whatsapp.net'

  try {
    const r = await fetch(`${apiUrl}/chat/whatsappNumbers/${instancia}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({ numbers: lista.map((n) => n + '@s.whatsapp.net') }),
      signal: AbortSignal.timeout(10000),
    })
    if (r.ok) {
      const dados = await r.json()
      const achados = Array.isArray(dados) ? dados : (dados?.response || [])
      const valido = achados.find((x: Record<string, unknown>) => x?.exists === true)
      if (valido) {
        const jid = String(valido.jid || valido.number)
        return jid.includes('@') ? jid : jid + '@s.whatsapp.net'
      }
    }
  } catch (_e) {
    // Verificacao e melhoria, nao pre-requisito: cai no numero original.
  }
  return lista[0] + '@s.whatsapp.net'
}

async function enviar(apiUrl: string, apiKey: string, instancia: string, jid: string, texto: string) {
  try {
    const r = await fetch(`${apiUrl}/message/sendText/${instancia}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: apiKey },
      body: JSON.stringify({ number: jid, text: texto }),
      signal: AbortSignal.timeout(30000),
    })
    const bruto = await r.text()
    if (!r.ok) return { ok: false, erro: bruto.slice(0, 300), http: r.status }
    return { ok: true, http: r.status }
  } catch (e) {
    return { ok: false, erro: e instanceof Error ? e.message : String(e), http: 0 }
  }
}

interface Conta {
  id: string
  nome_completo: string | null
  telefone: string | null
  created_at: string
  trial_fim: string | null
  role: string | null
  plano_pago: boolean | null
  virou_pagante_em: string | null
  retencao_a_enviado_em: string | null
  retencao_d_enviado_em: string | null
  boas_vindas_aguarda_quero_desde: string | null
  boas_vindas_respondeu_em: string | null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // ---- Auth: cron (x-cron-secret) ou admin logado. Ver _shared/cron-auth.ts.
  // Publicar com --no-verify-jwt.
  if (!(await cronOuAdmin(req))) return json({ error: 'Unauthorized — admin ou cron' }, 401)

  let body: { dryRun?: boolean; force?: boolean; so?: string } = {}
  try { body = await req.json() } catch { /* cron manda {} */ }
  const dryRun = body.dryRun === true
  const force = body.force === true
  // Rodada das 8h05: so o marco 4
  const soParouConexao = body.so === 'parou_conexao'

  // ---- Config: flag on/off + Evolution ----
  const { data: cfgRows } = await supabase
    .from('config').select('chave, valor')
    .in('chave', ['trial_avisos_ativo', 'trial_ativacao_24h_ativo', 'boas_vindas_followup_ativo', 'evolution_api_url', 'evolution_api_key', 'evolution_master_instance'])
  const cfg: Record<string, string> = {}
  for (const r of cfgRows || []) cfg[r.chave] = r.valor

  if (!dryRun && !force && cfg.trial_avisos_ativo !== 'true') {
    return json({ skipped: 'automacao_desligada', sent: 0 })
  }

  const apiUrl = (cfg.evolution_api_url || '').replace(/\/+$/, '')
  const apiKey = cfg.evolution_api_key
  const instancia = cfg.evolution_master_instance || INSTANCIA_MASTER_FALLBACK
  // O aviso das 24h (marco 1) e manual no CRM; so sai daqui com a chave propria ligada.
  const ativacao24hLigada = cfg.trial_ativacao_24h_ativo === 'true'
  const bv24Ligado = cfg.boas_vindas_followup_ativo === 'true'
  if (!dryRun && (!apiUrl || !apiKey)) return json({ error: 'Evolution nao configurada' }, 500)

  // ---- Candidatas: contas em trial, nunca pagaram, com telefone ----
  const agora = Date.now()
  const { data: contasRaw, error: errContas } = await supabase
    .from('usuarios')
    .select('id, nome_completo, telefone, created_at, trial_fim, role, plano_pago, virou_pagante_em, retencao_a_enviado_em, retencao_d_enviado_em, boas_vindas_aguarda_quero_desde, boas_vindas_respondeu_em')
    .gte('created_at', new Date(agora - 10 * 24 * HORA).toISOString())
    .not('telefone', 'is', null)
  if (errContas) return json({ error: errContas.message }, 500)

  const contas = ((contasRaw || []) as Conta[]).filter((c) =>
    c.telefone && c.telefone.replace(/\D/g, '').length >= 10 &&
    c.role !== 'admin' && !c.plano_pago && !c.virou_pagante_em
  )
  if (contas.length === 0) return json({ dryRun, total: 0, sent: 0 })

  const ids = contas.map((c) => c.id)

  // Data da virada do onboarding novo. Sem ela (erro), ninguem conta como
  // conta nova e tudo segue como antes.
  const { data: lancamentoRaw, error: errLanc } = await supabase.rpc('onboarding_lancamento')
  if (errLanc) console.error('[trial-avisos] onboarding_lancamento', errLanc.code || errLanc.message)
  const lancamentoMs = !errLanc && lancamentoRaw ? new Date(lancamentoRaw as string).getTime() : Infinity

  // ---- Sinais: WhatsApp (agora OU ja conectou alguma vez) e alunos ----
  const [{ data: zap }, { data: falhasRows }, { data: tmpls }, { data: eventos, error: errEventos }] = await Promise.all([
    supabase.from('mensallizap').select('user_id, conectado').in('user_id', ids),
    supabase.from('retencao_saas_envios').select('usuario_id')
      .in('usuario_id', ids).eq('canal', 'trial_auto').eq('status', 'falha')
      .gte('created_at', new Date(agora - 24 * HORA).toISOString()),
    supabase.from('templates_admin').select('tipo, mensagem').or('tipo.like.trial_%,tipo.like.bv24_%'),
    supabase.from('onboarding_eventos').select('user_id, tipo, criado_em')
      .in('user_id', ids).in('tipo', ['teste_enviado', 'msg_sem_conexao']),
  ])

  // Marco 4: quando saiu o teste pela master e quem ja recebeu a mensagem.
  // Sem os eventos o marco 4 nao roda (melhor nada do que mandar repetido).
  if (errEventos) console.error('[trial-avisos] onboarding_eventos', errEventos.code || errEventos.message)
  const testeEnviadoEm: Record<string, number> = {}
  const jaAvisadoConexao = new Set<string>()
  const avisoConexaoEm: Record<string, number> = {}
  for (const e of eventos || []) {
    if (e.tipo === 'teste_enviado') testeEnviadoEm[e.user_id] = new Date(e.criado_em).getTime()
    if (e.tipo === 'msg_sem_conexao') {
      jaAvisadoConexao.add(e.user_id)
      avisoConexaoEm[e.user_id] = new Date(e.criado_em).getTime()
    }
  }
  const horaBRT = new Date(agora - 3 * HORA).getUTCHours()
  const naHoraParouConexao = !errEventos && horaBRT >= PAROU_CONEXAO_HORA_INI && horaBRT < PAROU_CONEXAO_HORA_FIM

  const conectou = new Set<string>()
  for (const z of zap || []) if (z.conectado) conectou.add(z.user_id)
  // Conectado AGORA (o marco 4 nao sai pra quem conectou, nem que caia depois)
  const conectadoAgora = new Set(conectou)

  // Contagens por conta (head:true), nao .in() + contar linhas: logs_conexao tem
  // ~100k linhas e o PostgREST corta em 1000 -- quem conectou sairia como
  // "nao conectou" e levaria a mensagem errada. Sao poucas contas por rodada.
  const alunos: Record<string, number> = {}
  await Promise.all(contas.map(async (c) => {
    const [{ count: nCon }, { count: nAlunos }] = await Promise.all([
      conectou.has(c.id)
        ? Promise.resolve({ count: 1 })
        : supabase.from('logs_conexao').select('id', { count: 'exact', head: true })
            .eq('user_id', c.id).eq('status', 'conectado'),
      supabase.from('devedores').select('id', { count: 'exact', head: true })
        .eq('user_id', c.id).or('lixo.is.null,lixo.eq.false'),
    ])
    if ((nCon || 0) > 0) conectou.add(c.id)
    alunos[c.id] = nAlunos || 0
  }))

  const falhas: Record<string, number> = {}
  for (const f of falhasRows || []) falhas[f.usuario_id] = (falhas[f.usuario_id] || 0) + 1

  const templates: Record<string, string> = {}
  for (const t of tmpls || []) templates[t.tipo] = t.mensagem

  // ---- Decide o marco de cada conta (no maximo 1 por rodada) ----
  // trava: o marco 3 reserva a flag ANTES de enviar (ver envio), porque o
  // whatsapp-bot olha a mesma flag pra decidir se o QUERO ainda vale.
  // evento: dedup pelo evento unico msg_sem_conexao em vez de uma flag de usuarios
  type Alvo = { conta: Conta; tipo: string; flag: 'retencao_d_enviado_em' | 'retencao_a_enviado_em' | null; reservar?: boolean; evento?: boolean }
  const alvos: Alvo[] = []

  for (const c of contas) {
    if ((falhas[c.id] || 0) >= MAX_FALHAS_24H) continue

    const idadeH = (agora - new Date(c.created_at).getTime()) / HORA
    const fimEmH = c.trial_fim ? (new Date(c.trial_fim).getTime() - agora) / HORA : null
    const nAlunos = alunos[c.id] || 0
    const conectado = conectou.has(c.id)

    // Marco 4 -- parou na conexao. Antes da regra dos 2 de proposito.
    const testeEm = testeEnviadoEm[c.id]
    const trialAtivo = fimEmH !== null && fimEmH > 0
    if (testeEm && !jaAvisadoConexao.has(c.id) && !conectadoAgora.has(c.id) && trialAtivo &&
        naHoraParouConexao && agora - testeEm >= PAROU_CONEXAO_MIN_H * HORA) {
      alvos.push({ conta: c, tipo: 'trial_parou_conexao', flag: null, evento: true })
      continue
    }
    if (soParouConexao) continue

    const fluxoNovo = new Date(c.created_at).getTime() >= lancamentoMs

    // Regra dos 2: quem nunca respondeu ao master so pode receber o marco 3
    // (a 1a automatica foi a do cadastro). Vale tambem pras contas do fluxo
    // antigo, que ja receberam 2 no cadastro -- essas nao recebem mais nada.
    if (!c.boas_vindas_respondeu_em && !fluxoNovo) {
      const desdeQueroH = c.boas_vindas_aguarda_quero_desde
        ? (agora - new Date(c.boas_vindas_aguarda_quero_desde).getTime()) / HORA
        : null
      const naJanelaBv24 = desdeQueroH !== null && desdeQueroH >= BV24_MIN_H && desdeQueroH <= BV24_MAX_H
      if (bv24Ligado && naJanelaBv24 && !c.retencao_d_enviado_em) {
        const tipo = !conectado
          ? (nAlunos === 0 ? 'bv24_sem_nada' : 'bv24_alunos_sem_conexao')
          : (nAlunos === 0 ? 'bv24_conectado_sem_alunos' : null)
        // Conectou e ja tem alunos: esta andando sozinho, nao precisa do toque.
        // Telefone com outra conta (16/12/2026): a pessoa ja usa o Mensalli em
        // outra conta; o "faltam 2 passos" na conta que ficou vazia so confunde.
        if (tipo && await telefoneTemOutraConta(supabase, c.id, c.telefone)) {
          console.log('[trial-avisos] bv24 pulado, telefone com outra conta:', c.id)
          continue
        }
        if (tipo) alvos.push({ conta: c, tipo, flag: 'retencao_d_enviado_em', reservar: true })
      }
      continue
    }

    // Marco 2 -- fim do teste. Checado primeiro: se as duas janelas coincidirem,
    // o aviso de fim e o que importa.
    const fimNaJanela = fimEmH !== null && fimEmH <= FIM_JANELA_MAX_H && fimEmH >= FIM_JANELA_MIN_H
    const fimJaEnviado = c.retencao_a_enviado_em &&
      new Date(c.retencao_a_enviado_em).getTime() > agora - 7 * 24 * HORA
    // O marco 4 conta como toque recente tambem (nao carimba retencao_d)
    const ativacaoRecente = (c.retencao_d_enviado_em &&
      new Date(c.retencao_d_enviado_em).getTime() > agora - ESPACO_ENTRE_MARCOS_H * HORA) ||
      (avisoConexaoEm[c.id] || 0) > agora - ESPACO_ENTRE_MARCOS_H * HORA
    if (fimNaJanela && !fimJaEnviado) {
      if (ativacaoRecente) continue // espera a proxima rodada
      const tipo = !conectado ? 'trial_d1_sem_whatsapp' : nAlunos === 0 ? 'trial_d1_sem_alunos' : 'trial_d1_ativo'
      alvos.push({ conta: c, tipo, flag: 'retencao_a_enviado_em' })
      continue
    }

    if (fluxoNovo) continue

    // Marco 1 -- ativacao 24h, so pra quem nao conectou e com trial ainda de pe.
    const naJanelaAtivacao = idadeH >= ATIVACAO_MIN_H && idadeH <= ATIVACAO_MAX_H
    const trialDePe = fimEmH === null || fimEmH > FIM_JANELA_MIN_H
    if (ativacao24hLigada && naJanelaAtivacao && trialDePe && !conectado && !c.retencao_d_enviado_em && !fimJaEnviado) {
      const tipo = nAlunos === 0 ? 'trial_24h_sem_alunos' : 'trial_24h_com_alunos'
      alvos.push({ conta: c, tipo, flag: 'retencao_d_enviado_em' })
    }
  }

  // ---- Envio ----
  let sent = 0, errors = 0, semTemplate = 0
  const simulacao: unknown[] = []
  const detalhes: unknown[] = []

  for (const { conta, tipo, flag, reservar, evento } of alvos) {
    const template = templates[tipo]
    if (!template) { semTemplate++; detalhes.push({ usuario_id: conta.id, motivo: `template ${tipo} ausente` }); continue }

    const nAlunos = alunos[conta.id] || 0
    const mensagem = interpolar(template, {
      nome: String(conta.nome_completo || '').trim().split(/\s+/)[0] || 'tudo bem',
      alunos: String(nAlunos),
      fim: conta.trial_fim ? quandoTermina(new Date(conta.trial_fim)) : 'amanhã',
    })

    if (dryRun) {
      simulacao.push({ usuario_id: conta.id, nome: conta.nome_completo, telefone: conta.telefone, tipo, mensagem })
      continue
    }

    // Marco 3: reserva a flag antes de enviar, so se a conta continua calada.
    // Fecha a corrida com o whatsapp-bot (QUERO chegando neste minuto) e com
    // uma rodada do cron sobreposta: quem nao conseguir reservar nao envia.
    if (reservar) {
      const { data: reservada } = await supabase.from('usuarios')
        .update({ [flag as string]: new Date().toISOString() })
        .eq('id', conta.id)
        .is(flag, null)
        .is('boas_vindas_respondeu_em', null)
        .is('boas_vindas_exemplo_enviado_em', null)
        .select('id')
      if (!reservada || reservada.length === 0) {
        detalhes.push({ usuario_id: conta.id, tipo, motivo: 'respondeu ou ja enviado (reserva perdida)' })
        continue
      }
    }

    // Marco 4: reserva o evento unico antes de enviar (rodadas sobrepostas
    // nao mandam duas vezes). 23505 = ja existe: outra rodada levou.
    let eventoId: number | null = null
    if (evento) {
      const { data: ev, error: errEv } = await supabase.from('onboarding_eventos')
        .insert({ user_id: conta.id, tipo: 'msg_sem_conexao', dados: { status: 'reservada' } })
        .select('id').maybeSingle()
      if (errEv || !ev) {
        detalhes.push({ usuario_id: conta.id, tipo, motivo: errEv?.code === '23505' ? 'ja enviado' : 'reserva falhou' })
        continue
      }
      eventoId = ev.id
    }

    const jid = await resolverJid(apiUrl, apiKey!, instancia, conta.telefone!)
    const r = jid
      ? await enviar(apiUrl, apiKey!, instancia, jid, mensagem)
      : { ok: false, erro: 'telefone invalido', http: 0 }

    // Falhou depois de reservar: devolve a flag pra proxima rodada tentar
    // (MAX_FALHAS_24H segura o loop de numero invalido).
    if (reservar && !r.ok && flag) {
      await supabase.from('usuarios').update({ [flag]: null }).eq('id', conta.id)
    }
    if (eventoId !== null) {
      if (r.ok) await supabase.from('onboarding_eventos').update({ dados: { status: 'enviada' } }).eq('id', eventoId)
      else await supabase.from('onboarding_eventos').delete().eq('id', eventoId)
    }

    await supabase.from('retencao_saas_envios').insert({
      usuario_id: conta.id,
      tipo,
      mensagem,
      canal: 'trial_auto',
      status: r.ok ? 'enviado' : 'falha',
      erro: r.ok ? null : `${r.http} ${r.erro}`,
    })

    if (r.ok) {
      if (!reservar && flag) await supabase.from('usuarios').update({ [flag]: new Date().toISOString() }).eq('id', conta.id)
      sent++
    } else {
      errors++
      detalhes.push({ usuario_id: conta.id, tipo, jid, ...r })
      console.error('[trial-avisos] falha', { usuario_id: conta.id, tipo, jid, r })
    }

    // Intervalo anti-bloqueio entre envios da master.
    await new Promise((res) => setTimeout(res, 1500))
  }

  return json({
    dryRun, force,
    candidatas: contas.length,
    alvos: alvos.length,
    sent, errors, semTemplate,
    simulacao: dryRun ? simulacao : undefined,
    detalhes: detalhes.slice(0, 10),
  })
})
