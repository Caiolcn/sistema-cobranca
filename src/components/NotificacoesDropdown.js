import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'

const TIPOS = {
  pagamento: { icon: 'fluent:money-20-regular', cor: 'var(--color-brand-fill)', bg: 'var(--mensalli-green-50)' },
  lead: { icon: 'fluent:person-add-20-regular', cor: 'var(--info-700)', bg: 'var(--info-50)' },
  cadastro: { icon: 'mdi:file-document-edit-outline', cor: 'var(--warning-700)', bg: 'var(--warning-50)' },
  agendamento: { icon: 'fluent:calendar-20-regular', cor: 'var(--info-500)', bg: 'var(--info-50)' },
  vencendo: { icon: 'fluent:alert-20-regular', cor: 'var(--warning-700)', bg: 'var(--warning-50)' },
  atrasada: { icon: 'fluent:error-circle-20-regular', cor: 'var(--danger-500)', bg: 'var(--danger-50)' },
  evasao: { icon: 'mdi:shield-alert-outline', cor: 'var(--danger-700)', bg: 'var(--danger-50)' },
  novidade: { icon: 'material-symbols:campaign-outline-rounded', cor: 'var(--info-700)', bg: 'var(--info-50)' },
  venda: { icon: 'mdi:storefront-outline', cor: 'var(--color-brand-fill)', bg: 'var(--mensalli-green-50)' },
}

// 📢 Changelog do produto no sino. Antes era um array hardcoded aqui — e por
// isso ficou parado em 03/06/2026: publicar exigia deploy. Agora vem da tabela
// public.novidades, a mesma que alimenta a barra da Home (NovidadesPainel), e
// o admin publica pelo /admin > Novidades.
//
// Só as recentes entram no sino: o histórico completo é papel da barra da Home.
// O "lido" aqui continua sendo o carimbo de tempo do localStorage (o sino mistura
// pagamento, lead, evasão...), então uma novidade já vista na barra ainda pode
// acender o sino uma vez. É barulho de uma volta só, não vale duas contabilidades.
const DIAS_NOVIDADE_NO_SINO = 90

const storageKey = (userId) => `mensalli_notif_last_read_${userId}`

export function getLastRead(userId) {
  return localStorage.getItem(storageKey(userId)) || '1970-01-01T00:00:00Z'
}

export function setLastReadNow(userId) {
  localStorage.setItem(storageKey(userId), new Date().toISOString())
}

const fmtValor = (v) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(parseFloat(v || 0))

const fmtDataBr = (iso) => {
  if (!iso) return ''
  const [y, m, d] = String(iso).split('-')
  return `${d}/${m}/${y}`
}

const VAZIO = Promise.resolve({ data: [] })

