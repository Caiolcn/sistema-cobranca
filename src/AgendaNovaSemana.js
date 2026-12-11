import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { SkeletonList } from './components/Skeleton'
import ConfirmModal from './ConfirmModal'
import Modal from './design-system/components/Modal'
import './AgendaPartes.css'
import useWindowSize from './hooks/useWindowSize'
import { useUser } from './contexts/UserContext'
import AgendaPresencaModal from './AgendaPresencaModal'
import AgendaMudarHorarioModal from './AgendaMudarHorarioModal'
import {
  DIAS_CURTO, DIAS_LONGO, MESES,
  isoDate, parseISO, addDias, inicioSemana, montarRoster, horaDe, corDaAula, iniciaisDe
} from './agendaUtils'
import { cancelarAgendamento, marcarPresencaRapida } from './agendaActions'
import { StatCard, LinhaAluno, FilaEspera, BotaoAdicionarAluno, MenuTurma } from './AgendaPartes'
import { AvatarStack } from './AgendaNovaPartes'

// ==========================================
// AgendaNovaSemana — fork de AgendaSemana para a Agenda Nova.
// Diferença chave: além dos blocos de TURMA, renderiza blocos de
// ALUNO INDIVIDUAL (aulas com `devedor_id` setado).
//
// - Bloco TURMA: comportamento idêntico ao da Semana atual (abre modal
//   de detalhe com roster, fila de espera, etc.)
// - Bloco ALUNO: card simplificado mostrando nome do aluno e status de
//   presença. Click → abre AgendaPresencaModal direto (sem detalhe).
//   Botão × inline → confirma e remove o slot do aluno (delete na aula).
// ==========================================

const COR = 'var(--color-brand-dark)'
const presKey3 = (data, aulaId, devedorId) => `${data}_${aulaId}_${devedorId}`

