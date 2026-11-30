/* ============================================================
   Contas do painel de planejamento — funções puras, sem React nem banco.

   Entradas:
     contas      linhas da vw_admin_contas (virou_pagante_em, cancelado_em, ciclo…)
     pagamentos  pagamentos aprovados do gateway (valor, data_aprovacao)
     gasto       linhas de meta_ads_gasto (data, gasto)

   "Novo" = conta cujo primeiro pagamento (virou_pagante_em) caiu no mês.
   "Perda" = conta que já pagou e tem cancelado_em no mês. cancelado_em só
   existe desde out/2026: perdas antes disso aparecem como zero.

   Base no fim de cada mês é reconstruída de trás para frente a partir da base
   de hoje: base(fim do mês) = base hoje − (novos − perdas) depois daquele mês.
   Assim o número de hoje sempre bate com a Visão Geral.
   ============================================================ */

export const NOMES_MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

const inicioDoMes = (ano, mes) => new Date(ano, mes, 1).getTime()
const fimDoMes = (ano, mes) => new Date(ano, mes + 1, 1).getTime()
const tempo = (iso) => (iso ? new Date(iso).getTime() : null)
// meta_ads_gasto.data é DATE ('2027-01-15'): ler como texto evita o fuso
// jogar o dia 1º para o mês anterior.
const mesDeDataPura = (data) => ({ ano: Number(String(data).slice(0, 4)), mes: Number(String(data).slice(5, 7)) - 1 })

export function calcularAno({ ano, plano, contas, pagamentos, gasto, pagantesHoje, hoje = new Date() }) {
  const agora = hoje.getTime()
  const anoAtual = hoje.getFullYear()
  const mesAtual = hoje.getMonth()

  const entradas = contas.map(c => tempo(c.virou_pagante_em)).filter(Boolean)
  const saidas = contas.filter(c => c.virou_pagante_em && c.cancelado_em).map(c => tempo(c.cancelado_em))
  const cadastros = contas.map(c => tempo(c.data_cadastro || c.created_at)).filter(Boolean)
  const recebidos = pagamentos.map(p => ({ t: tempo(p.data_aprovacao || p.created_at), valor: Number(p.valor || 0) }))

  const contarEntre = (lista, de, ate) => lista.filter(t => t >= de && t < ate).length

  const meses = NOMES_MESES.map((nome, mes) => {
    const de = inicioDoMes(ano, mes)
    const ate = fimDoMes(ano, mes)
    const futuro = de > agora
    const corrente = ano === anoAtual && mes === mesAtual
    const meta = plano?.meses?.[mes] || null

    if (futuro) return { mes, nome, futuro, corrente, meta, novos: null, perdas: null, base: null, receita: null, ads: null, cadastros: null }

    const novos = contarEntre(entradas, de, ate)
    const perdas = contarEntre(saidas, de, ate)
    // Base no fim do mês (ou hoje, no mês corrente)
    const depois = contarEntre(entradas, ate, Infinity) - contarEntre(saidas, ate, Infinity)
    const base = corrente ? pagantesHoje : pagantesHoje - depois
    const receita = recebidos.filter(r => r.t >= de && r.t < ate).reduce((s, r) => s + r.valor, 0)
    const ads = gasto
      .filter(g => { const d = mesDeDataPura(g.data); return d.ano === ano && d.mes === mes })
      .reduce((s, g) => s + Number(g.gasto || 0), 0)

    return {
      mes, nome, futuro, corrente, meta,
      novos, perdas, base, receita, ads,
      cadastros: contarEntre(cadastros, de, ate),
      custoPorCliente: novos > 0 && ads > 0 ? ads / novos : null,
      // Perdas sobre a base do começo do mês (base no fim − novos + perdas)
      taxaSaida: (base - novos + perdas) > 0 ? (perdas / (base - novos + perdas)) * 100 : null,
    }
  })

  const passados = meses.filter(m => !m.futuro)
  const somar = (campo) => passados.reduce((s, m) => s + (m[campo] || 0), 0)
  const total = {
    novos: somar('novos'),
    perdas: somar('perdas'),
    receita: somar('receita'),
    ads: somar('ads'),
    cadastros: somar('cadastros'),
  }
  total.custoPorCliente = total.novos > 0 && total.ads > 0 ? total.ads / total.novos : null

  // Meta acumulada até o mês corrente, com o mês corrente proporcional aos
  // dias já passados — senão no dia 3 o painel já acusaria atraso de mês cheio.
  let metaAcumulada = null
  let ritmo = null
  if (plano?.meses) {
    const fracao = (m) => {
      if (m.futuro) return 0
      if (!m.corrente) return 1
      const dias = new Date(ano, m.mes + 1, 0).getDate()
      return hoje.getDate() / dias
    }
    metaAcumulada = meses.reduce((acc, m) => {
      const f = fracao(m)
      return {
        novos: acc.novos + m.meta.novos * f,
        perdas: acc.perdas + m.meta.perdas * f,
        ads: acc.ads + m.meta.ads * f,
      }
    }, { novos: 0, perdas: 0, ads: 0 })

    // Onde a base deveria estar hoje: meta do mês anterior + a parte do mês
    // corrente que já passou.
    const atual = meses.find(m => m.corrente)
    if (atual) {
      const anterior = atual.mes === 0 ? (plano.baseInicial ?? pagantesHoje) : plano.meses[atual.mes - 1].base
      const esperado = anterior + (atual.meta.base - anterior) * fracao(atual)
      ritmo = { esperado: Math.round(esperado), diferenca: pagantesHoje - Math.round(esperado) }
    }
  }

  // Quantos clientes líquidos por mês faltam para a meta do ano.
  let porMesParaMeta = null
  if (plano?.metaBase && ano >= anoAtual) {
    const mesesRestantes = ano === anoAtual ? 12 - mesAtual : 12
    porMesParaMeta = Math.max(0, (plano.metaBase - pagantesHoje) / mesesRestantes)
  }

  return { meses, total, metaAcumulada, ritmo, porMesParaMeta }
}

