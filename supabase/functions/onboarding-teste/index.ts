// Edge Function: cobrança de teste do onboarding (tela 4)
// ---------------------------------------------------------------------------
// A pessoa logada toca em "Mandar a cobrança de teste". Esta função manda, pela
// instância MASTER, a mensagem "no dia do vencimento" (modelo da conta ou o
// padrão) para o WhatsApp ATUAL do aluno da tela 1 (usuarios.onboarding_aluno_id).
//
// O número nunca vem do navegador: quem decide é o banco.
//   1. onboarding_reservar_teste(uid) confere conta nova, aluno da conta fora
//      da lixeira, telefone, Pix e o limite de 3 tentativas por conta, e grava
//      a tentativa ANTES do envio (trava a linha da conta: dois toques ao
//      mesmo tempo contam como duas, nunca passam de 3).
//   2. Manda pela master.
//   3. onboarding_registrar_teste(tentativa, ok, código) marca o resultado.
//      Com ok, grava teste_enviado (uma vez por conta), que é uma das 4
//      condições do prêmio.
//
// Se a função cair entre a reserva e o registro, a tentativa fica contada sem
// resultado. É o preço de nunca passar de 3.
//
// Logs: só códigos curtos (sem número, sem corpo da Evolution).
// Quem pode chamar: o próprio usuário logado (JWT). Publicar com --no-verify-jwt.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Mesmo texto de src/data/templatesPadrao.js (due_day)
const MODELO_PADRAO = `Oi, {{nomeCliente}}! Tudo bem? 😃

Hoje é o dia do vencimento da sua mensalidade.

💰 Valor: {{valorMensalidade}}
💳 Pix para pagamento: {{chavePix}}

Manter seu plano em dia garante que você continue aproveitando todos os nossos benefícios sem interrupções! 🚀

Qualquer dúvida, estou à disposição.`

const CABECALHO = `🧪 *Cobrança de teste do Mensalli*
É assim que seus alunos vão receber. Este teste saiu do número do Mensalli; depois que você conectar o seu WhatsApp, as cobranças saem do seu número.

— — —

`

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const moeda = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0)

/** Data "AAAA-MM-DD" em dd/mm/aaaa, sem passar por fuso. */
export function dataBR(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '')
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

/** Preenche o modelo. Linha que ficaria vazia por falta de dado sai inteira;
 *  qualquer {{variável}} que sobrar some. */
export function montarMensagem(modelo: string, vars: Record<string, string>): string {
  const linhas = modelo.split('\n').filter((linha) => {
    const usadas = [...linha.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])
    return !usadas.some((k) => k in vars && !String(vars[k] || '').trim())
  })
  let texto = linhas.join('\n')
  for (const [k, v] of Object.entries(vars)) texto = texto.replaceAll(`{{${k}}}`, v)
  return CABECALHO + texto.replace(/\{\{\w+\}\}/g, '').replace(/\n{3,}/g, '\n\n').trim()
}