export default function AgendaNovaSemana({
  enviarNotifPresenca, dataSel, setDataSel,
  aulas, fixos, creditos, onCredito, versao,
  filtroAlunoIds,
  onEditarAula, onToggleAtivoAula, onExcluirAula, onAddFixo, onRemoverFixo,
  onRemoverAluno, onRecarregarBase
}) {
  const { isMobile } = useWindowSize()
  const { userId } = useUser()
  const navigate = useNavigate()

  const hojeRef = useMemo(() => isoDate(new Date()), [])
  const semana = useMemo(() => {
    const ini = inicioSemana(dataSel)
    return Array.from({ length: 7 }, (_, i) => addDias(ini, i))
  }, [dataSel])
  const iniSem = semana[0]
  const fimSem = semana[6]

  const [agendamentos, setAgendamentos] = useState([])
  const [ausencias, setAusencias] = useState([])
  const [presencas, setPresencas] = useState({})
  const [listaEspera, setListaEspera] = useState([])
  const [loadingSemana, setLoadingSemana] = useState(false)
  const [detalhe, setDetalhe] = useState(null)        // { aula, data } — só turmas
  const [modalCtx, setModalCtx] = useState(null)      // { aula, devedorId, devedores, data }
  const [mudarHorarioCtx, setMudarHorarioCtx] = useState(null) // ctx pra AgendaMudarHorarioModal
  const [confirmCancelAg, setConfirmCancelAg] = useState(null)
  const [confirmRemAluno, setConfirmRemAluno] = useState(null) // aula (individual) a remover

  // Separa aulas por tipo (turma vs aluno individual). Aplica filtro de aluno:
  // - turma só aparece se o aluno é fixo OU tem agendamento avulso nela (semana)
  // - aula individual só aparece se devedor_id bate
  const aulasTurma = useMemo(() => {
    const lista = aulas.filter(a => !a.devedor_id)
    if (!filtroAlunoIds) return lista
    return lista.filter(a =>
      fixos.some(f => f.aula_id === a.id && filtroAlunoIds.has(f.devedor_id))
      || agendamentos.some(ag => ag.aula_id === a.id && filtroAlunoIds.has(ag.devedor_id))
    )
  }, [aulas, fixos, agendamentos, filtroAlunoIds])

  const aulasAluno = useMemo(() =>
    aulas
      .filter(a => !!a.devedor_id)
      .filter(a => !filtroAlunoIds || filtroAlunoIds.has(a.devedor_id))
  , [aulas, filtroAlunoIds])

  // Skeleton só na primeira carga e quando muda a semana. Recarga do mesmo
  // período (evento do Realtime em agendamentos, cancelamento, presença)
  // atualiza em silêncio — senão a agenda sumia e voltava a cada evento.
  const semanaCarregadoRef = useRef(null)

  const carregarSemana = useCallback(async () => {
    if (!userId) return
    if (semanaCarregadoRef.current !== iniSem) setLoadingSemana(true)
    const [agRes, ausRes, presRes, filaRes] = await Promise.all([
      supabase.from('agendamentos')
        .select('*, devedores(nome, telefone, foto_url, origem, assinatura_ativa, plano_id)')
        .eq('user_id', userId).gte('data', iniSem).lte('data', fimSem).eq('status', 'confirmado'),
      supabase.from('ausencias_fixos')
        .select('aula_id, devedor_id, data, motivo').eq('user_id', userId).gte('data', iniSem).lte('data', fimSem),
      supabase.from('presencas')
        .select('*').eq('user_id', userId).gte('data', iniSem).lte('data', fimSem).not('aula_id', 'is', null),
      supabase.from('lista_espera')
        .select('*, devedores(nome, telefone)')
        .eq('user_id', userId).gte('data', iniSem).lte('data', fimSem).eq('status', 'aguardando').order('posicao')
    ])
    setAgendamentos(agRes.data || [])
    setAusencias(ausRes.data || [])
    const m = {}
    ;(presRes.data || []).forEach(p => { if (p.aula_id && p.devedor_id) m[presKey3(p.data, p.aula_id, p.devedor_id)] = p })
    setPresencas(m)
    setListaEspera(filaRes.data || [])
    semanaCarregadoRef.current = iniSem
    setLoadingSemana(false)
  }, [userId, iniSem, fimSem])

  useEffect(() => { carregarSemana() }, [carregarSemana, versao])

  // --- faixa de horas e grade ---
  // Considera turmas E alunos individuais para determinar o range de horas.
  const horas = useMemo(() => {
    let min = 23, max = 0
    aulas.forEach(a => { const h = horaDe(a.horario); if (h < min) min = h; if (h > max) max = h })
    if (aulas.length === 0 || min > max) { min = 7; max = 21 }
    const r = []
    for (let h = min; h <= max; h++) r.push(h)
    return r
  }, [aulas])

  // Grid de turmas: key=(dia_semana, hora)
  const gridTurmas = useMemo(() => {
    const m = {}
    aulasTurma.forEach(a => {
      const k = `${a.dia_semana}_${horaDe(a.horario)}`
      ;(m[k] = m[k] || []).push(a)
    })
    Object.values(m).forEach(arr => arr.sort((x, y) => (x.horario || '').localeCompare(y.horario || '')))
    return m
  }, [aulasTurma])

  // Grid de alunos individuais
  const gridAlunos = useMemo(() => {
    const m = {}
    aulasAluno.forEach(a => {
      const k = `${a.dia_semana}_${horaDe(a.horario)}`
      ;(m[k] = m[k] || []).push(a)
    })
    Object.values(m).forEach(arr => arr.sort((x, y) => (x.horario || '').localeCompare(y.horario || '')))
    return m
  }, [aulasAluno])

  const statusAula = useCallback((aula, data) => {
    const roster = montarRoster(aula.id, data, fixos, agendamentos, ausencias)
    const marcadas = roster.filter(r => presencas[presKey3(data, aula.id, r.devedorId)]).length
    const pendente = data <= hojeRef && roster.length > 0 && marcadas < roster.length
    return { ocupadas: roster.length, marcadas, pendente, roster }
  }, [fixos, agendamentos, ausencias, presencas, hojeRef])

  // Resumo: conta turmas + alunos individuais; alunos contam como 1 vaga ocupada.
  const resumo = useMemo(() => {
    let alunos = 0, marcadas = 0
    const devSet = new Set()
    semana.forEach(d => {
      const dow = parseISO(d).getDay()
      // Turmas
      aulasTurma.filter(a => a.dia_semana === dow).forEach(aula => {
        const roster = montarRoster(aula.id, d, fixos, agendamentos, ausencias)
        alunos += roster.length
        roster.forEach(r => {
          if (presencas[presKey3(d, aula.id, r.devedorId)]) marcadas++
          devSet.add(r.devedorId)
        })
      })
      // Alunos individuais
      aulasAluno.filter(a => a.dia_semana === dow).forEach(aula => {
        alunos += 1
        if (presencas[presKey3(d, aula.id, aula.devedor_id)]) marcadas++
        devSet.add(aula.devedor_id)
      })
    })
    let creditosBaixos = 0
    devSet.forEach(id => { if (creditos[id] && creditos[id].aulas_restantes <= 2) creditosBaixos++ })
    return { aulas: aulas.length, alunos, marcadas, creditosBaixos }
  }, [semana, aulas, aulasTurma, aulasAluno, fixos, agendamentos, ausencias, presencas, creditos])

  // --- handlers do detalhe (turma) ---
  const detalheRoster = detalhe ? statusAula(detalhe.aula, detalhe.data).roster : []
  const detalheIsFuturo = detalhe ? (detalhe.data > hojeRef) : false

  // Detecta tipo de aluno e abre AgendaAlunoModal com o contexto certo.
  // Fecha o modal de detalhe da turma (se aberto) pra evitar empilhamento.
  const abrirEdicaoAluno = (aula, devedorId, devedores, data) => {
    let tipoAluno = 'individual'
    let fixoEntry, agendamentoAvulso
    if (!aula.devedor_id) {
      fixoEntry = fixos.find(f => f.aula_id === aula.id && f.devedor_id === devedorId)
      if (fixoEntry) tipoAluno = 'fixo'
      else {
        agendamentoAvulso = agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === devedorId && a.data === data)
        if (agendamentoAvulso) tipoAluno = 'avulso'
      }
    }
    setDetalhe(null)
    setModalCtx({ aula, devedorId, devedores, data, tipoAluno, fixoEntry, agendamentoAvulso })
  }

  const abrirPresencaModal = (aula, r, data) => abrirEdicaoAluno(aula, r.devedorId, r.devedores, data)
  const abrirPresencaAluno = (aula, data) => abrirEdicaoAluno(aula, aula.devedor_id, aula.devedores, data)

  // Abre modal dedicado de mudança de horário (separado do modal de presença)
  const abrirMudarHorario = (aula, devedorId, devedores, data) => {
    let tipoAluno = 'individual'
    let fixoEntry, agendamentoAvulso
    if (!aula.devedor_id) {
      fixoEntry = fixos.find(f => f.aula_id === aula.id && f.devedor_id === devedorId)
      if (fixoEntry) tipoAluno = 'fixo'
      else {
        agendamentoAvulso = agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === devedorId && a.data === data)
        if (agendamentoAvulso) tipoAluno = 'avulso'
      }
    }
    setDetalhe(null)
    setMudarHorarioCtx({ aula, devedorId, devedores, data, tipoAluno, fixoEntry, agendamentoAvulso })
  }

  // Acionado pelo botão "Remover horário do aluno" dentro do modal.
  const handleRemoverSlot = () => {
    if (!modalCtx?.aula) return
    const aulaToRemove = modalCtx.aula
    setModalCtx(null)
    setConfirmRemAluno(aulaToRemove)
  }

  // Após mudar horário: recarrega base do container e fecha modal.
  const handleMudancaConcluida = () => {
    setModalCtx(null)
    onRecarregarBase?.()
  }

  const handleMarcarDetalhe = async (aula, r, data, presente) => {
    if (data > hojeRef) return
    const res = await marcarPresencaRapida({
      aula, devedorId: r.devedorId, devedores: r.devedores,
      data, userId, credito: creditos[r.devedorId], enviarNotifPresenca, presente
    })
    if (res.ok) {
      setPresencas(prev => ({ ...prev, [presKey3(data, aula.id, r.devedorId)]: res.presenca }))
      if (res.novoCredito !== undefined) onCredito(r.devedorId, res.novoCredito)
    }
  }

  const handlePresencaChange = ({ presenca, novoCredito, removida }) => {
    if (!modalCtx) return
    const key = presKey3(modalCtx.data, modalCtx.aula.id, modalCtx.devedorId)
    setPresencas(prev => {
      const n = { ...prev }
      if (removida) delete n[key]
      else n[key] = presenca
      return n
    })
    if (novoCredito !== undefined) onCredito(modalCtx.devedorId, novoCredito)
  }

  const handleCancelarAg = async (ag) => {
    const { ok } = await cancelarAgendamento({
      agendamento: ag, userId,
      devedoresCredito: creditos, onCreditoChange: onCredito
    })
    if (ok) setAgendamentos(prev => prev.filter(a => a.id !== ag.id))
    setConfirmCancelAg(null)
  }

  // rótulo da semana
  const a0 = parseISO(iniSem), a6 = parseISO(fimSem)
  const labelSemana = a0.getMonth() === a6.getMonth()
    ? `${a0.getDate()} – ${a6.getDate()} de ${MESES[a6.getMonth()]}`
    : `${a0.getDate()} de ${MESES[a0.getMonth()].slice(0, 3)} – ${a6.getDate()} de ${MESES[a6.getMonth()].slice(0, 3)}`

  // Mobile mostra só o dia selecionado
  const colunas = isMobile ? [dataSel] : semana
  const colW = isMobile ? '1fr' : 'minmax(120px, 1fr)'
  const gridCols = isMobile ? `52px 1fr` : `52px repeat(7, ${colW})`

  return (
    <div>


      {/* Mobile: faixa de 7 dias clicáveis */}
      {isMobile && (
        <div style={{ display: 'flex', gap: '3px', marginBottom: '12px' }}>
          {semana.map(d => {
            const dObj = parseISO(d)
            const sel = d === dataSel
            const ehHoje = d === hojeRef
            return (
              <button key={d} onClick={() => setDataSel(d)}
                style={{
                  flex: 1, padding: '6px 2px', borderRadius: '9px', cursor: 'pointer',
                  border: ehHoje && !sel ? `1px solid ${COR}` : '1px solid transparent',
                  backgroundColor: sel ? COR : 'var(--neutral-100)', color: sel ? 'var(--neutral-0)' : 'var(--neutral-700)',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px', transition: 'all 0.15s'
                }}>
                <span style={{ fontSize: '10px', fontWeight: '600', opacity: 0.85 }}>{DIAS_CURTO[dObj.getDay()]}</span>
                <span style={{ fontSize: '14px', fontWeight: '700' }}>{dObj.getDate()}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Grade */}
      {loadingSemana ? (
        <SkeletonList count={4} />
      ) : (
        <div style={{ border: '1px solid var(--neutral-100)', borderRadius: '12px', overflow: 'hidden' }}>
          <div>
            {/* Cabeçalho de dias só no desktop */}
            {!isMobile && (
            <div style={{ display: 'grid', gridTemplateColumns: gridCols, borderBottom: '1px solid var(--neutral-100)' }}>
              <div style={{ backgroundColor: 'var(--neutral-50)' }} />
              {colunas.map(d => {
                const dObj = parseISO(d)
                const ehHoje = d === hojeRef
                const sel = d === dataSel
                return (
                  <div key={d} onClick={() => setDataSel(d)}
                    style={{
                      padding: '8px 4px', textAlign: 'center', cursor: 'pointer',
                      backgroundColor: sel ? 'var(--mensalli-green-50)' : 'var(--neutral-50)',
                      borderLeft: '1px solid var(--neutral-100)'
                    }}>
                    <div style={{ fontSize: '11px', fontWeight: '600', color: ehHoje ? 'var(--color-brand-fill)' : 'var(--neutral-500)' }}>
                      {DIAS_CURTO[dObj.getDay()]}
                    </div>
                    <div style={{
                      fontSize: '15px', fontWeight: '700', color: ehHoje ? 'var(--color-brand-fill)' : 'var(--neutral-900)',
                      width: '26px', height: '26px', lineHeight: '26px', margin: '2px auto 0', borderRadius: '50%',
                      backgroundColor: ehHoje ? 'var(--mensalli-green-50)' : 'transparent'
                    }}>
                      {dObj.getDate()}
                    </div>
                  </div>
                )
              })}
            </div>
            )}

            {horas.map(h => (
              <div key={h} style={{ display: 'grid', gridTemplateColumns: gridCols, borderBottom: '1px solid var(--neutral-100)' }}>
                <div style={{
                  fontSize: '11px', color: 'var(--neutral-400)', textAlign: 'right', padding: '6px 8px 0 0',
                  backgroundColor: 'var(--neutral-50)'
                }}>{String(h).padStart(2, '0')}h</div>
                {colunas.map(d => {
                  const dObj = parseISO(d)
                  const turmas = gridTurmas[`${dObj.getDay()}_${h}`] || []
                  const alunos = gridAlunos[`${dObj.getDay()}_${h}`] || []
                  const sel = d === dataSel
                  return (
                    <div key={d} style={{
                      borderLeft: '1px solid var(--neutral-100)', minHeight: '46px', padding: '3px',
                      display: 'flex', flexDirection: 'column', gap: '3px',
                      backgroundColor: sel ? 'var(--mensalli-green-50)' : 'var(--neutral-0)'
                    }}>
                      {/* Turmas */}
                      {turmas.map(aula => {
                        const cor = corDaAula(aula.descricao)
                        const st = statusAula(aula, d)
                        return (
                          <BlocoTurma
                            key={aula.id}
                            aula={aula}
                            cor={cor}
                            st={st}
                            onClick={() => setDetalhe({ aula, data: d })}
                          />
                        )
                      })}

                      {/* Alunos individuais */}
                      {alunos.map(aula => {
                        const pres = presencas[presKey3(d, aula.id, aula.devedor_id)]
                        const isFuturo = d > hojeRef
                        return (
                          <BlocoAluno
                            key={aula.id}
                            aula={aula}
                            pres={pres}
                            isFuturo={isFuturo}
                            onClick={() => abrirPresencaAluno(aula, d)}
                          />
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {aulas.length === 0 && !loadingSemana && (
        <p style={{ textAlign: 'center', fontSize: '13px', color: 'var(--neutral-400)', marginTop: '14px' }}>
          Nenhuma turma ou aula ainda. Clique em Adicionar para criar a primeira.
        </p>
      )}
      {aulas.length > 0 && !loadingSemana && (
        <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--neutral-500)', marginTop: '10px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <Icon icon="mdi:alert-circle" width="13" style={{ color: 'var(--warning-500)' }} /> presença pendente
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <Icon icon="mdi:check-circle" width="13" style={{ color: 'var(--color-brand-fill)' }} /> todas marcadas
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <Icon icon="mdi:account-clock-outline" width="13" style={{ color: 'var(--info-700)' }} /> aluno individual
          </span>
        </div>
      )}

      {/* ===== Modal Detalhe da TURMA ===== */}
      {detalhe && (() => {
        const { aula, data } = detalhe
        const dObj = parseISO(data)
        const fila = listaEspera.filter(f => f.aula_id === aula.id && f.data === data)
        const ocupadas = detalheRoster.length
        return (
          <Modal isOpen onClose={() => setDetalhe(null)} size="md" hideHeader>
            <Modal.Header
              title={`${aula.horario?.substring(0, 5)}${aula.descricao ? ` · ${aula.descricao}` : ''}`}
              subtitle={`${DIAS_LONGO[dObj.getDay()]}, ${dObj.getDate()} de ${MESES[dObj.getMonth()].toLowerCase()}${aula.colaboradores?.nome ? ` · Prof. ${aula.colaboradores.nome.split(' ')[0]}` : ''} · ${ocupadas}/${aula.capacidade} vagas`}
              actions={
                <MenuTurma aula={aula}
                  onToggle={() => onToggleAtivoAula(aula)}
                  onEdit={() => { onEditarAula(aula); setDetalhe(null) }}
                  onDelete={() => { onExcluirAula(aula); setDetalhe(null) }} />
              }
              onClose={() => setDetalhe(null)}
            />
            <div style={{ padding: '0 var(--space-6) var(--space-4)' }}>
              <BotaoAdicionarAluno onClick={() => { onAddFixo(aula, data); setDetalhe(null) }} />
            </div>
            <Modal.Body style={{ padding: 0 }}>

                {detalheRoster.length === 0 ? (
                  <div className="agd-turma__vazia" style={{ textAlign: 'center', borderTop: 'none' }}>
                    Nenhum aluno nesta turma.
                  </div>
                ) : detalheRoster.map(r => {
                  const pres = presencas[presKey3(data, aula.id, r.devedorId)]
                  const fixoObj = r.tipo === 'fixo' ? fixos.find(f => f.aula_id === aula.id && f.devedor_id === r.devedorId) : null
                  const agObj = r.tipo === 'agendado' ? agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === r.devedorId && a.data === data) : null
                  return (
                    <LinhaAluno key={r.tipo + r.devedorId}
                      r={r} pres={pres} isFuturo={detalheIsFuturo}
                      onMarcar={(presente) => handleMarcarDetalhe(aula, r, data, presente)}
                      onAbrirEdicao={() => abrirPresencaModal(aula, r, data)}
                      onMudarHorario={() => abrirMudarHorario(aula, r.devedorId, r.devedores, data)}
                      onAbrirFicha={() => { setDetalhe(null); navigate(`/app/clientes?abrir=${r.devedorId}`) }}
                      onRemove={
                        fixoObj ? (e) => { e.stopPropagation(); onRemoverFixo(fixoObj); setDetalhe(null) }
                        : agObj ? (e) => { e.stopPropagation(); setConfirmCancelAg(agObj) }
                        : null
                      }
                    />
                  )
                })}
                <FilaEspera fila={fila} />
                {detalheIsFuturo && detalheRoster.length > 0 && (
                  <div className="agd-ajuda" style={{ padding: '10px 18px', textAlign: 'center' }}>
                    Aula futura — a presença é marcada no dia ou depois.
                  </div>
                )}
            </Modal.Body>
          </Modal>
        )
      })()}

      {/* Modal de presença/falta */}
      {modalCtx && (
        <AgendaPresencaModal
          userId={userId}
          aula={modalCtx.aula}
          devedorId={modalCtx.devedorId}
          devedores={modalCtx.devedores}
          data={modalCtx.data}
          presencaExistente={presencas[presKey3(modalCtx.data, modalCtx.aula.id, modalCtx.devedorId)]}
          credito={creditos[modalCtx.devedorId]}
          enviarNotifPresenca={enviarNotifPresenca}
          onChange={handlePresencaChange}
          onClose={() => setModalCtx(null)}
          // Alterar horário: fecha esse modal e abre o de mudança
          onAlterarHorario={() => {
            const ctx = modalCtx
            setModalCtx(null)
            abrirMudarHorario(ctx.aula, ctx.devedorId, ctx.devedores, ctx.data)
          }}
          // Aluno individual ganha botão "Remover horário" dentro do modal
          onRemoverSlot={modalCtx.tipoAluno === 'individual' ? handleRemoverSlot : undefined}
        />
      )}

      {/* Modal dedicado de mudança de horário */}
      {mudarHorarioCtx && (
        <AgendaMudarHorarioModal
          userId={userId}
          aula={mudarHorarioCtx.aula}
          devedorId={mudarHorarioCtx.devedorId}
          devedores={mudarHorarioCtx.devedores}
          data={mudarHorarioCtx.data}
          tipoAluno={mudarHorarioCtx.tipoAluno}
          fixoEntry={mudarHorarioCtx.fixoEntry}
          agendamentoAvulso={mudarHorarioCtx.agendamentoAvulso}
          aulasDisponiveis={aulas}
          fixos={fixos}
          onMudancaConcluida={() => { setMudarHorarioCtx(null); onRecarregarBase?.() }}
          onClose={() => setMudarHorarioCtx(null)}
        />
      )}

      {/* Confirmar cancelar agendamento (turma) */}
      <ConfirmModal
        isOpen={!!confirmCancelAg}
        onClose={() => setConfirmCancelAg(null)}
        onConfirm={() => handleCancelarAg(confirmCancelAg)}
        title="Remover aluno do horário"
        message={`Tem certeza que deseja remover ${confirmCancelAg?.devedores?.nome?.split(' ')[0] || 'este aluno'} deste horário? O crédito é devolvido e o próximo da fila é notificado.`}
        confirmText="Remover"
        confirmColor="var(--danger-500)"
      />

      {/* Confirmar remover aluno individual */}
      <ConfirmModal
        isOpen={!!confirmRemAluno}
        onClose={() => setConfirmRemAluno(null)}
        onConfirm={() => { onRemoverAluno?.(confirmRemAluno); setConfirmRemAluno(null) }}
        title="Remover horário do aluno"
        message={`Tem certeza que deseja remover este horário${confirmRemAluno?.devedores?.nome ? ` de ${confirmRemAluno.devedores.nome.split(' ')[0]}` : ''}?`}
        confirmText="Remover"
        confirmColor="var(--danger-500)"
      />
    </div>
  )
}

// ===== Bloco de TURMA (desktop) =====
// Segue a mesma estética clean do BlocoAluno:
//   • Card branco, borda fina, faixa lateral 3px colorida (cor da aula)
//   • Hover com leve elevação por shadow
//   • Footer: pilha de avatares dos alunos + ícone de status
// A cor da aula (corDaAula) deixa de pintar o card inteiro e vira só acento.
function BlocoTurma({ aula, cor, st, onClick }) {
  return (
    <div onClick={onClick}
      style={{
        backgroundColor: 'var(--neutral-0)',
        border: '1px solid var(--neutral-100)',
        borderLeft: `3px solid ${cor.border}`,
        borderRadius: '8px',
        padding: '5px 7px 5px 6px',
        cursor: 'pointer',
        opacity: aula.ativo ? 1 : 0.55,
        transition: 'box-shadow 0.15s ease, transform 0.15s ease'
      }}
      onMouseEnter={e => {
        e.currentTarget.style.boxShadow = '0 4px 10px rgba(15,23,42,0.08)'
        e.currentTarget.style.transform = 'translateY(-1px)'
      }}
      onMouseLeave={e => {
        e.currentTarget.style.boxShadow = 'none'
        e.currentTarget.style.transform = 'translateY(0)'
      }}>
      {/* Header: hora + professor */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
        <div style={{ fontSize: '11px', fontWeight: '700', color: 'var(--neutral-900)' }}>
          {aula.horario?.substring(0, 5)}
        </div>
        {aula.colaboradores?.nome && (
          <div title={`Prof. ${aula.colaboradores.nome}`}
            style={{
              height: '16px', padding: '0 6px',
              borderRadius: '8px', backgroundColor: 'var(--color-brand-dark)', color: 'var(--neutral-0)',
              fontSize: '9px', fontWeight: '700',
              lineHeight: '16px', textAlign: 'center',
              display: 'inline-block', flexShrink: 0
            }}>
            {iniciaisDe(aula.colaboradores.nome)}
          </div>
        )}
      </div>
      {/* Descrição (em cor sutil da aula, pra dar agrupamento visual) */}
      {aula.descricao && (
        <div style={{
          fontSize: '10px', color: cor.text, fontWeight: '600',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          marginTop: '1px'
        }}>
          {aula.descricao}
        </div>
      )}
      {/* Footer linha 1: ocupação X/Y + ícone de status */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: '4px', marginTop: '3px'
      }}>
        <span style={{
          fontSize: '10px', fontWeight: '700', color: cor.text,
          display: 'inline-flex', alignItems: 'center', gap: '3px'
        }}>
          <Icon icon="mdi:account-multiple-outline" width="11" style={{ opacity: 0.7 }} />
          {st.ocupadas}/{aula.capacidade}
        </span>
        {st.pendente
          ? <Icon icon="mdi:alert-circle" width="12" style={{ color: 'var(--warning-500)', flexShrink: 0 }} />
          : st.ocupadas > 0 && st.marcadas === st.ocupadas
            ? <Icon icon="mdi:check-circle" width="12" style={{ color: 'var(--color-brand-fill)', flexShrink: 0 }} />
            : null}
      </div>
      {/* Footer linha 2: pilha de avatares (só se houver aluno) */}
      {st.roster.length > 0 && (
        <div style={{ marginTop: '3px' }}>
          <AvatarStack roster={st.roster} max={3} capacidade={aula.capacidade} />
        </div>
      )}
    </div>
  )
}

// ===== Bloco de aluno individual (desktop) =====
// Card compacto, moderno e clean. Sem botões inline — todo o ação fica no
// modal que abre ao clicar. Visual:
//   • Avatar (foto do aluno OU iniciais em círculo discreto)
//   • Nome em destaque (1º nome, truncado)
//   • Horário · tag (linha secundária)
//   • Pequena faixa lateral colorida indicando status de presença
//   • Hover: leve elevação por sombra
function BlocoAluno({ aula, pres, isFuturo, onClick }) {
  const nome = aula.devedores?.nome || 'Aluno'
  const primeiroNome = nome.split(' ')[0]
  const foto = aula.devedores?.foto_url
  const inicial = nome.charAt(0).toUpperCase()

  // Status determina apenas o acento (faixa lateral + dot). O corpo fica
  // sempre branco pra dar essa pegada mais clean / "card" moderno.
  const status = pres
    ? (pres.presente ? 'presente' : 'falta')
    : (isFuturo ? 'futuro' : 'pendente')
  const acento = {
    presente: 'var(--color-brand-fill)',
    falta:    'var(--danger-500)',
    pendente: 'var(--warning-500)',
    futuro:   'var(--info-500)'
  }[status]

  return (
    <div onClick={onClick}
      style={{
        backgroundColor: 'var(--neutral-0)',
        border: '1px solid var(--neutral-100)',
        borderLeft: `3px solid ${acento}`,
        borderRadius: '8px',
        padding: '5px 7px 5px 6px',
        cursor: 'pointer',
        opacity: aula.ativo ? 1 : 0.55,
        transition: 'box-shadow 0.15s ease, transform 0.15s ease, border-color 0.15s'
      }}
      onMouseEnter={e => {
        e.currentTarget.style.boxShadow = '0 4px 10px rgba(15, 23, 42, 0.08)'
        e.currentTarget.style.transform = 'translateY(-1px)'
      }}
      onMouseLeave={e => {
        e.currentTarget.style.boxShadow = 'none'
        e.currentTarget.style.transform = 'translateY(0)'
      }}>
      {/* Linha 1: avatar + nome + dot de status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
        <div style={{
          width: '20px', height: '20px', borderRadius: '50%', flexShrink: 0,
          overflow: 'hidden',
          backgroundColor: 'var(--info-50)', color: 'var(--info-700)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '10px', fontWeight: '700'
        }}>
          {foto
            ? <img src={foto} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                onError={e => { e.target.style.display = 'none'; e.target.parentElement.textContent = inicial }} />
            : inicial}
        </div>
        <div style={{
          flex: 1, minWidth: 0,
          fontSize: '11px', fontWeight: '600', color: 'var(--neutral-900)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }}>
          {primeiroNome}
        </div>
        <div style={{
          width: '6px', height: '6px', borderRadius: '50%',
          backgroundColor: acento, flexShrink: 0
        }} />
      </div>
      {/* Linha 2: horário + descricao */}
      <div style={{
        fontSize: '10px', color: 'var(--neutral-400)',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        marginTop: '1px', paddingLeft: '25px'
      }}>
        {aula.horario?.substring(0, 5)}
        {aula.descricao && ` · ${aula.descricao}`}
      </div>
    </div>
  )
}

const navBtn = {
  height: '36px', minWidth: '36px', borderRadius: '8px', flexShrink: 0,
  border: '1px solid var(--neutral-200)', backgroundColor: 'var(--neutral-0)', color: 'var(--color-brand-dark)',
  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center'
}
