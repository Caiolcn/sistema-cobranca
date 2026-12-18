import Modal from '../design-system/components/Modal'
import PlanoCard from '../design-system/components/PlanoCard'
import { PLANOS, nomeDoPlano } from '../planosMensalli'
import PrecosIndisponiveis from './PrecosIndisponiveis'

/* ============================================================
   ModalPlanos — a grade de preços, sob demanda

   A comparação dos três planos morava aberta no meio da Minha Assinatura e
   empurrava o histórico pra fora da tela. Só que quem já é cliente abre essa
   página pra renovar o plano que já tem — comparar preço é a exceção, e
   exceção não ocupa metade da página.

   As features vêm inteiras: este é o momento em que a pessoa quer o detalhe.
   Os cards ficam na altura natural (`align-items: start` em .ma-planos) —
   com 5, 8 e 11 itens, igualar as alturas só abriria vazio embaixo dos
   menores.

   Quem nunca pagou não passa por aqui: pra essa conta escolher um plano é a
   ação principal, e a grade continua aberta na página.

   `precoDe(plano)` vem de usePrecosMensalli: o preço de cada plano PARA ESTA
   CONTA (tabela 2025 ou 2027 — upgrade já sai na tabela nova depois da
   virada). Enquanto a cotação não chega (ou se falhou), a grade não aparece:
   no lugar dela, "carregando" ou o erro com "tentar de novo".
   ============================================================ */

export default function ModalPlanos({
  planoAtual, bloqueado, ctaPlanoAtual, precoDe, erroPrecos, onTentarDeNovo, onEscolher, onClose,
  planoAgendado = null, dataAgendada = '',
}) {
  const precosProntos = PLANOS.every((p) => precoDe(p.id) != null)
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Mudar de plano"
      subtitle={planoAgendado
        ? `Você está no ${nomeDoPlano(planoAtual)} até ${dataAgendada || 'a próxima cobrança'}. Depois, o cartão cobra o ${nomeDoPlano(planoAgendado)}.`
        : `Você está no ${nomeDoPlano(planoAtual)}. Pagando, o plano escolhido vale por 30 dias a partir de agora.`}
      size="xl"
    >
      <Modal.Body>
        {!precosProntos ? (
          <PrecosIndisponiveis erro={erroPrecos} onTentarDeNovo={onTentarDeNovo} />
        ) : (
        <div className="ma-planos">
          {PLANOS.map((plano) => {
            const atual = plano.id === planoAtual
            // Troca já agendada no cartão do Asaas: o plano de hoje deixa de ser
            // "atual" travado e vira o caminho de desfazer a troca; o agendado
            // só fecha o modal (escolher de novo não muda nada).
            if (planoAgendado) {
              const agendado = plano.id === planoAgendado
              return (
                <PlanoCard
                  key={plano.id}
                  nome={plano.nome}
                  description={plano.subtitulo}
                  preco={precoDe(plano.id)}
                  features={plano.features}
                  destaque={plano.destaque}
                  cta={agendado ? 'Já agendado' : (atual ? `Continuar no ${plano.nome}` : `Mudar para o ${plano.nome}`)}
                  ctaVariant={atual ? 'primary' : undefined}
                  onCtaClick={() => (agendado ? onClose() : onEscolher(plano.id))}
                />
              )
            }
            return (
              <PlanoCard
                key={plano.id}
                nome={plano.nome}
                description={plano.subtitulo}
                preco={precoDe(plano.id)}
                features={plano.features}
                destaque={plano.destaque}
                // "Plano atual" só trava o card de quem está em dia. Numa conta
                // vencida o plano atual é justamente o que ela precisa pagar —
                // desabilitar o botão dela seria a tela sem saída de novo.
                atual={atual && !bloqueado}
                cta={atual ? ctaPlanoAtual : `Mudar para o ${plano.nome}`}
                ctaVariant={atual ? 'primary' : undefined}
                onCtaClick={() => onEscolher(plano.id)}
              />
            )
          })}
        </div>
        )}
      </Modal.Body>
    </Modal>
  )
}
