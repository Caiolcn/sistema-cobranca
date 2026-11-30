import { useState, useEffect } from 'react'
import { supabase } from './supabaseClient'
import { showToast } from './Toast'
import ModalidadePicker from './AgendaModalidadePicker'
import Modal from './design-system/components/Modal'
import Button from './design-system/components/Button'
import Input from './design-system/components/Input'
import Select from './design-system/components/Select'
import TimeInput from './design-system/components/TimeInput'
import Badge from './design-system/components/Badge'
import { DiasSemana } from './AgendaNovaCriarModal'
import './AgendaPartes.css'

// ==========================================
// Modal de criar/editar turma
// Criar: gera várias turmas (cada dia × cada horário no intervalo)
// Editar: atualiza apenas a turma selecionada
// ==========================================


const gerarHorarios = (inicio, fim, intervaloMin) => {
  const out = []
  const [hI, mI] = inicio.split(':').map(Number)
  const [hF, mF] = fim.split(':').map(Number)
  let min = hI * 60 + mI
  const max = hF * 60 + mF
  while (min < max) {
    const h = String(Math.floor(min / 60)).padStart(2, '0')
    const m = String(min % 60).padStart(2, '0')
    out.push(`${h}:${m}`)
    min += intervaloMin
  }
  return out
}

