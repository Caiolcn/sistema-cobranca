import React, { useState, useRef, useEffect, useMemo } from 'react'
import { getCountries, getCountryCallingCode } from 'react-phone-number-input/input'
import flags from 'react-phone-number-input/flags'
import ptBR from 'react-phone-number-input/locale/pt-BR.json'

const PRIORITY = ['BR', 'US', 'PT', 'ES', 'FR', 'DE', 'IT', 'GB', 'AR', 'CL', 'CO', 'MX']

export default function CountrySelect({ value, onChange, disabled }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const rootRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const handler = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(false)
        setSearch('')
      }
    }
    const esc = (e) => { if (e.key === 'Escape') { setOpen(false); setSearch('') } }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const items = useMemo(() => {
    const all = getCountries().map(c => ({
      code: c,
      name: ptBR[c] || c,
      dial: '+' + getCountryCallingCode(c)
    }))
    return all.sort((a, b) => {
      const ai = PRIORITY.indexOf(a.code)
      const bi = PRIORITY.indexOf(b.code)
      if (ai !== -1 && bi !== -1) return ai - bi
      if (ai !== -1) return -1
      if (bi !== -1) return 1
      return a.name.localeCompare(b.name, 'pt-BR')
    })
  }, [])

  const filtered = useMemo(() => {
    if (!search) return items
    const q = search.toLowerCase()
    return items.filter(c =>
      c.name.toLowerCase().includes(q) || c.dial.includes(q)
    )
  }, [items, search])

  const CurrentFlag = flags[value]
  const currentName = value ? (ptBR[value] || value) : ''

  return (
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        alignSelf: 'stretch'
      }}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        title={currentName}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          border: 'none',
          background: 'transparent',
          padding: '2px 4px',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.6 : 1,
          borderRadius: '4px'
        }}
      >
        <span style={{
          width: 22,
          height: 22,
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--neutral-100)',
          flexShrink: 0
        }}>
          {CurrentFlag ? <CurrentFlag title={currentName} preserveAspectRatio="xMidYMid slice" style={{ width: '100%', height: '100%', display: 'block' }} /> : <span style={{ fontSize: 10 }}>?</span>}
        </span>
        <span style={{ fontSize: 9, color: 'var(--color-text-muted)', lineHeight: 1 }}>▼</span>
      </button>

      {open && (
        <div style={{
          position: 'absolute',
          top: 'calc(100% + 8px)',
          left: '-10px',
          zIndex: 1100,
          width: 300,
          maxHeight: 320,
          background: 'white',
          border: '1px solid var(--neutral-200)',
          borderRadius: '12px',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}>
          <div style={{ padding: '10px', borderBottom: '1px solid var(--neutral-100)' }}>
            <input
              type="text"
              autoFocus
              placeholder="Buscar país..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 12px',
                border: '1px solid var(--neutral-200)',
                borderRadius: '8px',
                fontSize: '13px',
                outline: 'none',
                background: 'var(--neutral-50)',
                boxSizing: 'border-box'
              }}
            />
          </div>
          <div style={{ overflowY: 'auto', flex: 1, padding: '4px 0' }}>
            {filtered.map(c => {
              const Flag = flags[c.code]
              const selected = c.code === value
              return (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => {
                    onChange(c.code)
                    setOpen(false)
                    setSearch('')
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    width: '100%',
                    padding: '8px 14px',
                    border: 'none',
                    background: selected ? 'var(--mensalli-green-50)' : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: '13px',
                    color: 'var(--color-text-primary)'
                  }}
                  onMouseEnter={(e) => { if (!selected) e.currentTarget.style.background = 'var(--neutral-50)' }}
                  onMouseLeave={(e) => { if (!selected) e.currentTarget.style.background = selected ? 'var(--mensalli-green-50)' : 'transparent' }}
                >
                  <span style={{
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    overflow: 'hidden',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--neutral-100)',
                    flexShrink: 0
                  }}>
                    {Flag && <Flag title={c.name} preserveAspectRatio="xMidYMid slice" style={{ width: '100%', height: '100%', display: 'block' }} />}
                  </span>
                  <span style={{ flex: 1 }}>{c.name}</span>
                  <span style={{ color: 'var(--color-text-muted)', fontSize: '12px' }}>{c.dial}</span>
                </button>
              )
            })}
            {filtered.length === 0 && (
              <div style={{ padding: '20px', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '13px' }}>
                Nenhum país encontrado
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
