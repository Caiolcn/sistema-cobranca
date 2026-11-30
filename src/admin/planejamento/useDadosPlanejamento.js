import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../../supabaseClient'

/* ============================================================
   Carga própria do painel de planejamento: o que NÃO vem da vw_admin_contas.

     - meta_ads_gasto        gasto diário do Meta no ano
     - organico_*            seguidores, posts publicados e calendário

   Contas e pagamentos chegam pelo contexto da <SecaoCRM> (useAdminContas),
   então trocar de Visão Geral para Planejamento não recarrega a base.
   Cada bloco falha sozinho: sem Instagram conectado, o resto continua de pé.
   ============================================================ */

const hojeISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function useDadosPlanejamento(ano) {
  const [gasto, setGasto] = useState([])
  const [gastoAtualizadoEm, setGastoAtualizadoEm] = useState(null)
  const [midias, setMidias] = useState([])
  const [diario, setDiario] = useState([])
  const [proximosPosts, setProximosPosts] = useState([])
  const [marca, setMarca] = useState(null)
  const [carregando, setCarregando] = useState(true)
  const [sincronizando, setSincronizando] = useState(false)
  const [aviso, setAviso] = useState(null)

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      await supabase.auth.getSession()

      const gastoRes = await supabase
        .from('meta_ads_gasto')
        .select('data, gasto, atualizado_em')
        .gte('data', `${ano}-01-01`)
        .lte('data', `${ano}-12-31`)
        .limit(20000)
      const linhas = gastoRes.data || []
      setGasto(linhas)
      setGastoAtualizadoEm(linhas.reduce((max, l) => (l.atualizado_em > max ? l.atualizado_em : max), '') || null)

      // Sem token_segredo: o painel só precisa saber qual marca é.
      const marcasRes = await supabase
        .from('organico_marcas').select('id, slug, nome, ig_username')
        .eq('ativo', true).order('criado_em')
      const marcas = marcasRes.data || []
      const m = marcas.find(x => (x.slug || '').includes('mensalli')) || marcas[0] || null
      setMarca(m)

      if (m) {
        const [midiasRes, diarioRes, postsRes] = await Promise.all([
          supabase.from('organico_ig_midias')
            .select('ig_media_id, publicado_em, legenda, permalink, media_product_type, views, alcance, interacoes')
            .eq('marca_id', m.id)
            .gte('publicado_em', `${ano}-01-01`).lt('publicado_em', `${ano + 1}-01-01`)
            .order('publicado_em', { ascending: false }).limit(2000),
          supabase.from('organico_conta_diaria')
            .select('data, seguidores, novos_seguidores')
            .eq('marca_id', m.id).order('data', { ascending: false }).limit(62),
          supabase.from('organico_posts')
            .select('id, titulo, tipo, data_planejada, hora_planejada, aprovado_em, postado_em')
            .eq('marca_id', m.id).gte('data_planejada', hojeISO())
            .order('data_planejada').order('hora_planejada').limit(12),
        ])
        setMidias(midiasRes.data || [])
        setDiario(diarioRes.data || [])
        setProximosPosts(postsRes.data || [])
      } else {
        setMidias([]); setDiario([]); setProximosPosts([])
      }
    } catch (e) {
      console.error('Erro ao carregar o planejamento:', e)
    } finally {
      setCarregando(false)
    }
  }, [ano])

  useEffect(() => { carregar() }, [carregar])

  // Mesmo botão do Financeiro: puxa os últimos 90 dias de gasto do Meta.
  const sincronizarGasto = useCallback(async () => {
    setSincronizando(true)
    setAviso(null)
    try {
      const { error } = await supabase.functions.invoke('meta-ads-sync', { body: { dias: 90 } })
      if (error) throw error
      await carregar()
    } catch (e) {
      setAviso('Não deu para atualizar o gasto do Meta agora. Tente de novo em alguns minutos.')
    } finally {
      setSincronizando(false)
    }
  }, [carregar])

  return {
    gasto, gastoAtualizadoEm, midias, diario, proximosPosts, marca,
    carregando, sincronizando, aviso, sincronizarGasto, recarregar: carregar,
  }
}
