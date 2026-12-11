import { useState, useEffect, useCallback } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import { useUser } from '../contexts/UserContext'
import { useUserPlan } from '../hooks/useUserPlan'
import useWindowSize from '../hooks/useWindowSize'
import whatsappService from '../services/whatsappService'
import { showToast } from '../Toast'
import SearchInput from '../design-system/components/SearchInput'
import Select from '../design-system/components/Select'
import Button from '../design-system/components/Button'
import Card from '../design-system/components/Card'
import Badge from '../design-system/components/Badge'
import Chips from '../design-system/components/Chips'
import Modal from '../design-system/components/Modal'
import Textarea from '../design-system/components/Textarea'
import EmptyState from '../design-system/components/EmptyState'

const FAIXAS = [
  { key: 'critico', label: 'Crítico', min: 70, max: 100, cor: 'var(--danger-500)', bg: 'var(--danger-50)', badge: 'danger', icon: 'solar:danger-triangle-linear' },
  { key: 'alto', label: 'Alto', min: 50, max: 69, cor: 'var(--warning-700)', bg: 'var(--warning-50)', badge: 'warning', icon: 'solar:danger-circle-linear' },
  { key: 'atencao', label: 'Atenção', min: 30, max: 49, cor: 'var(--info-700)', bg: 'var(--info-50)', badge: 'info', icon: 'solar:eye-linear' },
  { key: 'baixo', label: 'Baixo', min: 0, max: 29, cor: 'var(--color-brand-fill)', bg: 'var(--mensalli-green-50)', badge: 'success', icon: 'solar:check-circle-linear' }
]

const TEMPLATES = [
  { key: 'financeiro', label: '💰 Financeiro', gerador: (aluno) => {
    const nome = (aluno.nome || '').split(' ')[0]
    return `Oi, ${nome}! Tudo bem? 😊\n\nNotei que sua mensalidade tá pendente — sei que a rotina é corrida! Se precisar de alguma condição especial pra regularizar, me chama aqui que a gente resolve. 💛\n\nQueremos te ver por aqui de novo!`
  }},
  { key: 'saudade', label: '💛 Saudade', gerador: (aluno) => {
    const nome = (aluno.nome || '').split(' ')[0]
    return `Oi, ${nome}! Tudo bem? 💛\n\nSentimos sua falta por aqui! Reservamos um horário especial pra você essa semana. Bora retomar os treinos? 💪\n\nMe conta se mudou alguma coisa, quero te ajudar a encaixar de volta na rotina!`
  }},
  { key: 'feedback', label: '⭐ Feedback', gerador: (aluno) => {
    const nome = (aluno.nome || '').split(' ')[0]
    return `Oi, ${nome}! Tudo bem? 😊\n\nVi que sua última avaliação não foi tão positiva e queria entender melhor. Tem algo que podemos melhorar pra deixar sua experiência mais legal? Sua opinião é muito importante pra gente! 🙏`
  }},
  { key: 'generico', label: '👋 Geral', gerador: (aluno) => {
    const nome = (aluno.nome || '').split(' ')[0]
    return `Oi, ${nome}! Tudo bem? 💛\n\nFaz um tempinho que não te vejo por aqui e queria saber como você tá! Tem novidades te esperando. Bora marcar um horário essa semana? 😊`
  }}
]

// Detecta qual template é o melhor pro aluno baseado no risco dominante
function detectarTemplatePadrao(aluno) {
  if (aluno.score_atraso >= 15) return 'financeiro'
  if (aluno.score_frequencia >= 25 || aluno.score_ausencia >= 18) return 'saudade'
  if (aluno.score_nps >= 7) return 'feedback'
  return 'generico'
}

function gerarMsgRetencao(aluno) {
  const key = detectarTemplatePadrao(aluno)
  const tpl = TEMPLATES.find(t => t.key === key) || TEMPLATES[3]
  return tpl.gerador(aluno)
}

function getFaixa(score) {
  return FAIXAS.find(f => score >= f.min && score <= f.max) || FAIXAS[3]
}

function formatarTelefoneWa(tel) {
  if (!tel) return null
  let t = String(tel).replace(/\D/g, '')
  if (!t.startsWith('55')) t = '55' + t
  return t
}

