import { useState, useEffect } from 'react'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { showToast } from './Toast'
import { exportarPresencas, exportarPresencasPDF } from './utils/exportUtils'
import { isoDate, addDias } from './agendaUtils'
import Select from './design-system/components/Select'
import Button from './design-system/components/Button'
import Modal from './design-system/components/Modal'
import Tabs from './design-system/components/Tabs'
import './AgendaPartes.css'
import AgendaDatePicker from './AgendaDatePicker'

// ==========================================
// Modal de exportação de presenças
// Filtros: período (com presets), professor, aluno.
// Saída: planilha do Excel (.xlsx) ou PDF.
// ==========================================

const PRESETS = [
  { v: 'tudo',   label: 'Tudo' },
  { v: '7d',     label: 'Últimos 7 dias' },
  { v: '30d',    label: 'Últimos 30 dias' },
  { v: 'custom', label: 'Personalizado' }
]

const formatarBR = (iso) => {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

export default function AgendaExportarModal({ userId, colaboradores = [], clientes = [], onClose }) {
  const [preset, setPreset] = useState('tudo')
  const [dataIni, setDataIni] = useState('')
  const [dataFim, setDataFim] = useState('')
  const [colaboradorId, setColaboradorId] = useState('')
  const [devedorId, setDevedorId] = useState('')
  const [formato, setFormato] = useState('csv')
  const [exportando, setExportando] = useState(false)

  // Atualiza datas conforme preset
  useEffect(() => {
    if (preset === 'custom') return
    const hojeISO = isoDate(new Date())
    if (preset === 'tudo') { setDataIni(''); setDataFim(''); return }
    if (preset === '30d') { setDataIni(addDias(hojeISO, -30)); setDataFim(hojeISO); return }
    if (preset === '7d')  { setDataIni(addDias(hojeISO, -7));  setDataFim(hojeISO); return }
  }, [preset])

  const buscarPresencas = async () => {
    let query = supabase
      .from('presencas')
      .select(`
        id, data, presente, observacao, aula_id, devedor_id,
        devedores(nome, telefone),
        aulas(horario, descricao, dia_semana, professor_id, colaboradores(nome))
      `)
      .eq('user_id', userId)
      .not('aula_id', 'is', null)
      .order('data', { ascending: false })

    if (dataIni) query = query.gte('data', dataIni)
    if (dataFim) query = query.lte('data', dataFim)
    if (devedorId) query = query.eq('devedor_id', devedorId)

    const { data, error } = await query
    if (error) throw error

    // Filtro de professor é client-side (PostgREST não tem nested filter direto)
    let res = data || []
    if (colaboradorId) res = res.filter(p => p.aulas?.professor_id === colaboradorId)

    return res.map(p => ({
      data: p.data,
      diaSemana: p.aulas?.dia_semana ?? null,
      horario: p.aulas?.horario || '',
      turma: p.aulas?.descricao || '',
      professor: p.aulas?.colaboradores?.nome || '',
      aluno: p.devedores?.nome || '',
      telefone: p.devedores?.telefone || '',
      presente: p.presente,
      observacao: p.observacao || ''
    }))
  }

  const construirSubtitulo = () => {
    const partes = []
    if (dataIni && dataFim) partes.push(`${formatarBR(dataIni)} a ${formatarBR(dataFim)}`)
    else if (dataIni) partes.push(`a partir de ${formatarBR(dataIni)}`)
    else if (dataFim) partes.push(`até ${formatarBR(dataFim)}`)
    else partes.push('Todo o período')
    if (colaboradorId) {
      const c = colaboradores.find(x => x.id === colaboradorId)
      if (c) partes.push(`Prof. ${c.nome}`)
    }
    if (devedorId) {
      const a = clientes.find(x => x.id === devedorId)
      if (a) partes.push(`Aluno: ${a.nome}`)
    }
    return partes.join('  •  ')
  }

  const handleExport = async () => {
    setExportando(true)
    try {
      const dados = await buscarPresencas()
      if (dados.length === 0) {
        showToast('Nenhuma presença para esse filtro.', 'warning')
        setExportando(false); return
      }
      if (formato === 'csv') exportarPresencas(dados)
      else await exportarPresencasPDF(dados, { subtitulo: construirSubtitulo() })
      showToast(`${dados.length} presença(s) exportada(s)!`, 'success')
      onClose()
    } catch (e) {
      showToast('Erro ao exportar: ' + (e.message || e), 'error')
    }
    setExportando(false)
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Exportar presenças"
      subtitle="Filtre por período, professor ou aluno e baixe em planilha ou PDF."
      size="md"
      closeOnBackdrop={!exportando}
    >
      <Modal.Body>
        {/* Período */}
        <div style={{ marginBottom: '16px' }}>
          <span className="ds-input-label agd-rotulo" id="agd-exp-periodo">Período</span>
          <div className="agd-chips" role="group" aria-labelledby="agd-exp-periodo" style={{ marginBottom: '8px' }}>
            {PRESETS.map(p => (
              <button key={p.v} type="button" className="agd-chip" aria-pressed={preset === p.v} onClick={() => setPreset(p.v)}>
                {p.label}
              </button>
            ))}
          </div>
          {preset !== 'tudo' && (
            <div style={{ display: 'flex', gap: '8px' }}>
              <DateField label="De" value={dataIni} onChange={(v) => { setPreset('custom'); setDataIni(v) }} />
              <DateField label="Até" value={dataFim} onChange={(v) => { setPreset('custom'); setDataFim(v) }} />
            </div>
          )}
        </div>

        <div style={{ marginBottom: '16px' }}>
          <Select
            label="Professor"
            options={colaboradores.map(c => ({ value: c.id, label: `${c.nome}${!c.ativo ? ' (inativo)' : ''}` }))}
            value={colaboradorId}
            onChange={(v) => setColaboradorId(v)}
            searchable clearable portal
            placeholder="Todos"
            searchPlaceholder="Buscar professor…"
            emptyMessage="Nenhum professor encontrado"
          />
        </div>

        <div style={{ marginBottom: '16px' }}>
          <Select
            label="Aluno"
            options={clientes.map(c => ({ value: c.id, label: c.nome }))}
            value={devedorId}
            onChange={(v) => setDevedorId(v)}
            searchable clearable portal
            placeholder="Todos"
            searchPlaceholder="Buscar aluno…"
            emptyMessage="Nenhum aluno encontrado"
          />
        </div>

        <div>
          <span className="ds-input-label agd-rotulo">Formato</span>
          <Tabs
            variant="segmented"
            fullWidth
            value={formato}
            onChange={(v) => setFormato(v || 'csv')}
            items={[
              { value: 'csv', label: 'Planilha (Excel)', icon: 'mdi:file-excel-outline' },
              { value: 'pdf', label: 'PDF', icon: 'mdi:file-pdf-box' }
            ]}
          />
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose} disabled={exportando} style={{ flex: 1 }}>Cancelar</Button>
        <Button variant="primary" icon="fluent:arrow-download-24-regular" onClick={handleExport} loading={exportando} style={{ flex: 2 }}>
          Exportar
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

// Trigger usa as MESMAS classes do Select DS pra garantir visual idêntico
function DateField({ label, value, onChange }) {
  const valorFmt = value
    ? (() => { const [y, m, d] = value.split('-'); return `${d}/${m}/${y}` })()
    : ''
  return (
    <div className="ds-input-field" style={{ flex: 1, minWidth: 0 }}>
      {label && (
        <label className="ds-input-label" style={{ marginBottom: 0 }}>{label}</label>
      )}
      <AgendaDatePicker
        value={value}
        onChange={onChange}
        align="left"
        popupZIndex={10100}
        renderTrigger={({ aberto, abrir }) => (
          <button
            type="button"
            onClick={abrir}
            className={`ds-select-trigger ds-select-trigger--md${aberto ? ' ds-select-trigger--open' : ''}`}>
            <span className="ds-select-content">
              {valorFmt
                ? <span className="ds-select-value-text">{valorFmt}</span>
                : <span className="ds-select-placeholder">dd/mm/aaaa</span>}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', paddingRight: '12px', color: 'var(--color-text-muted, #94a3b8)' }}>
              <Icon icon="mdi:calendar-blank-outline" width={18} />
            </span>
          </button>
        )}
      />
    </div>
  )
}
