// Edge Function: worker da régua de cobrança
//
// Substitui o lote do n8n (workflow gdPzIzuqTqVNyCWx) por envio em ritmo,
// puxando de mensagens_fila. Motivo, medido em 20/08/26:
//
//   - O disparo em rajada das 9h matou SEIS contas no mesmo minuto e perdeu 34
//     mensagens. Uma conta entregou às 10:02 e caiu às 10:05, quando o lote
//     bateu. Não é queda espontânea: é o nosso próprio pico.
//   - O nó Code do n8n aborta em 300s. Naquele dia 16 mensagens ficaram como
//     'adiado_sem_tempo' e não saíram.
//   - Falha era sentença: sem nova tentativa no mesmo dia, o aluno não era
//     cobrado. Aqui, falha transitória volta para 'pendente' e sai na rodada
//     seguinte (ver concluir_fila).
//
// A fila já era montada às 8:45 por materializar_fila_dia; até agora ela só
// OBSERVAVA o n8n (reconciliar_fila). Esta função a faz COMANDAR.
//
// Chamada:
//   - pg_cron a cada minuto, 8:31–17:59 BRT, sem body (crons fila-worker e fila-worker-tarde)
//   - { dryRun: true }  -> não envia e não marca nada; devolve o texto que sairia
//   - { force: true }   -> ignora fila_worker_cfg.ativo (para teste manual)
//
// Bloco A (05/12/2026): a régua sai 100% daqui; o n8n não manda mais a régua.
// Ritmo por NÚMERO, decidido no banco (reivindicar_fila_lote + fila_ritmo_conta):
// 1 mensagem por conta a cada 4–6 min, teto de 12/h por conta, janela
// 8:30–18:00. A cron chama a cada minuto; esta função só manda o que o banco
// liberou. Faltou capacidade -> janela maior (hora_fim), nunca ritmo maior.
// Como o n8n fazia, cada envio bem-sucedido soma 1 no uso do plano
// (incrementar_uso) — sem isso o limite do plano para de valer.
//
// Bloco B (12/2026): também manda o ANIVERSÁRIO (tipo birthday, janela aniv,
// sem mensalidade). A linha nasce em materializar_aniversarios_dia; ao entregar,
// o worker carimba devedores.enviado_aniversario_em (o que impede repetir).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { montarMensagem, normalizarTelefone, COLUNA_FLAG, type Alvo } from './render.ts'
import { ehCron, adminLogado, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}

// Orçamento por rodada. O runtime derruba a função por volta de 2 min; saímos
// antes para nunca deixar linha presa em 'enviando'.
// Revisão 30/11/2026: com 90s de rodada + 45s de espera a rodada chegava a
// ~140s, colada no limite do runtime (~150s). Morta no meio, a linha ficava em
// 'enviando' e era reenviada 10 min depois — aluno recebia duas vezes. Com 60s
// + 20s a rodada fecha em ~85s, longe do limite do runtime.
// Bloco A (05/12): a cron chama a cada minuto, então duas rodadas se
// sobrepõem DE PROPÓSITO por até ~25s. É seguro: reivindicar_fila_lote trava a
// conta (FOR UPDATE SKIP LOCKED) e grava a próxima vez dela na mesma transação,
// então duas rodadas nunca pegam a mesma conta nem furam o intervalo de 4–6 min.
const ORCAMENTO_MS = 60_000
const TIMEOUT_ENVIO_MS = 20_000
// Respiro entre mensagens da mesma rodada. O ritmo por número vem do banco
// (1 por conta a cada 4–6 min); isto só espaça as chamadas à Evolution.
const PAUSA_MS = 1_500


// Alvo + o motivo pelo qual a view não devolveu a parcela (ver sql-fila-bloco-a.sql):
// ok | paga | nao_precisava | ja_enviada | plano_vencido | whatsapp_offline | limite_plano | dados
type AlvoFila = Alvo & { situacao?: string | null }

interface Veredito {
  ok: boolean
  transitoria: boolean
  erroCodigo: string | null
  erro: string | null
  httpStatus: number | null
  corpo: unknown
}

