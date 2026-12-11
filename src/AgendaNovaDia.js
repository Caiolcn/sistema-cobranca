import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { SkeletonList } from './components/Skeleton'
import EmptyState from './design-system/components/EmptyState'
import Badge from './design-system/components/Badge'
import Avatar from './design-system/components/Avatar'
import ConfirmModal from './ConfirmModal'
import useWindowSize from './hooks/useWindowSize'
import { useUser } from './contexts/UserContext'
import AgendaPresencaModal from './AgendaPresencaModal'
import AgendaMudarHorarioModal from './AgendaMudarHorarioModal'
import {
  DIAS_CURTO, DIAS_LONGO, MESES,
  isoDate, parseISO, addDias, inicioSemana, presKey, montarRoster,
  corDaAula
} from './agendaUtils'
import { cancelarAgendamento, marcarPresencaRapida } from './agendaActions'
import { MenuTurma, LinhaAluno, FilaEspera } from './AgendaPartes'
import Button from './design-system/components/Button'

// ==========================================
// AgendaNovaDia — fork de AgendaDia para a Agenda Nova.
// Renderiza turmas (cards existentes) E alunos individuais (cards próprios).
// Aluno individual aparece como linha simples no topo do dia, antes das turmas.
// ==========================================

const COR = 'var(--color-brand-dark)'

