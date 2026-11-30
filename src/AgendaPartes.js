import { Icon } from '@iconify/react'
import Button from './design-system/components/Button'
import Dropdown from './design-system/components/Dropdown'
import Badge from './design-system/components/Badge'
import Avatar from './design-system/components/Avatar'
import './AgendaPartes.css'

// ==========================================
// Pedacinhos visuais reutilizados entre AgendaDia e AgendaSemana
// (card de stat, barra de ações da aula, linha de aluno do elenco)
// ==========================================

export const badge = (color, bg) => ({
  padding: '1px 7px', borderRadius: '10px', fontSize: '10px', fontWeight: '700', color, backgroundColor: bg
})

export function StatCard({ icon, cor, bg, label, valor }) {
  return (
    <div style={{
      backgroundColor: bg, borderRadius: '10px', padding: '12px',
      border: `1px solid ${bg === '#f8f9fa' ? '#e5e7eb' : 'transparent'}`,
      display: 'flex', alignItems: 'center', gap: '10px'
    }}>
      <Icon icon={icon} width={22} style={{ color: cor }} />
      <div>
        <div style={{ fontSize: '17px', fontWeight: '700', color: cor }}>{valor}</div>
        <div style={{ fontSize: '11px', color: '#666' }}>{label}</div>
      </div>
    </div>
  )
}

// Ações da turma no cartão do Dia: "Adicionar aluno" visível + o resto no ⋮.
// Antes eram 4 ícones coloridos de 17px, difíceis de tocar no celular.
export function AcoesAula({ aula, onAdd, onToggle, onEdit, onDelete }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
      <Button variant="outline" size="sm" icon="mdi:account-plus-outline" onClick={onAdd}>
        Adicionar aluno à turma
      </Button>
      <MenuTurma aula={aula} onToggle={onToggle} onEdit={onEdit} onDelete={onDelete} />
    </div>
  )
}

// Botão primário "Adicionar aluno" usado no modal de detalhe da Semana.
export function BotaoAdicionarAluno({ onClick }) {
  return (
    <Button variant="primary" icon="mdi:account-plus-outline" fullWidth onClick={onClick}>
      Adicionar aluno à turma
    </Button>
  )
}

// Menu ⋮ da turma (pausar / editar / excluir) — Dropdown do DS.
export function MenuTurma({ aula, onToggle, onEdit, onDelete }) {
  return (
    <Dropdown
      align="end"
      trigger={<Button variant="ghost" size="sm" icon="mdi:dots-vertical" iconOnly aria-label="Opções da turma" />}
    >
      <Dropdown.Item icon={aula.ativo ? 'mdi:pause-circle-outline' : 'mdi:play-circle-outline'} onClick={onToggle}>
        {aula.ativo ? 'Pausar turma' : 'Retomar turma'}
      </Dropdown.Item>
      <Dropdown.Item icon="mdi:pencil-outline" onClick={onEdit}>Editar turma</Dropdown.Item>
      <Dropdown.Divider />
      <Dropdown.Item icon="mdi:delete-outline" danger onClick={onDelete}>Excluir turma</Dropdown.Item>
    </Dropdown>
  )
}

export function LinhaAluno({ r, pres, isFuturo, onMarcar, onAbrirEdicao, onRemove, onMudarHorario, onAbrirFicha }) {
  const nome = r.devedores?.nome || 'Aluno'
  // Linha NÃO clicável (área do nome/avatar é informativa). Ações disparam
  // somente pelos botões: 👍 👎 (presença), ⋮ (ficha / mudar horário / remover).
  return (
    <div className="agd-linha">
      <Avatar name={nome} src={r.devedores?.foto_url || undefined} size="sm" />
      <div className="agd-linha__info">
        <div className="agd-linha__nome">{nome}</div>
        <div className="agd-linha__sub">
          {r.tipo === 'fixo' ? 'Aluno fixo' : 'Agendado'}
          {r.experimental && <Badge variant="warning" size="xs">Experimental</Badge>}
          {r.ausente && !pres && <span className="agd-linha__ausente">· avisou ausência</span>}
        </div>
      </div>

      {!isFuturo && (pres ? (
        <button type="button" className="agd-pill" title="Editar presença / observação"
          onClick={(e) => { e.stopPropagation(); onAbrirEdicao() }}>
          <Badge variant={pres.presente ? 'success' : 'danger'} icon={pres.presente ? 'mdi:check-circle' : 'mdi:close-circle'} size="md">
            {pres.presente ? 'Presente' : 'Falta'}
          </Badge>
        </button>
      ) : (
        <div className="agd-marcar">
          <button type="button" className="agd-marcar__btn agd-marcar__btn--ok" aria-label={`Marcar presença de ${nome}`} title="Marcar presente"
            onClick={(e) => { e.stopPropagation(); onMarcar(true) }}>
            <Icon icon="mdi:thumb-up" width="18" />
          </button>
          <button type="button" className="agd-marcar__btn agd-marcar__btn--falta" aria-label={`Marcar falta de ${nome}`} title="Marcar falta"
            onClick={(e) => { e.stopPropagation(); onMarcar(false) }}>
            <Icon icon="mdi:thumb-down" width="18" />
          </button>
        </div>
      ))}

      {(onAbrirFicha || onMudarHorario || onRemove) && (
        <span onClick={e => e.stopPropagation()}>
          <Dropdown
            align="end"
            trigger={<Button variant="ghost" size="sm" icon="mdi:dots-vertical" iconOnly aria-label={`Opções de ${nome}`} />}
          >
            {onAbrirFicha && <Dropdown.Item icon="mdi:account-circle-outline" onClick={() => onAbrirFicha()}>Ver ficha do aluno</Dropdown.Item>}
            {onMudarHorario && <Dropdown.Item icon="mdi:swap-horizontal" onClick={() => onMudarHorario()}>Mudar horário</Dropdown.Item>}
            {onRemove && (onAbrirFicha || onMudarHorario) && <Dropdown.Divider />}
            {onRemove && <Dropdown.Item icon="mdi:delete-outline" danger onClick={(e) => onRemove(e)}>Remover da turma</Dropdown.Item>}
          </Dropdown>
        </span>
      )}
    </div>
  )
}

export function FilaEspera({ fila }) {
  if (!fila || fila.length === 0) return null
  return (
    <div className="agd-fila">
      <div className="agd-fila__titulo">Lista de espera ({fila.length})</div>
      <div className="agd-fila__itens">
        {fila.map(f => (
          <Badge key={f.id} variant="warning" icon="mdi:clock-outline" size="md">
            {`${f.posicao}º ${f.devedores?.nome?.split(' ')[0] || 'Aluno'}`}
          </Badge>
        ))}
      </div>
    </div>
  )
}