/** Classificação idêntica à de src/services/whatsappService.js, que já foi
 *  corrigida em produção. O n8n não tem isto, e foi por isso que aluno recebeu
 *  cobrança duplicada: 500 de pool esgotado é ENTREGA, não desconexão. */
function classificar(status: number, corpo: unknown, textoCru: string): Veredito {
  const s = `${textoCru} ${JSON.stringify(corpo ?? {})}`

  if (status >= 200 && status < 300) {
    return { ok: true, transitoria: false, erroCodigo: null, erro: null, httpStatus: status, corpo }
  }

  // A Evolution entrega ao WhatsApp e SÓ DEPOIS grava no banco dela. Com o pool
  // do Prisma esgotado ela devolve 500 com a mensagem já entregue. Reenviar
  // duplica a cobrança do aluno — então isto conclui a linha, não repete.
  if (status === 500 && /connection pool|PrismaClient|pris\.ly/i.test(s)) {
    return {
      ok: true, transitoria: false, erroCodigo: 'evolution_db_pool',
      erro: 'Evolution sem conexão de banco (pool esgotado) — mensagem provavelmente ENTREGUE',
      httpStatus: status, corpo,
    }
  }

  if (/Connection Closed/i.test(s)) {
    return {
      ok: false, transitoria: true, erroCodigo: 'connection_closed',
      erro: 'WhatsApp desconectado (Connection Closed)', httpStatus: status, corpo,
    }
  }

  // "exists": false — o WhatsApp diz que o número não existe. Não é veredito
  // confiável logo após pareamento (ver classificar_falha no banco), então
  // conta como transitória e ganha nova tentativa.
  if (/exists["\\\s:]*false/i.test(s)) {
    return {
      ok: false, transitoria: true, erroCodigo: 'numero_inexistente',
      erro: 'WhatsApp recusou o número', httpStatus: status, corpo,
    }
  }

  if (status >= 500) {
    return {
      ok: false, transitoria: true, erroCodigo: 'instance_500',
      erro: `Instância retornou ${status}`, httpStatus: status, corpo,
    }
  }

  return {
    ok: false, transitoria: true, erroCodigo: 'bad_request',
    erro: textoCru.slice(0, 300) || `HTTP ${status}`, httpStatus: status, corpo,
  }
}

async function executar(opts: { dryRun: boolean; force: boolean }) {
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const inicio = Date.now()

  const { data: cfg } = await admin
    .from('fila_worker_cfg')
    .select('ativo, contas, max_por_rodada, max_por_conta_rodada')
    .eq('id', true)
    .maybeSingle()

  if (!cfg) return { pulou: 'sem configuração' }
  if (!cfg.ativo && !opts.force) return { pulou: 'worker desligado (fila_worker_cfg.ativo = false)' }

  const { data: alvos, error: erroClaim } = await admin.rpc('reivindicar_fila_lote', {
    p_limite: cfg.max_por_rodada ?? 20,
    p_por_conta: cfg.max_por_conta_rodada ?? 1,
    p_contas: cfg.contas ?? null,
  })

  if (erroClaim) {
    console.error('❌ claim falhou:', erroClaim.message)
    return { erro: erroClaim.message }
  }

  const lista = (alvos || []) as AlvoFila[]
  if (lista.length === 0) return { rodada: 'vazia' }

  const relatorio: Record<string, unknown>[] = []
  let enviadas = 0, falhadas = 0, devolvidas = 0, semEnvio = 0

  for (const a of lista) {
    // Sem tempo: devolve para 'pendente' em vez de deixar preso em 'enviando'.
    // SEM passar por concluir_fila: ela soma tentativa, e uma linha que perde a
    // vez 4 rodadas seguidas viraria 'falhou' sem nunca ter sido tentada
    // (revisão 30/11 — em 60s cabem ~20 envios e o lote pega até 40).
    // devolver_fila também devolve a vez da conta (nada saiu pelo número).
    if (Date.now() - inicio > ORCAMENTO_MS) {
      const { error: erroDevolve } = await admin.rpc('devolver_fila', { p_fila_id: a.fila_id })
      // Se falhar, a linha fica em 'enviando' e fechar_fila_presa a marcaria
      // como envio_incerto sem ela ter sido tentada — fica registrado aqui.
      if (erroDevolve) console.error('❌ devolução sem tempo falhou (NÃO foi tentada):', a.fila_id, erroDevolve.message)
      devolvidas++
      continue
    }

    const mensagem = montarMensagem(a)
    const numero = normalizarTelefone(a.telefone)

    if (opts.dryRun) {
      relatorio.push({
        conta: a.nome_empresa, aluno: a.nome_cliente, janela: a.janela,
        situacao: a.situacao ?? 'ok', telefone: numero, mensagem,
      })
      // Devolve a linha SEM passar por concluir_fila: aquela função incrementa
      // tentativas, e simular não pode gastar as tentativas de uma mensagem
      // real — algumas conferências seguidas a levariam a 'falhou' sozinha.
      // devolver_fila também devolve a vez da conta.
      await admin.rpc('devolver_fila', { p_fila_id: a.fila_id })
      continue
    }

    // Não manda:
    //  - paga / ja_enviada / nao_precisava (aluno inativo, bloqueado, vencimento
    //    mudou, janela desligada na configuração) -> concluída "nao_precisava";
    //  - plano_vencido / whatsapp_offline / limite_plano -> barrada; a própria
    //    reivindicar_fila_lote reabre no mesmo dia quando o motivo deixa de valer;
    //  - dados (instância, telefone ou texto faltando de verdade) -> falhou.
    // Nada saiu pelo número, então a conta não perde a vez.
    const situacao = a.situacao ?? 'ok'
    const faltaDado = !a.instance_name || !a.api_key || !a.api_url || !numero || !mensagem.trim()
    if (situacao !== 'ok' || faltaDado) {
      const { data: estado, error: erroEnc } = await admin.rpc('encerrar_sem_envio', {
        p_fila_id: a.fila_id, p_situacao: situacao === 'ok' ? 'dados' : situacao,
      })
      if (erroEnc) console.error('❌ encerrar_sem_envio falhou:', a.fila_id, erroEnc.message)
      if (estado === 'falhou') falhadas++
      else semEnvio++
      continue
    }

    let veredito: Veredito
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_ENVIO_MS)
      const resp = await fetch(`${a.api_url}/message/sendText/${a.instance_name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: a.api_key },
        body: JSON.stringify({ number: numero, text: mensagem }),
        signal: ctrl.signal,
      })
      // A leitura do corpo também fica dentro do limite: travada aqui, a rodada
      // passava do tempo do runtime e a linha ficava presa em 'enviando'.
      const texto = await resp.text()
      clearTimeout(t)
      let corpo: unknown = null
      try { corpo = JSON.parse(texto) } catch { corpo = { raw: texto.slice(0, 500) } }
      veredito = classificar(resp.status, corpo, texto)
    } catch (e) {
      veredito = {
        // Estourou a espera: a Evolution pode ter entregue mesmo assim.
        // Reenviar sozinho duplica a cobrança — fecha como falha para o
        // gestor conferir e reenviar pela Central se o aluno não recebeu.
        ok: false, transitoria: false, erroCodigo: 'timeout_incerto',
        erro: e instanceof Error ? e.message : String(e),
        httpStatus: null, corpo: null,
      }
    }

    // Log primeiro: a Central de Mensagens lê daqui, e mensagem entregue sem
    // log é pior que log sem mensagem.
    const { data: log } = await admin
      .from('logs_mensagens')
      .insert({
        user_id: a.user_id,
        devedor_id: a.devedor_id,
        mensalidade_id: a.mensalidade_id,
        telefone: a.telefone,
        mensagem,
        valor_mensalidade: a.valor,
        data_vencimento: a.data_vencimento,
        numero_parcela: null,
        status: veredito.ok ? 'enviado' : 'falha',
        erro: veredito.erro,
        erro_codigo: veredito.erroCodigo,
        http_status: veredito.httpStatus,
        response_api: veredito.corpo,
        tipo: a.tipo,
      })
      .select('id')
      .maybeSingle()

    if (veredito.ok) {
      const coluna = COLUNA_FLAG[a.janela]
      if (coluna && a.mensalidade_id) {
        // A flag é o que impede o n8n das 9h (e a próxima rodada) de mandar de
        // novo. Falhou a gravação? Tenta mais uma vez e, se insistir, deixa
        // registrado no motivo da linha para o vigia pegar.
        const marcar = () => admin
          .from('mensalidades')
          .update({
            [coluna]: true,
            total_envios: (a.total_envios ?? 0) + 1,
            updated_at: new Date().toISOString(),
          })
          .eq('id', a.mensalidade_id)
        let { error: erroFlag } = await marcar()
        if (erroFlag) ({ error: erroFlag } = await marcar())
        if (erroFlag) {
          console.error('❌ flag não gravada:', a.mensalidade_id, coluna, erroFlag.message)
          veredito.erroCodigo = 'flag_nao_gravada'
        }
      }
      if (a.janela === 'aniv' && a.devedor_id) {
        // Aniversário (Bloco B): o carimbo do ano é o que impede repetir — no
        // n8n era o nó "Marcar Enviado" (PATCH devedores.enviado_aniversario_em).
        // Data no fuso de SP: depois das 21h UTC ainda é "hoje" aqui.
        const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
        const marcarAniv = () => admin
          .from('devedores')
          .update({ enviado_aniversario_em: hojeSP })
          .eq('id', a.devedor_id)
        let { error: erroAniv } = await marcarAniv()
        if (erroAniv) ({ error: erroAniv } = await marcarAniv())
        if (erroAniv) {
          console.error('❌ carimbo de aniversário não gravado:', a.devedor_id, erroAniv.message)
          veredito.erroCodigo = 'flag_nao_gravada'
        }
      }
      // Uso do plano: 1 por mensagem entregue, como o n8n fazia (nós
      // "Incrementar 3d1/Dia1/Atraso1"). evolution_db_pool também conta: foi entregue.
      const { error: erroUso } = await admin.rpc('incrementar_uso', { p_user_id: a.user_id })
      if (erroUso) console.error('❌ incrementar_uso falhou:', a.user_id, erroUso.message)
      enviadas++
    } else if (veredito.transitoria) {
      devolvidas++
    } else {
      falhadas++
    }

    await admin.rpc('concluir_fila', {
      p_fila_id: a.fila_id,
      p_log_id: log?.id ?? null,
      p_ok: veredito.ok,
      p_transitoria: veredito.transitoria,
      p_motivo: veredito.erroCodigo,
    })

    await new Promise((r) => setTimeout(r, PAUSA_MS))
  }

  const resumo = {
    reivindicadas: lista.length, enviadas, devolvidas, falhadas, semEnvio,
    dryRun: opts.dryRun, segundos: Math.round((Date.now() - inicio) / 1000),
    ...(opts.dryRun ? { previa: relatorio } : {}),
  }
  console.log('✅ worker da fila:', JSON.stringify({ ...resumo, previa: undefined }))
  return resumo
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  // Só o pg_cron (x-cron-secret) ou um admin logado chamam esta função.
  // force e dryRun são só para admin: o segredo do cron roda a rodada normal.
  const admin = await adminLogado(req)
  const cron = !admin && ehCron(req)
  if (!admin && !cron) {
    return new Response(JSON.stringify({ error: 'nao autorizado' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  let body: { dryRun?: boolean; force?: boolean } = {}
  try { body = await req.json() } catch { /* cron chama sem body */ }

  const opts = admin
    ? { dryRun: !!body.dryRun, force: !!body.force }
    : { dryRun: false, force: false }

  // dryRun responde na hora (é para conferência humana). O cron não espera.
  if (opts.dryRun) {
    const r = await executar(opts)
    return new Response(JSON.stringify(r), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // @ts-ignore — EdgeRuntime é injetado pelo runtime do Supabase
  EdgeRuntime.waitUntil(
    executar(opts).catch((e) =>
      console.error('❌ erro no worker da fila:', e instanceof Error ? e.message : String(e))),
  )
  return new Response(
    JSON.stringify({ success: true, message: 'Rodada iniciada em background.' }),
    { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  )
})
