import React from 'react'
import './Chips.css'

/* ============================================================
   Chips — DS Mensalli
   Menu de opções lado a lado DENTRO da tela (etapas do CRM, por
   exemplo). Padrão decidido pelo dono em 02/12/2026: substitui a
   aba com linha embaixo (Tabs underline), que ele não quer mais.

   Escolhido = verde claro (fundo verde suave, borda e texto verdes),
   de propósito diferente do botão verde cheio (Button primary), para
   os dois não se confundirem quando ficam um embaixo do outro.

   Uma linha só: se não couber, rola para o lado.

   Props:
     items      — Array<{ value, label, count?, disabled? }>
     value      — valor escolhido
     onChange   — (value) → void
     aria-label — nome do grupo (leitor de tela)

   Exemplo:
     <Chips
       aria-label="Etapa"
       value={etapa}
       onChange={setEtapa}
       items={[{ value: 'novo', label: 'Novo', count: 6 }, ...]}
     />
   ============================================================ */

export default function Chips({ items = [], value, onChange, className = '', style, ...rest }) {
  return (
    <div role="group" className={['ds-chips', className].filter(Boolean).join(' ')} style={style} {...rest}>
      {items.map(item => (
        <button
          key={item.value}
          type="button"
          className="ds-chip"
          aria-pressed={item.value === value}
          disabled={item.disabled}
          onClick={() => onChange?.(item.value)}
        >
          {item.label}
          {item.count !== undefined && <span className="ds-chip__count">{item.count}</span>}
        </button>
      ))}
    </div>
  )
}
