import { useState, useId } from 'react'
import { Icon } from '@iconify/react'
import Modal from './design-system/components/Modal'
import Button from './design-system/components/Button'
import Checkbox from './design-system/components/Checkbox'

// Janela de confirmação ("Tem certeza?") usada em várias telas.
// Mesmas props de antes; visual no design system.
const TIPOS = {
  danger: { icon: 'mdi:alert-circle-outline', cor: 'var(--danger-500)', fundo: 'var(--danger-50)', botao: 'danger' },
  warning: { icon: 'mdi:alert-outline', cor: 'var(--warning-700)', fundo: 'var(--warning-50)', botao: 'primary' },
  info: { icon: 'mdi:information-outline', cor: 'var(--info-500)', fundo: 'var(--info-50)', botao: 'primary' },
  success: { icon: 'mdi:check-circle-outline', cor: 'var(--color-brand-fill)', fundo: 'var(--mensalli-green-50)', botao: 'primary' }
}

export default function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = 'OK',
  cancelText = 'Voltar',
  type = 'danger', // 'danger', 'warning', 'info', 'success'
  showCheckbox = false,
  checkboxLabel = '',
  checkboxChecked = false,
  onCheckboxChange = () => {}
}) {
  // Trava de re-entrada: impede que clique-duplo dispare onConfirm 2x
  // (gerava mensalidades/registros duplicados). Vale pra todos os usos do modal.
  const [processing, setProcessing] = useState(false)
  const tituloId = useId()

  if (!isOpen) return null

  const config = TIPOS[type] || TIPOS.danger

  const handleConfirm = async () => {
    if (processing) return
    setProcessing(true)
    try {
      await onConfirm()
    } finally {
      setProcessing(false)
      onClose()
    }
  }

  // Não deixa fechar (fundo/ESC/cancelar) no meio do processamento
  const handleClose = () => {
    if (processing) return
    onClose()
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="sm"
      hideHeader
      centered
      layer="top"
      closeOnBackdrop={!processing}
      closeOnEsc={!processing}
      aria-labelledby={tituloId}
    >
      <Modal.Body>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)' }}>
          <div style={{
            width: 48, height: 48, borderRadius: '50%', flexShrink: 0,
            backgroundColor: config.fundo,
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <Icon icon={config.icon} width="28" height="28" style={{ color: config.cor }} />
          </div>

          <div style={{ flex: 1, minWidth: 0, paddingTop: 4 }}>
            <h3 id={tituloId} style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600, color: 'var(--color-text-primary)' }}>
              {title}
            </h3>
            <div style={{ fontSize: 14, lineHeight: 1.5, color: 'var(--color-text-secondary)', whiteSpace: 'pre-line' }}>
              {message}
            </div>

            {showCheckbox && (
              <div style={{
                marginTop: 'var(--space-4)', padding: 'var(--space-3)',
                backgroundColor: 'var(--warning-50)', border: '1px solid var(--warning-100)',
                borderRadius: 'var(--radius-lg)'
              }}>
                <Checkbox
                  checked={checkboxChecked}
                  onChange={(e) => onCheckboxChange(e.target.checked)}
                  label={checkboxLabel}
                />
              </div>
            )}
          </div>
        </div>
      </Modal.Body>

      <Modal.Footer align="end">
        {/* Cancelar só aparece se tiver texto */}
        {cancelText && (
          <Button variant="outline" onClick={handleClose} disabled={processing}>
            {cancelText}
          </Button>
        )}
        <Button variant={config.botao} onClick={handleConfirm} loading={processing}>
          {confirmText}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}
