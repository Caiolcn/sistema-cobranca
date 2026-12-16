// Telefone que já tem outra conta no Mensalli.
// ---------------------------------------------------------------------------
// POR QUE (16/12/2026)
// A boas-vindas (signup-boas-vindas) e o toque de 24h (trial-avisos, bv24_*)
// travam por CONTA. Quem abre uma segunda conta com o mesmo telefone -- um
// cliente pagante criando o segundo projeto, ou alguém que refez o cadastro --
// levava uma boas-vindas por conta e ainda o "faltam 2 passos" na conta que
// ficou vazia. Caso real: o mesmo telefone abriu 2 contas em 3 minutos em
// 15/12 e já tinha uma conta pagante desde 30/10.
//
// Quem já tem conta com esse telefone conhece o Mensalli: a mensagem
// automática de quem acabou de chegar não é pra ele.
//
// COMO COMPARA
// Mesma chave do tel_chave() do banco: DDD + 8 últimos dígitos (cobre com e
// sem o 9, com e sem 55, com ou sem máscara). A busca no banco filtra pelos 4
// últimos dígitos, que ficam juntos em qualquer máscara comum ("98835-7801"),
// e a comparação final é feita aqui.

// deno-lint-ignore no-explicit-any
type Cliente = any

export function chaveTelefone(tel: string | null | undefined): string | null {
  let d = String(tel || '').replace(/\D/g, '')
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.substring(2)
  if (d.length < 10) return null
  return d.substring(0, 2) + d.substring(d.length - 8)
}

// true = existe OUTRA conta (id diferente) com o mesmo telefone.
// Em erro de consulta devolve false: na dúvida, segue o fluxo de sempre.
export async function telefoneTemOutraConta(
  supabase: Cliente,
  userId: string,
  telefone: string | null | undefined,
): Promise<boolean> {
  const chave = chaveTelefone(telefone)
  if (!chave) return false

  const { data, error } = await supabase
    .from('usuarios')
    .select('id, telefone')
    .neq('id', userId)
    .like('telefone', `%${chave.slice(-4)}`)
    .limit(50)
  if (error) {
    console.error('[telefone-outra-conta] consulta falhou:', error.message)
    return false
  }
  return (data || []).some((u: { telefone: string | null }) => chaveTelefone(u.telefone) === chave)
}
