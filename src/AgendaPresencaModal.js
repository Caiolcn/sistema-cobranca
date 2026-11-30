import { useState } from 'react'
import { supabase } from './supabaseClient'
import Modal from './design-system/components/Modal'
import Button from './design-system/components/Button'
import Badge from './design-system/components/Badge'
import Textarea from './design-system/components/Textarea'
import './AgendaPartes.css'
import { showToast } from './Toast'
import whatsappService from './services/whatsappService'
import { parseISO, MESES } from './agendaUtils'

// ==========================================
// Modal de presença — compartilhado por todas as views da Agenda.
// Faz o upsert em `presencas`, ajusta créditos de pacote e notifica
// no WhatsApp. Reporta a mudança para o pai via onChange.
// ==========================================

export default function AgendaPresencaModal({
  userId, aula, devedorId, devedores, data,
  presencaExistente, credito, enviarNotifPresenca,
  onClose, onChange,
  // Opcional: callback p/ remover o "slot" inteiro (aula individual da Agenda
  // Nova). Quando passado, renderiza um botão discreto "Remover horário".
  // Não confundir com "remover presença" (que apaga só o registro de presenca).
  onRemoverSlot,
  // Opcional: callback p/ abrir o modal de mudança de horário a partir daqui.
  // Quando passado, renderiza um botão "Alterar horário" acima do "Remover".
  onAlterarHorario
}) {
  const [presente, setPresente] = useState(presencaExistente ? presencaExistente.presente : true)
  const [obs, setObs] = useState(presencaExistente ? (presencaExistente.observacao || '') : '')
  const [salvando, setSalvando] = useState(false)

  const dataObj = parseISO(data)
  const nome = devedores?.nome || 'Aluno'

  const salvar = async () => {
    setSalvando(true)
    let result
    if (presencaExistente) {
      result = await supabase.from('presencas')
        .update({ presente, observacao: obs.trim() || null, updated_at: new Date().toISOString() })
        .eq('id', presencaExistente.id).select()
    } else {
      result = await supabase.from('presencas').insert({
        user_id: userId, aula_id: aula.id, devedor_id: devedorId,
        data, presente, observacao: obs.trim() || null
      }).select()
    }

    if (result.error) {
      showToast('Erro ao salvar presença: ' + result.error.message, 'error')
      setSalvando(false)
      return
    }

    // Créditos de pacote (decrementa ao marcar presença, devolve ao virar falta)
    let novoCredito
    if (credito) {
      let nr = credito.aulas_restantes
      if (!presencaExistente && presente) nr = Math.max(credito.aulas_restantes - 1, 0)
      else if (presencaExistente && presencaExistente.presente && !presente) nr = credito.aulas_restantes + 1
      else if (presencaExistente && !presencaExistente.presente && presente) nr = Math.max(credito.aulas_restantes - 1, 0)

      if (nr !== credito.aulas_restantes) {
        await supabase.from('devedores').update({ aulas_restantes: nr }).eq('id', devedorId)
        novoCredito = nr
        if (nr === 0) showToast(`${nome} usou todas as aulas do pacote!`, 'warning')
        else if (nr <= 2) showToast(`${nome} tem ${nr} aula(s) restante(s)`, 'warning')
      }
    }

    showToast(presente ? 'Presença registrada!' : 'Falta registrada!', 'success')

    // Notificação WhatsApp (fire-and-forget) — respeita o master switch do aluno
    if (enviarNotifPresenca && devedores?.telefone && !(await whatsappService.alunoSilenciado(devedorId))) {
      try {
        const desc = aula.descricao ? ` - ${aula.descricao}` : ''
        const cred = credito ? { ...credito, aulas_restantes: novoCredito !== undefined ? novoCredito : credito.aulas_restantes } : null
        let msg
        if (presente) {
          if (cred) {
            const num = cred.aulas_total - cred.aulas_restantes
            msg = `✅ Presença confirmada, ${nome}!\n\n📚 Aula ${num} de ${cred.aulas_total}${desc}${obs.trim() ? `\n📝 ${obs.trim()}` : ''}\n\n📊 Restam ${cred.aulas_restantes} aula(s) no seu pacote.`
          } else {
            msg = `✅ Presença confirmada, ${nome}!${aula.descricao ? `\n📚 ${aula.descricao}` : ''}${obs.trim() ? `\n📝 ${obs.trim()}` : ''}`
          }
        } else {
          msg = `❌ Falta registrada, ${nome}.${aula.descricao ? `\n📚 ${aula.descricao}` : ''}${obs.trim() ? `\n📝 Motivo: ${obs.trim()}` : ''}`
          if (cred) msg += `\n\n📊 Você tem ${cred.aulas_restantes} aula(s) restante(s).`
        }
        await whatsappService.enviarMensagem(devedores.telefone, msg)
      } catch (e) { console.error('Erro notificação presença:', e) }
    }

    onChange({ presenca: result.data[0], novoCredito, removida: false })
    onClose()
  }

  const remover = async () => {
    if (!presencaExistente) return
    setSalvando(true)
    const { error } = await supabase.from('presencas').delete().eq('id', presencaExistente.id)
    if (error) {
      showToast('Erro ao remover presença: ' + error.message, 'error')
      setSalvando(false)
      return
    }
    // Devolve o crédito se a presença removida era "presente"
    let novoCredito
    if (presencaExistente.presente && credito) {
      novoCredito = credito.aulas_restantes + 1
      await supabase.from('devedores').update({ aulas_restantes: novoCredito }).eq('id', devedorId)
    }
    showToast('Presença removida!', 'success')
    onChange({ presenca: null, novoCredito, removida: true })
    onClose()
  }

  return (
    <Modal isOpen onClose={onClose} title="Registrar presença" size="sm" closeOnBackdrop={!salvando}>
      <Modal.Body>
        <div className="agd-origem" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '2px' }}>
          <strong>{nome}</strong>
          <span>
            {aula.horario?.substring(0, 5)}{aula.descricao ? ` · ${aula.descricao}` : ''}
            {' · '}{dataObj.getDate()} de {MESES[dataObj.getMonth()].toLowerCase()}
          </span>
          {credito && (
            <Badge variant="warning" size="xs" style={{ marginTop: '4px' }}>
              {credito.aulas_restantes}/{credito.aulas_total} aulas restantes
            </Badge>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
          <Button variant="outline" icon="mdi:check-circle" selected={presente} selectedTone="success"
            onClick={() => setPresente(true)} style={{ flex: 1 }}>
            Presente
          </Button>
          <Button variant="outline" icon="mdi:close-circle" selected={!presente} selectedTone="danger"
            onClick={() => setPresente(false)} style={{ flex: 1 }}>
            Falta
          </Button>
        </div>

        <Textarea
          label={presente ? 'O que foi feito na aula? (opcional)' : 'Motivo da falta (opcional)'}
          value={obs}
          onChange={e => setObs(e.target.value)}
          rows={3}
          placeholder={presente ? 'Ex.: treino de peito e costas' : 'Ex.: aluno avisou que não poderia vir'}
        />

        {/* Ações secundárias: alterar horário + remover registro/slot */}
        {(onAlterarHorario || onRemoverSlot || presencaExistente) && (
          <div className="agd-secundarias">
            {onAlterarHorario && (
              <Button variant="ghost" size="sm" icon="mdi:swap-horizontal" onClick={onAlterarHorario} disabled={salvando}>
                Alterar horário do aluno
              </Button>
            )}
            {presencaExistente && (
              <Button variant="ghost" size="sm" icon="mdi:eraser" onClick={remover} disabled={salvando}>
                Apagar este registro
              </Button>
            )}
            {onRemoverSlot && (
              <Button variant="ghost" size="sm" icon="mdi:trash-can-outline" onClick={onRemoverSlot} disabled={salvando}
                style={{ color: 'var(--danger-700)' }}>
                Remover horário do aluno
              </Button>
            )}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose} disabled={salvando} style={{ flex: 1 }}>Cancelar</Button>
        <Button variant={presente ? 'primary' : 'danger'} onClick={salvar} loading={salvando} style={{ flex: 2 }}>
          {presente ? 'Registrar presença' : 'Registrar falta'}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}