// `apenasNovasDesde` (contador do sino): pula as buscas cujos itens têm carimbo
// fixo do dia e por isso não podem estar depois do último "lido". Evasão carimba
// hojeIni, atrasada carimba o vencimento (< hoje) e "vence hoje" carimba 08:00 —
// depois que a pessoa abriu o sino uma vez no dia, nenhum deles acende o contador,
// mas o Radar (a busca mais pesada) rodava a cada 2 min em toda aba aberta.
export async function carregarNotificacoes(userId, { apenasNovasDesde } = {}) {
  if (!userId) return []
  const agora = new Date()
  const hojeStr = agora.toISOString().split('T')[0]
  const hojeIni = `${hojeStr}T00:00:00`

  const desdeNovidade = new Date(agora.getTime() - DIAS_NOVIDADE_NO_SINO * 86400000).toISOString()

  const pularFixosDoDia = !!apenasNovasDesde && apenasNovasDesde >= hojeIni
  const pularVencendo = !!apenasNovasDesde && apenasNovasDesde >= `${hojeStr}T08:00:00`

  const [pgRes, leadRes, agRes, vencRes, atrRes, radarRes, novRes, cadRes, vendaRes] = await Promise.all([
    supabase
      .from('mensalidades')
      .select('id, valor, data_pagamento, devedores(nome)')
      .eq('user_id', userId)
      .eq('status', 'pago')
      .gte('data_pagamento', hojeStr)
      .order('data_pagamento', { ascending: false })
      .limit(10),
    supabase
      .from('leads')
      .select('id, nome, telefone, origem, created_at')
      .eq('user_id', userId)
      .gte('created_at', hojeIni)
      .order('created_at', { ascending: false })
      .limit(10),
    supabase
      .from('agendamentos')
      .select('id, data, horario, created_at, devedores(nome)')
      .eq('user_id', userId)
      .gte('created_at', hojeIni)
      .order('created_at', { ascending: false })
      .limit(10),
    pularVencendo ? VAZIO : supabase
      .from('mensalidades')
      .select('id, valor, data_vencimento, devedores(nome)')
      .eq('user_id', userId)
      .in('status', ['pendente', 'atrasado'])
      .eq('data_vencimento', hojeStr)
      .limit(10),
    pularFixosDoDia ? VAZIO : supabase
      .from('mensalidades')
      .select('id, valor, data_vencimento, devedores(nome)')
      .eq('user_id', userId)
      .in('status', ['pendente', 'atrasado'])
      .lt('data_vencimento', hojeStr)
      .order('data_vencimento', { ascending: false })
      .limit(10),
    pularFixosDoDia ? VAZIO : supabase
      .from('vw_radar_evasao')
      .select('devedor_id, nome, score_total, dias_sem_aparecer, dias_atraso')
      .eq('user_id', userId)
      .gte('score_total', 50)
      .order('score_total', { ascending: false })
      .limit(5),
    supabase
      .from('novidades')
      .select('id, titulo, resumo, tag, publicado_em, cta_rota')
      .eq('ativo', true)
      .lte('publicado_em', agora.toISOString())
      .gte('publicado_em', desdeNovidade)
      .order('publicado_em', { ascending: false })
      .limit(10),
    // Fichas enviadas pelo link de cadastro, ainda aguardando aprovação
    supabase
      .from('devedores')
      .select('id, nome, created_at')
      .eq('user_id', userId)
      .eq('origem', 'autocadastro')
      .eq('experimental', true)
      .or('lixo.is.null,lixo.eq.false')
      .gte('created_at', hojeIni)
      .order('created_at', { ascending: false })
      .limit(10),
    // Vendas da Loja (Mensalli Vendas) pagas hoje. Se a tabela ainda não existe,
    // o PostgREST devolve erro e data=null; o loop abaixo só ignora.
    supabase
      .from('loja_pedidos')
      .select('id, nome, item_nome, variacao, valor, status, pago_em')
      .eq('user_id', userId)
      .in('status', ['pago', 'turma_pendente', 'aguardando_retirada', 'concluido', 'retirado'])
      .gte('pago_em', hojeIni)
      .order('pago_em', { ascending: false })
      .limit(10),
  ])

  const itens = []

  for (const v of vendaRes?.data || []) {
    const pend = v.status === 'turma_pendente' ? ' · falta escolher turma' : v.status === 'aguardando_retirada' ? ' · aguardando retirada' : ''
    itens.push({
      tipo: 'venda',
      id: `vd-${v.id}`,
      titulo: `${v.nome || 'Aluno'} comprou ${v.item_nome}${v.variacao ? ` (${v.variacao})` : ''}`,
      sub: `Loja · ${fmtValor(v.valor)}${pend}`,
      timestamp: v.pago_em,
      link: '/app/marketing?aba=loja',
    })
  }

  for (const m of pgRes.data || []) {
    itens.push({
      tipo: 'pagamento',
      id: `p-${m.id}`,
      titulo: `${m.devedores?.nome || 'Cliente'} pagou ${fmtValor(m.valor)}`,
      sub: 'Pagamento confirmado hoje',
      timestamp: `${m.data_pagamento}T12:00:00`,
      link: '/app/financeiro?status=pago',
    })
  }
  for (const l of leadRes.data || []) {
    itens.push({
      tipo: 'lead',
      id: `l-${l.id}`,
      titulo: `Novo lead: ${l.nome || l.telefone || 'Sem nome'}`,
      sub: l.origem === 'bot_whatsapp' ? 'Bot WhatsApp' : (l.origem || 'Manual'),
      timestamp: l.created_at,
      // Experimental do agendamento também está na fila de aprovação de Alunos
      link: l.origem === 'agendamento' ? '/app/clientes?aprovacao=1' : '/app/crm',
    })
  }
  for (const c of cadRes.data || []) {
    itens.push({
      tipo: 'cadastro',
      id: `cad-${c.id}`,
      titulo: `Novo cadastro: ${c.nome}`,
      sub: 'Pelo link de cadastro · aguardando aprovação',
      timestamp: c.created_at,
      link: '/app/clientes?aprovacao=1',
    })
  }
  for (const a of agRes.data || []) {
    itens.push({
      tipo: 'agendamento',
      id: `a-${a.id}`,
      titulo: `${a.devedores?.nome || 'Aluno'} agendou aula`,
      sub: `${fmtDataBr(a.data)}${a.horario ? ' · ' + a.horario : ''}`,
      timestamp: a.created_at,
      link: '/app/horarios',
    })
  }
  for (const m of vencRes.data || []) {
    itens.push({
      tipo: 'vencendo',
      id: `v-${m.id}`,
      titulo: `${m.devedores?.nome || 'Cliente'} vence hoje`,
      sub: fmtValor(m.valor),
      timestamp: `${m.data_vencimento}T08:00:00`,
      link: '/app/financeiro',
    })
  }
  for (const m of atrRes.data || []) {
    itens.push({
      tipo: 'atrasada',
      id: `at-${m.id}`,
      titulo: `${m.devedores?.nome || 'Cliente'} em atraso`,
      sub: `${fmtValor(m.valor)} · venceu ${fmtDataBr(m.data_vencimento)}`,
      timestamp: `${m.data_vencimento}T08:00:00`,
      link: '/app/financeiro?inadimplente=true',
    })
  }
  for (const r of radarRes.data || []) {
    const motivos = []
    if (r.dias_sem_aparecer > 7 && r.dias_sem_aparecer < 999) motivos.push(`${r.dias_sem_aparecer}d sem vir`)
    if (r.dias_atraso > 0) motivos.push(`${r.dias_atraso}d atraso`)
    itens.push({
      tipo: 'evasao',
      id: `ev-${r.devedor_id}`,
      titulo: `${r.nome || 'Aluno'} em risco de evasão`,
      sub: `Score ${r.score_total}${motivos.length ? ' · ' + motivos.join(', ') : ''}`,
      timestamp: hojeIni,
      link: '/app/clientes?aba=radar',
    })
  }

  for (const n of novRes.data || []) {
    itens.push({
      tipo: 'novidade',
      id: `nov-${n.id}`,
      titulo: n.titulo,
      sub: n.resumo,
      tag: n.tag,
      timestamp: n.publicado_em,
      // Sem rota o item existe só pra informar — o sino não navega pra lugar nenhum.
      link: n.cta_rota || undefined,
    })
  }

  return itens.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
}

