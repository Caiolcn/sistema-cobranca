import { useState } from 'react'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import Input from './design-system/components/Input'
import Button from './design-system/components/Button'
import './AgendaPartes.css'
import { showToast } from './Toast'

// ==========================================
// ModalidadePicker — seletor de modalidade da turma (Pilates, Yoga...).
// Mostra as modalidades existentes como pills clicáveis + opção de criar
// uma nova na hora. Compartilhado pelo modal de criar e de editar turma.
//
// Props:
//   userId          — conta dona da modalidade
//   modalidades     — lista [{ id, nome, cor }]
//   value           — modalidade_id selecionada ('' = nenhuma)
//   onChange(id)    — troca a seleção
//   onCriada(mod)   — avisa o pai que uma modalidade nova foi criada
// ==========================================

export const PALETA_MODALIDADE = [
  '#8b5cf6', '#0ea5e9', '#ec4899', '#10b981',
  '#f59e0b', '#ef4444', '#6366f1', '#14b8a6'
]

export default function ModalidadePicker({ userId, modalidades = [], value, onChange, onCriada }) {
  const [criando, setCriando] = useState(false)
  const [nome, setNome] = useState('')
  const [salvando, setSalvando] = useState(false)

  const criar = async () => {
    const limpo = nome.trim()
    if (!limpo) { setCriando(false); setNome(''); return }

    // Se já existe (case-insensitive), só seleciona — não duplica
    const existente = modalidades.find(m => m.nome.toLowerCase() === limpo.toLowerCase())
    if (existente) {
      onChange(existente.id)
      setCriando(false); setNome('')
      return
    }

    setSalvando(true)
    const cor = PALETA_MODALIDADE[modalidades.length % PALETA_MODALIDADE.length]
    const { data, error } = await supabase.from('modalidades')
      .insert({ user_id: userId, nome: limpo, cor })
      .select('id, nome, cor')
      .single()
    setSalvando(false)

    if (error) {
      showToast('Erro ao criar modalidade: ' + error.message, 'error')
      return
    }
    onCriada?.(data)
    onChange(data.id)
    setCriando(false); setNome('')
  }

  return (
    <div>
      <span className="ds-input-label agd-rotulo" id="agd-modalidade">
        Modalidade <span style={{ color: 'var(--color-text-muted)', fontWeight: 'var(--weight-regular)' }}>(opcional)</span>
      </span>

      <div className="agd-chips" role="group" aria-labelledby="agd-modalidade" style={{ alignItems: 'center' }}>
        {/* Nenhuma */}
        <button type="button" className="agd-chip" aria-pressed={!value} onClick={() => onChange('')}>
          Nenhuma
        </button>

        {/* Modalidades existentes: bolinha na cor da modalidade */}
        {modalidades.map(m => (
          <button type="button" key={m.id} className="agd-chip" aria-pressed={value === m.id} onClick={() => onChange(m.id)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: m.cor, flexShrink: 0, boxShadow: '0 0 0 1.5px #fff' }} />
            {m.nome}
          </button>
        ))}

        {/* Criar nova */}
        {criando ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flex: '1 1 220px' }}>
            <Input
              autoFocus
              aria-label="Nome da nova modalidade"
              value={nome}
              onChange={e => setNome(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); criar() } if (e.key === 'Escape') { setCriando(false); setNome('') } }}
              placeholder="Nome da modalidade"
              disabled={salvando}
            />
            <Button variant="ghost" icon="mdi:check" iconOnly aria-label="Criar modalidade" onClick={criar} loading={salvando} />
            <Button variant="ghost" icon="mdi:close" iconOnly aria-label="Cancelar" onClick={() => { setCriando(false); setNome('') }} disabled={salvando} />
          </span>
        ) : (
          <button type="button" className="agd-chip" onClick={() => setCriando(true)}
            style={{ borderStyle: 'dashed', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
            <Icon icon="mdi:plus" width="16" /> Nova
          </button>
        )}
      </div>
    </div>
  )
}
