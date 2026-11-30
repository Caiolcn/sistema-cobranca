import { useState } from 'react'
import { supabase } from './supabaseClient'
import { showToast } from './Toast'
import Select from './design-system/components/Select'
import TimeInput from './design-system/components/TimeInput'
import Input from './design-system/components/Input'
import Button from './design-system/components/Button'
import Modal from './design-system/components/Modal'
import Tabs from './design-system/components/Tabs'
import Badge from './design-system/components/Badge'
import './AgendaPartes.css'
import ModalidadePicker from './AgendaModalidadePicker'

// ==========================================
// Modal unificado da Agenda Nova
// Radio: "Aluno individual" (cria aula cap=1 + 1 fixo)
//     ou "Turma" (cria várias aulas dias × intervalo, lógica do AgendaAulaModal).
// Substitui a separação atual (AgendaSlotNovoModal + AgendaAulaModal-criar)
// para o usuário fazer tudo num lugar só.
// ==========================================

const DIAS_OPTS = [
  { valor: 1, abrev: 'Seg' },
  { valor: 2, abrev: 'Ter' },
  { valor: 3, abrev: 'Qua' },
  { valor: 4, abrev: 'Qui' },
  { valor: 5, abrev: 'Sex' },
  { valor: 6, abrev: 'Sáb' },
  { valor: 0, abrev: 'Dom' }
]

const gerarHorarios = (inicio, fim, intervaloMin) => {
  const out = []
  const [hI, mI] = (inicio || '').split(':').map(Number)
  const [hF, mF] = (fim || '').split(':').map(Number)
  if (Number.isNaN(hI) || Number.isNaN(hF)) return out
  let min = hI * 60 + (mI || 0)
  const max = hF * 60 + (mF || 0)
  while (min < max) {
    const h = String(Math.floor(min / 60)).padStart(2, '0')
    const m = String(min % 60).padStart(2, '0')
    out.push(`${h}:${m}`)
    min += intervaloMin
  }
  return out
}

const toHMS = (hhmm) => (hhmm && hhmm.length === 5 ? `${hhmm}:00` : hhmm)