// Instagram por mês do ano: posts publicados, views e alcance.
export function calcularOrganico({ ano, midias, diario, hoje = new Date() }) {
  const doAno = midias.filter(m => m.publicado_em && new Date(m.publicado_em).getFullYear() === ano)
  const mesAtual = hoje.getMonth()
  const noMes = doAno.filter(m => new Date(m.publicado_em).getMonth() === mesAtual && ano === hoje.getFullYear())

  const ordenado = [...diario].sort((a, b) => String(a.data).localeCompare(String(b.data)))
  const ultimo = ordenado[ordenado.length - 1] || null
  const prefixoMes = `${hoje.getFullYear()}-${String(mesAtual + 1).padStart(2, '0')}`
  const novosSeguidoresMes = ordenado
    .filter(d => String(d.data).startsWith(prefixoMes))
    .reduce((s, d) => s + (d.novos_seguidores || 0), 0)

  const comViews = doAno.filter(m => (m.views || 0) > 0).sort((a, b) => (b.views || 0) - (a.views || 0))

  return {
    seguidores: ultimo?.seguidores ?? null,
    seguidoresEm: ultimo?.data ?? null,
    novosSeguidoresMes,
    postsAno: doAno.length,
    postsMes: noMes.length,
    viewsMes: noMes.reduce((s, m) => s + (m.views || 0), 0),
    melhores: comViews.slice(0, 3),
    piores: comViews.length > 6 ? comViews.slice(-3).reverse() : [],
  }
}

/* ============================================================
   Leituras do ano — o que os mesmos dados dizem além do mês a mês
   ============================================================ */

const PAGANDO = ['ativo', 'vencendo']
const ehDoAno = (iso, ano) => !!iso && new Date(iso).getFullYear() === ano

// De quem pagou pela primeira vez em cada mês, quantos ainda pagam hoje.
export function calcularRetencao({ ano, contas }) {
  return NOMES_MESES.map((nome, mes) => {
    const entraram = contas.filter(c => ehDoAno(c.virou_pagante_em, ano) && new Date(c.virou_pagante_em).getMonth() === mes)
    const ficaram = entraram.filter(c => PAGANDO.includes(c.ciclo)).length
    return { mes, nome, entraram: entraram.length, ficaram, taxa: entraram.length ? Math.round((ficaram / entraram.length) * 100) : null }
  }).filter(l => l.entraram > 0)
}

