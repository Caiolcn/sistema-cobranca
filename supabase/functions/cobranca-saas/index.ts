// Edge Function: Cobrança SaaS Automática
// Lembretes de vencimento do PLANO para os clientes pagantes do Mensalli.
// 3 marcos: venc_d3 (3 dias antes) / venc_hoje (no dia) / venc_vencido (3 dias depois).
// Quem tem cartão recorrente ativo não recebe venc_d3/venc_hoje (o MP debita
// sozinho): recebe cartao_d3 (aviso do débito) e, se não renovar, cartao_falhou.
// Quem escolhe o marco é a view (sql-cobranca-saas-cartao-recorrente.sql).
//
// Chamada:
//  - pelo pg_cron todo dia às 9h BRT (12h UTC), SEM body -> só dispara se a flag estiver ativa.
//  - pelo painel /admin (admin logado) com body { force:true } -> dispara ignorando a flag.
//  - pelo painel com body { dryRun:true } -> só simula (não envia), retorna quem receberia.
//
// Envia pela instância MASTER do Mensalli (mesma do /admin) via Evolution API.
// Dedup por (usuario_id, tipo, ciclo_vencimento) em retencao_saas_envios.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cronOuAdmin, CABECALHOS_CORS_CRON } from '../_shared/cron-auth.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Instância master do Mensalli (mesma usada nos disparos manuais do /admin).
// O nome vem de config.evolution_master_instance — NÃO fixar aqui. A master já
// trocou de instância uma vez (instance_c93b3e8d → mensalli_master) e esta
// função ficou pra trás apontando pra uma sessão morta: 3 dias de cobrança
// falhando com "undefined (reading 'sendMessage')" sem ninguém ver.
const INSTANCIA_MASTER_FALLBACK = 'mensalli_master'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': CABECALHOS_CORS_CRON,
}

const TIPOS = ['venc_d3', 'venc_hoje', 'venc_vencido', 'cartao_d3', 'cartao_falhou']

const NOMES_PLANO: Record<string, string> = {
  starter: 'Starter', pro: 'Pro', premium: 'Premium'
}

interface AlvoRow {
  bucket: string
  usuario_id: string
  nome_cliente: string
  telefone: string
  plano: string
  valor: number | string
  data_vencimento: string   // YYYY-MM-DD
  dias_para_vencer: number
  dias: number
  dias_atraso: number
  cartao?: boolean
  data_cobranca?: string | null  // YYYY-MM-DD, só para cartão
  tabela_preco?: string | null   // tabela que a conta paga hoje (cotação)
  valor_novo?: number | string | null  // preço do plano na tabela nova
}

// Virada de preços (jan/2027). Lida de mensalli_cobranca_saas_config.
interface Virada { inicio: string; tabelaAntiga: string }

// Soma dias a uma data YYYY-MM-DD (sem fuso: é data de calendário).
function somarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

// {{aviso_valor}}: só para quem AINDA paga a tabela antiga e vai mudar de
// valor se não pagar. A regra é a do cron virada-tabela-precos
// (mensalli_virada_tabela_rodar): a conta passa para a tabela nova quando
// maior(vencimento, virada) + 4 <= hoje. Logo o último dia no valor atual é
// maior(vencimento, virada) + 3. Quem já está na tabela nova (conta criada
// em janeiro, por exemplo) ou tem cartão recebe o texto vazio.
function avisoValor(alvo: AlvoRow, virada: Virada | null): string {
  if (!virada || alvo.cartao) return ''
  if (!alvo.tabela_preco || alvo.tabela_preco !== virada.tabelaAntiga) return ''
  const atual = Number(alvo.valor), novo = Number(alvo.valor_novo)
  if (!(novo > atual) || !(atual > 0)) return ''
  const hoje = somarDias(alvo.data_vencimento, -Number(alvo.dias_para_vencer))
  if (hoje < virada.inicio) return ''   // antes da virada ninguém recebe o aviso
  const base = alvo.data_vencimento > virada.inicio ? alvo.data_vencimento : virada.inicio
  const ultimoDia = somarDias(base, 3)
  if (ultimoDia < hoje) return ''
  const ddmm = (iso: string) => formatarData(iso).slice(0, 5)
  const ate = ultimoDia === hoje ? `até *hoje (${ddmm(ultimoDia)})*` : `até *${ddmm(ultimoDia)}*`
  return `\n\n💡 Pagando ${ate}, você continua no valor atual. A partir de *${ddmm(somarDias(ultimoDia, 1))}*, ` +
    `o plano passa a custar *R$ ${formatarValor(novo)}*.`
}

