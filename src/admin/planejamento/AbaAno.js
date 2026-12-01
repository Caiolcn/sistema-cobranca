import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from '@iconify/react'
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts'
import Button from '../../design-system/components/Button'
import { formatarBRL } from '../ciclo'
import { PLANOS_ANUAIS } from './metas'
import { calcularAno, calcularOrganico, calcularRetencao, calcularFunil, gerarSacadas } from './calculo'
import useDadosPlanejamento from './useDadosPlanejamento'
import { precoDaConta } from '../useAdminContas'

/* ============================================================
   Planejamento › Visão do ano

   Responde, de cima para baixo: onde estamos na meta, se o ritmo está certo,
   quanto entrou e quanto foi gasto, mês a mês contra a meta, como vai o
   Instagram e o que está combinado para cada trimestre.

   Metas ficam em ./metas.js (um bloco por ano). Contas e pagamentos vêm do
   contexto da SecaoCRM; gasto do Meta e orgânico têm carga própria.
   ============================================================ */

const inteiro = (n) => (n == null ? '—' : Math.round(n).toLocaleString('pt-BR'))
const dinheiroCurto = (n) => (n == null ? '—' : formatarBRL(Math.round(n)).replace(',00', ''))
const umaCasa = (n) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

// Cor do realizado contra a meta. No mês corrente ainda dá tempo, então não
// pinta de vermelho — só mês fechado é cobrado.
function tom(real, meta, { menorMelhor = false, corrente = false } = {}) {
  if (real == null || meta == null) return ''
  const bateu = menorMelhor ? real <= meta : real >= meta
  if (bateu) return 'plj-ok'
  return corrente ? 'plj-andamento' : 'plj-abaixo'
}

function Kpi({ icon, rotulo, valor, apoio, tomApoio }) {
  return (
    <div className="plj-kpi">
      <div className="plj-kpi-topo">
        <span className="plj-kpi-rotulo">{rotulo}</span>
        <span className="plj-kpi-icone"><Icon icon={icon} width={18} height={18} /></span>
      </div>
      <div className="plj-kpi-valor">{valor}</div>
      {apoio && <div className={`plj-kpi-apoio ${tomApoio || ''}`}>{apoio}</div>}
    </div>
  )
}

function Bloco({ titulo, descricao, acao, children, className = '' }) {
  return (
    <section className={`plj-bloco ${className}`}>
      <header className="plj-bloco-topo">
        <div>
          <h2 className="plj-bloco-titulo">{titulo}</h2>
          {descricao && <p className="plj-bloco-descricao">{descricao}</p>}
        </div>
        {acao}
      </header>
      {children}
    </section>
  )
}

function Realizado({ real, meta, formatar = inteiro, ...opcoes }) {
  if (real == null) return <span className="plj-futuro">{meta == null ? '—' : formatar(meta)}</span>
  return (
    <span>
      <strong className={tom(real, meta, opcoes)}>{formatar(real)}</strong>
      {meta != null && <span className="plj-meta"> / {formatar(meta)}</span>}
    </span>
  )
}

const dataCurta = (iso) => {
  const [, m, d] = String(iso).slice(0, 10).split('-')
  return `${d}/${m}`
}