// Contas criadas no ano: quantas conectaram o WhatsApp, pagaram e ainda pagam.
export function calcularFunil({ ano, contas }) {
  const criadas = contas.filter(c => ehDoAno(c.data_cadastro || c.created_at, ano))
  const conectaram = criadas.filter(c => c.whatsapp_conectado === true || !!c.whatsapp_ultima_conexao)
  const pagaram = criadas.filter(c => !!c.virou_pagante_em)
  const pagam = criadas.filter(c => PAGANDO.includes(c.ciclo))
  const etapas = [
    { nome: 'Criaram conta', total: criadas.length },
    { nome: 'Conectaram o WhatsApp', total: conectaram.length },
    { nome: 'Pagaram alguma vez', total: pagaram.length },
    { nome: 'Pagam hoje', total: pagam.length },
  ]
  const topo = criadas.length || 1
  return etapas.map(e => ({ ...e, doTopo: Math.round((e.total / topo) * 100) }))
}

// Frases prontas: cada uma só aparece se houver dado suficiente para sustentá-la.
export function gerarSacadas({ ano, meses, total, contas, retencao, funil, formatarDinheiro }) {
  const sacadas = []
  const fechados = meses.filter(m => !m.futuro)

  // 1. Investimento no Meta contra clientes novos
  const comGasto = fechados.filter(m => m.ads > 0)
  if (comGasto.length >= 2) {
    const maior = comGasto.reduce((a, b) => (b.ads > a.ads ? b : a))
    const menor = comGasto.reduce((a, b) => (b.ads < a.ads ? b : a))
    if (maior.mes !== menor.mes) {
      sacadas.push({
        icone: 'mdi:bullhorn-outline',
        titulo: 'Investimento no Meta e clientes novos',
        texto: `No mês em que você mais investiu (${maior.nome}, ${formatarDinheiro(maior.ads)}) entraram ${maior.novos} clientes. No que menos investiu (${menor.nome}, ${formatarDinheiro(menor.ads)}) entraram ${menor.novos}.`,
      })
    }
  }

  // 2. Quem entrou há pelo menos 2 meses ainda paga?
  const mesLimite = new Date()
  mesLimite.setMonth(mesLimite.getMonth() - 2)
  const maduros = retencao.filter(l => new Date(ano, l.mes + 1, 1) <= mesLimite)
  const entraram = maduros.reduce((s, l) => s + l.entraram, 0)
  if (entraram >= 5) {
    const ficaram = maduros.reduce((s, l) => s + l.ficaram, 0)
    sacadas.push({
      icone: 'mdi:account-heart-outline',
      titulo: 'Quem entra, fica?',
      texto: `De ${entraram} clientes que começaram a pagar há mais de 2 meses, ${ficaram} ainda pagam (${Math.round((ficaram / entraram) * 100)}%). Os outros ${entraram - ficaram} saíram.`,
    })
  }

  // 3. Onde o funil mais perde
  if (funil[0].total >= 10) {
    const [criadas, conectaram, pagaram] = funil
    sacadas.push({
      icone: 'mdi:filter-outline',
      titulo: 'Onde o funil perde mais',
      texto: `De ${criadas.total} contas criadas em ${ano}, ${conectaram.total} conectaram o WhatsApp (${conectaram.doTopo}%) e ${pagaram.total} pagaram (${pagaram.doTopo}%).`,
    })
  }

  // 4. Origem dos pagantes sem registro
  const novosDoAno = contas.filter(c => ehDoAno(c.virou_pagante_em, ano))
  if (novosDoAno.length >= 5) {
    const semOrigem = novosDoAno.filter(c => !c.origem_automatica && !c.como_conheceu).length
    const pct = Math.round((semOrigem / novosDoAno.length) * 100)
    if (pct >= 30) {
      sacadas.push({
        icone: 'mdi:help-circle-outline',
        titulo: 'De onde vêm os clientes',
        texto: `${pct}% dos clientes novos de ${ano} não têm origem registrada. Sem isso não dá para saber qual canal traz quem paga.`,
      })
    }
  }

  // 5. Entradas contra saídas no ano
  if (total.novos > 0 && total.perdas > 0) {
    sacadas.push({
      icone: 'mdi:swap-vertical',
      titulo: 'Entradas contra saídas',
      texto: `Em ${ano}, para cada 10 clientes que entraram, ${Math.round((total.perdas / total.novos) * 10)} saíram (${total.novos} novos e ${total.perdas} perdas registradas).`,
    })
  }

  return sacadas
}
