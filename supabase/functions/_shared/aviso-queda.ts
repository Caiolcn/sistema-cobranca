// Aviso "seu WhatsApp desconectou", mandado pela instância MASTER ao gestor.
// Usado pelo whatsapp-bot, na hora da queda. UM aviso por queda, sem cron e sem
// varredura de instâncias: decisão do dono (22/12/2026), checar a frota já pesou
// na Evolution e derrubou clientes.
//
// Por que existe (22/12/2026): em 18/12 três contas caíram, o aviso foi para o
// número com o nono dígito, a Evolution respondeu 400 exists:false e mesmo assim
// a conta ficou carimbada como avisada. Em DDD antigo o JID do WhatsApp não tem
// o 9. Aqui a grafia certa é perguntada antes, e quem chama só carimba com ok.

const ESPERA_MS = 15000

/** Grafias plausíveis, com e sem o nono dígito, sempre com DDI. */
export function grafiasComDdi(telefone: string | null | undefined): string[] {
  let n = String(telefone || '').replace(/\D/g, '')
  // Só tira o 55 quando sobra DDD + número: o DDD 55 (RS) também começa com 55.
  if ((n.length === 12 || n.length === 13) && n.startsWith('55')) n = n.slice(2)
  if (n.length !== 10 && n.length !== 11) return []
  const lista = ['55' + n]
  if (n.length === 11 && n[2] === '9') lista.push('55' + n.slice(0, 2) + n.slice(3))
  if (n.length === 10) lista.push('55' + n.slice(0, 2) + '9' + n.slice(2))
  return lista
}

async function chamar(url: string, apiKey: string, corpo: unknown): Promise<Response> {
  return await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: apiKey },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(ESPERA_MS),
  })
}

/** Destinos em ordem de tentativa: o que o WhatsApp confirmou vem primeiro. */
async function destinos(
  apiUrl: string, apiKey: string, master: string, telefone: string | null, jidCacheado: string | null,
): Promise<string[]> {
  const lista = grafiasComDdi(telefone).map((g) => `${g}@s.whatsapp.net`)
  // O JID guardado só vale se ainda for o telefone do cadastro. Se o gestor
  // trocou o telefone, o aviso tem que ir para o novo.
  if (jidCacheado && (lista.length === 0 || lista.includes(jidCacheado))) {
    return [jidCacheado, ...lista.filter((j) => j !== jidCacheado)]
  }
  if (lista.length < 2) return lista
  try {
    const r = await chamar(`${apiUrl}/chat/whatsappNumbers/${master}`, apiKey, { numbers: lista })
    if (r.ok) {
      const dados = await r.json()
      const achado = (Array.isArray(dados) ? dados : []).find((x: any) => x?.exists === true && x?.jid)
      if (achado) {
        const jid = String(achado.jid)
        return [jid, ...lista.filter((j) => j !== jid)]
      }
    }
  } catch (_e) { /* a consulta é só para acertar de primeira; segue tentando */ }
  return lista
}

/** true só quando a Evolution aceitou o envio. */
export async function enviarAvisoQueda(p: {
  apiUrl: string
  apiKey: string
  master: string
  telefone: string | null
  gestorJid: string | null
  nomeEmpresa: string | null
  appUrl: string
}): Promise<boolean> {
  const nome = String(p.nomeEmpresa || '').trim().split(/\s+/)[0] || ''
  const texto =
    `⚠️ *Mensalli — atenção*\n\n` +
    `Olá${nome ? `, ${nome}` : ''}! Detectamos que o *WhatsApp da sua conta desconectou* ` +
    `e suas mensagens automáticas (cobranças, lembretes) não estão saindo.\n\n` +
    `👉 Reconecte agora escaneando o QR Code:\n${p.appUrl}/app/whatsapp\n\n` +
    `É rápido e leva menos de 1 minuto. Qualquer dúvida, é só chamar a gente por aqui!`

  for (const jid of await destinos(p.apiUrl, p.apiKey, p.master, p.telefone, p.gestorJid)) {
    try {
      const r = await chamar(`${p.apiUrl}/message/sendText/${p.master}`, p.apiKey, { number: jid, text: texto })
      if (r.ok) return true
      const corpo = await r.text()
      console.error(`❌ aviso de queda recusado (${r.status}):`, corpo.slice(0, 200))
      // Só troca de grafia quando o número não existe. Em outro erro a primeira
      // mensagem pode ter saído, e tentar de novo mandaria em dobro.
      if (!(r.status === 400 && /"exists"\s*:\s*false/.test(corpo))) return false
    } catch (e) {
      console.error('❌ aviso de queda falhou:', e instanceof Error ? e.message : String(e))
      return false
    }
  }
  return false
}