export default function AbaAno({ ano, dados }) {
  const plano = PLANOS_ANUAIS[ano]
  const extra = useDadosPlanejamento(ano)
  const hoje = useMemo(() => new Date(), [])

  const pagantesHoje = dados.kpis.pagantes
  const calc = useMemo(() => calcularAno({
    ano, plano, contas: dados.contas, pagamentos: dados.pagamentos, gasto: extra.gasto, pagantesHoje, hoje,
  }), [ano, plano, dados.contas, dados.pagamentos, extra.gasto, pagantesHoje, hoje])

  const organico = useMemo(() => calcularOrganico({
    ano, midias: extra.midias, diario: extra.diario, hoje,
  }), [ano, extra.midias, extra.diario, hoje])

  const pagantesComWhats = useMemo(() => {
    const pagantes = dados.contas.filter(c => c.ciclo === 'ativo' || c.ciclo === 'vencendo')
    if (!pagantes.length) return null
    return Math.round((pagantes.filter(c => c.whatsapp_conectado === true).length / pagantes.length) * 100)
  }, [dados.contas])

  const retencao = useMemo(() => calcularRetencao({ ano, contas: dados.contas }), [ano, dados.contas])
  const funil = useMemo(() => calcularFunil({ ano, contas: dados.contas }), [ano, dados.contas])
  const sacadas = useMemo(() => gerarSacadas({
    ano, meses: calc.meses, total: calc.total, contas: dados.contas, retencao, funil, formatarDinheiro: dinheiroCurto,
  }), [ano, calc, dados.contas, retencao, funil])

  const receitaMensal = useMemo(() => dados.contas
    .filter(c => c.ciclo === 'ativo' || c.ciclo === 'vencendo')
    .reduce((s, c) => s + precoDaConta(c), 0), [dados])

  const temMetas = !!plano?.meses
  const anoCorrente = ano === hoje.getFullYear()
  const anoFuturo = ano > hoje.getFullYear()
  const metaBase = plano?.metaBase || null
  const progresso = metaBase ? Math.min(100, Math.round((pagantesHoje / metaBase) * 100)) : null
  const faltam = metaBase ? Math.max(0, metaBase - pagantesHoje) : null
  const { total, metaAcumulada, ritmo } = calc

  const serie = calc.meses.map(m => ({
    nome: m.nome,
    'Base': m.base,
    'Meta de base': m.meta?.base ?? null,
    'Novos': m.novos,
    'Perdas': m.perdas,
    'Meta de novos': m.meta?.novos ?? null,
  }))

  const trimestreAtual = anoCorrente ? Math.floor(hoje.getMonth() / 3) : -1

  return (
    <div className="plj">
      {/* ---------- Onde estamos ---------- */}
      <section className="plj-hero">
        <div className="plj-hero-principal">
          <div className="plj-hero-eyebrow">{ano} · {plano?.titulo}</div>
          {metaBase ? (
            <>
              <div className="plj-hero-numero">
                {inteiro(pagantesHoje)} <span>de {metaBase} clientes</span>
              </div>
              <div className="plj-barra" aria-label={`${progresso}% da meta`}>
                <div className="plj-barra-cheia" style={{ width: `${progresso}%` }} />
                {ritmo && (
                  <div
                    className="plj-barra-marca"
                    style={{ left: `${Math.min(100, (ritmo.esperado / metaBase) * 100)}%` }}
                    title={`Onde o plano previa estar hoje: ${ritmo.esperado}`}
                  />
                )}
              </div>
              <div className="plj-hero-legenda">
                {progresso}% da meta
                {ritmo && <> · o plano previa <strong>{ritmo.esperado}</strong> clientes hoje</>}
                {anoFuturo && <> · o ano ainda não começou</>}
              </div>
            </>
          ) : (
            <>
              <div className="plj-hero-numero">{inteiro(pagantesHoje)} <span>clientes pagando hoje</span></div>
              <div className="plj-hero-legenda">Ano sem metas cadastradas: abaixo está só o realizado.</div>
            </>
          )}
        </div>

        {metaBase && (
          <div className="plj-hero-lateral">
            <div className="plj-hero-fato">
              <span>Faltam</span>
              <strong>{inteiro(faltam)}</strong>
              <small>clientes para a meta</small>
            </div>
            <div className="plj-hero-fato">
              <span>Ritmo necessário</span>
              <strong>{calc.porMesParaMeta == null ? '—' : umaCasa(calc.porMesParaMeta)}</strong>
              <small>clientes líquidos por mês</small>
            </div>
            {ritmo && (
              <div className={`plj-hero-selo ${ritmo.diferenca >= 0 ? 'bom' : 'ruim'}`}>
                <Icon icon={ritmo.diferenca >= 0 ? 'mdi:trending-up' : 'mdi:trending-down'} width={18} height={18} />
                {ritmo.diferenca >= 0
                  ? `No ritmo${ritmo.diferenca > 0 ? ` (+${ritmo.diferenca})` : ''}`
                  : `${Math.abs(ritmo.diferenca)} abaixo do ritmo`}
              </div>
            )}
          </div>
        )}
      </section>

      {/* ---------- Números do ano ---------- */}
      <div className="plj-kpis">
        <Kpi
          icon="mdi:account-plus-outline" rotulo={`Clientes novos em ${ano}`} valor={inteiro(total.novos)}
          apoio={metaAcumulada && !anoFuturo ? `meta até hoje: ${inteiro(metaAcumulada.novos)}` : `${inteiro(total.cadastros)} contas criadas`}
          tomApoio={metaAcumulada && !anoFuturo ? tom(total.novos, Math.round(metaAcumulada.novos), { corrente: true }) : ''}
        />
        <Kpi
          icon="mdi:account-minus-outline" rotulo="Clientes perdidos" valor={inteiro(total.perdas)}
          apoio={metaAcumulada && !anoFuturo ? `limite até hoje: ${inteiro(metaAcumulada.perdas)}` : 'cancelamentos registrados'}
          tomApoio={metaAcumulada && !anoFuturo ? tom(total.perdas, Math.round(metaAcumulada.perdas), { menorMelhor: true }) : ''}
        />
        <Kpi
          icon="mdi:repeat" rotulo="Receita mensal hoje" valor={dinheiroCurto(receitaMensal)}
          apoio={plano?.metaReceitaMensal ? `meta em dezembro: ${dinheiroCurto(plano.metaReceitaMensal)}` : 'pagantes × preço do plano'}
        />
        <Kpi
          icon="mdi:cash-multiple" rotulo="Já entrou no ano" valor={dinheiroCurto(total.receita)}
          apoio="pagamentos confirmados no gateway"
        />
        <Kpi
          icon="mdi:bullhorn-outline" rotulo="Gasto no Meta" valor={dinheiroCurto(total.ads)}
          apoio={metaAcumulada && !anoFuturo ? `verba até hoje: ${dinheiroCurto(metaAcumulada.ads)}` : 'anúncios no ano'}
        />
        <Kpi
          icon="mdi:target-account" rotulo="Custo por cliente" valor={total.custoPorCliente == null ? '—' : dinheiroCurto(total.custoPorCliente)}
          apoio="gasto no Meta ÷ todos os novos"
        />
        <Kpi
          icon="mdi:whatsapp" rotulo="Pagantes com WhatsApp ligado" valor={pagantesComWhats == null ? '—' : `${pagantesComWhats}%`}
          apoio="desligado = cobrança parada"
          tomApoio={pagantesComWhats != null && pagantesComWhats < 80 ? 'plj-abaixo' : ''}
        />
      </div>

      {/* ---------- Sacadas ---------- */}
      {sacadas.length > 0 && (
        <div className="plj-sacadas">
          {sacadas.map(s => (
            <div key={s.titulo} className="plj-sacada">
              <span className="plj-sacada-icone"><Icon icon={s.icone} width={18} height={18} /></span>
              <div>
                <strong>{s.titulo}</strong>
                <p>{s.texto}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ---------- Gráficos ---------- */}
      <div className="plj-dupla">
        <Bloco titulo="Base de clientes" descricao={temMetas ? 'Realizado contra a meta de cada fim de mês' : 'Pagantes no fim de cada mês'}>
          <div className="plj-grafico">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={serie} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="nome" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                {temMetas && <Line type="monotone" dataKey="Meta de base" stroke="#94A3B8" strokeDasharray="5 4" strokeWidth={2} dot={false} />}
                <Line type="monotone" dataKey="Base" stroke="#4CAF50" strokeWidth={3} dot={{ r: 3 }} connectNulls={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Bloco>

        <Bloco titulo="Entradas e saídas" descricao="Clientes novos e perdidos por mês">
          <div className="plj-grafico">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={serie} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="nome" tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: '#64748B' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="Novos" fill="#4CAF50" radius={[4, 4, 0, 0]} maxBarSize={22} />
                <Bar dataKey="Perdas" fill="#F87171" radius={[4, 4, 0, 0]} maxBarSize={22} />
                {temMetas && <Line type="monotone" dataKey="Meta de novos" stroke="#344848" strokeDasharray="5 4" strokeWidth={2} dot={false} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Bloco>
      </div>

      {/* ---------- Mês a mês ---------- */}
      <Bloco
        titulo="Mês a mês"
        descricao={temMetas ? 'Realizado / meta. Mês que ainda não chegou mostra só a meta.' : 'Realizado de cada mês'}
        acao={
          <div className="plj-acao-gasto">
            {extra.gastoAtualizadoEm && (
              <span>Gasto do Meta atualizado em {dataCurta(extra.gastoAtualizadoEm)}</span>
            )}
            <Button variant="outline" size="sm" icon="mdi:refresh" onClick={extra.sincronizarGasto} loading={extra.sincronizando}>
              Atualizar gasto
            </Button>
          </div>
        }
      >
        {extra.aviso && <div className="plj-aviso">{extra.aviso}</div>}
        <div className="plj-tabela-rolagem">
          <table className="plj-tabela">
            <thead>
              <tr>
                <th>Mês</th>
                <th>Contas criadas</th>
                <th>Novos</th>
                <th>Perdas</th>
                <th>Saída</th>
                <th>Base no fim</th>
                <th>Entrou</th>
                <th>Meta Ads</th>
                <th>Custo por cliente</th>
              </tr>
            </thead>
            <tbody>
              {calc.meses.map(m => (
                <tr key={m.mes} className={m.corrente ? 'corrente' : m.futuro ? 'futuro' : ''}>
                  <td>
                    <strong>{m.nome}</strong>
                    {m.corrente && <span className="plj-chip">agora</span>}
                  </td>
                  <td>{m.cadastros == null ? <span className="plj-futuro">—</span> : inteiro(m.cadastros)}</td>
                  <td><Realizado real={m.novos} meta={m.meta?.novos} corrente={m.corrente} /></td>
                  <td><Realizado real={m.perdas} meta={m.meta?.perdas} menorMelhor corrente={m.corrente} /></td>
                  <td>{m.taxaSaida == null ? <span className="plj-futuro">—</span> : <span className={m.taxaSaida > 5 ? 'plj-abaixo' : ''}>{umaCasa(m.taxaSaida)}%</span>}</td>
                  <td><Realizado real={m.base} meta={m.meta?.base} corrente={m.corrente} /></td>
                  <td>{m.receita == null ? <span className="plj-futuro">—</span> : dinheiroCurto(m.receita)}</td>
                  <td>
                    {m.ads == null
                      ? <span className="plj-futuro">{m.meta ? dinheiroCurto(m.meta.ads) : '—'}</span>
                      : <span>{dinheiroCurto(m.ads)}{m.meta && <span className="plj-meta"> / {dinheiroCurto(m.meta.ads)}</span>}</span>}
                  </td>
                  <td>{m.custoPorCliente == null ? <span className="plj-futuro">—</span> : dinheiroCurto(m.custoPorCliente)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td><strong>Ano</strong></td>
                <td><strong>{inteiro(total.cadastros)}</strong></td>
                <td><strong>{inteiro(total.novos)}</strong></td>
                <td><strong>{inteiro(total.perdas)}</strong></td>
                <td />
                <td><strong>{inteiro(pagantesHoje)}</strong>{metaBase && <span className="plj-meta"> / {metaBase}</span>}</td>
                <td><strong>{dinheiroCurto(total.receita)}</strong></td>
                <td><strong>{dinheiroCurto(total.ads)}</strong></td>
                <td><strong>{total.custoPorCliente == null ? '—' : dinheiroCurto(total.custoPorCliente)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="plj-nota">
          Saída = perdas do mês ÷ base no começo do mês; acima de 5% fica em vermelho.
          Novo = primeiro pagamento no mês. Perda = conta que já pagou e foi cancelada no mês (registro existe desde out/2026).
          Entrou = pagamentos confirmados no gateway; venda recebida por fora não aparece.
        </p>
      </Bloco>

      {/* ---------- Retenção e funil ---------- */}
      <div className="plj-dupla">
        <Bloco titulo="Quem entrou ainda paga?" descricao="Por mês do primeiro pagamento: quantos entraram e quantos continuam hoje">
          {retencao.length === 0 ? (
            <p className="plj-vazio">Nenhum cliente novo em {ano} ainda.</p>
          ) : (
            <ul className="plj-barras">
              {retencao.map(l => (
                <li key={l.mes}>
                  <span className="plj-barras-rotulo">{l.nome}</span>
                  <span className="plj-barras-trilho"><span style={{ width: `${l.taxa}%` }} className={l.taxa < 60 ? 'fraco' : ''} /></span>
                  <span className="plj-barras-valor"><strong>{l.ficaram}</strong> de {l.entraram} · {l.taxa}%</span>
                </li>
              ))}
            </ul>
          )}
        </Bloco>

        <Bloco titulo={`Funil de ${ano}`} descricao="Das contas criadas no ano, até onde cada uma chegou">
          <ul className="plj-barras">
            {funil.map(e => (
              <li key={e.nome}>
                <span className="plj-barras-rotulo largo">{e.nome}</span>
                <span className="plj-barras-trilho"><span style={{ width: `${e.doTopo}%` }} /></span>
                <span className="plj-barras-valor"><strong>{inteiro(e.total)}</strong> · {e.doTopo}%</span>
              </li>
            ))}
          </ul>
        </Bloco>
      </div>

      {/* ---------- Instagram ---------- */}
      <div className="plj-dupla">
        <Bloco
          titulo="Instagram"
          descricao={extra.marca?.ig_username ? `@${extra.marca.ig_username}` : 'Orgânico'}
          acao={<Link className="plj-link" to="/admin/planejamento?aba=conteudo">Abrir conteúdo</Link>}
        >
          {!extra.marca && !extra.carregando ? (
            <p className="plj-vazio">Nenhuma conta do Instagram conectada no Orgânico.</p>
          ) : (
            <>
              <div className="plj-mini">
                <div><strong>{inteiro(organico.seguidores)}</strong><span>seguidores</span></div>
                <div><strong>{organico.novosSeguidoresMes >= 0 ? '+' : ''}{inteiro(organico.novosSeguidoresMes)}</strong><span>neste mês</span></div>
                <div><strong>{inteiro(organico.postsMes)}</strong><span>posts neste mês</span></div>
                <div><strong>{inteiro(organico.postsAno)}</strong><span>posts em {ano}</span></div>
              </div>

              <h3 className="plj-subtitulo">O que deu certo</h3>
              {organico.melhores.length === 0
                ? <p className="plj-vazio">Ainda sem posts com métricas em {ano}.</p>
                : <ListaPosts posts={organico.melhores} />}

              {organico.piores.length > 0 && (
                <>
                  <h3 className="plj-subtitulo">O que não deu</h3>
                  <ListaPosts posts={organico.piores} />
                </>
              )}
            </>
          )}
        </Bloco>

        <Bloco
          titulo="Próximas postagens"
          descricao="O que está no calendário a partir de hoje"
          acao={<Link className="plj-link" to="/admin/planejamento?aba=conteudo">Ver calendário</Link>}
        >
          {extra.proximosPosts.length === 0 ? (
            <p className="plj-vazio">Nenhum post planejado daqui para frente. O calendário é montado na aba Conteúdo.</p>
          ) : (
            <ul className="plj-agenda">
              {extra.proximosPosts.map(p => (
                <li key={p.id}>
                  <span className="plj-agenda-data">{dataCurta(p.data_planejada)}</span>
                  <span className="plj-agenda-titulo">{p.titulo || 'Sem título'}</span>
                  <span className="plj-agenda-tipo">{p.tipo}</span>
                  <span className={`plj-agenda-status ${p.postado_em ? 'ok' : p.aprovado_em ? 'pronto' : ''}`}>
                    {p.postado_em ? 'postado' : p.aprovado_em ? 'aprovado' : 'a aprovar'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Bloco>
      </div>

      {/* ---------- Trimestres ---------- */}
      {plano?.trimestres?.length > 0 && (
        <Bloco titulo="O combinado de cada trimestre" descricao="Foco e entregas do plano">
          <div className="plj-trimestres">
            {plano.trimestres.map((t, i) => (
              <div key={t.nome} className={`plj-trimestre${i === trimestreAtual ? ' atual' : ''}`}>
                <div className="plj-trimestre-topo">
                  <strong>{t.nome}</strong>
                  <span>{t.periodo}</span>
                  {i === trimestreAtual && <span className="plj-chip">agora</span>}
                </div>
                <div className="plj-trimestre-foco">{t.foco}</div>
                <ul>
                  {t.entregas.map(e => <li key={e}>{e}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </Bloco>
      )}
    </div>
  )
}

function ListaPosts({ posts }) {
  return (
    <ul className="plj-posts">
      {posts.map(p => {
        const texto = (p.legenda || '').split('\n')[0].slice(0, 70) || 'Post sem legenda'
        return (
          <li key={p.ig_media_id}>
            <span className="plj-posts-data">{dataCurta(p.publicado_em)}</span>
            {p.permalink
              ? <a href={p.permalink} target="_blank" rel="noreferrer">{texto}</a>
              : <span>{texto}</span>}
            <span className="plj-posts-views">{inteiro(p.views)} views</span>
          </li>
        )
      })}
    </ul>
  )
}
