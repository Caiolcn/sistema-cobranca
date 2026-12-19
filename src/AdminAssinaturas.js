import { useState, useEffect, useCallback, useMemo } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from './supabaseClient'
import Button from './design-system/components/Button'
import Badge from './design-system/components/Badge'
import StatCard from './design-system/components/StatCard'
import Table from './design-system/components/Table'
import Tabs from './design-system/components/Tabs'
import Select from './design-system/components/Select'
import SearchInput from './design-system/components/SearchInput'
import EmptyState from './design-system/components/EmptyState'
import Modal from './design-system/components/Modal'
import Input from './design-system/components/Input'

/* ============================================================
   Assinaturas — quem pagou o Mensalli (Mercado Pago + Asaas)

   O extrato do MP só diz "Liberação de dinheiro", sem o nome. E o nosso banco
   só conhece o que chegou por webhook (o cartão recorrente nunca chegou).
   Esta tela pergunta ao MP pela edge function `admin-mercadopago` e cruza cada
   pagamento com a conta: dá pra bater a liberação pelo valor líquido e pela
   data, e lançar na conta o que foi pago mas o sistema não viu.

   Os pagamentos do Asaas (no ar desde 18/12/2026) vêm do nosso banco
   (`pagamentos_saas`, gravado pelo webhook) e entram na mesma lista. Taxa e
   data de liberação do Asaas não são gravadas: só aparecem no painel deles.
   ============================================================ */

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const data = (iso) => iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'
const dataHora = (iso) => iso
  ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '—'

const NOME_PLANO = { starter: 'Starter', pro: 'Pro', premium: 'Premium' }

const STATUS_PAGAMENTO = {
  approved: { label: 'Aprovado', variant: 'success' },
  pending: { label: 'Pendente', variant: 'warning' },
  in_process: { label: 'Em análise', variant: 'warning' },
  rejected: { label: 'Recusado', variant: 'danger' },
  cancelled: { label: 'Cancelado', variant: 'default' },
  refunded: { label: 'Devolvido', variant: 'danger' },
  charged_back: { label: 'Chargeback', variant: 'danger' },
}

const STATUS_ASSINATURA = {
  authorized: { label: 'Ativa', variant: 'success' },
  pending: { label: 'Não concluída', variant: 'default' },
  paused: { label: 'Pausada', variant: 'warning' },
  cancelled: { label: 'Cancelada', variant: 'danger' },
}

// status_detail do MP em português (o painel deles mostra só "Recusado").
const MOTIVO_RECUSA = {
  cc_rejected_insufficient_amount: 'Saldo ou limite insuficiente',
  cc_rejected_call_for_authorize: 'Banco pediu autorização do titular',
  cc_rejected_card_disabled: 'Cartão bloqueado ou desativado',
  cc_rejected_bad_filled_card_number: 'Número do cartão incorreto',
  cc_rejected_bad_filled_date: 'Validade incorreta',
  cc_rejected_bad_filled_security_code: 'Código de segurança incorreto',
  cc_rejected_bad_filled_other: 'Dados do cartão incorretos',
  cc_rejected_high_risk: 'Recusado por segurança (risco)',
  cc_rejected_blacklist: 'Cartão em lista de bloqueio',
  cc_rejected_duplicated_payment: 'Pagamento duplicado',
  cc_rejected_max_attempts: 'Limite de tentativas atingido',
  cc_rejected_card_error: 'Erro no processamento do cartão',
  cc_rejected_other_reason: 'Recusado pelo banco (sem motivo informado)',
  cc_amount_rate_limit_exceeded: 'Limite de valor do cartão excedido',
  rejected_by_issuer: 'Recusado pelo banco emissor',
  rejected_high_risk: 'Recusado por segurança (risco)',
  expired: 'Expirou sem pagamento',
  by_collector: 'Cancelado pelo Mensalli',
  by_payer: 'Cancelado pelo pagador',
  accredited: 'Aprovado',
  pending_contingency: 'Em processamento',
  pending_review_manual: 'Em análise',
  pending_waiting_payment: 'Aguardando pagamento',
}
const motivo = (p) => MOTIVO_RECUSA[p.status_detalhe] || p.status_detalhe || ''

const BANDEIRA = { visa: 'Visa', master: 'Mastercard', elo: 'Elo', amex: 'Amex', hipercard: 'Hipercard', pix: 'Pix' }

// Linha de identificação: quem é a pessoa e qual a instância do WhatsApp.
const quemE = (c) => [c?.pessoa, c?.instancia].filter(Boolean).join(' · ')

const COMO_IDENTIFICOU = {
  vinculo: 'pela assinatura vinculada',
  referencia: 'pelo checkout',
  assinatura: 'pela assinatura',
  pagador: 'pelo pagador da assinatura',
  email: 'pelo email',
  asaas: 'pelo cadastro no Asaas',
}

// "Todos" é o padrão: aprovados, recusados e cancelados juntos, como na
// Atividade do Mercado Pago. Os outros são recortes dessa lista.
const FILTROS = [
  { value: 'todos', label: 'Todos' },
  { value: 'aprovados', label: 'Aprovados' },
  { value: 'recusados', label: 'Recusados' },
  { value: 'nao_lancados', label: 'Pagos e não lançados' },
  { value: 'cartao', label: 'Cartão' },
  { value: 'pix', label: 'Pix' },
  { value: 'sem_conta', label: 'Sem conta' },
]

const passaNoFiltro = (p, filtro) => {
  if (filtro === 'aprovados') return p.status === 'approved'
  if (filtro === 'recusados') return p.status === 'rejected'
  if (filtro === 'nao_lancados') return precisaLancar(p)
  if (filtro === 'cartao') return p.tipo === 'credit_card' || p.tipo === 'debit_card'
  if (filtro === 'pix') return p.metodo === 'pix'
  if (filtro === 'sem_conta') return !p.conta
  return true
}

const PERIODOS = [
  { value: '30', label: 'Últimos 30 dias' },
  { value: '60', label: 'Últimos 60 dias' },
  { value: '90', label: 'Últimos 90 dias' },
  { value: '180', label: 'Últimos 180 dias' },
]

const precisaLancar = (p) => p.status === 'approved' && !p.lancado
// "Lançar" pergunta o pagamento ao MP pelo id: não serve para o do Asaas.
const podeLancar = (p) => precisaLancar(p) && p.gateway !== 'asaas'

// Status do Asaas → os mesmos nomes que a tela já usa para o MP. Cobrança em
// aberto (PENDING/OVERDUE) não é recebimento e fica fora.
const STATUS_ASAAS = {
  RECEIVED: 'approved',
  CONFIRMED: 'approved',
  RECEIVED_IN_CASH: 'approved',
  REFUNDED: 'refunded',
  REFUND_REQUESTED: 'refunded',
  REFUND_IN_PROGRESS: 'refunded',
  CHARGEBACK_REQUESTED: 'charged_back',
  CHARGEBACK_DISPUTE: 'charged_back',
}

const diaBR = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })

// O Asaas só informa o DIA do pagamento (gravamos 12:00). A baixa sai segundos
// depois: se foi no mesmo dia, ela dá a hora de verdade.
const momentoAsaas = (p) => {
  const dia = p.pago_em || p.created_at
  return p.renovou_em && diaBR(p.renovou_em) === diaBR(dia) ? p.renovou_em : dia
}