export default function AgendaNovaCriarModal({
  userId, clientes = [], colaboradores = [], modalidades = [], onModalidadeCriada,
  onClose, onSavedAluno, onSavedTurma
}) {
  const [tipo, setTipo] = useState('aluno')
  const [salvando, setSalvando] = useState(false)

  // Aluno individual
  const [aluno, setAluno] = useState({
    devedorId: '',
    dias: [1],
    horario: '09:00',
    descricao: ''
  })

  // Turma
  const [turma, setTurma] = useState({
    dias: [1, 2, 3, 4, 5],
    horario: '09:00',
    horarioFim: '18:00',
    intervalo: 60,
    descricao: '',
    capacidade: 10,
    professorId: '',
    modalidadeId: ''
  })

  const setAlunoField = (k, v) => setAluno(prev => ({ ...prev, [k]: v }))
  const setTurmaField = (k, v) => setTurma(prev => ({ ...prev, [k]: v }))

  const toggleDiaTurma = (v) => {
    setTurma(prev => {
      if (prev.dias.includes(v)) {
        if (prev.dias.length === 1) return prev
        return { ...prev, dias: prev.dias.filter(d => d !== v) }
      }
      return { ...prev, dias: [...prev.dias, v] }
    })
  }

  const toggleDiaAluno = (v) => {
    setAluno(prev => {
      if (prev.dias.includes(v)) {
        if (prev.dias.length === 1) return prev
        return { ...prev, dias: prev.dias.filter(d => d !== v) }
      }
      return { ...prev, dias: [...prev.dias, v] }
    })
  }

  const previewHorarios = gerarHorarios(turma.horario, turma.horarioFim, turma.intervalo)

  // ===== Salvar aluno individual =====
  // Insere direto em `aulas` com devedor_id setado — não usa aulas_fixos.
  // Isso marca a linha como "aluno individual" (distinto de turma cap=1).
  // Um dia selecionado = uma linha em `aulas` (mesmo horário/descrição),
  // pra o cliente cadastrar vários dias da semana de uma vez.
  const salvarAluno = async () => {
    if (!aluno.devedorId) { showToast('Selecione o aluno', 'warning'); return }
    if (aluno.dias.length === 0) { showToast('Selecione pelo menos um dia', 'warning'); return }
    if (!aluno.horario) { showToast('Informe o horário', 'warning'); return }
    setSalvando(true)

    const registros = aluno.dias.map(d => ({
      user_id: userId,
      dia_semana: d,
      horario: toHMS(aluno.horario),
      descricao: aluno.descricao.trim(),
      capacidade: 1,
      devedor_id: aluno.devedorId,
      ativo: true
    }))

    const { data: aulasCriadas, error: errAula } = await supabase.from('aulas')
      .insert(registros)
      .select('*, devedores(id, nome, telefone, foto_url)')

    setSalvando(false)
    if (errAula) {
      showToast('Erro ao adicionar aluno: ' + errAula.message, 'error')
      return
    }

    const n = aulasCriadas?.length || 0
    showToast(n > 1 ? `Aluno adicionado em ${n} dias!` : 'Aluno adicionado!', 'success')
    onSavedAluno?.({ aulas: aulasCriadas || [] })
    onClose()
  }

  // ===== Salvar turma =====
  const salvarTurma = async () => {
    if (!turma.horario) { showToast('Informe o horário de início', 'warning'); return }
    if (turma.dias.length === 0) { showToast('Selecione pelo menos um dia', 'warning'); return }
    const capacidade = parseInt(turma.capacidade, 10)
    if (!capacidade || capacidade < 1) { showToast('Informe quantas vagas a turma tem', 'warning'); return }
    if (capacidade > 100) { showToast('Capacidade máxima é 100 vagas', 'warning'); return }

    const horarios = gerarHorarios(turma.horario, turma.horarioFim, turma.intervalo)
    if (horarios.length === 0) {
      showToast('Horário de início deve ser menor que o de fim', 'warning')
      return
    }

    setSalvando(true)
    const registros = []
    for (const d of turma.dias) for (const h of horarios) {
      registros.push({
        user_id: userId,
        dia_semana: d,
        horario: h,
        descricao: turma.descricao.trim(),
        capacidade,
        professor_id: turma.professorId || null,
        modalidade_id: turma.modalidadeId || null
      })
    }

    const { data, error } = await supabase.from('aulas').insert(registros).select()
    setSalvando(false)
    if (error) { showToast('Erro ao criar: ' + error.message, 'error'); return }
    showToast(`${registros.length} turma(s) criada(s)!`, 'success')
    onSavedTurma?.({ inserted: data || [] })
    onClose()
  }

  return (
    <Modal isOpen onClose={onClose} title="Adicionar à agenda" size="md" closeOnBackdrop={!salvando}>
      <Modal.Body>
        {/* Tipo: aluno individual × turma */}
        <Tabs
          variant="segmented"
          fullWidth
          value={tipo}
          onChange={setTipo}
          items={[
            { value: 'aluno', label: 'Aluno individual', icon: 'mdi:account-clock-outline' },
            { value: 'turma', label: 'Turma', icon: 'mdi:account-group-outline' }
          ]}
          style={{ marginBottom: '6px' }}
        />
        <p className="agd-ajuda" style={{ margin: '0 0 16px' }}>
          {tipo === 'aluno' ? 'Um aluno por horário, como personal ou avaliação.' : 'Várias vagas no mesmo horário.'}
        </p>

        {tipo === 'aluno' ? (
          <FormAluno aluno={aluno} setField={setAlunoField} toggleDia={toggleDiaAluno} clientes={clientes} />
        ) : (
          <FormTurma
            turma={turma}
            setField={setTurmaField}
            toggleDia={toggleDiaTurma}
            colaboradores={colaboradores}
            previewHorarios={previewHorarios}
            userId={userId}
            modalidades={modalidades}
            onModalidadeCriada={onModalidadeCriada}
          />
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose} disabled={salvando} style={{ flex: 1 }}>
          Cancelar
        </Button>
        <Button
          variant="primary"
          onClick={tipo === 'aluno' ? salvarAluno : salvarTurma}
          loading={salvando}
          style={{ flex: 2 }}
        >
          {tipo === 'aluno' ? 'Adicionar aluno' : 'Criar turma'}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

// ===== Formulários =====

function FormAluno({ aluno, setField, toggleDia, clientes }) {
  return (
    <div>
      <div style={fieldBlock}>
        <Select
          label="Aluno"
          required
          options={clientes.map(c => ({ value: c.id, label: c.nome }))}
          value={aluno.devedorId}
          onChange={(v) => setField('devedorId', v)}
          searchable
          clearable
          portal
          placeholder="Selecionar aluno…"
          searchPlaceholder="Buscar aluno…"
          emptyMessage="Nenhum aluno encontrado"
        />
      </div>

      <div style={fieldBlock}>
        <DiasSemana selecionados={aluno.dias} onToggle={toggleDia} />
        <p className="agd-ajuda">O aluno entra em cada dia marcado, no mesmo horário.</p>
      </div>

      <div style={fieldBlock}>
        <TimeInput
          label="Horário"
          value={aluno.horario}
          onChange={(v) => setField('horario', v)}
          portal
        />
      </div>

      <div style={{ ...fieldBlock, marginBottom: 0 }}>
        <Input
          label="Tag/Descrição"
          value={aluno.descricao}
          onChange={e => setField('descricao', e.target.value)}
          placeholder="Ex: Pilates, Avaliação, Personal..."
        />
      </div>
    </div>
  )
}

function FormTurma({ turma, setField, toggleDia, colaboradores, previewHorarios, userId, modalidades, onModalidadeCriada }) {
  return (
    <div>
      <div style={fieldBlock}>
        <DiasSemana selecionados={turma.dias} onToggle={toggleDia} />
      </div>

      {/* Lado a lado quando cabe; no celular quebra: Início em cima, Fim embaixo.
          minWidth 0 deixa o campo encolher — sem ele o Fim vazava para a direita. */}
      <div style={{ ...fieldBlock, display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ flex: '1 1 180px', minWidth: 0 }}>
          <TimeInput
            label="Início"
            value={turma.horario}
            onChange={(v) => setField('horario', v)}
            portal
          />
        </div>
        <div style={{ flex: '1 1 180px', minWidth: 0 }}>
          <TimeInput
            label="Fim"
            value={turma.horarioFim}
            onChange={(v) => setField('horarioFim', v)}
            portal
          />
        </div>
      </div>

      <div style={fieldBlock}>
        <span className="ds-input-label agd-rotulo" id="agd-duracao">Duração de cada aula</span>
        <div className="agd-chips" role="group" aria-labelledby="agd-duracao">
          {[30, 60, 90, 120].map(min => {
            const sel = turma.intervalo === min
            return (
              <button key={min} type="button" className="agd-chip" aria-pressed={sel} onClick={() => setField('intervalo', min)}>
                {min >= 60 ? `${String(min / 60).replace('.', ',')}h` : `${min} min`}
              </button>
            )
          })}
        </div>
      </div>

      {previewHorarios.length > 0 && (
        <div className="agd-previa" style={fieldBlock}>
          <div className="agd-previa__titulo">
            {previewHorarios.length * turma.dias.length} turma(s) serão criadas: {previewHorarios.length} horário(s) em {turma.dias.length} dia(s)
          </div>
          <div className="agd-chips">
            {previewHorarios.map(h => <Badge key={h} variant="info" size="sm">{h}</Badge>)}
          </div>
        </div>
      )}

      <div style={fieldBlock}>
        <Input
          label="Nome da turma"
          value={turma.descricao}
          onChange={e => setField('descricao', e.target.value)}
          placeholder="Ex: Pilates avançado"
        />
      </div>

      <div style={fieldBlock}>
        <ModalidadePicker
          userId={userId}
          modalidades={modalidades}
          value={turma.modalidadeId}
          onChange={(v) => setField('modalidadeId', v)}
          onCriada={onModalidadeCriada}
        />
      </div>

      <div style={fieldBlock}>
        <Input
          label="Capacidade (vagas)"
          type="number"
          min="1"
          max="100"
          value={turma.capacidade}
          // Guarda o texto cru: o dono precisa poder apagar tudo para digitar
          // outro número (antes voltava para 1 e travava). Valida no salvar.
          onChange={e => setField('capacidade', e.target.value.replace(/\D/g, '').slice(0, 3))}
        />
      </div>

      <div style={{ ...fieldBlock, marginBottom: 0 }}>
        <Select
          label="Professor"
          options={colaboradores.map(c => ({
            value: c.id,
            label: `${c.nome}${!c.ativo ? ' (inativo)' : ''}`
          }))}
          value={turma.professorId}
          onChange={(v) => setField('professorId', v)}
          searchable
          clearable
          portal
          placeholder="— Sem professor —"
          searchPlaceholder="Buscar professor…"
          emptyMessage="Nenhum professor encontrado"
        />
      </div>
    </div>
  )
}

const fieldBlock = { marginBottom: '16px' }

// Dias da semana como botões de alternar (aria-pressed) — mesmo visual
// dos chips de duração. Exportado pra o modal de Editar turma usar igual.
export function DiasSemana({ selecionados, onToggle }) {
  return (
    <>
      <span className="ds-input-label agd-rotulo" id="agd-dias">Dias da semana</span>
      <div className="agd-dias" role="group" aria-labelledby="agd-dias">
        {DIAS_OPTS.map(d => {
          const sel = selecionados.includes(d.valor)
          return (
            <button key={d.valor} type="button" className="agd-chip" aria-pressed={sel} onClick={() => onToggle(d.valor)}>
              {d.abrev}
            </button>
          )
        })}
      </div>
    </>
  )
}