export async function contarNaoLidas(userId) {
  const lastRead = getLastRead(userId)
  const itens = await carregarNotificacoes(userId, { apenasNovasDesde: lastRead })
  return itens.filter((i) => String(i.timestamp) > lastRead).length
}

export default function NotificacoesDropdown({ userId, onClose, onMarcarLidos }) {
  const navigate = useNavigate()
  const [itens, setItens] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelado = false
    if (!userId) return
    carregarNotificacoes(userId).then((data) => {
      if (cancelado) return
      setItens(data)
      setLoading(false)
      setLastReadNow(userId)
      if (onMarcarLidos) onMarcarLidos()
    })
    return () => {
      cancelado = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  return (
    <div
      style={{
        position: 'absolute',
        top: 'calc(100% + 8px)',
        right: 0,
        width: 'min(380px, calc(100vw - 24px))',
        maxHeight: '480px',
        backgroundColor: 'var(--neutral-0)',
        borderRadius: 'var(--radius-xl)',
        border: '1px solid var(--neutral-200)',
        boxShadow: 'var(--shadow-lg)',
        zIndex: 202,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid var(--neutral-100)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <h2 style={{ margin: 0, fontSize: '14px', fontWeight: '700', color: 'var(--color-text-primary)' }}>Notificações</h2>
        <div style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>Hoje</div>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '6px' }}>
        {loading && (
          <div role="status" style={{ padding: '24px', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '13px' }}>
            Carregando...
          </div>
        )}
        {!loading && itens.length === 0 && (
          <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--color-text-muted)' }}>
            <Icon icon="fluent:alert-off-20-regular" width="36" height="36" />
            <div style={{ fontSize: '13px', marginTop: '8px' }}>
              Nenhuma notificação por enquanto
            </div>
          </div>
        )}
        {!loading &&
          itens.map((item) => {
            const tipo = TIPOS[item.tipo]
            const isNovidade = item.tipo === 'novidade'
            const Linha = isNovidade ? 'div' : 'button'
            return (
              <Linha
                key={item.id}
                type={isNovidade ? undefined : 'button'}
                onClick={() => {
                  if (isNovidade) return
                  navigate(item.link)
                  onClose()
                }}
                style={{
                  display: 'flex',
                  gap: '12px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-lg)',
                  width: '100%',
                  border: 'none',
                  background: 'transparent',
                  textAlign: 'left',
                  font: 'inherit',
                  cursor: isNovidade ? 'default' : 'pointer',
                  transition: 'background-color 0.15s',
                }}
                onMouseEnter={(e) => { if (!isNovidade) e.currentTarget.style.backgroundColor = 'var(--neutral-50)' }}
                onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
              >
                <div
                  style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: 'var(--radius-lg)',
                    backgroundColor: tipo.bg,
                    color: tipo.cor,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Icon icon={tipo.icon} width="20" height="20" />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '13px',
                      fontWeight: '600',
                      color: 'var(--color-text-primary)',
                      overflow: 'hidden',
                      textOverflow: isNovidade ? 'clip' : 'ellipsis',
                      whiteSpace: isNovidade ? 'normal' : 'nowrap',
                    }}
                  >
                    {isNovidade && item.tag && (
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: '700',
                          color: 'var(--info-700)',
                          background: 'var(--info-100)',
                          borderRadius: '20px',
                          padding: '1px 8px',
                          flexShrink: 0,
                        }}
                      >
                        {item.tag}
                      </span>
                    )}
                    {item.titulo}
                  </div>
                  <div
                    style={{
                      fontSize: '12px',
                      color: 'var(--color-text-muted)',
                      marginTop: '1px',
                      whiteSpace: isNovidade ? 'normal' : 'nowrap',
                      overflow: isNovidade ? 'visible' : 'hidden',
                      textOverflow: isNovidade ? 'clip' : 'ellipsis',
                      lineHeight: isNovidade ? '1.4' : 'normal',
                    }}
                  >
                    {item.sub}
                  </div>
                </div>
              </Linha>
            )
          })}
      </div>
    </div>
  )
}