export default function AgendaAulaModal({ userId, editandoAula, colaboradores = [], modalidades = [], onModalidadeCriada, onClose, onSaved }) {
  const ehEdicao = !!editandoAula

  const [dias, setDias] = useState([1, 2, 3, 4, 5])
  const [horario, setHorario] = useState('09:00')
  const [horarioFim, setHorarioFim] = useState('18:00')
  const [intervalo, setIntervalo] = useState(60)
  const [descricao, setDescricao] = useState('')
  const [capacidade, setCapacidade] = useState(10)
  const [professorId, setProfessorId] = useState('')
  const [modalidadeId, setModalidadeId] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => {
    if (ehEdicao) {
      setDias([editandoAula.dia_semana])
      setHorario(editandoAula.horario?.substring(0, 5) || '09:00')
      setDescricao(editandoAula.descricao || '')
      setCapacidade(editandoAula.capacidade || 10)
      setProfessorId(editandoAula.professor_id || '')
      setModalidadeId(editandoAula.modalidade_id || '')
    }
  }, [editandoAula, ehEdicao])

  const toggleDia = (valor) => {
    if (ehEdicao) { setDias([valor]); return }
    setDias(prev => {
      if (prev.includes(valor)) {
        if (prev.length === 1) return prev
        return prev.filter(d => d !== valor)
      }
      return [...prev, valor]
    })
  }

  const salvar = async () => {
    if (!horario) { showToast('Informe o horário', 'warning'); return }
    if (dias.length === 0) { showToast('Selecione pelo menos um dia', 'warning'); return }
    const cap = parseInt(capacidade, 10)
    if (!cap || cap < 1) { showToast('Informe quantas vagas a turma tem', 'warning'); return }
    if (cap > 100) { showToast('Capacidade máxima é 100 vagas', 'warning'); return }

    setSalvando(true)

    const profPayload = professorId || null

    if (ehEdicao) {
      const { data, error } = await supabase.from('aulas')
        .update({
          dia_semana: dias[0], horario, descricao: descricao.trim(),
          capacidade: cap, professor_id: profPayload, modalidade_id: modalidadeId || null,
          updated_at: new Date().toISOString()
        })
        .eq('id', editandoAula.id).select()

      setSalvando(false)
      if (error) { showToast('Erro ao atualizar: ' + error.message, 'error'); return }
      showToast('Turma atualizada!', 'success')
      onSaved?.({ updated: data?.[0] })
      onClose()
    } else {
      const horarios = gerarHorarios(horario, horarioFim, intervalo)
      if (horarios.length === 0) {
        showToast('Horário de início deve ser menor que o de fim', 'warning')
        setSalvando(false); return
      }
      const registros = []
      for (const d of dias) for (const h of horarios) {
        registros.push({
          user_id: userId, dia_semana: d, horario: h,
          descricao: descricao.trim(), capacidade: cap, professor_id: profPayload,
          modalidade_id: modalidadeId || null
        })
      }
      const { data, error } = await supabase.from('aulas').insert(registros).select()
      setSalvando(false)
      if (error) { showToast('Erro ao criar: ' + error.message, 'error'); return }
      showToast(`${registros.length} turmas criadas! (${dias.length} dia(s) × ${horarios.length} horário(s))`, 'success')
      onSaved?.({ inserted: data || [] })
      onClose()
    }
  }

  const previewHorarios = ehEdicao ? [] : gerarHorarios(horario, horarioFim, intervalo)

  return (
    <Modal isOpen onClose={onClose} title={ehEdicao ? 'Editar turma' : 'Nova turma'} size="md" closeOnBackdrop={!salvando}>
      <Modal.Body>
        {/* Dias da semana */}
        <div style={{ marginBottom: '16px' }}>
          <DiasSemana selecionados={dias} onToggle={toggleDia} />
        </div>

        {/* Horário */}
        {ehEdicao ? (
          <div style={{ marginBottom: '16px' }}>
            <TimeInput label="Horário" value={horario} onChange={setHorario} portal />
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                <TimeInput label="Início" value={horario} onChange={setHorario} portal />
              </div>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                <TimeInput label="Fim" value={horarioFim} onChange={setHorarioFim} portal />
              </div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <span className="ds-input-label agd-rotulo" id="agd-aula-duracao">Duração de cada aula</span>
              <div className="agd-chips" role="group" aria-labelledby="agd-aula-duracao">
                {[30, 60, 90, 120].map(min => (
                  <button key={min} type="button" className="agd-chip" aria-pressed={intervalo === min} onClick={() => setIntervalo(min)}>
                    {min >= 60 ? `${String(min / 60).replace('.', ',')}h` : `${min} min`}
                  </button>
                ))}
              </div>
            </div>

            {previewHorarios.length > 0 && (
              <div className="agd-previa" style={{ marginBottom: '16px' }}>
                <div className="agd-previa__titulo">
                  {previewHorarios.length * dias.length} turma(s) serão criadas: {previewHorarios.length} horário(s) em {dias.length} dia(s)
                </div>
                <div className="agd-chips">
                  {previewHorarios.map(h => <Badge key={h} variant="info" size="sm">{h}</Badge>)}
                </div>
              </div>
            )}
          </>
        )}

        {/* Nome */}
        <div style={{ marginBottom: '16px' }}>
          <Input label="Nome da turma" value={descricao} onChange={e => setDescricao(e.target.value)} placeholder="Ex: Pilates avançado" />
        </div>

        {/* Modalidade */}
        <div style={{ marginBottom: '16px' }}>
          <ModalidadePicker
            userId={userId}
            modalidades={modalidades}
            value={modalidadeId}
            onChange={setModalidadeId}
            onCriada={onModalidadeCriada}
          />
        </div>

        {/* Capacidade */}
        <div style={{ marginBottom: '16px' }}>
          <Input
            label="Capacidade (vagas)"
            type="number" min="1" max="100" inputMode="numeric"
            value={capacidade}
            onChange={e => setCapacidade(e.target.value.replace(/\D/g, '').slice(0, 3))}
          />
        </div>

        {/* Professor */}
        <div>
          <Select
            label="Professor"
            options={colaboradores.map(c => ({ value: c.id, label: `${c.nome}${!c.ativo ? ' (inativo)' : ''}` }))}
            value={professorId}
            onChange={(v) => setProfessorId(v || '')}
            searchable
            clearable
            portal
            placeholder="— Sem professor —"
            searchPlaceholder="Buscar professor…"
            emptyMessage="Nenhum professor encontrado"
          />
          {colaboradores.length === 0 && (
            <p className="agd-ajuda">Cadastre professores em Configurações › Colaboradores.</p>
          )}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose} disabled={salvando} style={{ flex: 1 }}>Cancelar</Button>
        <Button variant="primary" onClick={salvar} loading={salvando} style={{ flex: 2 }}>
          {ehEdicao ? 'Salvar' : 'Criar turma'}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}
