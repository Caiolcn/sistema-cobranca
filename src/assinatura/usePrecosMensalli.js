import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../supabaseClient'
import { normalizarPlano } from '../planosMensalli'

/* ============================================================
   usePrecosMensalli — quanto a conta paga por cada plano

   Desde o reajuste de jan/2027 existem duas tabelas convivendo
   (2025: 49,90 / 99,90 / 149,90 · 2027: 69,90 / 129,90 / 199,90). Quem
   decide a tabela de cada conta é o banco (ver sql-precos-duas-tabelas.sql):
   cliente antigo em dia fica na antiga; cliente novo, upgrade e ex-cliente
   que volta vão para a nova; tudo vira sozinho na data, sem deploy.

   Tela de conta logada NUNCA mostra preço que não veio do banco: enquanto a
   cotação não chega, `precoDe` devolve null (a tela mostra "carregando");
   se falhar, `erro` vem preenchido e `tentarDeNovo` busca de novo.

   contaVista: quando o admin está "vendo como" um cliente, a cotação é a
   dessa conta (admin_cotacao_mensalli, que confere is_admin no banco).

   Uso:
     const { precoDe, carregando, erro, tentarDeNovo } = usePrecosMensalli(userId, contaVista)
     precoDe('pro')  → número, ou null enquanto não chegou
   ============================================================ */

export default function usePrecosMensalli(userId, contaVista = null) {
  const [cotacao, setCotacao] = useState(null)
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [tentativa, setTentativa] = useState(0)

  useEffect(() => {
    if (!userId) return
    let cancelado = false
    setCarregando(true)
    setErro(null)
    const pedido = contaVista
      ? supabase.rpc('admin_cotacao_mensalli', { p_user_id: contaVista })
      : supabase.rpc('minha_cotacao_mensalli')
    pedido.then(({ data, error }) => {
      if (cancelado) return
      if (error || !data?.planos) {
        console.error('Não consegui buscar o preço do plano:', error?.message || 'resposta vazia')
        setCotacao(null)
        setErro('Não consegui carregar o valor do seu plano.')
      } else {
        setCotacao(data)
      }
      setCarregando(false)
    })
    return () => { cancelado = true }
  }, [userId, contaVista, tentativa])

  const precoDe = useCallback((plano) => {
    const valor = Number(cotacao?.planos?.[normalizarPlano(plano)]?.valor)
    return Number.isFinite(valor) && valor > 0 ? valor : null
  }, [cotacao])

  const tentarDeNovo = useCallback(() => setTentativa((n) => n + 1), [])

  return { cotacao, precoDe, carregando, erro, tentarDeNovo }
}