/** Formas do número no WhatsApp: com e sem o nono dígito (mesma regra do trial-avisos). */
export function variantes(telefone: string): string[] {
  let n = (telefone || '').replace(/\D/g, '')
  if (!n) return []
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

/** A Evolution entrega e SÓ DEPOIS grava no banco dela. Pool do Prisma
 *  esgotado = 500 com a mensagem já entregue (mesma regra do lembretes-dono). */
export function entregueApesarDoErro(status: number, corpo: string): boolean {
  return status === 500 && /connection pool|PrismaClient|pris\.ly/i.test(corpo)
}

type Resolucao = { jid: string } | { semWhatsapp: true }

/** Descobre qual forma do número tem WhatsApp. Se a Evolution responder e
 *  nenhuma existir: semWhatsapp. Se a consulta falhar: segue com a 1ª forma. */
async function resolverJid(apiUrl: string, apiKey: string, instancia: string, telefone: string): Promise<Resolucao> {
  const lista = variantes(telefone)
  if (!lista.length) return { semWhatsapp: true }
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
      if (Array.isArray(achados) && achados.length) {
        const valido = achados.find((x: Record<string, unknown>) => x?.exists === true)
        if (!valido) return { semWhatsapp: true }
        const jid = String(valido.jid || valido.number)
        return { jid: jid.includes('@') ? jid : jid + '@s.whatsapp.net' }
      }
    }
  } catch {
    // Conferir é melhoria, não pré-requisito
  }
  return { jid: lista[0] + '@s.whatsapp.net' }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, motivo: 'metodo' }, 405)

  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token || token.split('.').length !== 3) return json({ ok: false, motivo: 'sem_login' }, 401)
  const { data: auth } = await sb.auth.getUser(token)
  const uid = auth?.user?.id
  if (!uid) return json({ ok: false, motivo: 'sem_login' }, 401)

  // Texto: modelo "no dia do vencimento" da conta, ou o padrão
  const montar = async () => {
    const [{ data: conta }, { data: modelo }] = await Promise.all([
      sb.from('usuarios').select('nome_empresa, chave_pix, onboarding_aluno_id').eq('id', uid).maybeSingle(),
      sb.from('templates').select('mensagem').eq('user_id', uid).eq('tipo', 'due_day').maybeSingle(),
    ])
    const { data: aluno } = conta?.onboarding_aluno_id
      ? await sb.from('devedores').select('nome, telefone, valor_devido, data_vencimento')
          .eq('id', conta.onboarding_aluno_id).eq('user_id', uid).maybeSingle()
      : { data: null }
    const primeiroNome = String(aluno?.nome || '').trim().split(/\s+/)[0] || ''
    const empresa = String(conta?.nome_empresa || '').trim()
    const texto = montarMensagem(String(modelo?.mensagem || '').trim() || MODELO_PADRAO, {
      nomeCliente: primeiroNome,
      nomeAluno: primeiroNome,
      nomeAlunoReal: primeiroNome,
      nomeResponsavel: '',
      linkPagamento: '',
      portalCliente: '',
      valorMensalidade: moeda(Number(aluno?.valor_devido)),
      valor: moeda(Number(aluno?.valor_devido)),
      dataVencimento: dataBR(aluno?.data_vencimento),
      chavePix: String(conta?.chave_pix || '').trim(),
      nomeEmpresa: empresa.toLowerCase() === 'minha empresa' ? '' : empresa,
    })
    return texto
  }

  // 1. Reserva (o banco confere tudo e conta a tentativa)
  const { data: reserva, error: erroReserva } = await sb.rpc('onboarding_reservar_teste', { p_uid: uid })
  if (erroReserva || !reserva) {
    console.error('[onboarding-teste] reservar', erroReserva?.code || 'vazio')
    return json({ ok: false, motivo: 'erro_servidor' }, 500)
  }
  if (!reserva.ok) {
    return json({ ok: false, motivo: reserva.motivo, restantes: reserva.restantes ?? null })
  }
  const tentativaId = reserva.tentativa_id as number
  const restantes = reserva.restantes as number
  const registrar = async (ok: boolean, codigo: string) => {
    const { error } = await sb.rpc('onboarding_registrar_teste', { p_tentativa_id: tentativaId, p_ok: ok, p_codigo: codigo })
    // Sem o registro, um envio bom não vira teste_enviado (condição do prêmio)
    if (error) console.error('[onboarding-teste]', tentativaId, 'registrar', error.code || 'erro')
  }

  // 2. Master
  const { data: evo } = await sb.from('config').select('chave, valor')
    .in('chave', ['evolution_api_key', 'evolution_api_url', 'evolution_master_instance'])
  const m: Record<string, string> = {}
  evo?.forEach((c: { chave: string; valor: string }) => { m[c.chave] = c.valor })
  const apiUrl = m.evolution_api_url || 'https://service-evolution-api.tnvro1.easypanel.host'
  const master = m.evolution_master_instance || 'mensalli_master'
  if (!m.evolution_api_key) {
    await registrar(false, 'sem_evolution')
    console.error('[onboarding-teste]', tentativaId, 'sem_evolution')
    return json({ ok: false, motivo: 'falha_envio', restantes })
  }

  const texto = await montar()
  const destino = await resolverJid(apiUrl, m.evolution_api_key, master, String(reserva.telefone || ''))
  if ('semWhatsapp' in destino) {
    await registrar(false, 'sem_whatsapp')
    console.warn('[onboarding-teste]', tentativaId, 'sem_whatsapp')
    return json({ ok: false, motivo: 'sem_whatsapp', restantes })
  }

  let codigo = 'ok'
  try {
    const r = await fetch(`${apiUrl}/message/sendText/${master}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: m.evolution_api_key },
      body: JSON.stringify({ number: destino.jid, text: texto }),
      signal: AbortSignal.timeout(30000),
    })
    if (!r.ok) {
      const bruto = await r.text().catch(() => '')
      codigo = entregueApesarDoErro(r.status, bruto) ? 'ok_pool' : `http_${r.status}`
    }
  } catch (e) {
    // Estourou os 30 s: a Evolution pode ter entregue. Conta como falha (não
    // libera o prêmio sem certeza), mas a tela pede para olhar o celular antes
    // de reenviar.
    codigo = e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'rede'
  }

  const enviou = codigo === 'ok' || codigo === 'ok_pool'
  await registrar(enviou, codigo)
  if (!enviou) {
    console.error('[onboarding-teste]', tentativaId, codigo)
    return json({ ok: false, motivo: codigo === 'timeout' ? 'talvez_enviado' : 'falha_envio', restantes })
  }
  return json({ ok: true, restantes })
})
