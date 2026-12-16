import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../../supabaseClient'
import { FAIXAS_ALUNOS } from '../../onboarding/onboardingDados'
import { tempoDesde } from './utils'

// Lista de prioridade do onboarding novo: conta em teste que respondeu "mais
// de 50 alunos" na tela 0. É quem vale a pena a gente montar a conta (pedir a
// lista e cadastrar). Entra a partir da resposta, sai quando paga, cancela ou
// passa de 14 dias.
const FAIXAS_PRIORIDADE = ['51_150', 'mais_150']
const DIAS_NA_LISTA = 14

const tituloFaixa = (v) => FAIXAS_ALUNOS.find((f) => f.value === v)?.titulo || v

const linkWhatsApp = (telefone) => {
  let n = String(telefone || '').replace(/\D/g, '')
  if (!n) return null
  if (n.length === 10 || n.length === 11) n = '55' + n
  return `https://wa.me/${n}`
}

export default function PrioridadeMontagem() {
  const [contas, setContas] = useState(null)

  useEffect(() => {
    let cancelado = false
    ;(async () => {
      const desde = new Date(Date.now() - DIAS_NA_LISTA * 86400000).toISOString()
      const { data, error } = await supabase
        .from('usuarios')
        .select('id, nome_completo, nome_empresa, telefone, created_at, onboarding_faixa_alunos')
        .in('onboarding_faixa_alunos', FAIXAS_PRIORIDADE)
        .gte('created_at', desde)
        .is('virou_pagante_em', null)
        .is('cancelado_em', null)
        .neq('role', 'admin')
        .order('created_at', { ascending: false })
        .limit(50)
      if (cancelado) return
      if (error) {
        console.error('[admin] prioridade de montagem', error.message)
        setContas([])
        return
      }
      // Quantos alunos já tem (poucas contas: uma contagem por conta)
      const comAlunos = await Promise.all((data || []).map(async (c) => {
        const { count } = await supabase.from('devedores').select('id', { count: 'exact', head: true })
          .eq('user_id', c.id).or('lixo.is.null,lixo.eq.false')
        return { ...c, alunos: count || 0 }
      }))
      if (!cancelado) setContas(comAlunos)
    })()
    return () => { cancelado = true }
  }, [])

  if (!contas || contas.length === 0) return null

  return (
    <div style={{ marginBottom: '22px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', margin: '0 0 10px' }}>
        <Icon icon="mdi:star-outline" width="18" color="#2E7D32" />
        <h2 style={{ fontSize: '15px', margin: 0, color: '#0f172a' }}>
          {contas.length} conta(s) com mais de 50 alunos para montar
        </h2>
      </div>
      {contas.map((c) => {
        const wa = linkWhatsApp(c.telefone)
        return (
          <div key={c.id} style={{
            border: '1px solid #e2e8f0', borderLeft: '4px solid #2E7D32',
            borderRadius: '10px', padding: '12px 14px', backgroundColor: '#fff', marginBottom: '10px',
            display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
          }}>
            <div style={{ flex: 1, minWidth: '180px' }}>
              <strong style={{ fontSize: '14px', color: '#0f172a' }}>
                {c.nome_empresa || c.nome_completo || 'Sem nome'}
              </strong>
              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                {tituloFaixa(c.onboarding_faixa_alunos)} · {c.alunos} cadastrado(s) · criou {tempoDesde(c.created_at)}
              </div>
            </div>
            {wa && (
              <a href={wa} target="_blank" rel="noreferrer" style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px',
                fontWeight: 600, color: '#2E7D32', textDecoration: 'none',
                border: '1px solid #2E7D32', borderRadius: '8px', padding: '6px 10px',
              }}>
                <Icon icon="mdi:whatsapp" width="16" /> Chamar
              </a>
            )}
          </div>
        )
      })}
    </div>
  )
}
