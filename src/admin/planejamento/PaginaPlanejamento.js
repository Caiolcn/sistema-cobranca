import { lazy, Suspense, useState } from 'react'
import { useOutletContext, useSearchParams } from 'react-router-dom'
import { ANOS_PLANEJADOS, anoPadrao } from './metas'
import AbaAno from './AbaAno'
import AbaMetas from './AbaMetas'
import AbaTarefas from './AbaTarefas'
import AbaDesenvolvimento from './AbaDesenvolvimento'
import './Planejamento.css'

/* ============================================================
   /admin/planejamento — o ano inteiro num lugar só

     ?aba=ano       Visão do ano: meta, mês a mês, leituras (padrão)
     ?aba=metas     Metas e projetos: o que fazer, em quatro colunas
     ?aba=tarefas   Tarefas: o dia a dia, com lembrete no WhatsApp
     ?aba=dev       Desenvolvimento: o que está sendo feito no código e onde
     ?aba=conteudo  Conteúdo: o Orgânico (calendário e métricas do Instagram)

   A aba vai na URL para o "voltar" do navegador funcionar e para os links
   de dentro do painel ("Ver calendário") não saírem do Planejamento.
   O Orgânico é a mesma tela de sempre, só que montada aqui dentro.
   ============================================================ */

const SecaoOrganico = lazy(() => import('../SecaoOrganico'))

const ABAS = [
  { id: 'ano', label: 'Visão do ano' },
  { id: 'metas', label: 'Metas e projetos' },
  { id: 'tarefas', label: 'Tarefas' },
  { id: 'dev', label: 'Desenvolvimento' },
  { id: 'conteudo', label: 'Conteúdo' },
]

export default function PaginaPlanejamento() {
  const { dados } = useOutletContext()
  const [params, setParams] = useSearchParams()
  const [ano, setAno] = useState(anoPadrao())
  const aba = ABAS.some(a => a.id === params.get('aba')) ? params.get('aba') : 'ano'

  const trocarAba = (id) => setParams(id === 'ano' ? {} : { aba: id })

  return (
    <div className="plj-casca">
      <div className="plj-barra-topo">
        <div className="plj-anos" role="tablist" aria-label="Partes do planejamento">
          {ABAS.map(a => (
            <button
              key={a.id} type="button" role="tab" aria-selected={a.id === aba}
              className={`plj-ano${a.id === aba ? ' ativo' : ''}`}
              onClick={() => trocarAba(a.id)}
            >
              {a.label}
            </button>
          ))}
        </div>

        {(aba === 'ano' || aba === 'metas') && (
          <div className="plj-anos" role="tablist" aria-label="Ano do planejamento">
            {ANOS_PLANEJADOS.map(a => (
              <button
                key={a} type="button" role="tab" aria-selected={a === ano}
                className={`plj-ano${a === ano ? ' ativo' : ''}`}
                onClick={() => setAno(a)}
              >
                {a}
              </button>
            ))}
          </div>
        )}
      </div>

      {aba === 'ano' && <AbaAno ano={ano} dados={dados} />}
      {aba === 'metas' && <AbaMetas ano={ano} />}
      {aba === 'tarefas' && <AbaTarefas />}
      {aba === 'dev' && <AbaDesenvolvimento />}
      {aba === 'conteudo' && (
        <div className="plj-embutido">
          <Suspense fallback={<p className="plj-vazio">Carregando o conteúdo…</p>}>
            <SecaoOrganico />
          </Suspense>
        </div>
      )}
    </div>
  )
}
