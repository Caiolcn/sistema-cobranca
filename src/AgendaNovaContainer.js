import { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { showToast } from './Toast'
import ConfirmModal from './ConfirmModal'
import { SkeletonList } from './components/Skeleton'
import useWindowSize from './hooks/useWindowSize'
import { useUser } from './contexts/UserContext'
import { isoDate, parseISO, addDias, inicioSemana, MESES } from './agendaUtils'
import AgendaNovaDia from './AgendaNovaDia'
import AgendaNovaSemana from './AgendaNovaSemana'
import AgendaAulaModal from './AgendaAulaModal'
import AgendaFixoModal from './AgendaFixoModal'
import AgendaDatePicker from './AgendaDatePicker'
import AgendaExportarModal from './AgendaExportarModal'
import AgendaNovaCriarModal from './AgendaNovaCriarModal'
import SearchInput from './design-system/components/SearchInput'
import Button from './design-system/components/Button'
import Alert from './design-system/components/Alert'

// ==========================================
// Agenda NOVA — container experimental (rota /app/agenda-nova).
// Visão única responsiva:
//   - Desktop → AgendaSemana (grade 7d × hora, igual modo "Semana" atual)
//   - Mobile  → AgendaDia    (uma data por vez, igual modo "Dia" atual)
// Toggle de modos foi removido — voltará quando definirmos os layouts futuros.
// Botão "Nova" abre o AgendaNovaCriarModal (radio: Aluno individual | Turma).
// ==========================================

export default function AgendaNovaContainer() {
  const { userId } = useUser()
  const { isMobile } = useWindowSize()

  const [dataSel, setDataSel] = useState(() => isoDate(new Date()))

  // Aviso de presença no WhatsApp: só LÊ aqui. Liga/desliga em
  // WhatsApp › Mensagens automáticas › Aulas › Presença e falta.
  const [enviarNotifPresenca, setEnviarNotifPresenca] = useState(false)
  useEffect(() => {
    if (!userId) return
    supabase.from('config').select('valor')
      .eq('chave', `${userId}_notif_presenca_whatsapp`).maybeSingle()
      .then(({ data }) => setEnviarNotifPresenca(data?.valor === 'true'))
  }, [userId])

  // Base
  const [aulas, setAulas] = useState([])
  const [fixos, setFixos] = useState([])
  const [clientes, setClientes] = useState([])
  const [colaboradores, setColaboradores] = useState([])
  const [modalidades, setModalidades] = useState([])
  const [creditos, setCreditos] = useState({})
  const [loadingBase, setLoadingBase] = useState(true)
  const [versao, setVersao] = useState(0)

  // Modais
  const [criarAberto, setCriarAberto] = useState(false)
  const [aulaModal, setAulaModal] = useState(null) // { aula } — para editar turma existente
  const [fixoModal, setFixoModal] = useState(null) // { aula, data }
  const [exportarAberto, setExportarAberto] = useState(false)
  const [confirmExcluirAula, setConfirmExcluirAula] = useState(null)
  const [confirmRemoverFixo, setConfirmRemoverFixo] = useState(null)

  // Busca por aluno (igual a Mensalidades): mostra só os horários que têm
  // algum aluno com o nome digitado. Substituiu o botão Filtrar + modal.
  const [buscaAluno, setBuscaAluno] = useState('')

  // --- carregar base ---
  const carregarBase = useCallback(async () => {
    if (!userId) return
    setLoadingBase(true)
    const [aulasRes, fixosRes, clientesRes, colabRes, modalRes] = await Promise.all([
      // Agenda Nova vê AMBOS: turmas (devedor_id NULL) e alunos individuais
      // (devedor_id setado). O join `devedores` traz o aluno quando é individual;
      // pra turmas o campo vem null e os alunos seguem via `aulas_fixos`.
      supabase.from('aulas')
        .select('*, colaboradores(id, nome), devedores(id, nome, telefone, foto_url, lixo), modalidades(id, nome, cor)')
        // Traz as turmas pausadas também: elas ficam na grade apagadas
        // (opacity) e o dono clica nelas para retomar. Sem isso a turma
        // pausada sumia depois de recarregar e parecia excluída.
        .eq('user_id', userId).order('horario'),
      // !inner + filtro de lixo: aluno fixo em lixeira não entra no roster
      supabase.from('aulas_fixos')
        .select('*, devedores!inner(nome, telefone, foto_url, lixo)')
        .eq('user_id', userId)
        .or('lixo.is.null,lixo.eq.false', { referencedTable: 'devedores' }),
      supabase.from('devedores')
        .select('id, nome, telefone, foto_url, aulas_restantes, aulas_total')
        .eq('user_id', userId)
        .or('lixo.is.null,lixo.eq.false')
        .order('nome'),
      supabase.from('colaboradores')
        .select('id, nome, cargo, ativo')
        .eq('user_id', userId)
        .order('nome'),
      supabase.from('modalidades')
        .select('id, nome, cor')
        .eq('user_id', userId)
        .order('nome')
    ])
    if (aulasRes.data) setAulas(aulasRes.data)
    if (fixosRes.data) setFixos(fixosRes.data.filter(f => f.ativo !== false))
    if (colabRes.data) setColaboradores(colabRes.data)
    if (modalRes.data) setModalidades(modalRes.data)
    if (clientesRes.data) {
      setClientes(clientesRes.data)
      const m = {}
      clientesRes.data.forEach(d => {
        if (d.aulas_restantes !== null && d.aulas_restantes !== undefined) {
          m[d.id] = { aulas_restantes: d.aulas_restantes, aulas_total: d.aulas_total, nome: d.nome }
        }
      })
      setCreditos(m)
    }
    setLoadingBase(false)
  }, [userId])

  useEffect(() => { carregarBase() }, [carregarBase])

  // realtime: agendamentos online (link público)
  useEffect(() => {
    if (!userId) return
    const channel = supabase
      .channel(`agenda-nova-rt-${userId}`)
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'agendamentos', filter: `user_id=eq.${userId}` },
        () => setVersao(v => v + 1))
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [userId])

  const aplicarCredito = useCallback((devedorId, novoRestante) => {
    setCreditos(prev => prev[devedorId]
      ? { ...prev, [devedorId]: { ...prev[devedorId], aulas_restantes: novoRestante } }
      : prev)
  }, [])

  // --- CRUD AULAS (edição/exclusão de turma existente) ---
  const abrirEditarAula = (aula) => setAulaModal({ aula })

  const attachProf = useCallback((aula) => {
    const prof = aula.professor_id ? colaboradores.find(c => c.id === aula.professor_id) : null
    const mod = aula.modalidade_id ? modalidades.find(m => m.id === aula.modalidade_id) : null
    return {
      ...aula,
      colaboradores: prof ? { id: prof.id, nome: prof.nome } : null,
      modalidades: mod ? { id: mod.id, nome: mod.nome, cor: mod.cor } : null
    }
  }, [colaboradores, modalidades])

  // Modalidade criada na hora pelo ModalidadePicker — adiciona à lista local
  const adicionarModalidade = useCallback((nova) => {
    if (!nova) return
    setModalidades(prev => prev.some(m => m.id === nova.id)
      ? prev
      : [...prev, nova].sort((a, b) => a.nome.localeCompare(b.nome)))
  }, [])

  const onAulaSalva = ({ inserted, updated }) => {
    if (inserted) setAulas(prev => [...prev, ...inserted.map(attachProf)].sort((a, b) => (a.horario || '').localeCompare(b.horario || '')))
    if (updated) setAulas(prev => prev.map(a => a.id === updated.id ? attachProf({ ...a, ...updated }) : a))
    setVersao(v => v + 1)
  }

  const toggleAtivoAula = async (aula) => {
    const { error } = await supabase.from('aulas')
      .update({ ativo: !aula.ativo, updated_at: new Date().toISOString() })
      .eq('id', aula.id)
    if (error) { showToast('Erro ao alternar turma: ' + error.message, 'error'); return }
    setAulas(prev => prev.map(a => a.id === aula.id ? { ...a, ativo: !a.ativo } : a))
    setVersao(v => v + 1)
  }

  const excluirAula = async (aula) => {
    const { error } = await supabase.from('aulas').delete().eq('id', aula.id)
    if (error) { showToast('Erro ao excluir turma: ' + error.message, 'error'); return }
    showToast('Turma removida!', 'success')
    setAulas(prev => prev.filter(a => a.id !== aula.id))
    setFixos(prev => prev.filter(f => f.aula_id !== aula.id))
    setVersao(v => v + 1)
    setConfirmExcluirAula(null)
  }

  // --- FIXOS / AVULSOS (adicionar aluno a turma existente) ---
  const abrirAddFixo = (aula, data) => setFixoModal({ aula, data })
  const onAlunoAdicionado = (res) => {
    if (!res) return
    // `fixos` (plural, multi-turma) é o novo formato; mantemos `fixo` (single)
    // como fallback caso algum caller antigo ainda use.
    if (res.tipo === 'fixo') {
      if (Array.isArray(res.fixos) && res.fixos.length > 0) {
        setFixos(prev => [...prev, ...res.fixos])
      } else if (res.fixo) {
        setFixos(prev => [...prev, res.fixo])
      }
    }
    if (res.tipo === 'avulso') setVersao(v => v + 1)
  }

  const removerFixo = async (fixo) => {
    const { error } = await supabase.from('aulas_fixos').delete().eq('id', fixo.id)
    if (error) { showToast('Erro ao remover fixo: ' + error.message, 'error'); return }
    const primeiroNome = fixo?.devedores?.nome?.split(' ')[0] || 'Aluno'
    showToast(`${primeiroNome} removido dos fixos`, 'success')
    setFixos(prev => prev.filter(f => f.id !== fixo.id))
    setConfirmRemoverFixo(null)
  }

  // --- handlers do modal "Nova" ---
  // Aluno individual: 1+ aulas (uma por dia da semana escolhido) vêm com
  // `devedores` já joined (inseridas com devedor_id setado). Não usa aulas_fixos.
  const onAlunoIndividualCriado = ({ aulas }) => {
    if (!aulas?.length) return
    const completas = aulas.map(a => ({ ...a, colaboradores: null }))
    setAulas(prev => [...prev, ...completas]
      .sort((a, b) => (a.horario || '').localeCompare(b.horario || '')))
    setVersao(v => v + 1)
  }

  // Remoção do horário de um aluno individual (delete na linha de aulas).
  // CASCADE não dispara aqui (deletamos a aula, não o devedor), então não
  // afeta dados do aluno em si — apenas o slot na agenda.
  const removerAlunoIndividual = async (aula) => {
    const { error } = await supabase.from('aulas').delete().eq('id', aula.id)
    if (error) { showToast('Erro ao remover: ' + error.message, 'error'); return }
    const primeiroNome = aula?.devedores?.nome?.split(' ')[0] || 'Aluno'
    showToast(`Horário de ${primeiroNome} removido`, 'success')
    setAulas(prev => prev.filter(a => a.id !== aula.id))
    setVersao(v => v + 1)
  }

  // --- créditos baixos ---
  const lowCredit = useMemo(() => {
    const lista = []
    Object.entries(creditos).forEach(([id, c]) => {
      if (c.aulas_restantes !== null && c.aulas_restantes !== undefined && c.aulas_restantes <= 2) {
        lista.push({ id, ...c })
      }
    })
    return lista
  }, [creditos])

  // Turma pausada continua visível; aula INDIVIDUAL pausada é resto de aluno
  // excluído ou horário trocado, então essa não aparece.
  const aulasVisiveis = useMemo(() =>
    aulas.filter(a => a.ativo !== false || !a.devedor_id)
  , [aulas])
  const aulasAtivas = useMemo(() => aulas.filter(a => a.ativo !== false), [aulas])

  const totalOcupado = useCallback((aulaId) => fixos.filter(f => f.aula_id === aulaId).length, [fixos])

  // Ids dos alunos que batem com a busca (null = sem busca). Ignora acento e
  // maiúscula. Memo precisa vir ANTES de qualquer early return.
  const filtroAlunoIds = useMemo(() => {
    const norm = (t) => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    const q = norm(buscaAluno)
    if (!q) return null
    return new Set(clientes.filter(c => norm(c.nome).includes(q)).map(c => c.id))
  }, [clientes, buscaAluno])

  if (loadingBase) {
    return <div style={{ paddingTop: '12px' }}><SkeletonList count={5} /></div>
  }

  const subProps = {
    enviarNotifPresenca, dataSel, setDataSel,
    aulas: aulasVisiveis, fixos, creditos, onCredito: aplicarCredito,
    versao,
    filtroAlunoIds,
    onEditarAula: abrirEditarAula,
    onToggleAtivoAula: toggleAtivoAula,
    onExcluirAula: (aula) => setConfirmExcluirAula(aula),
    onAddFixo: abrirAddFixo,
    onRemoverFixo: (fixo) => setConfirmRemoverFixo(fixo),
    onRemoverAluno: removerAlunoIndividual,
    // Recarrega base após mudança de horário no AgendaAlunoModal
    onRecarregarBase: carregarBase
  }

  // Label do range de datas baseado no modo (mobile=Dia, desktop=Semana)
  const labelRange = (() => {
    const d = parseISO(dataSel)
    if (isMobile) {
      const dia = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][d.getDay()]
      return `${dia}, ${d.getDate()} de ${MESES[d.getMonth()].slice(0, 3).toLowerCase()}.`
    }
    const ini = parseISO(inicioSemana(dataSel))
    const fim = parseISO(addDias(inicioSemana(dataSel), 6))
    if (ini.getMonth() === fim.getMonth()) {
      return `${ini.getDate()} - ${fim.getDate()} de ${MESES[fim.getMonth()].slice(0, 3)}. de ${fim.getFullYear()}`
    }
    return `${ini.getDate()} de ${MESES[ini.getMonth()].slice(0, 3)}. - ${fim.getDate()} de ${MESES[fim.getMonth()].slice(0, 3)}. de ${fim.getFullYear()}`
  })()

  return (
    <div>
      {/* Barra de cima
          Celular: linha 1 = ‹ data ›; linha 2 = busca; linha 3 = Exportar · Adicionar
          (mesmo trio de Alunos/Financeiro, sem ícones).
          Computador: tudo numa linha, com texto e ícone. */}
      <div className="agd-barra">
        <div className="agd-nav">
          <Button variant="outline" size="sm" icon="mdi:chevron-left" iconOnly
            aria-label={isMobile ? 'Dia anterior' : 'Semana anterior'}
            onClick={() => setDataSel(addDias(dataSel, isMobile ? -1 : -7))} />
          <AgendaDatePicker
            value={dataSel}
            onChange={setDataSel}
            align="left"
            renderTrigger={({ abrir }) => (
              <button type="button" className="agd-data" onClick={abrir} aria-label={`Escolher data. Atual: ${labelRange}`}>
                <Icon icon="mdi:calendar-blank-outline" width="18" />
                <span>{labelRange}</span>
              </button>
            )}
          />
          <Button variant="outline" size="sm" icon="mdi:chevron-right" iconOnly
            aria-label={isMobile ? 'Próximo dia' : 'Próxima semana'}
            onClick={() => setDataSel(addDias(dataSel, isMobile ? 1 : 7))} />
          {/* No celular o "Hoje" fica só dentro do calendário */}
          {!isMobile && (
            <Button variant="ghost" size="sm" onClick={() => setDataSel(isoDate(new Date()))}>
              Hoje
            </Button>
          )}
        </div>

        <div className="agd-acoes">
          <SearchInput
            className="agd-busca"
            placeholder="Buscar aluno..."
            aria-label="Buscar aluno nos horários"
            value={buscaAluno}
            onChange={(e) => setBuscaAluno(e.target.value)}
            style={isMobile ? undefined : { width: '260px' }}
          />

          <Button variant="outline" icon={isMobile ? undefined : 'fluent:arrow-download-24-regular'} onClick={() => setExportarAberto(true)} className="agd-btn">
            Exportar
          </Button>

          <Button variant="primary" icon={isMobile ? undefined : 'mdi:plus'} onClick={() => setCriarAberto(true)} className="agd-btn">
            Adicionar
          </Button>
        </div>
      </div>

      {/* Alerta créditos baixos */}
      {lowCredit.length > 0 && (
        <Alert variant="warning" style={{ marginBottom: '12px' }}>
          {lowCredit.length} aluno{lowCredit.length > 1 ? 's' : ''} com poucas aulas restantes:{' '}
          <strong>{lowCredit.slice(0, 3).map(c => `${(c.nome || '').split(' ')[0]} (${c.aulas_restantes})`).join(', ')}</strong>
          {lowCredit.length > 3 && ` +${lowCredit.length - 3}`}
        </Alert>
      )}


      <style>{`
        .agd-barra { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
        .agd-nav { display: flex; align-items: center; gap: 4px; min-width: 0; }
        .agd-acoes { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .agd-data {
          display: inline-flex; align-items: center; gap: 8px;
          height: 36px; padding: 0 10px; margin: 0 2px;
          border: 1px solid transparent; border-radius: var(--radius-md);
          background: transparent; color: var(--color-text-primary);
          font-family: inherit; font-size: var(--text-sm); font-weight: var(--weight-semibold);
          cursor: pointer; white-space: nowrap;
        }
        .agd-data:hover { background: var(--color-bg-muted); border-color: var(--color-border-subtle); }
        .agd-data:focus-visible { outline: none; box-shadow: var(--focus-ring); }
        @media (max-width: 640px) {
          .agd-barra { flex-direction: column; align-items: stretch; gap: 8px; }
          .agd-nav { justify-content: space-between; }
          .agd-nav > div { flex: 1; min-width: 0; display: flex; justify-content: center; text-align: center; }
          .agd-data { height: 40px; }
          /* grade de 3 colunas iguais: com flex o padding dos botões entra
             fora da conta e os botões ficavam de tamanhos diferentes */
          .agd-acoes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .agd-acoes .agd-busca { grid-column: 1 / -1; }
        }
      `}</style>

      {/* Visão única responsiva: mobile=Dia, desktop=Semana */}
      {isMobile ? <AgendaNovaDia {...subProps} /> : <AgendaNovaSemana {...subProps} />}

      {/* ===== Modais ===== */}
      {criarAberto && (
        <AgendaNovaCriarModal
          userId={userId}
          clientes={clientes}
          colaboradores={colaboradores}
          modalidades={modalidades}
          onModalidadeCriada={adicionarModalidade}
          onSavedAluno={onAlunoIndividualCriado}
          onSavedTurma={onAulaSalva}
          onClose={() => setCriarAberto(false)}
        />
      )}

      {aulaModal && (
        <AgendaAulaModal
          userId={userId}
          editandoAula={aulaModal.aula}
          colaboradores={colaboradores}
          modalidades={modalidades}
          onModalidadeCriada={adicionarModalidade}
          onSaved={onAulaSalva}
          onClose={() => setAulaModal(null)}
        />
      )}

      {fixoModal && (
        <AgendaFixoModal
          userId={userId}
          aula={fixoModal.aula}
          data={fixoModal.data}
          clientes={clientes}
          fixosDaAula={fixos.filter(f => f.aula_id === fixoModal.aula.id)}
          vagasOcupadas={totalOcupado(fixoModal.aula.id)}
          aulas={aulasAtivas}
          fixos={fixos}
          onSaved={onAlunoAdicionado}
          onClose={() => setFixoModal(null)}
        />
      )}

      {exportarAberto && (
        <AgendaExportarModal
          userId={userId}
          colaboradores={colaboradores}
          clientes={clientes}
          onClose={() => setExportarAberto(false)}
        />
      )}

      <ConfirmModal
        isOpen={!!confirmExcluirAula}
        onClose={() => setConfirmExcluirAula(null)}
        onConfirm={() => excluirAula(confirmExcluirAula)}
        title="Excluir turma"
        message="Tem certeza que deseja excluir esta turma? Alunos fixos e agendamentos futuros serão removidos."
        confirmText="Excluir"
        confirmColor="var(--danger-500)"
      />

      <ConfirmModal
        isOpen={!!confirmRemoverFixo}
        onClose={() => setConfirmRemoverFixo(null)}
        onConfirm={() => removerFixo(confirmRemoverFixo)}
        title="Remover aluno fixo"
        message={`Tem certeza que deseja remover ${confirmRemoverFixo?.devedores?.nome?.split(' ')[0] || 'este aluno'} dos fixos desta aula?`}
        confirmText="Remover"
        confirmColor="var(--danger-500)"
      />
    </div>
  )
}
