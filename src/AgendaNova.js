import useWindowSize from './hooks/useWindowSize'
import AgendaNovaContainer from './AgendaNovaContainer'

// ==========================================
// Página da Agenda (/app/horarios)
// Shell que monta o AgendaNovaContainer — view única responsiva
// (Semana no desktop, Dia no mobile).
// ==========================================

export default function AgendaNova() {
  const { isMobile } = useWindowSize()

  return (
    <div style={{
      flex: 1, padding: isMobile ? '16px' : '25px 30px',
      backgroundColor: 'var(--neutral-0)', minHeight: '100vh'
    }}>
      <div style={{ marginBottom: isMobile ? '16px' : '20px' }}>
        <h2 style={{ margin: 0, fontSize: isMobile ? '16px' : '18px', fontWeight: '600', color: 'var(--color-brand-dark)' }}>
          Horários
        </h2>
        <p style={{ margin: '5px 0 0 0', fontSize: isMobile ? '13px' : '14px', color: 'var(--neutral-500)' }}>
          Aulas, presenças e agendamentos online em uma só tela.
        </p>
      </div>

      <AgendaNovaContainer />
    </div>
  )
}
