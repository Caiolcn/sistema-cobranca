import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../supabaseClient'

/* ============================================================
   useGatewayMensalli — por onde a conta LOGADA paga a assinatura

   meu_gateway_mensalli (banco) devolve:
     gateway          'asaas' | 'mercadopago' (asaas_ativo global ou conta de teste)
     cartao_mp_ativo  cartão recorrente ainda ativo no Mercado Pago
     cartao_asaas     { status, valor, plano, proxima_cobranca } ou null
     tem_documento    CPF/CNPJ válido na conta (o Asaas exige)

   Enquanto carrega, `gateway` é null: a tela não oferece pagamento.
   ============================================================ */

export default function useGatewayMensalli(userId) {
  const [info, setInfo] = useState(null)
  const [tentativa, setTentativa] = useState(0)

  useEffect(() => {
    if (!userId) return
    let cancelado = false
    supabase.rpc('meu_gateway_mensalli').then(({ data, error }) => {
      if (cancelado) return
      if (error) {
        console.error('Não consegui saber o meio de pagamento da conta:', error.message)
        // Sem a resposta, vale o caminho de sempre (Mercado Pago)
        setInfo({ gateway: 'mercadopago', cartao_mp_ativo: false, cartao_asaas: null, tem_documento: false })
        return
      }
      setInfo(data || null)
    })
    return () => { cancelado = true }
  }, [userId, tentativa])

  const recarregar = useCallback(() => setTentativa((n) => n + 1), [])

  return {
    gateway: info?.gateway || null,
    cartaoMpAtivo: !!info?.cartao_mp_ativo,
    cartaoAsaas: info?.cartao_asaas || null,
    temDocumento: !!info?.tem_documento,
    recarregar,
  }
}
