import { useState, useMemo, useEffect } from 'react'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { showToast } from './Toast'
import { parseISO, DIAS_LONGO, DIAS_CURTO, MESES } from './agendaUtils'
import Select from './design-system/components/Select'
import Button from './design-system/components/Button'
import Modal from './design-system/components/Modal'
import Tabs from './design-system/components/Tabs'
import Badge from './design-system/components/Badge'
import Checkbox from './design-system/components/Checkbox'
import './AgendaPartes.css'

// ==========================================
// Modal de adicionar aluno a uma turma
// Fixo  → grava em aulas_fixos (volta toda semana) — agora com MULTI-SELECT
//         de turmas (mesma sessão adiciona em várias turmas).
// Avulso → grava em agendamentos (só nesta data) — comportamento inalterado.
// ==========================================

const TIPOS = [
  { v: 'fixo',   label: 'Toda semana',   icon: 'mdi:calendar-sync' },
  { v: 'avulso', label: 'Só nesta data', icon: 'mdi:calendar-today' }
]

export default function AgendaFixoModal({
  userId, aula, data, clientes,
  fixosDaAula, vagasOcupadas,
  // Novos props pra multi-select
  aulas = [], fixos = [],
  onClose, onSaved
}) {
  const podeAvulso = !!data
  const [tipo, setTipo] = useState('fixo')
  const [devedorId, setDevedorId] = useState('')
  // Conjunto de aulas onde o aluno será adicionado (default: só a origem)
  const [turmasSelecionadas, setTurmasSelecionadas] = useState(new Set([aula.id]))
  // Dias expandidos na lista. Default: todos fechados — o usuário expande o que precisar.
  const [diasExpandidos, setDiasExpandidos] = useState(new Set())
  const [salvando, setSalvando] = useState(false)

  // No avulso a lista de alunos exclui quem já é fixo dessa turma
  // (avulso só faz sentido pra quem NÃO vem fixo). No fixo deixamos a lista
  // completa porque o aluno pode estar fixo em outras turmas mas não nesta.
  const opcoesAluno = useMemo(() => {
    const base = tipo === 'avulso'
      ? clientes.filter(c => !fixosDaAula.some(f => f.devedor_id === c.id))
      : clientes
    return base.map(c => ({ value: c.id, label: c.nome }))
  }, [clientes, fixosDaAula, tipo])

  // Resetar seleção se mudar de tipo (avulso só usa a origem)
  useEffect(() => {
    if (tipo === 'avulso') setTurmasSelecionadas(new Set([aula.id]))
  }, [tipo, aula.id])

  // Quando troca de aluno, reseta as turmas pra manter só a origem
  // (evita herdar marcações que podem agora estar "Já está")
  useEffect(() => {
    setTurmasSelecionadas(new Set([aula.id]))
  }, [devedorId, aula.id])

  // Apenas turmas (devedor_id null) ativas — exclui alunos individuais
  const turmasDoUsuario = useMemo(() => (
    (aulas || []).filter(a => a.ativo !== false && !a.devedor_id)
  ), [aulas])

  // Agrupa por dia da semana. Domingo no fim. Ordena por horário dentro do dia.
  const turmasPorDia = useMemo(() => {
    const ordemDias = [1, 2, 3, 4, 5, 6, 0]
    return ordemDias
      .map(d => ({
        dia: d,
        nome: DIAS_LONGO[d],
        abrev: DIAS_CURTO[d],
        turmas: turmasDoUsuario
          .filter(t => Number(t.dia_semana) === d)
          .sort((a, b) => (a.horario || '').localeCompare(b.horario || ''))
      }))
      .filter(g => g.turmas.length > 0)
  }, [turmasDoUsuario])

  const ocupacaoDe = (aulaId) => fixos.filter(f => f.aula_id === aulaId && f.ativo !== false).length
  const alunoEhFixoEm = (aulaId) => fixos.some(f => f.aula_id === aulaId && f.devedor_id === devedorId && f.ativo !== false)

  const toggleTurma = (turmaId) => {
    setTurmasSelecionadas(prev => {
      const novo = new Set(prev)
      if (novo.has(turmaId)) novo.delete(turmaId); else novo.add(turmaId)
      return novo
    })
  }

  const toggleDia = (dia) => {
    setDiasExpandidos(prev => {
      const novo = new Set(prev)
      if (novo.has(dia)) novo.delete(dia); else novo.add(dia)
      return novo
    })
  }

  const totalSelecionado = turmasSelecionadas.size
  const podeSalvar = !!devedorId && (tipo === 'avulso' || totalSelecionado > 0)

  const dataObj = podeAvulso ? parseISO(data) : null
  const dataFmt = dataObj
    ? `${DIAS_LONGO[dataObj.getDay()]}, ${dataObj.getDate()} de ${MESES[dataObj.getMonth()]}`
    : ''

  // Adiciona um único fixo (insert ou reativação). Retorna { fixo, erro }.
  const adicionarFixoEm = async (aulaId) => {
    const { data: existente } = await supabase.from('aulas_fixos')
      .select('id, ativo')
      .eq('aula_id', aulaId)
      .eq('devedor_id', devedorId)
      .maybeSingle()

    if (existente?.ativo === true) {
      return { erro: 'já era fixo' }
    }

    if (existente?.ativo === false) {
      const { data: reativado, error } = await supabase.from('aulas_fixos')
        .update({ ativo: true })
        .eq('id', existente.id)
        .select('*, devedores(nome, telefone, foto_url)')
      if (error) return { erro: error.message }
      return { fixo: reativado?.[0] }
    }

    const { data: inserted, error } = await supabase.from('aulas_fixos')
      .insert({ aula_id: aulaId, devedor_id: devedorId, user_id: userId })
      .select('*, devedores(nome, telefone, foto_url)')
    if (error) return { erro: error.message }
    return { fixo: inserted?.[0] }
  }

  const adicionar = async () => {
    if (!devedorId) return
    setSalvando(true)

    if (tipo === 'avulso') {
      // Comportamento original
      if (vagasOcupadas >= aula.capacidade) {
        showToast('Turma lotada, sem vagas disponíveis', 'warning')
        setSalvando(false); return
      }
      const { error } = await supabase.from('agendamentos').insert({
        aula_id: aula.id, devedor_id: devedorId, user_id: userId,
        data, status: 'confirmado'
      })
      setSalvando(false)
      if (error) { showToast('Erro ao adicionar aluno: ' + error.message, 'error'); return }
      showToast('Aluno adicionado nesta data!', 'success')
      onSaved?.({ tipo: 'avulso' })
      onClose()
      return
    }

    // Fixo (multi-turma)
    const ids = Array.from(turmasSelecionadas)
    const sucessos = []
    const falhas = []

    for (const aulaId of ids) {
      const t = turmasDoUsuario.find(a => a.id === aulaId)
      // Guarda de capacidade local (UI já evita, mas dupla checagem)
      if (t && ocupacaoDe(aulaId) >= t.capacidade && !alunoEhFixoEm(aulaId)) {
        falhas.push({ aulaId, label: rotuloTurma(t), motivo: 'lotada' })
        continue
      }
      const res = await adicionarFixoEm(aulaId)
      if (res.erro) {
        falhas.push({ aulaId, label: rotuloTurma(t), motivo: res.erro })
      } else if (res.fixo) {
        sucessos.push(res.fixo)
      }
    }

    setSalvando(false)

    if (sucessos.length > 0) {
      onSaved?.({ tipo: 'fixo', fixos: sucessos })
    }

    if (falhas.length === 0) {
      showToast(
        sucessos.length === 1 ? 'Aluno adicionado à turma!' : `Aluno adicionado em ${sucessos.length} turmas!`,
        'success'
      )
      onClose()
    } else if (sucessos.length === 0) {
      showToast('Nenhuma turma adicionada. ' + (falhas[0].motivo || ''), 'error')
    } else {
      showToast(`Adicionado em ${sucessos.length}. ${falhas.length} falharam.`, 'warning')
      onClose()
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Adicionar aluno à turma"
      subtitle={tipo === 'fixo'
        ? 'Escolha o aluno e marque todas as turmas que ele frequenta.'
        : 'O aluno entra só nesta data.'}
      size="md"
      closeOnBackdrop={!salvando}
    >
      <Modal.Body>
        {/* Turma de origem */}
        <div className="agd-origem">
          <Icon icon="mdi:clock-outline" width={16} />
          <strong>{aula.horario?.substring(0, 5)}</strong>
          {aula.descricao && <span>· {aula.descricao}</span>}
          <span className="agd-origem__vagas">{vagasOcupadas}/{aula.capacidade} vagas</span>
        </div>

        {podeAvulso && (
          <div style={{ marginBottom: '16px' }}>
            <span className="ds-input-label agd-rotulo">Frequência</span>
            <Tabs
              variant="segmented"
              fullWidth
              value={tipo}
              onChange={setTipo}
              items={TIPOS.map(o => ({ value: o.v, label: o.label, icon: o.icon }))}
            />
            {tipo === 'avulso' && (
              <p className="agd-ajuda">Entra só em <strong>{dataFmt}</strong>.</p>
            )}
          </div>
        )}

        {/* Aluno */}
        <div style={{ marginBottom: '16px' }}>
          <Select
            label="Aluno"
            options={opcoesAluno}
            value={devedorId}
            onChange={(v) => setDevedorId(v || '')}
            searchable
            clearable
            portal
            placeholder="Selecionar aluno…"
            searchPlaceholder="Buscar aluno…"
            emptyMessage="Nenhum aluno encontrado"
          />
        </div>

        {/* Várias turmas (só fixo + aluno escolhido) */}
        {tipo === 'fixo' && devedorId && (
          <div>
            <div className="agd-turmas-topo">
              <div>
                <span className="ds-input-label">Turmas</span>
                <p className="agd-ajuda" style={{ marginTop: 2 }}>Abra os dias para marcar mais turmas.</p>
              </div>
              <Badge variant={totalSelecionado ? 'success' : 'default'} size="sm">
                {totalSelecionado} marcada{totalSelecionado === 1 ? '' : 's'}
              </Badge>
            </div>
            <div className="agd-turmas">
              {turmasPorDia.map(grupo => {
                const expandido = diasExpandidos.has(grupo.dia)
                const marcadasNoDia = grupo.turmas.filter(t => turmasSelecionadas.has(t.id)).length
                return (
                  <div key={grupo.dia}>
                    <button type="button" className="agd-turmas__dia" aria-expanded={expandido} onClick={() => toggleDia(grupo.dia)}>
                      <Icon icon={expandido ? 'mdi:chevron-down' : 'mdi:chevron-right'} width={18} />
                      <span style={{ flex: 1 }}>{grupo.nome}</span>
                      {marcadasNoDia > 0 && <Badge variant="success" solid size="xs">{marcadasNoDia}</Badge>}
                      <span className="agd-turmas__qtd">{grupo.turmas.length} turma{grupo.turmas.length === 1 ? '' : 's'}</span>
                    </button>
                    {expandido && grupo.turmas.map(t => {
                      const isOrigem = t.id === aula.id
                      const ocup = ocupacaoDe(t.id)
                      const lotada = ocup >= t.capacidade
                      const jaFixo = alunoEhFixoEm(t.id)
                      const marcada = turmasSelecionadas.has(t.id)
                      const disabled = jaFixo || (lotada && !marcada)
                      return (
                        <div key={t.id} className={`agd-turmas__item${marcada ? ' agd-turmas__item--marcada' : ''}`}>
                          <Checkbox
                            checked={marcada}
                            disabled={disabled}
                            onChange={() => { if (!disabled) toggleTurma(t.id) }}
                            label={`${(t.horario || '').substring(0, 5)}${t.descricao ? ' · ' + t.descricao : ''}`}
                          />
                          <span className="agd-turmas__selos">
                            {isOrigem && <Badge variant="info" size="xs">esta</Badge>}
                            {jaFixo && <Badge variant="default" size="xs">Já está</Badge>}
                            {!jaFixo && lotada && !marcada && <Badge variant="warning" size="xs">Lotada</Badge>}
                            <span className="agd-turmas__qtd">{ocup}/{t.capacidade}</span>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
              {turmasPorDia.length === 0 && (
                <div className="agd-ajuda" style={{ padding: '20px', textAlign: 'center' }}>Nenhuma turma cadastrada.</div>
              )}
            </div>
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose} disabled={salvando} style={{ flex: 1 }}>
          Cancelar
        </Button>
        <Button variant="primary" onClick={adicionar} disabled={!podeSalvar} loading={salvando} style={{ flex: 2 }}>
          {tipo === 'fixo' && totalSelecionado > 1 ? `Adicionar em ${totalSelecionado} turmas` : 'Adicionar'}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

function rotuloTurma(t) {
  if (!t) return ''
  return `${DIAS_CURTO[Number(t.dia_semana)]} ${(t.horario || '').substring(0, 5)}`
}
