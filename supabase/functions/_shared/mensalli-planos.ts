// Planos da assinatura do Mensalli (o que o cliente paga ao Mensalli).
//
// PREÇO NÃO MORA AQUI. Desde o reajuste de jan/2027 existem duas tabelas
// convivendo (2025: 49,90/99,90/149,90 · 2027: 69,90/129,90/199,90) e quem
// sabe a tabela de cada conta e a data da virada é o banco:
//   mensalli_cotacao(user_id, plano) → { plano, tabela, valor, motivo }
// (ver sql-precos-duas-tabelas.sql). Assim o valor muda sozinho em 01/01,
// sem deploy, e o Pix, o cartão e o lembrete do WhatsApp cobram o mesmo número.
//
// O PLANO também não sai mais do valor pago: sai da referência (o JSON do
// Pix, a linha da assinatura no nosso banco). O "plano pelo valor" ficou só
// como último recurso para assinatura criada fora do sistema.

export const PLANOS_MENSALLI = ['starter', 'pro', 'premium'] as const

// Limite de mensagens por mês. Mesmos números de ativar_assinatura_usuario e
// planos_sistema.
export const LIMITE_POR_PLANO: Record<string, number> = { starter: 200, pro: 600, premium: 3000 }

export function planoValido(plano: unknown): string | null {
  const p = String(plano ?? '').trim().toLowerCase()
  return (PLANOS_MENSALLI as readonly string[]).includes(p) ? p : null
}

// ÚLTIMO RECURSO — só quando não existe referência nenhuma (link de cartão
// criado à mão no painel do MP, sem linha em assinaturas_mercadopago).
// As faixas acertam as duas tabelas: 49,90/69,90 → starter;
// 99,90/129,90 → pro; 149,90/199,90 → premium.
export function planoPorValorSemReferencia(valor: number): string {
  if (valor >= 149) return 'premium'
  if (valor >= 99) return 'pro'
  return 'starter'
}

// external_reference do Pix do checkout: JSON { user_id, plano, tipo, tabela }.
// A assinatura de cartão manda só o user_id (string) — aí não há plano nela.
function lerReferencia(ref: unknown): Record<string, unknown> | null {
  if (!ref || typeof ref !== 'string') return null
  try {
    const obj = JSON.parse(ref)
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

export function planoDaReferencia(ref: unknown): string | null {
  return planoValido(lerReferencia(ref)?.plano)
}

export function tabelaDaReferencia(ref: unknown): string | null {
  const t = String(lerReferencia(ref)?.tabela ?? '')
  return /^[0-9]{4}$/.test(t) ? t : null
}

export type Cotacao = { plano: string; tabela: string; valor: number; motivo: string }

// Quanto ESSA conta paga por ESSE plano (vazio = plano atual da conta).
// `admin` = cliente Supabase com service_role.
export async function cotarPlano(admin: any, userId: string, plano?: string | null): Promise<Cotacao> {
  const { data, error } = await admin.rpc('mensalli_cotacao', {
    p_user_id: userId,
    p_plano: plano ?? null,
  })
  if (error) throw new Error('Não consegui calcular o valor do plano: ' + error.message)
  const linha = Array.isArray(data) ? data[0] : data
  const valor = Number(linha?.valor)
  if (!linha || !Number.isFinite(valor) || valor <= 0) throw new Error('Valor do plano não encontrado')
  return { plano: linha.plano, tabela: linha.tabela, valor, motivo: linha.motivo }
}

// Chamar ANTES de gravar o plano novo na conta, quando um pagamento é aprovado:
//   - conta sem tabela ganha a tabela que pagou;
//   - conta na tabela antiga que pagou upgrade na tabela nova passa para a nova.
// tabelaPaga = a que foi cobrada (referência do Pix ou
// assinaturas_mercadopago.tabela_preco no cartão); null = não se sabe e o
// banco decide pela regra.
// paymentId = o pagamento sendo processado, quando ele JÁ foi gravado como
// aprovado: o banco o ignora ao perguntar "esta conta já pagou antes?" (sem
// isso todo cliente novo pareceria ex-cliente e cairia na tabela nova).
// Falha aqui não pode impedir a renovação de quem pagou: só registra no log.
export async function aplicarTabelaDoPagamento(
  admin: any, userId: string, plano: string, tabelaPaga: string | null, paymentId: string | null = null,
): Promise<string | null> {
  const { data, error } = await admin.rpc('mensalli_aplicar_tabela_paga', {
    p_user_id: userId,
    p_plano_novo: plano,
    p_tabela_paga: tabelaPaga,
    p_payment_id: paymentId,
  })
  if (error) {
    console.error(`⚠️ mensalli_aplicar_tabela_paga falhou para ${userId}:`, error.message)
    return null
  }
  if (data && data !== 'sem_mudanca') console.log(`🏷️ Tabela de preço de ${userId}: ${data}`)
  return data ?? null
}