export default function RadarEvasao({ onAbrirPerfil }) {
  const { userId } = useUser()
  const { isLocked } = useUserPlan()
  const { isMobile, isSmallScreen } = useWindowSize()
  const [loading, setLoading] = useState(true)
  const [alunos, setAlunos] = useState([])
  const [filtroFaixa, setFiltroFaixa] = useState('todos')
  const [busca, setBusca] = useState('')
  const [ordenacao, setOrdenacao] = useState('score') // score | nome | dias | atraso
  const [expandido, setExpandido] = useState(null) // devedor_id do card expandido
  const [tooltip, setTooltip] = useState({ visible: false, x: 0, y: 0, text: '' })
  const [modalMsg, setModalMsg] = useState({ aberto: false, aluno: null, texto: '', enviando: false, templateAtivo: '' })
  const [contatadosHoje, setContatadosHoje] = useState(new Set()) // IDs dos alunos que já receberam msg nessa sessão

  const carregarDados = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('vw_radar_evasao')
        .select('*')
        .eq('user_id', userId)
        .order('score_total', { ascending: false })

      if (error) throw error
      setAlunos(data || [])
    } catch (err) {
      console.error('Erro ao carregar radar:', err)
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => { carregarDados() }, [carregarDados])

  // Gate de plano
  if (isLocked('premium')) {
    return (
      <Card padding="spacious" style={{ maxWidth: '500px', margin: '40px auto', textAlign: 'center' }}>
        <div style={{
          width: '64px', height: '64px', borderRadius: '50%', backgroundColor: 'var(--danger-50)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px auto'
        }}>
          <Icon icon="mdi:shield-alert-outline" width="32" style={{ color: 'var(--danger-700)' }} />
        </div>
        <h2 style={{ margin: '0 0 12px', fontSize: '22px', fontWeight: '700', color: 'var(--color-text-primary)' }}>
          Radar de Evasão
        </h2>
        <p style={{ margin: '0 0 8px', fontSize: '15px', color: 'var(--color-text-secondary)', lineHeight: '1.6' }}>
          Descubra quais alunos estão prestes a cancelar — antes deles saírem.
        </p>
        <p style={{ margin: '0 0 24px', fontSize: '14px', color: 'var(--color-text-muted)' }}>
          Disponível no plano <strong>Premium</strong>.
        </p>
        <Button variant="primary" size="lg" onClick={() => window.location.href = '/app/configuracao?aba=assinatura'}>
          Fazer upgrade
        </Button>
      </Card>
    )
  }

  // Filtrar e ordenar
  const alunosFiltrados = alunos
    .filter(a => {
      if (filtroFaixa !== 'todos') {
        const faixa = getFaixa(a.score_total)
        if (faixa.key !== filtroFaixa) return false
      }
      if (busca) {
        const b = busca.toLowerCase()
        if (!a.nome?.toLowerCase().includes(b) && !a.telefone?.includes(b)) return false
      }
      return true
    })
    .sort((a, b) => {
      switch (ordenacao) {
        case 'nome': return (a.nome || '').localeCompare(b.nome || '')
        case 'dias': return (b.dias_sem_aparecer || 0) - (a.dias_sem_aparecer || 0)
        case 'atraso': return (b.dias_atraso || 0) - (a.dias_atraso || 0)
        default: return b.score_total - a.score_total
      }
    })

  // Contadores por faixa
  const contadores = {
    critico: alunos.filter(a => a.score_total >= 70).length,
    alto: alunos.filter(a => a.score_total >= 50 && a.score_total < 70).length,
    atencao: alunos.filter(a => a.score_total >= 30 && a.score_total < 50).length,
    baixo: alunos.filter(a => a.score_total < 30).length
  }
  const faixaFiltrada = FAIXAS.find(f => f.key === filtroFaixa)

  if (loading) {
    return (
      <div role="status" style={{ textAlign: 'center', padding: '60px 20px' }}>
        <Icon icon="eos-icons:loading" width="40" style={{ color: 'var(--color-text-muted)' }} />
        <p style={{ marginTop: '12px', color: 'var(--color-text-muted)', fontSize: '14px' }}>Analisando seus alunos...</p>
      </div>
    )
  }

  if (alunos.length === 0) {
    return (
      <EmptyState
        icon="mdi:shield-check"
        title="Tudo tranquilo!"
        description="Nenhum aluno ativo com assinatura encontrado, ou todos estão com risco zero."
      />
    )
  }

  return (
    <div>
      {/* Faixas de risco — tocar filtra a lista */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : isSmallScreen ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
        gap: isSmallScreen ? '10px' : '16px',
        marginBottom: '20px'
      }}>
        {FAIXAS.map(f => {
          const qtd = contadores[f.key]
          const ativo = filtroFaixa === f.key
          const total = alunos.length
          const pct = total > 0 ? Math.round((qtd / total) * 100) : 0

          return (
            <button
              type="button"
              key={f.key}
              aria-pressed={ativo}
              onClick={() => setFiltroFaixa(ativo ? 'todos' : f.key)}
              style={{
                padding: '14px 16px',
                border: `1px solid ${ativo ? f.cor : 'var(--neutral-200)'}`,
                borderLeft: `3px solid ${f.cor}`,
                backgroundColor: ativo ? f.bg : 'var(--neutral-0)',
                borderRadius: 'var(--radius-lg)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                cursor: 'pointer',
                textAlign: 'left',
                font: 'inherit',
                color: 'inherit',
                boxShadow: ativo ? 'none' : 'var(--shadow-sm)',
                transition: 'background-color 0.15s, border-color 0.15s'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                  <Icon icon={f.icon} width="16" style={{ color: f.cor }} />
                  {f.label}
                </span>
                <Badge variant={f.badge} size="sm">{pct}%</Badge>
              </div>
              <span style={{ fontSize: '20px', fontWeight: '700', color: 'var(--color-text-primary)' }}>
                {qtd} aluno{qtd !== 1 ? 's' : ''}
              </span>
              <span style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
                Score {f.min}–{f.max}{ativo ? ' · filtrando' : ''}
              </span>
            </button>
          )
        })}
      </div>

      {/* Busca + Ordenação */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <SearchInput
          placeholder="Buscar aluno..."
          value={busca}
          onChange={e => setBusca(e.target.value)}
          style={{ flex: 1, minWidth: '200px' }}
        />
        <Select
          fullWidth={false}
          value={ordenacao}
          onChange={v => setOrdenacao(v || 'score')}
          style={{ width: isSmallScreen ? '100%' : '210px' }}
          options={[
            { value: 'score', label: 'Maior risco' },
            { value: 'dias', label: 'Dias sem aparecer' },
            { value: 'atraso', label: 'Dias em atraso' },
            { value: 'nome', label: 'Nome (A-Z)' },
          ]}
        />
      </div>

      {/* Filtro ativo */}
      {faixaFiltrada && (
        <div style={{
          marginBottom: '12px', fontSize: '13px', color: 'var(--color-text-muted)',
          display: 'flex', alignItems: 'center', gap: '8px'
        }}>
          <span>Filtrando: <strong style={{ color: faixaFiltrada.cor }}>{faixaFiltrada.label}</strong></span>
          <Button variant="ghost" size="xs" icon="mdi:close" onClick={() => setFiltroFaixa('todos')}>
            Limpar
          </Button>
        </div>
      )}

      {/* Lista de alunos */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {alunosFiltrados.length === 0 ? (
          filtroFaixa === 'baixo' ? (
            <EmptyState size="compact" icon="mdi:party-popper" title="Parabéns! 🎉"
              description="Nenhum aluno em risco baixo — todos estão engajados ou precisam de atenção." />
          ) : filtroFaixa === 'critico' || filtroFaixa === 'alto' ? (
            <EmptyState size="compact" icon="mdi:shield-check" title="Tudo tranquilo!"
              description="Nenhum aluno nessa faixa de risco. Continue assim!" />
          ) : (
            <EmptyState size="compact" variant="no-matches" title="Nenhum aluno encontrado com esse filtro." />
          )
        ) : alunosFiltrados.map(aluno => {
          const faixa = getFaixa(aluno.score_total)
          const aberto = expandido === aluno.devedor_id
          const telWa = formatarTelefoneWa(aluno.telefone)
          const contatado = contatadosHoje.has(aluno.devedor_id)
          const alternar = () => setExpandido(aberto ? null : aluno.devedor_id)

          return (
            <Card
              key={aluno.devedor_id}
              padding="none"
              style={{
                border: `1px solid ${aberto ? faixa.cor : 'var(--neutral-200)'}`,
                overflow: 'hidden',
                transition: 'border-color 0.2s'
              }}
            >
              {/* Cabeçalho do aluno (sempre visível); abre e fecha os detalhes */}
              <div
                role="button"
                tabIndex={0}
                aria-expanded={aberto}
                onClick={alternar}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alternar() }
                }}
                style={{
                  padding: isSmallScreen ? '14px' : '16px 20px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  cursor: 'pointer'
                }}
              >
                {/* Score com tooltip flutuante */}
                <div
                  onMouseEnter={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    const text = [
                      aluno.score_frequencia > 0 ? `📉 Frequência: ${aluno.score_frequencia}/35` : null,
                      aluno.score_ausencia > 0 ? `📅 Ausência: ${aluno.score_ausencia}/25` : null,
                      aluno.score_atraso > 0 ? `💰 Atraso: ${aluno.score_atraso}/20` : null,
                      aluno.score_nps > 0 ? `⭐ NPS: ${aluno.score_nps}/10` : null,
                      aluno.score_tempo > 0 ? `🕐 Novato: ${aluno.score_tempo}/10` : null
                    ].filter(Boolean).join('\n') || 'Nenhum fator de risco'
                    setTooltip({ visible: true, x: rect.right + 10, y: rect.top + rect.height / 2, text })
                  }}
                  onMouseLeave={() => setTooltip(prev => ({ ...prev, visible: false }))}
                  aria-label={`Score de risco ${aluno.score_total}`}
                  style={{
                    width: '48px', height: '48px', borderRadius: '50%',
                    backgroundColor: faixa.bg, border: `2px solid ${faixa.cor}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0, cursor: 'help'
                  }}
                >
                  <span style={{ fontSize: '16px', fontWeight: '800', color: faixa.cor }}>
                    {aluno.score_total}
                  </span>
                </div>

                {/* Nome e fatores de risco */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '15px', fontWeight: '600', color: 'var(--color-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {aluno.nome}
                  </div>
                  <div style={{ marginTop: '6px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {contatado && <Badge variant="success" size="sm" icon="mdi:check">Contatado hoje</Badge>}
                    {aluno.score_frequencia > 0 && (
                      <Badge variant={aluno.score_frequencia >= 25 ? 'danger' : 'warning'} size="sm">
                        📉 Freq. caiu {aluno.presencas_14d_anterior > 0 ? Math.round((1 - aluno.presencas_14d / aluno.presencas_14d_anterior) * 100) : 100}%
                      </Badge>
                    )}
                    {aluno.dias_sem_aparecer > 7 && aluno.dias_sem_aparecer < 999 && (
                      <Badge variant={aluno.dias_sem_aparecer > 21 ? 'danger' : 'warning'} size="sm">
                        📅 {aluno.dias_sem_aparecer}d sem vir
                      </Badge>
                    )}
                    {aluno.dias_atraso > 0 && (
                      <Badge variant={aluno.dias_atraso > 15 ? 'danger' : 'warning'} size="sm">
                        💰 {aluno.dias_atraso}d atraso
                      </Badge>
                    )}
                    {aluno.nps_nota !== null && aluno.nps_nota <= 6 && (
                      <Badge variant="warning" size="sm">⭐ NPS {aluno.nps_nota}</Badge>
                    )}
                  </div>
                </div>

                {/* Faixa + ações + seta */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                  {!isMobile && <Badge variant={faixa.badge} size="sm">{faixa.label}</Badge>}

                  {telWa && (
                    <Button
                      variant={contatado ? 'gray' : 'whatsapp'}
                      size="sm"
                      iconOnly
                      icon={contatado ? 'mdi:check' : 'mdi:whatsapp'}
                      aria-label={contatado ? 'Contatado hoje' : 'Enviar mensagem'}
                      title={contatado ? 'Contatado hoje' : 'Enviar mensagem'}
                      onClick={(e) => {
                        e.stopPropagation()
                        const tplKey = detectarTemplatePadrao(aluno)
                        setModalMsg({ aberto: true, aluno, texto: gerarMsgRetencao(aluno), enviando: false, templateAtivo: tplKey })
                      }}
                    />
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    iconOnly
                    icon="mdi:account-outline"
                    aria-label="Ver perfil"
                    title="Ver perfil"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (onAbrirPerfil) onAbrirPerfil(aluno.devedor_id)
                    }}
                  />

                  <Icon icon="mdi:chevron-down" width="20" aria-hidden="true"
                    style={{ color: 'var(--neutral-400)', transform: aberto ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
                </div>
              </div>

              {/* Detalhe expandido */}
              {aberto && (
                <div style={{
                  padding: isSmallScreen ? '0 14px 14px' : '0 20px 20px',
                  borderTop: '1px solid var(--neutral-100)'
                }}>
                  {/* Barra de score visual */}
                  <div style={{ marginTop: '14px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--color-text-muted)', marginBottom: '4px' }}>
                      <span>Risco baixo</span>
                      <span>Risco crítico</span>
                    </div>
                    <div style={{ height: '8px', borderRadius: '4px', backgroundColor: 'var(--neutral-100)', position: 'relative', overflow: 'hidden' }}>
                      <div style={{
                        position: 'absolute', top: 0, left: 0, height: '100%',
                        width: `${aluno.score_total}%`,
                        borderRadius: '4px',
                        background: 'linear-gradient(90deg, var(--color-brand-fill), var(--warning-500), var(--danger-500))',
                        transition: 'width 0.5s'
                      }} />
                    </div>
                  </div>

                  {/* Os 5 sinais (sempre 2 colunas pra compactar) */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: '8px',
                    marginBottom: '16px'
                  }}>
                    <SinalCard icon="📉" label="Frequência" pontos={aluno.score_frequencia} max={35}
                      detalhe={aluno.presencas_14d_anterior > 0
                        ? `${aluno.presencas_14d} presenças vs ${aluno.presencas_14d_anterior} (quinzena ant.)`
                        : 'Sem histórico anterior'} />
                    <SinalCard icon="📅" label="Ausência" pontos={aluno.score_ausencia} max={25}
                      detalhe={aluno.dias_sem_aparecer < 999
                        ? `${aluno.dias_sem_aparecer} dias sem aparecer`
                        : 'Nunca registrou presença'} />
                    <SinalCard icon="💰" label="Financeiro" pontos={aluno.score_atraso} max={20}
                      detalhe={aluno.dias_atraso > 0
                        ? `${aluno.dias_atraso} dias de atraso`
                        : 'Em dia ✓'} />
                    <SinalCard icon="⭐" label="Satisfação" pontos={aluno.score_nps} max={10}
                      detalhe={aluno.nps_nota !== null
                        ? `NPS: ${aluno.nps_nota}/10`
                        : 'Sem resposta de NPS'} />
                    <SinalCard icon="🕐" label="Novato" pontos={aluno.score_tempo} max={10}
                      detalhe={aluno.data_cadastro
                        ? `Desde ${new Date(aluno.data_cadastro).toLocaleDateString('pt-BR')} (mais novo = mais risco)`
                        : 'Data não registrada'} />
                  </div>

                  {/* Ações */}
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {telWa && (
                      <Button
                        variant="whatsapp"
                        size="sm"
                        icon="mdi:whatsapp"
                        onClick={(e) => {
                          e.stopPropagation()
                          setModalMsg({ aberto: true, aluno, texto: gerarMsgRetencao(aluno), enviando: false, templateAtivo: detectarTemplatePadrao(aluno) })
                        }}
                      >
                        Mandar mensagem
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      icon="mdi:account-outline"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (onAbrirPerfil) onAbrirPerfil(aluno.devedor_id)
                      }}
                    >
                      Ver perfil
                    </Button>
                  </div>
                </div>
              )}
            </Card>
          )
        })}
      </div>

      {/* Total */}
      <div style={{ marginTop: '16px', textAlign: 'center', fontSize: '12px', color: 'var(--color-text-muted)' }}>
        {alunosFiltrados.length} aluno{alunosFiltrados.length !== 1 ? 's' : ''} exibido{alunosFiltrados.length !== 1 ? 's' : ''}
        {faixaFiltrada && ` (filtrando por ${faixaFiltrada.label})`}
      </div>

      {/* Janela de envio de mensagem */}
      <Modal
        isOpen={modalMsg.aberto}
        onClose={() => !modalMsg.enviando && setModalMsg(prev => ({ ...prev, aberto: false }))}
        title="Enviar mensagem"
        subtitle={modalMsg.aluno ? `Para: ${modalMsg.aluno.nome} · ${modalMsg.aluno.telefone}` : undefined}
        size="md"
        closeOnBackdrop={!modalMsg.enviando}
        closeOnEsc={!modalMsg.enviando}
      >
        <Modal.Body>
          <div style={{ fontSize: '13px', fontWeight: '600', color: 'var(--color-text-secondary)', marginBottom: '8px' }}>
            Tipo de mensagem
          </div>
          <Chips
            aria-label="Tipo de mensagem"
            value={modalMsg.templateAtivo}
            onChange={(key) => {
              const t = TEMPLATES.find(x => x.key === key)
              if (t) setModalMsg(prev => ({ ...prev, texto: t.gerador(prev.aluno), templateAtivo: t.key }))
            }}
            items={TEMPLATES.map(t => ({ value: t.key, label: t.label }))}
            style={{ flexWrap: 'wrap', marginBottom: '8px' }}
          />
          {modalMsg.aluno && (
            <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', marginBottom: '12px' }}>
              💡 Sugerido: <strong>{TEMPLATES.find(t => t.key === detectarTemplatePadrao(modalMsg.aluno))?.label}</strong> (baseado no risco principal)
            </div>
          )}
          <Textarea
            aria-label="Mensagem"
            value={modalMsg.texto}
            onChange={e => setModalMsg(prev => ({ ...prev, texto: e.target.value }))}
            disabled={modalMsg.enviando}
            rows={8}
            helper={`${modalMsg.texto.length} caracteres`}
          />
        </Modal.Body>
        <Modal.Footer align="end">
          <Button
            variant="outline"
            disabled={modalMsg.enviando}
            onClick={() => setModalMsg(prev => ({ ...prev, aberto: false }))}
          >
            Voltar
          </Button>
          <Button
            variant="whatsapp"
            icon="mdi:send"
            loading={modalMsg.enviando}
            disabled={!modalMsg.texto.trim()}
            onClick={async () => {
              if (!modalMsg.texto.trim() || !modalMsg.aluno?.telefone) return
              setModalMsg(prev => ({ ...prev, enviando: true }))
              try {
                const resultado = await whatsappService.enviarMensagem(
                  modalMsg.aluno.telefone,
                  modalMsg.texto.trim()
                )
                if (resultado.sucesso) {
                  showToast(`Mensagem enviada pra ${(modalMsg.aluno.nome || '').split(' ')[0]}!`, 'success')
                  setContatadosHoje(prev => new Set([...prev, modalMsg.aluno.devedor_id]))
                  setModalMsg({ aberto: false, aluno: null, texto: '', enviando: false, templateAtivo: '' })
                } else {
                  showToast(resultado.erro || 'Erro ao enviar mensagem', 'error')
                  setModalMsg(prev => ({ ...prev, enviando: false }))
                }
              } catch (err) {
                showToast('Erro ao enviar: ' + (err.message || 'erro desconhecido'), 'error')
                setModalMsg(prev => ({ ...prev, enviando: false }))
              }
            }}
          >
            Enviar via WhatsApp
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Tooltip flutuante (position fixed, fora de qualquer overflow) */}
      {tooltip.visible && (
        <div role="tooltip" style={{
          position: 'fixed',
          left: tooltip.x,
          top: tooltip.y,
          transform: 'translateY(-50%)',
          backgroundColor: 'var(--neutral-900)',
          color: 'var(--neutral-0)',
          padding: '10px 14px',
          borderRadius: 'var(--radius-lg)',
          fontSize: '12px',
          fontWeight: '500',
          whiteSpace: 'pre-line',
          lineHeight: '1.7',
          zIndex: 10000,
          minWidth: '170px',
          boxShadow: 'var(--shadow-lg)',
          pointerEvents: 'none'
        }}>
          {tooltip.text}
        </div>
      )}
    </div>
  )
}

function SinalCard({ icon, label, pontos, max, detalhe }) {
  const pct = max > 0 ? (pontos / max) * 100 : 0
  const nivel = pontos === 0
    ? { texto: 'OK', badge: 'success', cor: 'var(--color-brand-fill)' }
    : pct > 66 ? { texto: 'Alto', badge: 'danger', cor: 'var(--danger-500)' }
    : pct > 33 ? { texto: 'Médio', badge: 'warning', cor: 'var(--warning-500)' }
    : { texto: 'Baixo', badge: 'success', cor: 'var(--color-brand-fill)' }

  return (
    <div style={{
      padding: '10px 12px', borderRadius: 'var(--radius-lg)',
      backgroundColor: pontos > 0 ? 'var(--neutral-50)' : 'var(--mensalli-green-50)',
      border: `1px solid ${pontos > 0 ? 'var(--neutral-100)' : 'var(--mensalli-green-100)'}`
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '6px' }}>
        <span style={{ fontSize: '12px', fontWeight: '600', color: 'var(--color-text-secondary)' }}>{icon} {label}</span>
        <Badge variant={nivel.badge} size="sm">{nivel.texto}</Badge>
      </div>
      <div style={{ height: '4px', borderRadius: '2px', backgroundColor: 'var(--neutral-200)' }}>
        <div style={{
          height: '100%', borderRadius: '2px', backgroundColor: nivel.cor,
          width: pontos === 0 ? '100%' : `${pct}%`, transition: 'width 0.3s',
          opacity: pontos === 0 ? 0.3 : 1
        }} />
      </div>
      <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', marginTop: '4px' }}>{detalhe}</div>
    </div>
  )
}