// Recebimentos do Asaas no formato da lista do MP. Só produção e sem conta
// cortesia (Teste Mensalli): a mesma regra do Faturamento (useAdminContas).
async function buscarDoAsaas(dias) {
  const desde = new Date(Date.now() - dias * 24 * 60 * 60 * 1000).toISOString()
  const [pags, cortesias] = await Promise.all([
    supabase.from('pagamentos_saas')
      .select('id, user_id, asaas_payment_id, asaas_subscription_id, forma, billing_type, plano, valor, status, pago_em, renovou_em, created_at')
      .eq('ambiente', 'production')
      .in('status', Object.keys(STATUS_ASAAS))
      .or(`pago_em.gte.${desde},and(pago_em.is.null,created_at.gte.${desde})`)
      .order('created_at', { ascending: false }),
    supabase.from('mensalli_assinatura').select('user_id').eq('cortesia', true),
  ])
  if (pags.error) throw new Error(pags.error.message)
  if (cortesias.error) throw new Error(cortesias.error.message)

  const cortesia = new Set((cortesias.data || []).map(c => c.user_id))
  const linhas = (pags.data || []).filter(p => !cortesia.has(p.user_id))
  if (!linhas.length) return []

  const { data: contas, error } = await supabase.from('usuarios')
    .select('id, nome_empresa, nome_completo, email, telefone, plano, plano_pago, plano_vencimento')
    .in('id', [...new Set(linhas.map(p => p.user_id))])
  if (error) throw new Error(error.message)
  const porId = new Map((contas || []).map(c => [c.id, c]))

  return linhas.map(p => {
    const c = porId.get(p.user_id)
    // Cobrança da assinatura de cartão pode ter sido paga por Pix
    const noCartao = p.billing_type ? p.billing_type === 'CREDIT_CARD' : p.forma === 'cartao'
    const quando = momentoAsaas(p)
    return {
      id: p.asaas_payment_id,
      gateway: 'asaas',
      data: quando,
      data_aprovacao: quando,
      status: STATUS_ASAAS[p.status],
      valor: Number(p.valor || 0),
      taxa: null,
      liquido: null,
      tipo: noCartao ? 'credit_card' : 'bank_transfer',
      metodo: noCartao ? 'Cartão' : 'pix',
      recorrente: !!p.asaas_subscription_id,
      assinatura_asaas: p.asaas_subscription_id,
      descricao: `Mensalli - Plano ${NOME_PLANO[p.plano] || p.plano}`,
      identificado_por: c ? 'asaas' : null,
      conta: c ? { ...c, nome: c.nome_empresa || c.nome_completo || c.email, pessoa: c.nome_completo || null } : null,
      lancado: !!p.renovou_em,
    }
  })
}

async function chamar(body) {
  const { data: res, error } = await supabase.functions.invoke('admin-mercadopago', { body })
  if (error) {
    let msg = error.message
    try { msg = (await error.context.json()).error || msg } catch { /* sem corpo */ }
    throw new Error(msg)
  }
  if (res?.error) throw new Error(res.error)
  return res
}

function PorOnde({ p }) {
  return (
    <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
      {p.gateway === 'asaas' ? 'Asaas' : 'Mercado Pago'}
    </div>
  )
}

function FormaPagamento({ p }) {
  if (p.tipo === 'credit_card' || p.tipo === 'debit_card') {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Icon icon="mdi:credit-card-outline" />
          {p.tipo === 'debit_card' ? 'Débito' : 'Cartão'}{p.cartao_final ? ` •••• ${p.cartao_final}` : ''}
        </div>
        {p.recorrente && <Badge variant="info" size="sm">recorrente</Badge>}
        <PorOnde p={p} />
      </div>
    )
  }
  if (p.metodo === 'pix') {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Icon icon="mdi:qrcode" />Pix</div>
        <PorOnde p={p} />
      </div>
    )
  }
  return <span>{p.metodo || p.tipo || '—'}</span>
}

