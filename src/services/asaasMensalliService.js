import { supabase } from '../supabaseClient'

/* ============================================================
   asaasMensalliService — assinatura do Mensalli paga pelo Asaas DO MENSALLI
   (não é o Asaas dos alunos). Valor e tabela sempre vêm do servidor
   (mensalli_cotacao); daqui só sai a escolha (Pix/cartão, plano) e, quando a
   conta ainda não tem, o CPF/CNPJ.
   ============================================================ */

async function chamar(funcao, body) {
  const { data, error } = await supabase.functions.invoke(funcao, { body })
  if (error) {
    let msg = error.message
    try { msg = (await error.context.json()).error || msg } catch { /* sem corpo */ }
    const e = new Error(msg)
    e.codigo = msg
    throw e
  }
  if (data?.error) {
    const e = new Error(data.error)
    e.codigo = data.error
    throw e
  }
  return data
}

export const asaasMensalliService = {
  // { forma: 'pix' | 'cartao', plano?, cpf_cnpj? }
  pagar: (dados) => chamar('assinatura-asaas-pagar', dados),
  trocarPlano: (plano) => chamar('assinatura-asaas-alterar', { acao: 'trocar_plano', plano }),
  cancelar: () => chamar('assinatura-asaas-alterar', { acao: 'cancelar' }),

  async meusPagamentos(userId) {
    if (!userId) return []
    const { data, error } = await supabase
      .from('pagamentos_saas')
      .select('id, asaas_payment_id, forma, valor, status, vencimento, pago_em, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
    if (error) {
      console.error('Erro ao buscar pagamentos do Asaas:', error.message)
      return []
    }
    return data || []
  },

  async statusDoPagamento(asaasPaymentId) {
    const { data } = await supabase
      .from('pagamentos_saas')
      .select('status')
      .eq('asaas_payment_id', String(asaasPaymentId))
      .maybeSingle()
    return data?.status || null
  },
}

export const STATUS_PAGO_ASAAS = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']