export default function AgendaNovaDia({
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
  const [agendamentos, setAgendamentos] = useState([])
  const [ausencias, setAusencias] = useState([])
  const [presencas, setPresencas] = useState({})
  const [listaEspera, setListaEspera] = useState([])
  const [loadingDia, setLoadingDia] = useState(false)
  const [modalCtx, setModalCtx] = useState(null)
  const [mudarHorarioCtx, setMudarHorarioCtx] = useState(null) // ctx pra AgendaMudarHorarioModal
  const [confirmCancelAg, setConfirmCancelAg] = useState(null)
  const [confirmRemAluno, setConfirmRemAluno] = useState(null) // aula (individual) a remover

  // Skeleton só na primeira carga e quando muda o dia. Recarga do mesmo
  // período (evento do Realtime em agendamentos, cancelamento, presença)
  // atualiza em silêncio — senão a agenda sumia e voltava a cada evento.
  const diaCarregadoRef = useRef(null)

  const carregarDia = useCallback(async () => {
    if (!userId) return
    if (diaCarregadoRef.current !== dataSel) setLoadingDia(true)
    const [agRes, ausRes, presRes, filaRes] = await Promise.all([
      // !inner + filtro de lixo: agendamento de aluno em lixeira não renderiza
      supabase.from('agendamentos')
        .select('*, devedores!inner(nome, telefone, foto_url, origem, assinatura_ativa, plano_id, lixo)')
        .eq('user_id', userId).eq('data', dataSel).eq('status', 'confirmado')
        .or('lixo.is.null,lixo.eq.false', { referencedTable: 'devedores' }),
      supabase.from('ausencias_fixos')
        .select('aula_id, devedor_id, data, motivo').eq('user_id', userId).eq('data', dataSel),
      supabase.from('presencas')
        .select('*').eq('user_id', userId).eq('data', dataSel).not('aula_id', 'is', null),
      supabase.from('lista_espera')
        .select('*, devedores(nome, telefone)')
        .eq('user_id', userId).eq('data', dataSel).eq('status', 'aguardando').order('posicao')
    ])
    setAgendamentos(agRes.data || [])
    setAusencias(ausRes.data || [])
    const m = {}
    ;(presRes.data || []).forEach(p => { if (p.aula_id && p.devedor_id) m[presKey(p.aula_id, p.devedor_id)] = p })
    setPresencas(m)
    setListaEspera(filaRes.data || [])
    diaCarregadoRef.current = dataSel
    setLoadingDia(false)
  }, [userId, dataSel])

  useEffect(() => { carregarDia() }, [carregarDia, versao])

  const dataObj = useMemo(() => parseISO(dataSel), [dataSel])
  const diaSemana = dataObj.getDay()
  const isFuturo = dataSel > hojeRef
  const isHoje = dataSel === hojeRef

  const semana = useMemo(() => {
    const ini = inicioSemana(dataSel)
    return Array.from({ length: 7 }, (_, i) => addDias(ini, i))
  }, [dataSel])

  // Separa aulas do dia: turmas vs alunos individuais
  // Aplica filtro de aluno se ativo (esconde turmas/aulas que não têm o aluno)
  const aulasTurmaDia = useMemo(() => {
    return aulas
      .filter(a => !a.devedor_id && a.dia_semana === diaSemana)
      .sort((a, b) => (a.horario || '').localeCompare(b.horario || ''))
      .map(aula => ({ aula, roster: montarRoster(aula.id, dataSel, fixos, agendamentos, ausencias) }))
      .filter(({ roster }) => {
        if (!filtroAlunoIds) return true
        return roster.some(r => filtroAlunoIds.has(r.devedorId))
      })
  }, [aulas, fixos, agendamentos, ausencias, diaSemana, dataSel, filtroAlunoIds])

  const aulasAlunoDia = useMemo(() => {
    return aulas
      .filter(a => !!a.devedor_id && a.dia_semana === diaSemana)
      // esconde aula individual cujo aluno foi pra lixeira (devedor null/lixo=true)
      .filter(a => a.devedores && !a.devedores.lixo)
      .filter(a => !filtroAlunoIds || filtroAlunoIds.has(a.devedor_id))
      .sort((a, b) => (a.horario || '').localeCompare(b.horario || ''))
  }, [aulas, diaSemana, filtroAlunoIds])

  const resumo = useMemo(() => {
    let alunos = 0, marcadas = 0
    const devSet = new Set()
    aulasTurmaDia.forEach(({ aula, roster }) => {
      alunos += roster.length
      roster.forEach(r => {
        if (presencas[presKey(aula.id, r.devedorId)]) marcadas++
        devSet.add(r.devedorId)
      })
    })
    aulasAlunoDia.forEach(aula => {
      alunos += 1
      if (presencas[presKey(aula.id, aula.devedor_id)]) marcadas++
      devSet.add(aula.devedor_id)
    })
    let creditosBaixos = 0
    devSet.forEach(id => { if (creditos[id] && creditos[id].aulas_restantes <= 2) creditosBaixos++ })
    return { aulas: aulasTurmaDia.length + aulasAlunoDia.length, alunos, marcadas, creditosBaixos }
  }, [aulasTurmaDia, aulasAlunoDia, presencas, creditos])

  // Detecta tipo de aluno e abre AgendaAlunoModal com o contexto certo.
  // Aluno individual (aula.devedor_id) → tipoAluno='individual'.
  // Caso contrário, descobre se é fixo (em aulas_fixos) ou avulso (em agendamentos).
  const abrirEdicaoAluno = (aula, devedorId, devedores) => {
    let tipoAluno = 'individual'
    let fixoEntry, agendamentoAvulso
    if (!aula.devedor_id) {
      fixoEntry = fixos.find(f => f.aula_id === aula.id && f.devedor_id === devedorId)
      if (fixoEntry) tipoAluno = 'fixo'
      else {
        agendamentoAvulso = agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === devedorId)
        if (agendamentoAvulso) tipoAluno = 'avulso'
      }
    }
    setModalCtx({ aula, devedorId, devedores, tipoAluno, fixoEntry, agendamentoAvulso })
  }

  // Atalhos pros 2 casos de click (mantém API antiga, mas internamente unifica)
  const abrirModal = (aula, devedorId, devedores) => abrirEdicaoAluno(aula, devedorId, devedores)
  const abrirAlunoModal = (aula) => abrirEdicaoAluno(aula, aula.devedor_id, aula.devedores)

  // Abre modal dedicado de mudança de horário (separado do modal de presença)
  const abrirMudarHorario = (aula, devedorId, devedores) => {
    let tipoAluno = 'individual'
    let fixoEntry, agendamentoAvulso
    if (!aula.devedor_id) {
      fixoEntry = fixos.find(f => f.aula_id === aula.id && f.devedor_id === devedorId)
      if (fixoEntry) tipoAluno = 'fixo'
      else {
        agendamentoAvulso = agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === devedorId)
        if (agendamentoAvulso) tipoAluno = 'avulso'
      }
    }
    setMudarHorarioCtx({ aula, devedorId, devedores, tipoAluno, fixoEntry, agendamentoAvulso })
  }

  // Disparado pelo botão "Remover horário do aluno" no AgendaAlunoModal.
  const handleRemoverSlot = () => {
    if (!modalCtx?.aula) return
    const aulaToRemove = modalCtx.aula
    setModalCtx(null)
    setConfirmRemAluno(aulaToRemove)
  }

  // Disparado após mudança de horário concluída — recarrega base no container
  // (AgendaNovaContainer expõe carregarBase via prop onRecarregarBase)
  const handleMudancaConcluida = () => {
    setModalCtx(null)
    onRecarregarBase?.()
  }

  const handleMarcar = async (aula, r, presente) => {
    if (isFuturo) return
    const res = await marcarPresencaRapida({
      aula, devedorId: r.devedorId, devedores: r.devedores,
      data: dataSel, userId,
      credito: creditos[r.devedorId], enviarNotifPresenca, presente
    })
    if (res.ok) {
      setPresencas(prev => ({ ...prev, [presKey(aula.id, r.devedorId)]: res.presenca }))
      if (res.novoCredito !== undefined) onCredito(r.devedorId, res.novoCredito)
    }
  }

  const handlePresencaChange = ({ presenca, novoCredito, removida }) => {
    if (!modalCtx) return
    const key = presKey(modalCtx.aula.id, modalCtx.devedorId)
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

  const totalNoDia = aulasTurmaDia.length + aulasAlunoDia.length

  return (
    <div>

      {/* Aulas do dia */}
      {loadingDia ? (
        <SkeletonList count={3} />
      ) : totalNoDia === 0 ? (
        <EmptyState
          variant={aulas.length === 0 ? 'first-use' : 'no-results'}
          icon="mdi:calendar-blank-outline"
          title={filtroAlunoIds
            ? `Nenhum horário com esse aluno ${[0, 6].includes(diaSemana) ? 'neste' : 'nesta'} ${DIAS_LONGO[diaSemana].toLowerCase()}`
            : `Nenhuma aula ${[0, 6].includes(diaSemana) ? 'neste' : 'nesta'} ${DIAS_LONGO[diaSemana].toLowerCase()}`}
          description={filtroAlunoIds
            ? 'Confira o nome ou use as setas para ver outro dia.'
            : aulas.length === 0
              ? 'Toque em Adicionar para criar a primeira turma ou aula.'
              : 'Use as setas lá em cima para ver outro dia.'}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {/* Cards de aluno individual */}
          {aulasAlunoDia.map(aula => {
            const pres = presencas[presKey(aula.id, aula.devedor_id)]
            return (
              <CardAluno
                key={aula.id}
                aula={aula}
                pres={pres}
                isFuturo={isFuturo}
                onClick={() => abrirAlunoModal(aula)}
              />
            )
          })}

          {/* Cards de turma */}
          {aulasTurmaDia.map(({ aula, roster }) => {
            const fila = listaEspera.filter(f => f.aula_id === aula.id)
            const cor = corDaAula(aula.descricao)

            return (
              <div key={aula.id} className={`agd-turma${aula.ativo ? '' : ' agd-turma--pausada'}`}>
                <div className="agd-turma__topo">
                  {/* Horário em destaque, na cor da turma */}
                  <div className="agd-turma__hora" style={{ backgroundColor: cor.bg, color: cor.text }}>
                    {aula.horario?.substring(0, 5)}
                  </div>

                  <div className="agd-turma__info">
                    <div className="agd-turma__nome">{aula.descricao || 'Turma'}</div>
                    <div className="agd-turma__meta">
                      <span className="agd-turma__meta-item">
                        <Icon icon="mdi:account-multiple-outline" width="14" />
                        {roster.length}/{aula.capacidade} vagas
                      </span>
                      {isFuturo && <span className="agd-turma__meta-item">Em breve</span>}
                      {aula.colaboradores?.nome && (
                        <span className="agd-turma__meta-item">Prof. {aula.colaboradores.nome.split(' ')[0]}</span>
                      )}
                      {aula.modalidades?.nome && (
                        <Badge size="xs" dot customColor={aula.modalidades.cor + '1a'} customTextColor={aula.modalidades.cor}>
                          {aula.modalidades.nome}
                        </Badge>
                      )}
                      {fila.length > 0 && <Badge size="xs" variant="warning">{fila.length} na fila</Badge>}
                      {!aula.ativo && <Badge size="xs" variant="default">Pausada</Badge>}
                    </div>
                  </div>

                  {/* ⋮ no canto: mesma coluna dos ⋮ dos alunos */}
                  <MenuTurma aula={aula}
                    onToggle={() => onToggleAtivoAula(aula)}
                    onEdit={() => onEditarAula(aula)}
                    onDelete={() => onExcluirAula(aula)} />
                </div>

                <div className="agd-turma__acoes">
                  <Button variant="outline" icon="mdi:account-plus-outline" fullWidth onClick={() => onAddFixo(aula, dataSel)}>
                    Adicionar aluno à turma
                  </Button>
                </div>

                {/* Roster expandido (lista de alunos) */}
                {roster.length === 0 ? (
                  <div className="agd-turma__vazia">Nenhum aluno nesta turma.</div>
                ) : <div>{roster.map(r => {
                  const pres = presencas[presKey(aula.id, r.devedorId)]
                  const fixoObj = r.tipo === 'fixo' ? fixos.find(f => f.aula_id === aula.id && f.devedor_id === r.devedorId) : null
                  const agObj = r.tipo === 'agendado' ? agendamentos.find(a => a.aula_id === aula.id && a.devedor_id === r.devedorId) : null
                  return (
                    <LinhaAluno key={r.tipo + r.devedorId}
                      r={r} pres={pres} isFuturo={isFuturo}
                      onMarcar={(presente) => handleMarcar(aula, r, presente)}
                      onAbrirEdicao={() => abrirModal(aula, r.devedorId, r.devedores)}
                      onMudarHorario={() => abrirMudarHorario(aula, r.devedorId, r.devedores)}
                      onAbrirFicha={() => navigate(`/app/clientes?abrir=${r.devedorId}`)}
                      onRemove={
                        fixoObj ? (e) => { e.stopPropagation(); onRemoverFixo(fixoObj) }
                        : agObj ? (e) => { e.stopPropagation(); setConfirmCancelAg(agObj) }
                        : null
                      }
                    />
                  )
                })}</div>}

                <FilaEspera fila={fila} />
              </div>
            )
          })}
        </div>
      )}

      {/* Modal de presença/falta */}
      {modalCtx && (
        <AgendaPresencaModal
          userId={userId}
          aula={modalCtx.aula}
          devedorId={modalCtx.devedorId}
          devedores={modalCtx.devedores}
          data={dataSel}
          presencaExistente={presencas[presKey(modalCtx.aula.id, modalCtx.devedorId)]}
          credito={creditos[modalCtx.devedorId]}
          enviarNotifPresenca={enviarNotifPresenca}
          onChange={handlePresencaChange}
          onClose={() => setModalCtx(null)}
          // Alterar horário: fecha esse modal e abre o de mudança
          onAlterarHorario={() => {
            const ctx = modalCtx
            setModalCtx(null)
            abrirMudarHorario(ctx.aula, ctx.devedorId, ctx.devedores)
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
          data={dataSel}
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

// ===== Card de aluno individual (mobile/lista) =====
// Card limpo focado no aluno. Sem botões inline — click abre o modal com
// todas as ações (presença, falta, remover horário).
// Visual:
//   • Avatar 48px (foto ou inicial em círculo gradiente)
//   • Nome em destaque + linha secundária com horário/tag
//   • Status pill à direita (Presente / Falta / Pendente / Em breve)
//   • Faixa lateral colorida discreta indicando status
//   • Hover: leve elevação por sombra
function CardAluno({ aula, pres, isFuturo, onClick }) {
  const nome = aula.devedores?.nome || 'Aluno'
  const status = pres
    ? (pres.presente ? 'presente' : 'falta')
    : (isFuturo ? 'futuro' : 'pendente')
  const selo = {
    presente: { variant: 'success', texto: 'Presente', icon: 'mdi:check-circle' },
    falta:    { variant: 'danger',  texto: 'Falta',    icon: 'mdi:close-circle' },
    pendente: { variant: 'warning', texto: 'Pendente', icon: 'mdi:clock-outline' },
    futuro:   { variant: 'info',    texto: 'Em breve', icon: 'mdi:calendar-clock-outline' }
  }[status]

  return (
    <button type="button" onClick={onClick}
      className={`agd-individual${aula.ativo ? '' : ' agd-individual--pausada'}`}
      aria-label={`${nome}, ${aula.horario?.substring(0, 5)}. ${selo.texto}. Abrir presença`}>
      <Avatar name={nome} src={aula.devedores?.foto_url || undefined} size="md" />
      <div className="agd-turma__info">
        <div className="agd-turma__nome">{nome}</div>
        <div className="agd-turma__meta">
          <span className="agd-turma__meta-item">
            <Icon icon="mdi:clock-outline" width="14" />
            {aula.horario?.substring(0, 5)}
          </span>
          {aula.descricao && <span className="agd-turma__meta-item">{aula.descricao}</span>}
        </div>
      </div>
      <Badge variant={selo.variant} icon={selo.icon} size="sm">{selo.texto}</Badge>
    </button>
  )
}

const navBtn = {
  width: '36px', height: '36px', borderRadius: '8px', flexShrink: 0,
  border: '1px solid var(--neutral-200)', backgroundColor: 'var(--neutral-0)', color: 'var(--color-brand-dark)',
  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center'
}
