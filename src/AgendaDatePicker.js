import { useState, useEffect, useRef } from 'react'
import { Icon } from '@iconify/react'
import { isoDate, parseISO, MESES } from './agendaUtils'
import Button from './design-system/components/Button'

// ==========================================
// AgendaDatePicker — chip "Ir para data" que abre um calendário custom.
// Substitui o <input type="date"> nativo por algo mais clicável.
// ==========================================

const DIAS_HEADER = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
const COR = 'var(--color-brand-dark)'
const SEL = 'var(--color-brand-fill)'

export default function AgendaDatePicker({ value, onChange, renderTrigger, align = 'right', popupZIndex = 1100, pastYears = 5, futureYears = 5, maxDate, minDate }) {
  // maxDate ('YYYY-MM-DD', opcional): dias depois dele ficam bloqueados
  // minDate ('YYYY-MM-DD', opcional): dias antes dele ficam bloqueados
  const [aberto, setAberto] = useState(false)
  // Se value vier vazio (ex: filtro "Tudo"), navega a partir de hoje
  const valorObj = value ? parseISO(value) : new Date()
  // navegação interna do calendário (independente do value até o usuário clicar num dia)
  const [mes, setMes] = useState(valorObj.getMonth())
  const [ano, setAno] = useState(valorObj.getFullYear())
  const containerRef = useRef(null)
  const popupRef = useRef(null)
  // posição calculada do popup (position: fixed) — sempre dentro da viewport
  const [popupPos, setPopupPos] = useState({ top: 0, left: 0 })

  const recalcularPos = () => {
    if (!containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const popupWidth = 310
    // altura real do popup (já montado); fallback enquanto não mediu
    const popupHeight = popupRef.current ? popupRef.current.offsetHeight : 360
    const margin = 8
    const vw = window.innerWidth
    const vh = window.innerHeight
    // base: alinha pela esquerda do trigger se align=left; pela direita se align=right
    let left = align === 'left' ? rect.left : rect.right - popupWidth
    // clamp pra ficar dentro da viewport
    if (left + popupWidth > vw - margin) left = vw - popupWidth - margin
    if (left < margin) left = margin
    // vertical: abre pra baixo; se não couber, vira pra cima (colado no campo); senão gruda na viewport
    let top = rect.bottom + 6
    if (top + popupHeight > vh - margin) {
      const acima = rect.top - 6 - popupHeight
      top = acima >= margin ? acima : Math.max(margin, vh - popupHeight - margin)
    }
    setPopupPos({ top, left })
  }

  useEffect(() => { if (aberto) recalcularPos() // eslint-disable-next-line
  }, [aberto, align, mes, ano])
  useEffect(() => {
    if (!aberto) return
    window.addEventListener('scroll', recalcularPos, true)
    window.addEventListener('resize', recalcularPos)
    return () => {
      window.removeEventListener('scroll', recalcularPos, true)
      window.removeEventListener('resize', recalcularPos)
    }
    // eslint-disable-next-line
  }, [aberto])

  // re-sincroniza navegação interna sempre que o popup abre
  useEffect(() => {
    if (aberto) {
      const d = value ? parseISO(value) : new Date()
      setMes(d.getMonth())
      setAno(d.getFullYear())
    }
  }, [aberto, value])

  // fecha ao clicar fora
  useEffect(() => {
    if (!aberto) return
    const onClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) setAberto(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [aberto])

  // fecha no Esc
  useEffect(() => {
    if (!aberto) return
    const onKey = (e) => { if (e.key === 'Escape') setAberto(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [aberto])

  // monta grade do mês: cabeça de células vazias até o 1º cair no dia da semana certo
  const primeiroDiaSemana = new Date(ano, mes, 1).getDay() // 0=Dom..6=Sáb
  const totalDias = new Date(ano, mes + 1, 0).getDate()
  const celulas = []
  for (let i = 0; i < primeiroDiaSemana; i++) celulas.push(null)
  for (let d = 1; d <= totalDias; d++) celulas.push(d)
  while (celulas.length % 7 !== 0) celulas.push(null)

  const hojeRef = isoDate(new Date())
  const valorFmt = `${String(valorObj.getDate()).padStart(2, '0')}/${String(valorObj.getMonth() + 1).padStart(2, '0')}/${valorObj.getFullYear()}`

  const bloqueado = (iso) => (!!maxDate && iso > maxDate) || (!!minDate && iso < minDate)
  const maxObj = maxDate ? parseISO(maxDate) : null
  const proximoMesBloqueado = !!maxObj && (ano > maxObj.getFullYear() || (ano === maxObj.getFullYear() && mes >= maxObj.getMonth()))

  const selecionar = (dia) => {
    if (!dia) return
    const novo = `${ano}-${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
    if (bloqueado(novo)) return
    onChange(novo)
    setAberto(false)
  }

  const irMes = (delta) => {
    let m = mes + delta
    let a = ano
    if (m < 0) { m = 11; a -= 1 }
    if (m > 11) { m = 0; a += 1 }
    setMes(m); setAno(a)
  }

  const irHoje = () => {
    if (bloqueado(hojeRef)) return
    const h = new Date()
    setMes(h.getMonth())
    setAno(h.getFullYear())
    onChange(hojeRef)
    setAberto(false)
  }

  // anos: janela ao redor do ano atual (ou do ano selecionado), configurável
  const anoBase = new Date().getFullYear()
  const min = Math.min(anoBase, ano) - pastYears
  const max = maxObj ? maxObj.getFullYear() : Math.max(anoBase, ano) + futureYears
  const anos = []
  for (let a = min; a <= max; a++) anos.push(a)

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'inline-block' }}>
      {/* Trigger (custom via renderTrigger ou padrão) */}
      {renderTrigger ? (
        renderTrigger({ aberto, abrir: () => setAberto(v => !v), valorFmt })
      ) : (
        <button type="button" onClick={() => setAberto(v => !v)} title="Selecionar data"
          style={{
            display: 'flex', alignItems: 'center', gap: '6px',
            padding: '8px 12px', borderRadius: '8px',
            border: `1px solid ${aberto ? COR : 'var(--neutral-200)'}`,
            cursor: 'pointer', fontSize: '13px',
            backgroundColor: 'var(--neutral-0)'
          }}>
          <Icon icon="mdi:calendar-blank-outline" width="16" style={{ color: COR }} />
          <span style={{ color: 'var(--neutral-600)', fontWeight: '500' }}>Data</span>
          <span style={{ color: 'var(--neutral-900)', fontWeight: '600' }}>{valorFmt}</span>
        </button>
      )}

      {/* Popup — position: fixed com coordenadas calculadas (sempre na viewport) */}
      {aberto && (
        <div ref={popupRef} style={{
          position: 'fixed', top: popupPos.top, left: popupPos.left,
          zIndex: popupZIndex,
          backgroundColor: 'var(--neutral-0)', borderRadius: '12px', border: '1px solid var(--neutral-200)',
          boxShadow: '0 12px 32px rgba(0,0,0,0.12)',
          width: '310px', maxWidth: 'calc(100vw - 16px)', padding: '14px',
          maxHeight: 'calc(100vh - 16px)', overflowY: 'auto'
        }}>
          {/* Header: ‹ mês ano › */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '12px' }}>
            <Button variant="ghost" size="xs" icon="mdi:chevron-left" iconOnly aria-label="Mês anterior" onClick={() => irMes(-1)} />
            <select aria-label="Mês" value={mes} onChange={e => setMes(Number(e.target.value))} style={{ ...selectStyle, flex: 3 }}>
              {MESES.map((m, i) => (
                <option key={i} value={i}>{m.charAt(0).toUpperCase() + m.slice(1)}</option>
              ))}
            </select>
            <select aria-label="Ano" value={ano} onChange={e => setAno(Number(e.target.value))} style={{ ...selectStyle, flex: 2 }}>
              {anos.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
            <Button variant="ghost" size="xs" icon="mdi:chevron-right" iconOnly aria-label="Próximo mês" disabled={proximoMesBloqueado} onClick={() => irMes(1)} />
          </div>

          {/* Cabeçalho dos dias da semana */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: '2px' }}>
            {DIAS_HEADER.map(d => (
              <div key={d} style={{
                textAlign: 'center', fontSize: '11px', fontWeight: '600', color: 'var(--neutral-400)', padding: '4px 0'
              }}>{d}</div>
            ))}
          </div>

          {/* Grade */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)' }}>
            {celulas.map((dia, i) => {
              if (!dia) return <div key={i} />
              const iso = `${ano}-${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
              const ehHoje = iso === hojeRef
              const ehSel = iso === value
              const off = bloqueado(iso)
              return (
                <button key={i} type="button" onClick={() => selecionar(dia)} disabled={off} aria-pressed={ehSel}
                  style={{
                    width: '32px', height: '32px', margin: '2px auto', borderRadius: '50%',
                    border: ehHoje && !ehSel ? `1px solid ${COR}` : 'none',
                    backgroundColor: ehSel ? SEL : 'transparent',
                    color: ehSel ? 'var(--neutral-0)' : off ? 'var(--neutral-300)' : 'var(--neutral-900)',
                    fontSize: '13px', fontWeight: ehHoje || ehSel ? '700' : '500',
                    cursor: off ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    transition: 'background-color 0.15s'
                  }}
                  onMouseEnter={e => { if (!ehSel && !off) e.currentTarget.style.backgroundColor = 'var(--neutral-100)' }}
                  onMouseLeave={e => { if (!ehSel) e.currentTarget.style.backgroundColor = 'transparent' }}>
                  {dia}
                </button>
              )
            })}
          </div>

          {/* Footer */}
          <div style={{
            display: 'flex', justifyContent: 'space-between',
            marginTop: '8px', paddingTop: '10px', borderTop: '1px solid var(--neutral-100)'
          }}>
            <Button variant="ghost" size="sm" onClick={() => setAberto(false)}>
              Fechar
            </Button>
            {/* Hoje fora do intervalo permitido: o atalho some em vez de não fazer nada */}
            {!bloqueado(hojeRef) && (
            <Button variant="outline" size="sm" onClick={irHoje}>
              Hoje
            </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const selectStyle = {
  flex: 1, minWidth: 0, padding: '5px 6px', border: '1px solid var(--neutral-200)', borderRadius: '8px',
  fontSize: '13px', cursor: 'pointer', backgroundColor: 'var(--neutral-0)', color: 'var(--neutral-900)'
}
