import { Icon } from '@iconify/react'
import Button from '../design-system/components/Button'

/* ============================================================
   PrecosIndisponiveis — o que a tela mostra no lugar dos preços enquanto a
   cotação da conta não chegou do banco (ou se falhou).

   Tela de conta logada não mostra preço "de reserva": um número errado aqui
   vira um Pix com outro valor, e o cliente desconfia. Melhor esperar ou
   pedir pra tentar de novo.
   ============================================================ */

export default function PrecosIndisponiveis({ erro, onTentarDeNovo }) {
  if (erro) {
    return (
      <div className="ma-alerta ma-alerta--danger" role="alert">
        <Icon icon="mdi:alert-circle-outline" width="20" />
        <div>
          <strong>{erro}</strong>
          <p>Confira sua internet e tente de novo. Se continuar, chame o suporte no WhatsApp.</p>
          <Button size="sm" variant="outline" icon="mdi:refresh" onClick={onTentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      </div>
    )
  }
  return (
    <p className="ma-painel__nota" aria-live="polite">
      <Icon icon="mdi:timer-sand" width="15" />
      Carregando os valores do seu plano…
    </p>
  )
}