export default function AdminAssinaturas() {
  const [periodo, setPeriodo] = useState('60')
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [dados, setDados] = useState(null)
  const [erroAsaas, setErroAsaas] = useState(null) // só avisa: a lista do MP continua
  const [aba, setAba] = useState('recebimentos')
  const [filtro, setFiltro] = useState('todos')
  // Clicar de novo no card ativo volta para "Todos".
  const alternarFiltro = (f) => { setAba('recebimentos'); setFiltro(atual => (atual === f ? 'todos' : f)) }
  const [busca, setBusca] = useState('')
  const [lancando, setLancando] = useState(null) // pagamento aberto no modal
  const [vinculando, setVinculando] = useState(null) // assinatura aberta no modal
  const [detalhe, setDetalhe] = useState(null) // pagamento aberto no detalhe
  const [manualAberto, setManualAberto] = useState(false) // pagamento por fora

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro(null)
    setErroAsaas(null)
    try {
      const [mp, asaas] = await Promise.all([
        chamar({ acao: 'listar', dias: Number(periodo) }),
        buscarDoAsaas(Number(periodo)).catch(e => { setErroAsaas(e.message); return [] }),
      ])
      const quando = (p) => new Date(p.data_aprovacao || p.data).getTime()
      setDados({ ...mp, pagamentos: [...(mp.pagamentos || []), ...asaas].sort((a, b) => quando(b) - quando(a)) })
    } catch (e) {
      setErro(e.message)
    } finally {
      setCarregando(false)
    }
  }, [periodo])

  useEffect(() => { carregar() }, [carregar])

  const pagamentos = useMemo(() => dados?.pagamentos || [], [dados])
  const assinaturas = useMemo(() => dados?.assinaturas || [], [dados])

  const kpis = useMemo(() => {
    const aprovados = pagamentos.filter(p => p.status === 'approved')
    const aprovadosMp = aprovados.filter(p => p.gateway !== 'asaas')
    return {
      bruto: aprovados.reduce((s, p) => s + p.valor, 0),
      taxas: aprovadosMp.reduce((s, p) => s + p.taxa, 0),
      liquido: aprovadosMp.reduce((s, p) => s + p.liquido, 0),
      naoLancados: pagamentos.filter(precisaLancar).length,
      recusados: pagamentos.filter(p => p.status === 'rejected').length,
      cartaoAtivas: assinaturas.filter(a => a.status === 'authorized').length,
    }
  }, [pagamentos, assinaturas])

  const termo = busca.trim().toLowerCase()
  const casaBusca = (...campos) => !termo || campos.some(c => String(c ?? '').toLowerCase().includes(termo))

  const pagamentosVisiveis = useMemo(() => pagamentos.filter(p => {
    if (!passaNoFiltro(p, filtro)) return false
    return casaBusca(p.conta?.nome, p.conta?.pessoa, p.conta?.instancia, p.conta?.email, p.pagador_nome,
      p.pagador_email, p.titular_cartao, p.id, p.cartao_final, brl(p.valor), brl(p.liquido))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [pagamentos, filtro, termo])

  // Contagem de cada filtro (respeita a busca), para os botões.
  const contagemFiltro = useMemo(() => {
    const base = pagamentos.filter(p => casaBusca(p.conta?.nome, p.conta?.pessoa, p.conta?.instancia, p.conta?.email,
      p.pagador_nome, p.pagador_email, p.titular_cartao, p.id, p.cartao_final, brl(p.valor), brl(p.liquido)))
    return Object.fromEntries(FILTROS.map(f => [f.value, base.filter(p => passaNoFiltro(p, f.value)).length]))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagamentos, termo])

  // "Não concluída" = a pessoa abriu o checkout do cartão e desistiu: fica fora.
  const assinaturasVisiveis = useMemo(() => assinaturas
    .filter(a => a.status !== 'pending')
    .filter(a => casaBusca(a.conta?.nome, a.conta?.pessoa, a.conta?.instancia, a.conta?.email, a.pagador_email, a.id))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  , [assinaturas, filtro, termo])

  // Última tentativa de cobrança de cada assinatura (aprovada ou recusada).
  const ultimaTentativa = useMemo(() => {
    const m = new Map()
    for (const p of pagamentos) {
      if (!p.preapproval_id) continue
      const atual = m.get(p.preapproval_id)
      if (!atual || new Date(p.data) > new Date(atual.data)) m.set(p.preapproval_id, p)
    }
    return m
  }, [pagamentos])

  const colunasPagamentos = [
    { key: 'data', label: 'Data', width: 110, render: p => dataHora(p.data_aprovacao || p.data) },
    {
      key: 'cliente', label: 'Cliente', render: p => (
        <div style={{ minWidth: 0 }}>
          {p.conta ? (
            <>
              <div style={{ fontWeight: 600 }}>{p.conta.nome}</div>
              {quemE(p.conta) && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{quemE(p.conta)}</div>
              )}
              <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
                {p.conta.email} · {COMO_IDENTIFICOU[p.identificado_por] || ''}
              </div>
            </>
          ) : (
            <>
              <div style={{ fontWeight: 600, color: 'var(--warning-700, #b45309)' }}>
                <Icon icon="mdi:help-circle-outline" style={{ verticalAlign: -2 }} /> Conta não identificada
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
                {[p.pagador_nome || p.titular_cartao, p.pagador_email].filter(Boolean).join(' · ') || 'sem dados do pagador'}
              </div>
            </>
          )}
        </div>
      ),
    },
    { key: 'forma', label: 'Forma', render: p => <FormaPagamento p={p} /> },
    {
      key: 'valor', label: 'Valor', align: 'right', render: p => (
        <div>
          <div style={{ fontWeight: 600 }}>{brl(p.valor)}</div>
          {p.status === 'approved' && p.gateway !== 'asaas' && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
              taxa {brl(p.taxa)} · recebe {brl(p.liquido)}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'liberacao', label: 'Liberação', render: p => p.status === 'approved' && p.gateway !== 'asaas' ? (
        <div>
          <div>{data(p.liberacao)}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
            {p.liberacao_status === 'released' ? 'liberado' : 'a liberar'}
          </div>
        </div>
      ) : '—',
    },
    {
      key: 'sistema', label: 'No Mensalli', render: p => {
        if (p.status !== 'approved') {
          const s = STATUS_PAGAMENTO[p.status] || { label: p.status, variant: 'default' }
          return (
            <div>
              <Badge variant={s.variant}>{s.label}</Badge>
              {motivo(p) && (
                <div style={{ fontSize: 12, marginTop: 2, color: 'var(--text-secondary, #6b7280)' }}>{motivo(p)}</div>
              )}
            </div>
          )
        }
        if (p.lancado) {
          return (
            <div>
              <Badge variant="success" icon="mdi:check">Lançado</Badge>
              {p.conta?.plano_vencimento && (
                <div style={{ fontSize: 12, marginTop: 2 }}>vence {data(p.conta.plano_vencimento)}</div>
              )}
            </div>
          )
        }
        return (
          <div>
            {podeLancar(p) ? (
              <Button size="sm" variant="primary" icon="mdi:check-circle-outline" onClick={() => setLancando(p)}>
                Lançar
              </Button>
            ) : (
              <Badge variant="warning">Sem baixa</Badge>
            )}
            {p.conta?.plano_vencimento && (
              <div style={{ fontSize: 12, marginTop: 2 }}>vence {data(p.conta.plano_vencimento)}</div>
            )}
          </div>
        )
      },
    },
  ]

  const colunasAssinaturas = [
    {
      key: 'cliente', label: 'Cliente', render: a => a.conta ? (
        <div>
          <div style={{ fontWeight: 600 }}>{a.conta.nome}</div>
          {quemE(a.conta) && (
            <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{quemE(a.conta)}</div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{a.conta.email}</div>
        </div>
      ) : (
        <div>
          <div style={{ fontWeight: 600 }}>Conta não identificada</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{a.pagador_email || a.id}</div>
        </div>
      ),
    },
    { key: 'plano', label: 'Plano', render: a => `${NOME_PLANO[a.plano] || a.plano} · ${brl(a.valor)}` },
    {
      key: 'status', label: 'No Mercado Pago', render: a => {
        const s = STATUS_ASSINATURA[a.status] || { label: a.status, variant: 'default' }
        return <Badge variant={s.variant}>{s.label}</Badge>
      },
    },
    {
      key: 'cobrancas', label: 'Última cobrança', render: a => a.ultima_cobranca
        ? <div><div>{data(a.ultima_cobranca)}</div><div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{a.cobrancas_ok || 0} cobrança(s)</div></div>
        : '—',
    },
    {
      key: 'tentativa', label: 'Última tentativa', render: a => {
        const t = ultimaTentativa.get(a.id)
        if (!t) return <span style={{ color: 'var(--text-secondary, #6b7280)' }}>—</span>
        const s = STATUS_PAGAMENTO[t.status] || { label: t.status, variant: 'default' }
        return (
          <button type="button" onClick={() => setDetalhe(t)}
            style={{ all: 'unset', cursor: 'pointer', display: 'block' }} title="Ver detalhe">
            <Badge variant={s.variant} size="sm">{s.label}</Badge>
            <div style={{ fontSize: 12, marginTop: 2 }}>{dataHora(t.data)}</div>
            {t.status !== 'approved' && motivo(t) && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>{motivo(t)}</div>
            )}
          </button>
        )
      },
    },
    { key: 'proxima', label: 'Próxima', render: a => a.status === 'authorized' ? data(a.proxima_cobranca) : '—' },
    {
      key: 'venc', label: 'Vence no Mensalli', render: a => {
        if (!a.conta) return '—'
        const venc = a.conta.plano_vencimento ? new Date(a.conta.plano_vencimento) : null
        // Assinatura ativa no MP mas vencida aqui = o webhook não renovou
        const atrasado = a.status === 'authorized' && (!venc || venc < new Date())
        return (
          <span style={{ color: atrasado ? 'var(--danger-600, #dc2626)' : undefined, fontWeight: atrasado ? 600 : undefined }}>
            {venc ? data(a.conta.plano_vencimento) : 'sem data'}{atrasado ? ' · renovar' : ''}
          </span>
        )
      },
    },
    {
      key: 'acoes', label: '', align: 'right', render: a => (
        <Button size="sm" variant={a.conta ? 'outline' : 'primary'} icon="mdi:link-variant" onClick={() => setVinculando(a)}>
          {a.conta ? 'Trocar conta' : 'Vincular'}
        </Button>
      ),
    },
  ]

  return (
    <div className="adm-pagina">
      <div className="adm-cabecalho">
        <div>
          <h1 className="adm-titulo">Assinaturas</h1>
          <div className="adm-subtitulo">
            Mercado Pago e Asaas: quem pagou, quanto e se a conta foi renovada
            {dados?.gerado_em ? ` · consultado às ${dataHora(dados.gerado_em).split(' ').pop()}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 180 }}>
            <Select options={PERIODOS} value={periodo} onChange={setPeriodo} />
          </div>
          <Button variant="outline" icon="mdi:refresh" onClick={carregar} loading={carregando}>Atualizar</Button>
          <Button variant="outline" icon="mdi:cash-plus" onClick={() => setManualAberto(true)}>Pagamento por fora</Button>
        </div>
      </div>

      {erro ? (
        <EmptyState
          variant="error"
          title="Não foi possível consultar o Mercado Pago"
          description={erro}
          action={<Button variant="primary" icon="mdi:refresh" onClick={carregar}>Tentar de novo</Button>}
        />
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 16 }}>
            <StatCard label="Recebido (bruto)" value={brl(kpis.bruto)} icon="mdi:cash-multiple" loading={carregando} hint="Mercado Pago + Asaas" />
            <StatCard label="Taxas do Mercado Pago" value={brl(kpis.taxas)} icon="mdi:percent-outline" accent="danger" loading={carregando} />
            <StatCard label="Líquido no Mercado Pago" value={brl(kpis.liquido)} icon="mdi:bank-outline" accent="success" loading={carregando} />
            <StatCard
              label="Pagos e não lançados"
              value={kpis.naoLancados}
              icon="mdi:alert-circle-outline"
              accent={kpis.naoLancados ? 'warning' : 'neutral'}
              loading={carregando}
              onClick={() => alternarFiltro('nao_lancados')}
              hint="Foi pago, o sistema não renovou"
            />
            <StatCard
              label="Cobranças recusadas"
              value={kpis.recusados}
              icon="mdi:credit-card-remove-outline"
              accent={kpis.recusados ? 'danger' : 'neutral'}
              loading={carregando}
              onClick={() => alternarFiltro('recusados')}
              hint="O banco do cliente recusou"
            />
            <StatCard
              label="Cartão recorrente ativo"
              value={kpis.cartaoAtivas}
              icon="mdi:credit-card-sync-outline"
              accent="info"
              loading={carregando}
              onClick={() => setAba('assinaturas')}
            />
          </div>

          {erroAsaas && (
            <div role="alert" style={{
              marginBottom: 12, padding: '10px 12px', borderRadius: 8, fontSize: 14,
              background: 'var(--danger-50, #fef2f2)', color: 'var(--danger-700, #b91c1c)',
            }}>
              Os pagamentos do Asaas não carregaram ({erroAsaas}). A lista e o total abaixo são só do Mercado Pago.
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <Tabs
              items={[
                { value: 'recebimentos', label: 'Recebimentos', icon: 'mdi:cash-check', count: pagamentosVisiveis.length },
                { value: 'assinaturas', label: 'Assinaturas no cartão', icon: 'mdi:credit-card-outline', count: assinaturasVisiveis.length },
                { value: 'tabelas', label: 'Tabela de preço', icon: 'mdi:tag-outline' },
              ]}
              value={aba}
              onChange={setAba}
              variant="pills"
            />
            <div style={{ flex: '1 1 220px' }}>
              <SearchInput
                value={busca}
                onChange={e => setBusca(e.target.value)}
                placeholder="Nome, instância, email, valor, final do cartão, nº da operação"
              />
            </div>
          </div>

          {aba === 'recebimentos' && (
            <div style={{ marginBottom: 12, overflowX: 'auto' }}>
              <Tabs
                items={FILTROS.map(f => ({ value: f.value, label: f.label, count: contagemFiltro[f.value] }))}
                value={filtro}
                onChange={setFiltro}
                variant="pills"
              />
            </div>
          )}

          {aba === 'recebimentos' ? (
            <Table
              columns={colunasPagamentos}
              data={pagamentosVisiveis}
              rowKey="id"
              onRowClick={(p) => setDetalhe(p)}
              loading={carregando}
              emptyTitle="Nenhum pagamento nesse filtro"
              emptyMessage="Troque o filtro ou aumente o período."
              emptyIcon="mdi:cash-remove"
            />
          ) : aba === 'tabelas' ? (
            <PainelTabelas busca={termo} />
          ) : (
            <Table
              columns={colunasAssinaturas}
              data={assinaturasVisiveis}
              rowKey="id"
              loading={carregando}
              emptyTitle="Nenhuma assinatura de cartão"
              emptyMessage="Tentativas que a pessoa abriu e não concluiu ficam escondidas."
              emptyIcon="mdi:credit-card-off-outline"
            />
          )}
        </>
      )}

      <ModalDetalhe
        pagamento={detalhe}
        onClose={() => setDetalhe(null)}
        onLancar={(p) => { setDetalhe(null); setLancando(p) }}
      />

      <ModalLancar
        pagamento={lancando}
        contas={dados?.contas || []}
        onClose={() => setLancando(null)}
        onLancado={() => { setLancando(null); carregar() }}
      />

      <ModalVincular
        assinatura={vinculando}
        contas={dados?.contas || []}
        onClose={() => setVinculando(null)}
        onVinculado={() => { setVinculando(null); carregar() }}
      />

      {manualAberto && (
        <ModalPagamentoManual
          onClose={() => setManualAberto(false)}
          onRegistrado={() => { setManualAberto(false); carregar() }}
        />
      )}
    </div>
  )
}

/* ---------- Pagamento por fora (chave Pix pessoal do dono) ----------
   O sistema não vê esse dinheiro. Sem o registro, a conta vence e, depois
   da virada de jan/2027, no D+4 passa sozinha para a tabela nova. Aqui o
   admin dá baixa no ciclo: novo vencimento = maior(vencimento atual, data do
   pagamento) + 30 dias — a mesma regra do "Lançar". Quem já tinha virado de
   tabela por esse ciclo e pagou até o D+3 volta para a tabela antiga.
   Tudo acontece numa função do banco (admin_registrar_pagamento_manual). */

const hojeISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const nomeConta = (c) => c?.nome_empresa?.trim() || c?.nome_completo || c?.email || '—'

function ModalPagamentoManual({ onClose, onRegistrado }) {
  const [contas, setContas] = useState([])
  const [contaId, setContaId] = useState('')
  const [valor, setValor] = useState('')
  const [pagoEm, setPagoEm] = useState(hojeISO())
  const [observacao, setObservacao] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(null)
  const [feito, setFeito] = useState(null)

  useEffect(() => {
    let cancelado = false
    supabase
      .from('usuarios')
      .select('id, nome_empresa, nome_completo, email, plano, plano_pago, plano_vencimento')
      .or('role.is.null,role.neq.admin')
      .then(({ data, error }) => {
        if (cancelado) return
        if (error) { setErro('Não consegui carregar as contas: ' + error.message); return }
        // Pagantes primeiro: é quase sempre um deles.
        setContas((data || []).sort((a, b) =>
          (Number(!!b.plano_pago) - Number(!!a.plano_pago)) || nomeConta(a).localeCompare(nomeConta(b), 'pt-BR')))
      })
    return () => { cancelado = true }
  }, [])

  const conta = contas.find(c => c.id === contaId) || null

  // Sugere o valor que a conta paga hoje (tabela dela). O admin pode mudar:
  // vale o que caiu de verdade.
  useEffect(() => {
    if (!contaId) return
    let cancelado = false
    supabase.rpc('preco_mensalli', { p_user_id: contaId, p_plano: null }).then(({ data }) => {
      if (!cancelado && data != null) setValor(String(Number(data).toFixed(2)))
    })
    return () => { cancelado = true }
  }, [contaId])

  let previa = null
  if (conta && pagoEm) {
    const pago = new Date(`${pagoEm}T12:00:00-03:00`)
    const venc = conta.plano_vencimento ? new Date(conta.plano_vencimento) : null
    const base = venc && venc > pago ? venc : pago
    previa = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
  }

  const opcoes = contas.map(c => ({
    value: c.id,
    label: `${nomeConta(c)}${c.email ? ` — ${c.email}` : ''}${c.plano_pago ? '' : ' (sem plano pago)'}`,
  }))

  const valorNumero = Number(String(valor).replace(',', '.'))
  const podeSalvar = !!contaId && Number.isFinite(valorNumero) && valorNumero > 0 && !!pagoEm

  const confirmar = async () => {
    setSalvando(true)
    setErro(null)
    try {
      const { data, error } = await supabase.rpc('admin_registrar_pagamento_manual', {
        p_user_id: contaId,
        p_valor: valorNumero,
        p_pago_em: pagoEm,
        p_observacao: observacao.trim() || null,
      })
      if (error) throw new Error(error.message)
      setFeito(data)
    } catch (e) {
      setErro(e.message)
    } finally {
      setSalvando(false)
    }
  }

  if (feito) {
    return (
      <Modal isOpen onClose={onRegistrado} title="Pagamento registrado" size="sm">
        <Modal.Body>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            <strong>{nomeConta(conta)}</strong> agora vence em <strong>{data(feito.plano_vencimento)}</strong>.
            {feito.tabela_revertida && (
              <><br />A conta tinha passado para a tabela nova por esse atraso e voltou para a tabela antiga.</>
            )}
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="primary" onClick={onRegistrado}>Fechar</Button>
        </Modal.Footer>
      </Modal>
    )
  }

  return (
    <Modal isOpen onClose={onClose} title="Registrar pagamento por fora" subtitle="Pix na chave pessoal ou outro pagamento que o sistema não viu" size="md">
      <Modal.Body>
        <div style={{ display: 'grid', gap: 14 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Conta do Mensalli</div>
            <Select options={opcoes} value={contaId} onChange={setContaId} searchable placeholder="Escolha a conta que pagou" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <Input label="Valor recebido" prefix="R$" inputMode="decimal" value={valor} onChange={e => setValor(e.target.value)} />
            <Input label="Data do pagamento" type="date" value={pagoEm} max={hojeISO()} onChange={e => setPagoEm(e.target.value)} />
          </div>
          <Input label="Observação (opcional)" value={observacao} onChange={e => setObservacao(e.target.value)} placeholder="Ex.: Pix na chave pessoal, comprovante no WhatsApp" />
          <div style={{ fontSize: 13, color: 'var(--text-secondary, #6b7280)' }}>
            Renova 30 dias a partir do vencimento atual (ou da data do pagamento, se já estava vencida). O plano não muda.
            {previa && <> Novo vencimento: <strong>{data(previa)}</strong>.</>}
          </div>
          {erro && <div style={{ color: 'var(--danger-600, #dc2626)', fontSize: 14 }}>{erro}</div>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" icon="mdi:check" onClick={confirmar} loading={salvando} disabled={!podeSalvar}>
          Registrar e renovar
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

/* ---------- Tabela de preço de cada conta (reajuste jan/2027) ----------
   Quem está na tabela antiga, quem passou para a nova, quando e por quê.
   "Precisa ação": quem o cron do D+4 NÃO vira sozinho — cartão ativo no
   Mercado Pago (o MP cobra o valor fixo da preapproval; esses cartões migram
   à mão para o Asaas em janeiro) ou pagamento aprovado que não renovou.
   "Pagamentos com valor diferente": Pix pago com valor/tabela que não é o
   que a conta paga hoje (ex.: QR antigo pago depois do D+4) — aceito sem
   cobrar diferença (decisão do dono), listado aqui para conferência.
   "Simular a virada" mostra o que o cron faria hoje (não grava).
   "Voltar para a antiga" desfaz uma troca feita por engano — só para conta
   que já esteve na antiga; fica registrado como 'manual'. */

const MOTIVO_TABELA = {
  inadimplencia_d4: 'não pagou até o D+3',
  upgrade: 'mudou para um plano maior',
  retorno: 'ex-cliente que voltou',
  manual: 'ajuste do admin',
}

const EVENTO_ASSINATURA = {
  renovacao_cancelada: 'renovação automática cancelada (acesso mantido)',
  cartao_asaas_criado: 'cartão cadastrado no Asaas (aguardando aprovação)',
  cartao_mp_cancelado_migracao: 'cartão do MP cancelado (passou para o Asaas)',
  falha_cancelar_cartao_mp: 'FALHA ao cancelar o cartão do MP — cancelar à mão',
  possivel_cobranca_dupla: 'POSSÍVEL COBRANÇA DUPLA — conferir e estornar',
  assinatura_desconhecida: 'assinatura no Asaas criada fora do sistema — conferir',
  cartao_recusado: 'cartão recusado',
  cobranca_vencida: 'cobrança vencida',
  estorno_ou_contestacao: 'estorno ou contestação',
  troca_de_plano: 'troca de plano (vale na próxima cobrança)',
  valor_ajustado_d4: 'valor do cartão ajustado (passou para a tabela nova no D+4)',
  valor_ajustado_tabela: 'valor do cartão ajustado para a tabela da conta',
  cobranca_cartao_paga_por_pix: 'cobrança da assinatura paga por Pix',
  cobranca_convertida_para_pix: 'cobrança da assinatura trocada para Pix (QR gerado, ainda sem pagamento)',
  erro_sincronizar: 'ERRO na sincronização com o Asaas — conferir',
  cartao_asaas_recuperado: 'cartão do Asaas sem resposta na criação — achado e adotado',
  churn_marcado: 'marcada como perdida (vencida há 15+ dias sem pagamento; volta se pagar)',
}

const DIVERGENCIA = {
  possivel_cobranca_dupla: 'possível cobrança dupla (MP e Asaas no mesmo ciclo)',
  valor_antigo_pos_d4: 'valor antigo pago depois do D+4',
  valor_diferente_da_tabela: 'valor diferente da tabela da conta',
  tabela_diferente_da_conta: 'tabela diferente da conta',
}

const ACAO_SIMULACAO = {
  viraria: 'passaria para a tabela nova',
  precisa_acao_cartao_mp: 'tem cartão ativo no Mercado Pago — migrar à mão',
  precisa_acao_pagamento_sem_renovar: 'tem pagamento aprovado que não renovou — confira',
}

const hojeBR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })

function PainelTabelas({ busca }) {
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [linhas, setLinhas] = useState([])
  const [cfg, setCfg] = useState(null)
  const [comCartaoMp, setComCartaoMp] = useState(() => new Set())
  const [divergencias, setDivergencias] = useState([])
  const [asaasPorConta, setAsaasPorConta] = useState(() => new Map()) // user_id → status da assinatura no Asaas
  const [eventos, setEventos] = useState([])
  const [simulacao, setSimulacao] = useState(null)
  const [simulando, setSimulando] = useState(false)
  const [revertendo, setRevertendo] = useState(null)

  const simular = useCallback(async () => {
    setSimulando(true)
    const { data: res, error } = await supabase.rpc('mensalli_virada_tabela_rodar', { p_simular: true })
    setSimulando(false)
    if (error) { setErro(error.message); return }
    setSimulacao(res || [])
  }, [])

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro(null)
    const [ass, contas, config, cartoes, diverg, asaasSubs, divergAsaas, evts] = await Promise.all([
      supabase.from('mensalli_assinatura')
        .select('user_id, tabela_preco, cortesia, cortesia_motivo, origem, tabela_mudou_em, tabela_mudou_motivo, tabela_mudou_ref_vencimento'),
      supabase.from('usuarios')
        .select('id, nome_empresa, nome_completo, email, plano, plano_pago, plano_vencimento')
        .eq('plano_pago', true),
      supabase.from('mensalli_cobranca_saas_config')
        .select('virada_inicio, tabela_antiga, tabela_nova').eq('id', true).maybeSingle(),
      supabase.from('assinaturas_mercadopago').select('user_id').eq('status', 'authorized'),
      supabase.from('pagamentos_mercadopago')
        .select('payment_id, user_id, valor, data_aprovacao, data_pagamento, metadata')
        .not('metadata->>divergencia', 'is', null)
        .order('created_at', { ascending: false })
        .limit(50),
      // Asaas do Mensalli (Fase 2): assinatura viva por conta
      supabase.from('mensalli_asaas_assinaturas')
        .select('user_id, status, ambiente').in('status', ['criando', 'aguardando_cartao', 'ativa']),
      // Cobranças do Asaas com divergência ou possível cobrança dupla
      supabase.from('pagamentos_saas')
        .select('asaas_payment_id, user_id, valor, pago_em, created_at, ambiente, metadata')
        .or('metadata->>divergencia.not.is.null,metadata->>possivel_cobranca_dupla.not.is.null')
        .order('created_at', { ascending: false })
        .limit(50),
      // Diário: cancelamentos, troca MP→Asaas, falhas
      supabase.from('mensalli_eventos_assinatura')
        .select('id, user_id, gateway, tipo, detalhe, created_at')
        .order('created_at', { ascending: false })
        .limit(40),
    ])
    // As tabelas do Asaas (Fase 2) podem ainda não existir: erro nelas só
    // esvazia aquela parte da aba, não derruba a aba inteira.
    const falha = ass.error || contas.error || config.error || cartoes.error || diverg.error
    const faltaAsaas = asaasSubs.error || divergAsaas.error || evts.error
    if (faltaAsaas) console.warn('Aba Tabela de preço: dados do Asaas indisponíveis —', faltaAsaas.message)
    if (falha) {
      setErro(falha.message)
      setCarregando(false)
      return
    }
    // Pagantes + quem tem linha (mesmo sem plano pago agora)
    const porId = new Map((contas.data || []).map(c => [c.id, { conta: c, ass: null }]))
    const faltando = []
    for (const a of (ass.data || [])) {
      if (porId.has(a.user_id)) porId.get(a.user_id).ass = a
      else { porId.set(a.user_id, { conta: null, ass: a }); faltando.push(a.user_id) }
    }
    if (faltando.length) {
      const { data: extras } = await supabase.from('usuarios')
        .select('id, nome_empresa, nome_completo, email, plano, plano_pago, plano_vencimento').in('id', faltando)
      for (const c of (extras || [])) if (porId.has(c.id)) porId.get(c.id).conta = c
    }
    setLinhas([...porId.entries()].map(([id, v]) => ({ id, ...v })))
    setCfg(config.data || null)
    setComCartaoMp(new Set((cartoes.data || []).map(c => c.user_id)))
    setDivergencias([
      ...(diverg.data || []),
      ...(divergAsaas.error ? [] : (divergAsaas.data || [])).map(d => ({
        payment_id: `asaas-${d.asaas_payment_id}`, user_id: d.user_id, valor: d.valor,
        data_aprovacao: d.pago_em, data_pagamento: d.created_at,
        metadata: {
          ...(d.metadata || {}),
          divergencia: d.metadata?.possivel_cobranca_dupla ? 'possivel_cobranca_dupla' : d.metadata?.divergencia,
          valor_pago: d.valor,
        },
      })),
    ])
    setAsaasPorConta(new Map((asaasSubs.error ? [] : (asaasSubs.data || [])).map(a => [a.user_id, a])))
    setEventos(evts.error ? [] : (evts.data || []))
    setCarregando(false)
    // "Precisa ação" sai da mesma regra do cron (antes da virada, vem vazio).
    simular()
  }, [simular])

  useEffect(() => { carregar() }, [carregar])

  const antiga = cfg?.tabela_antiga || '2025'
  const nova = cfg?.tabela_nova || '2027'
  const viradaInicio = cfg?.virada_inicio || null
  const antesDaVirada = !!viradaInicio && hojeBR() < viradaInicio
  const dataVirada = viradaInicio ? data(viradaInicio + 'T12:00:00-03:00') : null

  // Tabela que a conta paga HOJE. Sem linha: antes da virada é a antiga
  // (até virada_inicio); depois, a nova.
  const tabelaDe = (l) => l.ass?.tabela_preco || (antesDaVirada ? antiga : nova)

  const visiveis = linhas
    .filter(l => !busca || [nomeConta(l.conta), l.conta?.email, tabelaDe(l)].some(c => String(c ?? '').toLowerCase().includes(busca)))
    .sort((a, b) => String(b.ass?.tabela_mudou_em || '').localeCompare(String(a.ass?.tabela_mudou_em || ''))
      || nomeConta(a.conta).localeCompare(nomeConta(b.conta), 'pt-BR'))

  const contagem = {
    antiga: linhas.filter(l => !l.ass?.cortesia && tabelaDe(l) === antiga).length,
    nova: linhas.filter(l => !l.ass?.cortesia && tabelaDe(l) === nova).length,
    cortesia: linhas.filter(l => l.ass?.cortesia).length,
    cartaoMp: linhas.filter(l => comCartaoMp.has(l.id)).length,
    noAsaas: linhas.filter(l => asaasPorConta.has(l.id)).length,
  }

  const precisaAcao = (simulacao || []).filter(s => s.acao !== 'viraria')
  const passariam = (simulacao || []).filter(s => s.acao === 'viraria')

  const colunas = [
    {
      key: 'conta', label: 'Conta', render: l => (
        <div>
          <div style={{ fontWeight: 600 }}>{nomeConta(l.conta)}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
            {l.conta?.email || l.id}{l.conta && !l.conta.plano_pago ? ' · sem plano pago' : ''}
          </div>
        </div>
      ),
    },
    { key: 'plano', label: 'Plano', render: l => NOME_PLANO[l.conta?.plano] || l.conta?.plano || '—' },
    { key: 'venc', label: 'Vence', render: l => data(l.conta?.plano_vencimento) },
    {
      key: 'tabela', label: 'Tabela', render: l => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {l.ass?.cortesia ? <Badge variant="info">Cortesia</Badge>
            : !l.ass ? (
              antesDaVirada
                ? <Badge variant="default">{antiga} até {dataVirada}</Badge>
                : <Badge variant="warning">{nova} (sem registro)</Badge>
            )
            : <Badge variant={l.ass.tabela_preco === antiga ? 'success' : 'warning'}>{l.ass.tabela_preco}</Badge>}
          {comCartaoMp.has(l.id) && <Badge variant="info" size="sm">ainda no MP</Badge>}
          {asaasPorConta.has(l.id) && (
            <Badge variant={asaasPorConta.get(l.id).status === 'ativa' ? 'success' : 'warning'} size="sm">
              {asaasPorConta.get(l.id).status === 'ativa' ? 'já no Asaas' : 'Asaas: aguardando cartão'}
              {asaasPorConta.get(l.id).ambiente === 'sandbox' ? ' (teste)' : ''}
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: 'troca', label: 'Última troca', render: l => l.ass?.tabela_mudou_em ? (
        <div>
          <div>{dataHora(l.ass.tabela_mudou_em)}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary, #6b7280)' }}>
            {MOTIVO_TABELA[l.ass.tabela_mudou_motivo] || l.ass.tabela_mudou_motivo}
            {l.ass.tabela_mudou_ref_vencimento ? ` · venc. ${data(l.ass.tabela_mudou_ref_vencimento + 'T12:00:00-03:00')}` : ''}
          </div>
        </div>
      ) : <span style={{ color: 'var(--text-secondary, #6b7280)' }}>—</span>,
    },
    {
      key: 'acoes', label: '', align: 'right', render: l => (
        l.ass && l.ass.tabela_preco === nova && ['inadimplencia_d4', 'upgrade', 'retorno'].includes(l.ass.tabela_mudou_motivo) ? (
          <Button size="sm" variant="outline" icon="mdi:undo-variant" onClick={() => setRevertendo(l)}>
            Voltar para a {antiga}
          </Button>
        ) : null
      ),
    },
  ]

  const caixa = { border: '1px solid var(--color-border, #e5e7eb)', borderRadius: 8, padding: 12, fontSize: 14 }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontSize: 14, color: 'var(--text-secondary, #6b7280)' }}>
          {carregando ? 'Carregando…' : (
            <>Tabela {antiga}: <strong>{contagem.antiga}</strong> · tabela {nova}: <strong>{contagem.nova}</strong>
              {' '}· cortesia: <strong>{contagem.cortesia}</strong> · ainda no MP: <strong>{contagem.cartaoMp}</strong>
              {' '}· já no Asaas: <strong>{contagem.noAsaas}</strong>
              {dataVirada && <> · virada em {dataVirada}</>}</>
          )}
        </div>
        <Button size="sm" variant="outline" icon="mdi:play-outline" onClick={simular} loading={simulando}>
          Simular a virada de hoje
        </Button>
      </div>

      {precisaAcao.length > 0 && (
        <div style={{ ...caixa, borderColor: 'var(--warning-500, #f59e0b)' }}>
          <strong>Precisa ação ({precisaAcao.length}):</strong> o cron não muda estas contas sozinho.
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {precisaAcao.map(s => (
              <li key={s.user_id}>
                {s.nome} (venc. {data(s.vencimento + 'T12:00:00-03:00')}): {ACAO_SIMULACAO[s.acao] || s.acao}
              </li>
            ))}
          </ul>
        </div>
      )}

      {eventos.length > 0 && (
        <div style={caixa}>
          <strong>Últimos eventos da assinatura (MP e Asaas):</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {eventos.slice(0, 15).map(ev => {
              const linha = linhas.find(l => l.id === ev.user_id)
              return (
                <li key={ev.id}>
                  {dataHora(ev.created_at)} · {nomeConta(linha?.conta) !== '—' ? nomeConta(linha?.conta) : (ev.user_id || '—')}
                  {' · '}{ev.gateway === 'asaas' ? 'Asaas' : 'Mercado Pago'}: {EVENTO_ASSINATURA[ev.tipo] || ev.tipo}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {divergencias.length > 0 && (
        <div style={caixa}>
          <strong>Pagamentos com valor diferente da tabela ({divergencias.length}):</strong> aceitos, sem cobrar diferença.
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {divergencias.map(d => {
              const linha = linhas.find(l => l.id === d.user_id)
              const m = d.metadata || {}
              return (
                <li key={d.payment_id}>
                  {nomeConta(linha?.conta) !== '—' ? nomeConta(linha?.conta) : d.user_id}
                  {' · '}{dataHora(d.data_aprovacao || d.data_pagamento)}
                  {' · '}pagou {brl(m.valor_pago ?? d.valor)}
                  {/* Cobrança dupla não traz a tabela da conta: sem ela, não mostra "a conta paga". */}
                  {m.valor_tabela_conta != null
                    ? `, a conta paga ${brl(m.valor_tabela_conta)}`
                    : m.tabela_conta ? `, a conta paga a tabela ${m.tabela_conta}` : ''}
                  {' · '}{DIVERGENCIA[m.divergencia] || m.divergencia}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {simulacao && (
        <div style={caixa}>
          <strong>Simulação de hoje (nada foi gravado):</strong>{' '}
          {antesDaVirada
            ? `a virada só começa em ${dataVirada}.`
            : passariam.length === 0
              ? 'ninguém passaria para a tabela nova hoje.'
              : passariam.map(s => `${s.nome} (venc. ${data(s.vencimento + 'T12:00:00-03:00')})`).join(' · ')}
        </div>
      )}

      {erro && <div style={{ color: 'var(--danger-600, #dc2626)', fontSize: 14 }}>{erro}</div>}

      <Table
        columns={colunas}
        data={visiveis}
        rowKey="id"
        loading={carregando}
        emptyTitle="Nenhuma conta"
        emptyMessage="Rode o sql-precos-tabela-antiga-backfill.sql para montar a lista."
        emptyIcon="mdi:tag-off-outline"
      />

      {revertendo && (
        <ModalReverterTabela
          linha={revertendo}
          antiga={antiga}
          onClose={() => setRevertendo(null)}
          onFeito={() => { setRevertendo(null); carregar() }}
        />
      )}
    </div>
  )
}

function ModalReverterTabela({ linha, antiga, onClose, onFeito }) {
  const [observacao, setObservacao] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(null)

  const confirmar = async () => {
    setSalvando(true)
    setErro(null)
    const { error } = await supabase.rpc('admin_reverter_tabela', {
      p_user_id: linha.id,
      p_observacao: observacao.trim(),
    })
    setSalvando(false)
    if (error) { setErro(error.message); return }
    onFeito()
  }

  return (
    <Modal isOpen onClose={onClose} title={`Voltar para a tabela ${antiga}`} subtitle={nomeConta(linha.conta)} size="sm">
      <Modal.Body>
        <div style={{ display: 'grid', gap: 12 }}>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            A conta volta a pagar o preço antigo a partir da próxima cobrança. Fica registrado quem fez e por quê.
          </div>
          <Input label="Por quê?" value={observacao} onChange={e => setObservacao(e.target.value)} placeholder="Ex.: pagou pela chave pessoal no dia 5" />
          {erro && <div style={{ color: 'var(--danger-600, #dc2626)', fontSize: 14 }}>{erro}</div>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" icon="mdi:undo-variant" onClick={confirmar} loading={salvando} disabled={!observacao.trim()}>
          Voltar para a {antiga}
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

/* ---------- Vincular assinatura de cartão a uma conta ---------- */
// Para quem assinou logado na conta errada (ex.: conta de teste "Minha
// Empresa" em vez da conta real). Daqui pra frente toda cobrança dessa
// assinatura cai na conta escolhida.

function ModalVincular({ assinatura, contas, onClose, onVinculado }) {
  const [contaId, setContaId] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(null)

  useEffect(() => {
    if (!assinatura) return
    setContaId(assinatura.conta?.id || '')
    setErro(null)
  }, [assinatura])

  if (!assinatura) return null

  const opcoes = contas.map(c => ({ value: c.id, label: `${c.nome}${c.email ? ` — ${c.email}` : ''}` }))
  const mudou = contaId && contaId !== assinatura.conta?.id

  const confirmar = async () => {
    setSalvando(true)
    setErro(null)
    try {
      const res = await chamar({ acao: 'vincular', preapproval_id: assinatura.id, user_id: contaId })
      if (!res?.mp_atualizado) {
        alert('Vinculado no Mensalli. O Mercado Pago não aceitou atualizar a referência, mas o sistema já usa o vínculo novo.')
      }
      onVinculado()
    } catch (e) {
      setErro(e.message)
    } finally {
      setSalvando(false)
    }
  }

  return (
    <Modal isOpen onClose={onClose} title="De quem é esta assinatura?" subtitle={`Assinatura ${assinatura.id}`} size="md">
      <Modal.Body>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            <strong>{NOME_PLANO[assinatura.plano] || assinatura.plano} · {brl(assinatura.valor)}</strong> por mês
            {' · '}{(STATUS_ASSINATURA[assinatura.status] || { label: assinatura.status }).label}
            <br />
            Pagador no Mercado Pago: {assinatura.pagador_email || 'sem email'}
            <br />
            Hoje vinculada a: <strong>{assinatura.conta ? `${assinatura.conta.nome} (${assinatura.conta.email})` : 'nenhuma conta'}</strong>
          </div>

          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Conta certa</div>
            <Select options={opcoes} value={contaId} onChange={setContaId} searchable placeholder="Escolha a conta" />
          </div>

          <div style={{ fontSize: 13, color: 'var(--text-secondary, #6b7280)' }}>
            As cobranças dessa assinatura passam a renovar a conta escolhida. Isto não renova nada agora:
            se já tem cobrança paga, use <strong>Lançar</strong> na aba Recebimentos.
          </div>

          {erro && <div style={{ color: 'var(--danger-600, #dc2626)', fontSize: 14 }}>{erro}</div>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" icon="mdi:link-variant" onClick={confirmar} loading={salvando} disabled={!mudou}>
          Vincular
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

/* ---------- Lançar pagamento na conta (+30 dias) ---------- */

function ModalLancar({ pagamento, contas, onClose, onLancado }) {
  const [contaId, setContaId] = useState('')
  const [plano, setPlano] = useState('pro')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(null)

  useEffect(() => {
    if (!pagamento) return
    setContaId(pagamento.conta?.id || '')
    setPlano(pagamento.plano_sugerido || 'pro')
    setErro(null)
  }, [pagamento])

  if (!pagamento) return null

  const opcoes = contas.map(c => ({ value: c.id, label: `${c.nome}${c.email ? ` — ${c.email}` : ''}` }))
  const conta = pagamento.conta?.id === contaId ? pagamento.conta : null

  // Mesma regra da edge function: +30 dias a partir do maior entre o
  // vencimento atual e a data do pagamento. Prévia só quando a conta é a
  // identificada (é a única de que temos o vencimento aqui).
  let previa = null
  if (conta) {
    const pago = new Date(pagamento.data_aprovacao || pagamento.data)
    const venc = conta.plano_vencimento ? new Date(conta.plano_vencimento) : null
    const base = venc && venc > pago ? venc : pago
    previa = new Date(base.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString()
  }

  const confirmar = async () => {
    setSalvando(true)
    setErro(null)
    try {
      await chamar({ acao: 'lancar', payment_id: pagamento.id, user_id: contaId, plano })
      onLancado()
    } catch (e) {
      setErro(e.message)
    } finally {
      setSalvando(false)
    }
  }

  return (
    <Modal isOpen onClose={onClose} title="Lançar pagamento na conta" subtitle={`Operação ${pagamento.id} no Mercado Pago`} size="md">
      <Modal.Body>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ fontSize: 14, lineHeight: 1.6 }}>
            <strong>{brl(pagamento.valor)}</strong> em {dataHora(pagamento.data_aprovacao || pagamento.data)}
            {' · '}<FormaInline p={pagamento} />
            <br />
            Pagador: {[pagamento.pagador_nome || pagamento.titular_cartao, pagamento.pagador_email].filter(Boolean).join(' · ') || 'sem dados'}
          </div>

          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Conta do Mensalli</div>
            <Select options={opcoes} value={contaId} onChange={setContaId} searchable placeholder="Escolha a conta que pagou" />
          </div>

          <div>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Plano</div>
            <Select
              options={[
                { value: 'starter', label: 'Starter' },
                { value: 'pro', label: 'Pro' },
                { value: 'premium', label: 'Premium' },
              ]}
              value={plano}
              onChange={setPlano}
            />
          </div>

          <div style={{ fontSize: 13, color: 'var(--text-secondary, #6b7280)' }}>
            Renova 30 dias a partir do vencimento atual (ou da data do pagamento, se já estava vencida).
            {previa && <> Novo vencimento: <strong>{data(previa)}</strong>.</>}
            {pagamento.preapproval_id && <> A assinatura de cartão também fica vinculada a essa conta, para os próximos meses.</>}
          </div>

          {erro && <div style={{ color: 'var(--danger-600, #dc2626)', fontSize: 14 }}>{erro}</div>}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" icon="mdi:check" onClick={confirmar} loading={salvando} disabled={!contaId}>
          Lançar e renovar
        </Button>
      </Modal.Footer>
    </Modal>
  )
}

function FormaInline({ p }) {
  if (p.metodo === 'pix') return 'Pix'
  if (p.tipo === 'credit_card') return `Cartão${p.cartao_final ? ` •••• ${p.cartao_final}` : ''}`
  return p.metodo || p.tipo || ''
}

/* ---------- Detalhe da transação (igual ao painel do Mercado Pago) ---------- */
function ModalDetalhe({ pagamento: p, onClose, onLancar }) {
  if (!p) return null
  const s = STATUS_PAGAMENTO[p.status] || { label: p.status, variant: 'default' }
  const cartao = p.cartao_final
    ? `${BANDEIRA[p.bandeira] || p.bandeira || 'Cartão'} ${p.tipo === 'debit_card' ? 'débito' : 'crédito'} •••• ${p.cartao_final}`
    : (BANDEIRA[p.metodo] || p.metodo || p.tipo || '—')
  const linhas = [
    ['Cliente no Mensalli', p.conta
      ? [p.conta.nome, quemE(p.conta), p.conta.email, p.conta.telefone].filter(Boolean).join(' · ')
      : 'Conta não identificada'],
    ['Identificado', p.conta ? (COMO_IDENTIFICOU[p.identificado_por] || '—') : '—'],
    ['Data', dataHora(p.data)],
    p.data_aprovacao && ['Aprovado em', dataHora(p.data_aprovacao)],
    ['Meio de pagamento', cartao],
    p.titular_cartao && ['Titular do cartão', p.titular_cartao],
    (p.pagador_nome || p.pagador_email) && ['Pagador', [p.pagador_nome, p.pagador_email].filter(Boolean).join(' · ')],
    p.pagador_doc && ['Documento do pagador', p.pagador_doc],
    ['Motivo', p.descricao || '—'],
    ['Tipo', p.recorrente ? 'Cobrança da assinatura (cartão recorrente)' : 'Pagamento avulso'],
    ['Recebido por', p.gateway === 'asaas' ? 'Asaas' : 'Mercado Pago'],
    p.preapproval_id && ['Assinatura no MP', p.preapproval_id],
    p.assinatura_asaas && ['Assinatura no Asaas', p.assinatura_asaas],
    ['Nº da transação', p.id],
    p.referencia_externa && ['Referência externa', p.referencia_externa],
    p.status === 'approved' && p.gateway !== 'asaas' && ['Taxa / líquido', `${brl(p.taxa)} · recebe ${brl(p.liquido)}`],
    p.status === 'approved' && p.gateway !== 'asaas' && ['Liberação', `${data(p.liberacao)} · ${p.liberacao_status === 'released' ? 'liberado' : 'a liberar'}`],
    p.status === 'approved' && ['No Mensalli', p.lancado ? 'Lançado' : 'Ainda não lançado'],
  ].filter(Boolean)

  return (
    <Modal isOpen onClose={onClose} title="Detalhe da transação" subtitle={`${brl(p.valor)} · ${dataHora(p.data)}`} size="md">
      <Modal.Body>
        <div style={{ display: 'grid', gap: 14 }}>
          <div>
            <Badge variant={s.variant}>{s.label}</Badge>
            {p.status !== 'approved' && motivo(p) && (
              <div style={{
                marginTop: 8, padding: '10px 12px', borderRadius: 8, fontSize: 14,
                background: 'var(--danger-50, #fef2f2)', color: 'var(--danger-700, #b91c1c)',
              }}>
                <strong>{motivo(p)}</strong>
                {p.status === 'rejected' && (
                  <div style={{ marginTop: 4, fontSize: 13 }}>
                    Peça ao cliente para falar com o banco ou trocar o cartão. No cartão recorrente o
                    Mercado Pago tenta de novo sozinho nos dias seguintes.
                  </div>
                )}
              </div>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, auto) 1fr', gap: '8px 16px', fontSize: 14 }}>
            {linhas.map(([rotulo, valor]) => (
              <div key={rotulo} style={{ display: 'contents' }}>
                <div style={{ color: 'var(--text-secondary, #6b7280)' }}>{rotulo}</div>
                <div style={{ wordBreak: 'break-word' }}>{valor}</div>
              </div>
            ))}
          </div>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" onClick={onClose}>Fechar</Button>
        {podeLancar(p) && (
          <Button variant="primary" icon="mdi:check-circle-outline" onClick={() => onLancar(p)}>Lançar</Button>
        )}
      </Modal.Footer>
    </Modal>
  )
}