function formatarValor(valor: number | string): string {
  const n = typeof valor === 'string' ? parseFloat(valor) : valor
  return (n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatarData(iso: string): string {
  const [ano, mes, dia] = iso.split('-')
  return `${dia}/${mes}/${ano}`
}

function primeiroNome(nome: string): string {
  return (nome || 'Cliente').trim().split(/\s+/)[0]
}

function interpolar(template: string, alvo: AlvoRow, virada: Virada | null = null): string {
  return template
    .replaceAll('{{aviso_valor}}', avisoValor(alvo, virada))
    .replaceAll('{{nome}}', primeiroNome(alvo.nome_cliente))
    .replaceAll('{{plano}}', NOMES_PLANO[String(alvo.plano).toLowerCase()] || alvo.plano || '')
    .replaceAll('{{valor}}', formatarValor(alvo.valor))
    .replaceAll('{{vencimento}}', formatarData(alvo.data_vencimento))
    .replaceAll('{{data_cobranca}}', formatarData(alvo.data_cobranca || alvo.data_vencimento))
    .replaceAll('{{dias}}', String(alvo.dias))
    .replaceAll('{{dias_atraso}}', String(alvo.dias_atraso))
}

function normalizarTelefone(telefone: string): string {
  const apenas = String(telefone || '').replace(/\D/g, '')
  return apenas.startsWith('55') ? apenas : `55${apenas}`
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // ---- Auth: cron (x-cron-secret) OU admin logado (painel). Ver _shared/cron-auth.ts.
  // Publicar com --no-verify-jwt.
  if (!(await cronOuAdmin(req))) {
    return new Response(JSON.stringify({ error: 'Unauthorized — admin ou service role' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  // ---- Body / modos ----
  let body: { force?: boolean; dryRun?: boolean; testTo?: string; testNome?: string } = {}
  try { body = await req.json() } catch { /* sem body = execução do cron */ }
  const force = body.force === true
  const dryRun = body.dryRun === true

  // ---- Credenciais da Evolution (usadas por teste e envio real) ----
  const { data: cfgEvo } = await supabase
    .from('config').select('chave, valor').in('chave', ['evolution_api_key', 'evolution_api_url', 'evolution_master_instance'])
  const evoMap: Record<string, string> = {}
  ;(cfgEvo || []).forEach((c: { chave: string; valor: string }) => { evoMap[c.chave] = c.valor })
  const apiKeyEvo = evoMap.evolution_api_key
  const apiUrlEvo = evoMap.evolution_api_url || 'https://service-evolution-api.tnvro1.easypanel.host'
  const instanciaMaster = evoMap.evolution_master_instance || INSTANCIA_MASTER_FALLBACK

  // Virada de preços: sem ela (erro de leitura), o aviso de valor só fica vazio.
  const { data: cfgVirada } = await supabase
    .from('mensalli_cobranca_saas_config').select('virada_inicio, tabela_antiga').eq('id', true).maybeSingle()
  const virada: Virada | null = cfgVirada?.virada_inicio && cfgVirada?.tabela_antiga
    ? { inicio: String(cfgVirada.virada_inicio).slice(0, 10), tabelaAntiga: String(cfgVirada.tabela_antiga) }
    : null

  // ---- Modo TESTE: envia todos os modelos pra um número avulso, sem tocar em clientes nem logar ----
  if (body.testTo) {
    if (!apiKeyEvo) {
      return new Response(JSON.stringify({ error: 'Evolution API key não configurada em config' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }
    const { data: tmplsTeste } = await supabase
      .from('templates_admin').select('tipo, mensagem').in('tipo', TIPOS)
    const tmap: Record<string, string> = {}
    ;(tmplsTeste || []).forEach((t: { tipo: string; mensagem: string }) => { tmap[t.tipo] = t.mensagem })

    const exemplo: AlvoRow = {
      bucket: '', usuario_id: '', nome_cliente: body.testNome || 'Fulano (teste)',
      telefone: body.testTo, plano: 'pro', valor: 99.90,
      data_vencimento: new Date().toISOString().slice(0, 10),
      dias_para_vencer: 3, dias: 3, dias_atraso: 3,
      data_cobranca: new Date().toISOString().slice(0, 10)
    }
    // No teste o aviso de valor aparece sempre (conta fictícia na tabela antiga,
    // vencida há 3 dias, depois da virada), para ver como fica no WhatsApp.
    const hojeTeste = new Date().toISOString().slice(0, 10)
    const exemploVencido: AlvoRow = {
      ...exemplo, dias_para_vencer: -3, dias: 0, data_vencimento: somarDias(hojeTeste, -3),
      tabela_preco: 'antiga', valor_novo: 129.90,
    }
    const viradaTeste: Virada = { inicio: '2000-01-01', tabelaAntiga: 'antiga' }
    const numeroTeste = normalizarTelefone(body.testTo)
    let enviados = 0
    const falhas: unknown[] = []
    for (const tipo of TIPOS) {
      const tmpl = tmap[tipo]
      if (!tmpl) { falhas.push({ tipo, motivo: 'template ausente' }); continue }
      const msg = `🧪 [TESTE — ${tipo}]\n\n` + (tipo === 'venc_vencido'
        ? interpolar(tmpl, exemploVencido, viradaTeste)
        : interpolar(tmpl, exemplo))
      const resp = await fetch(`${apiUrlEvo}/message/sendText/${instanciaMaster}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': apiKeyEvo },
        body: JSON.stringify({ number: numeroTeste, text: msg })
      })
      if (resp.ok) { enviados++ } else { falhas.push({ tipo, status: resp.status, body: await resp.json().catch(() => null) }) }
      await new Promise((r) => setTimeout(r, 1200))
    }
    return new Response(JSON.stringify({ teste: true, para: numeroTeste, enviados, falhas }), {
      status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  // ---- Gate on/off (cron respeita a flag; force/dryRun ignoram) ----
  if (!force && !dryRun) {
    const { data: cfg } = await supabase
      .from('mensalli_cobranca_saas_config').select('ativa').eq('id', true).maybeSingle()
    if (!cfg?.ativa) {
      return new Response(JSON.stringify({ skipped: 'automacao_desligada', sent: 0 }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }
  }

  // ---- Credenciais da Evolution (já lidas no topo) ----
  const apiKey = apiKeyEvo
  const apiUrl = apiUrlEvo

  if (!dryRun && !apiKey) {
    return new Response(JSON.stringify({ error: 'Evolution API key não configurada em config' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  // ---- Alvos ----
  const { data: alvos, error: viewErr } = await supabase
    .from('vw_mensalli_cobranca_saas').select('*')
  if (viewErr) {
    return new Response(JSON.stringify({ error: viewErr.message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }

  // ---- Templates ----
  const { data: tmpls } = await supabase
    .from('templates_admin').select('tipo, mensagem').in('tipo', TIPOS)
  const templateMap: Record<string, string> = {}
  ;(tmpls || []).forEach((t: { tipo: string; mensagem: string }) => { templateMap[t.tipo] = t.mensagem })

  let sent = 0, skipped = 0, errors = 0
  const detalhes: unknown[] = []
  const simulacao: unknown[] = []

  for (const alvo of (alvos || []) as AlvoRow[]) {
    try {
      const template = templateMap[alvo.bucket]
      if (!template) { errors++; detalhes.push({ usuario_id: alvo.usuario_id, motivo: `template ${alvo.bucket} ausente` }); continue }

      // Dedup por ciclo (mesmo cliente + tipo + data de vencimento já enviado)
      const { data: jaEnviado } = await supabase
        .from('retencao_saas_envios')
        .select('id')
        .eq('usuario_id', alvo.usuario_id)
        .eq('tipo', alvo.bucket)
        .eq('ciclo_vencimento', alvo.data_vencimento)
        .eq('status', 'enviado')
        .maybeSingle()

      if (jaEnviado) { skipped++; continue }

      const mensagem = interpolar(template, alvo, virada)
      const numero = normalizarTelefone(alvo.telefone)

      if (dryRun) {
        simulacao.push({ nome: alvo.nome_cliente, telefone: numero, bucket: alvo.bucket, mensagem })
        continue
      }

      const resp = await fetch(`${apiUrl}/message/sendText/${instanciaMaster}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
        body: JSON.stringify({ number: numero, text: mensagem })
      })
      const respBody = await resp.json().catch(() => null)

      await supabase.from('retencao_saas_envios').insert({
        usuario_id: alvo.usuario_id,
        tipo: alvo.bucket,
        mensagem,
        canal: 'crm_auto',
        status: resp.ok ? 'enviado' : 'falha',
        erro: resp.ok ? null : JSON.stringify(respBody),
        ciclo_vencimento: alvo.data_vencimento
      })

      if (resp.ok) { sent++ } else { errors++; detalhes.push({ usuario_id: alvo.usuario_id, status: resp.status, body: respBody }) }

      // Intervalo anti-bloqueio entre envios
      await new Promise((r) => setTimeout(r, 1200))
    } catch (err) {
      errors++
      detalhes.push({ usuario_id: alvo.usuario_id, err: String(err) })
    }
  }

  return new Response(
    JSON.stringify({
      dryRun, force,
      total: (alvos || []).length,
      sent, skipped, errors,
      simulacao: dryRun ? simulacao : undefined,
      detalhes: detalhes.slice(0, 10)
    }),
    { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  )
})
