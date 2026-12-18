import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import Badge from '../design-system/components/Badge'
import Button from '../design-system/components/Button'
import Table from '../design-system/components/Table'
import PlanoCard from '../design-system/components/PlanoCard'
import ConfirmModal from '../ConfirmModal'
import ModalPlanos from './ModalPlanos'
import { showSuccess, showError } from '../Toast'
import useWindowSize from '../hooks/useWindowSize'
import { useUser } from '../contexts/UserContext'
import { supabase } from '../supabaseClient'
import { mercadoPagoService } from '../services/mercadoPagoService'
import CheckoutPlano from './CheckoutPlano'
import usePrecosMensalli from './usePrecosMensalli'
import useGatewayMensalli from './useGatewayMensalli'
import { asaasMensalliService, STATUS_PAGO_ASAAS } from '../services/asaasMensalliService'
import PrecosIndisponiveis from './PrecosIndisponiveis'
import {
  PLANOS, planoPorId, nomeDoPlano, nivelDoPlano,
  normalizarPlano, formatarBRL
} from '../planosMensalli'
import './MinhaAssinatura.css'

/* ============================================================
   Minha Assinatura — a assinatura do cliente no Mensalli

   Duas portas, um componente só:
     /app/assinatura                   (comoPagina) rota dentro do Dashboard,
                                       com o menu lateral. É o destino do link
                                       que vai no WhatsApp dos lembretes de
                                       vencimento — o antigo /app/upgrade
                                       redireciona pra cá.
     /app/configuracao?aba=assinatura  embutido na aba da Configuração

   Conta vencida chega até aqui: o bloqueio do Dashboard tem um passe-livre
   pra esta rota. Sem ele seria trancar a porta e cobrar a chave.

   ESTRUTURA (um card, blocos dentro dele)
   A tela era uma pilha de cards soltos, todos com o mesmo peso visual. Agora
   é UM card com painéis internos em cinza, no mesmo desenho de fatura que a
   pessoa já conhece de outros SaaS:

     cabeçalho    nome do plano + badge, preço grande, linha de apoio
     ficha        linhas "rótulo → valor" com divisória (o miolo informativo)
     uso do plano painel cinza com as barras de consumo
     alerta       painel colorido, SÓ quando há algo a resolver
     ações        painel cinza com os botões
     histórico    painel cinza com a tabela

   O peso é dado pela tipografia (preço 34px, valores 600, rótulos cinza), não
   por borda colorida ou fundo verde.

   Deep links aceitos:
     ?plano=pro   abre o checkout já nesse plano (formato antigo, segue vivo)
     ?renovar=1   abre o checkout no plano atual da conta
   ============================================================ */

const WHATSAPP_SUPORTE = 'https://wa.me/5562981618862?text=' +
  encodeURIComponent('Olá! Preciso de ajuda com o meu plano no Mensalli')

const MAX_PAGAMENTOS = 6

// Cobrança do Asaas do Mensalli no mesmo formato do histórico do MP
function pagamentoAsaasNoHistorico(p) {
  const status = STATUS_PAGO_ASAAS.includes(p.status) ? 'approved'
    : (p.status === 'PENDING' ? 'pending' : String(p.status || '').toLowerCase())
  return {
    id: `asaas-${p.id}`,
    valor: p.valor,
    status,
    data_aprovacao: p.pago_em,
    data_pagamento: p.created_at,
    created_at: p.created_at,
    payment_method_id: p.forma === 'pix' ? 'pix' : 'credit_card',
    payment_type_id: p.forma === 'pix' ? 'pix' : 'credit_card',
  }
}

// O que conta como pagamento no histórico. Pix expirado (`cancelled`) e
// recusado não são pagamento — são tentativa, e é a maioria absoluta das
// linhas (49 de ~95 em produção). Listar tudo fazia o card "Último pagamento"
// dizer "nenhum" com seis linhas logo abaixo, o que só destrói a confiança.
const STATUS_QUE_SAO_PAGAMENTO = ['approved', 'pending', 'in_process']

function formatarData(valor) {
  if (!valor) return null
  const d = new Date(valor)
  if (isNaN(d.getTime())) return null
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function plural(n, singular, pluralForma) {
  return `${n} ${n === 1 ? singular : pluralForma}`
}

function numero(n) {
  return (n ?? 0).toLocaleString('pt-BR')
}

const ROTULO_STATUS_PAGAMENTO = {
  approved: { texto: 'Pago', variant: 'success' },
  pending: { texto: 'Aguardando', variant: 'warning' },
  in_process: { texto: 'Em análise', variant: 'warning' }
}

function metodoLegivel(pagamento) {
  const id = pagamento.payment_method_id || pagamento.payment_type_id || ''
  if (id === 'pix' || id === 'bank_transfer') return 'Pix'
  if (id === 'historico' || id === 'manual') return 'Registro manual'
  if (pagamento.payment_type_id === 'credit_card') return 'Cartão de crédito'
  return id || '—'
}

const ICONE_POR_SITUACAO = {
  info: 'mdi:information-outline',
  warning: 'mdi:clock-alert-outline',
  danger: 'mdi:alert-circle-outline'
}

// Barra de consumo. Verde até 80%, laranja até estourar, vermelha depois —
// o mesmo semáforo do resto do app, e a única cor da tela que não é decoração.
function BarraUso({ rotulo, usado, limite, sufixo }) {
  const carregando = usado == null
  const pct = carregando || !limite ? 0 : Math.min(100, (usado / limite) * 100)
  const tom = pct >= 100 ? 'danger' : (pct >= 80 ? 'warning' : 'ok')

  return (
    <div className="ma-uso__item">
      <div className="ma-uso__linha">
        <span className="ma-uso__rotulo">{rotulo}</span>
        <span className="ma-uso__numero">
          {carregando ? '—' : `${numero(usado)} / ${numero(limite)}`}
          {sufixo && !carregando && <span className="ma-uso__sufixo"> {sufixo}</span>}
        </span>
      </div>
      <div className="ma-uso__trilho">
        <div className={`ma-uso__preenchido ma-uso__preenchido--${tom}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export default function MinhaAssinatura({ comoPagina = false }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { userData, trialStatus, refreshUserData, loading: carregandoConta, isAdmin, adminViewingAs } = useUser()
  const { isMobile } = useWindowSize()

  const [assinatura, setAssinatura] = useState(null)
  const [pagamentos, setPagamentos] = useState([])
  const [uso, setUso] = useState({ clientes: null, mensagens: null })
  const [carregandoCobranca, setCarregandoCobranca] = useState(true)
  const [checkout, setCheckout] = useState(null) // { plano, motivo }
  const [verPlanos, setVerPlanos] = useState(false)
  const [confirmarCancelamento, setConfirmarCancelamento] = useState(false)
  const [cancelando, setCancelando] = useState(false)
  // Volta do Asaas (?pagamento=ok): 'confirmando' → 'confirmado' | 'processando'
  const [retornoPagamento, setRetornoPagamento] = useState(null)
  const jaConfirmeiCartao = useRef(false)

  // A cobrança é SEMPRE da conta logada: o checkout do Mercado Pago sai da
  // sessão. Por isso lemos userData cru, e não o effectiveData do seletor
  // admin — um admin espiando um cliente veria o plano dele e pagaria o
  // próprio, que é o pior dos mundos.
  const userId = userData?.id || null
  // Preço de cada plano PARA ESTA CONTA (tabela 2025 ou 2027, vem do banco).
  // Admin "vendo como" cliente vê a cotação da conta vista (função do banco
  // que confere is_admin). Enquanto não chega, nenhum preço aparece.
  const contaVista = isAdmin && adminViewingAs ? adminViewingAs : null
  const { precoDe, erro: erroPrecos, tentarDeNovo } = usePrecosMensalli(userId, contaVista)
  const precosProntos = PLANOS.every((p) => precoDe(p.id) != null)
  // Por onde a conta paga: Asaas do Mensalli (asaas_ativo ou conta de teste)
  // ou Mercado Pago. Também diz se há cartão ativo em cada lado.
  const {
    gateway, cartaoMpAtivo, cartaoAsaas, temDocumento, recarregar: recarregarGateway,
  } = useGatewayMensalli(userId)
  const cartaoAsaasVivo = !!cartaoAsaas && ['ativa', 'aguardando_cartao'].includes(cartaoAsaas.status)
  const [trocaNoCartao, setTrocaNoCartao] = useState(null) // plano escolhido com cartão Asaas ativo
  const [trocandoPlano, setTrocandoPlano] = useState(false)
  const planoAtual = normalizarPlano(userData?.plano) || 'starter'
  const infoPlano = planoPorId(planoAtual)
  // Troca de plano no cartão do Asaas vale na PRÓXIMA cobrança: até lá a conta
  // segue no plano pago. Sem esta nota a tela continua mostrando o plano antigo
  // e parece que a troca não pegou. meu_gateway_mensalli lê a conta logada, então
  // não mostra quando o admin está vendo outra conta.
  const planoAgendado = !contaVista && gateway === 'asaas' && cartaoAsaas?.status === 'ativa'
    ? normalizarPlano(cartaoAsaas.plano) : null
  const trocaAgendada = planoAgendado && planoAgendado !== planoAtual
    ? { plano: planoAgendado, valor: Number(cartaoAsaas.valor) } : null
  const eraPagante = !!trialStatus?.eraPagante
  const bloqueado = !!trialStatus?.bloqueado
  const diasRestantes = trialStatus?.diasRestantes || 0
  const dataLimite = trialStatus?.trialFim || null

  const carregarCobranca = useCallback(async () => {
    setCarregandoCobranca(true)
    const [ass, pags, pagsAsaas] = await Promise.all([
      mercadoPagoService.verificarAssinaturaAtiva(),
      mercadoPagoService.buscarMeusPagamentos(),
      asaasMensalliService.meusPagamentos(userId)
    ])
    setAssinatura(ass)
    // Histórico junta os dois gateways, do mais novo para o mais antigo
    const todos = [...(pags || []), ...(pagsAsaas || []).map(pagamentoAsaasNoHistorico)]
    const quando = (p) => new Date(p.data_aprovacao || p.data_pagamento || p.created_at || 0).getTime()
    setPagamentos(todos.sort((a, b) => quando(b) - quando(a)))
    setCarregandoCobranca(false)
  }, [userId])

  useEffect(() => { carregarCobranca() }, [carregarCobranca])

  // Rede de segurança do cartão: quem pagou e não voltou pela tela de retorno
  // (fechou a aba, pagou no celular e abriu o app no computador) ficava preso
  // como não-pagante pra sempre, porque o MP nunca manda webhook de assinatura
  // pra gente. Toda vez que uma conta SEM plano pago abre esta tela, pergunto
  // ao MP se existe assinatura autorizada no nome dela — a função só ativa na
  // virada pending → authorized, então rodar à toa não empurra o vencimento.
  useEffect(() => {
    if (carregandoConta || !userData || userData.plano_pago) return
    // Uma vez por visita: userData troca de identidade a cada refresh e sem
    // esta trava a tela ficaria batendo no Mercado Pago em loop.
    if (jaConfirmeiCartao.current) return
    jaConfirmeiCartao.current = true
    let cancelado = false

    ;(async () => {
      try {
        const r = await mercadoPagoService.confirmarAssinaturaCartao()
        if (cancelado || !r?.ativou) return
        await refreshUserData()
        carregarCobranca()
      } catch (e) {
        // Silencioso de propósito: é um bônus, não o caminho principal.
        console.error('Confirmação de assinatura no cartão falhou:', e)
      }
    })()

    return () => { cancelado = true }
  }, [carregandoConta, userData, refreshUserData, carregarCobranca])

  // Consumo real do plano. O filtro de aluno é o mesmo do resto do app
  // (`lixo.is.null,lixo.eq.false`) pra que o número aqui bata com a tela de
  // Clientes — dois jeitos de contar aluno é como o "X/Y" começa a mentir.
  // Mensagens conta só `enviado`: falha não consome cota.
  useEffect(() => {
    if (!userId) return
    let cancelado = false

    const carregar = async () => {
      const inicioDoMes = new Date()
      inicioDoMes.setDate(1)
      inicioDoMes.setHours(0, 0, 0, 0)

      const [clientes, mensagens] = await Promise.all([
        supabase.from('devedores').select('id', { count: 'exact', head: true })
          .eq('user_id', userId).or('lixo.is.null,lixo.eq.false'),
        supabase.from('logs_mensagens').select('id', { count: 'exact', head: true })
          .eq('user_id', userId).eq('status', 'enviado')
          .gte('created_at', inicioDoMes.toISOString())
      ])

      if (cancelado) return
      // Falha de rede deixa o campo nulo (vira "—"), nunca zero: zero aqui
      // seria lido como "não usei nada" e é mentira.
      setUso({
        clientes: clientes.error ? null : (clientes.count ?? null),
        mensagens: mensagens.error ? null : (mensagens.count ?? null)
      })
    }

    carregar()
    return () => { cancelado = true }
  }, [userId])

  // Deep link do WhatsApp. Abre o modal IMEDIATAMENTE, sem esperar a conta.
  //
  // Antes isto tinha um `if (carregandoConta) return` e o modal só aparecia
  // depois de sessão + chunk + getUser + select em usuarios — dava pra ver a
  // tela inteira antes de o modal surgir, e a pessoa que veio pra pagar já
  // tinha começado a procurar o botão. Agora o modal sobe na primeira pintura
  // e o plano entra assim que a conta responde (`plano: null` = carregando).
  //
  // Consome o parâmetro na hora pra que fechar o modal não o reabra.
  useEffect(() => {
    if (checkout) return
    const pedido = normalizarPlano(searchParams.get('plano'))
    const querRenovar = searchParams.get('renovar')
    const planoDaUrl = pedido && planoPorId(pedido) ? pedido : null
    if (!planoDaUrl && !querRenovar) return

    setCheckout({ plano: planoDaUrl, motivo: planoDaUrl ? 'upgrade' : 'renovacao' })

    const restante = new URLSearchParams(searchParams)
    restante.delete('plano')
    restante.delete('renovar')
    setSearchParams(restante, { replace: true })
  }, [searchParams, setSearchParams, checkout])

  // Volta da página de pagamento do Asaas (callback successUrl, com
  // ?pagamento=ok). O parâmetro SÓ muda a mensagem: quem confirma o pagamento
  // e libera o acesso é o webhook do Asaas, no servidor. Aqui só
  // recarregamos o status a cada 3 s, por até ~30 s, até a baixa aparecer.
  useEffect(() => {
    if (searchParams.get('pagamento') !== 'ok') return
    const restante = new URLSearchParams(searchParams)
    restante.delete('pagamento')
    setSearchParams(restante, { replace: true })
    setRetornoPagamento('confirmando')
  }, [searchParams, setSearchParams])

  useEffect(() => {
    if (retornoPagamento !== 'confirmando' || !userId) return
    let cancelado = false
    let tentativas = 0
    // Baixa recente = cobrança do Asaas paga e já processada (renovou_em) nos
    // últimos 30 min — a pessoa acabou de pagar na página do Asaas.
    const desde = new Date(Date.now() - 30 * 60 * 1000).toISOString()
    const conferir = async () => {
      tentativas += 1
      const { data } = await supabase
        .from('pagamentos_saas')
        .select('id')
        .eq('user_id', userId)
        .in('status', STATUS_PAGO_ASAAS)
        .gte('renovou_em', desde)
        .limit(1)
      if (cancelado) return
      if (data && data.length) {
        setRetornoPagamento('confirmado')
        refreshUserData()
        carregarCobranca()
        recarregarGateway()
        return
      }
      if (tentativas >= 10) {
        setRetornoPagamento('processando')
        return
      }
      timer = setTimeout(conferir, 3000)
    }
    let timer = setTimeout(conferir, 1500)
    return () => { cancelado = true; clearTimeout(timer) }
  }, [retornoPagamento, userId, refreshUserData, carregarCobranca, recarregarGateway])

  // Segunda fase do deep link: a conta chegou, preenche o plano que faltava.
  useEffect(() => {
    if (!checkout || checkout.plano || carregandoConta || !userData) return
    setCheckout({ plano: planoAtual, motivo: eraPagante ? 'renovacao' : 'assinatura' })
  }, [checkout, carregandoConta, userData, planoAtual, eraPagante])

  const historico = useMemo(
    () => (pagamentos || []).filter((p) => STATUS_QUE_SAO_PAGAMENTO.includes(p.status)),
    [pagamentos]
  )

  const ultimoPagamento = useMemo(
    () => (pagamentos || []).find((p) => p.status === 'approved') || null,
    [pagamentos]
  )

  // O que a conta paga hoje. A assinatura no cartão manda (é o valor que o
  // Mercado Pago debita de fato); sem ela, vale a tabela de preço da conta.
  const valorMensal = assinatura?.valor != null
    ? Number(assinatura.valor)
    : precoDe(planoAtual)

  // ---------- Estado da assinatura ----------
  const situacao = useMemo(() => {
    if (trialStatus?.cancelado) {
      return {
        variant: 'danger', rotulo: 'Cancelada', alerta: true,
        titulo: eraPagante ? 'Sua assinatura foi cancelada' : 'Seu acesso foi encerrado',
        frase: 'Reative escolhendo um plano — seus dados continuam aqui.'
      }
    }
    if (!eraPagante) {
      if (bloqueado) {
        return {
          variant: 'danger', rotulo: 'Teste encerrado', alerta: true,
          titulo: 'Seu teste grátis acabou',
          frase: 'Escolha um plano pra voltar a disparar as cobranças automáticas.'
        }
      }
      return {
        variant: 'info', rotulo: 'Teste grátis', alerta: true,
        titulo: diasRestantes > 0
          ? `Faltam ${plural(diasRestantes, 'dia', 'dias')} de teste`
          : 'Último dia de teste',
        frase: dataLimite
          ? `O teste vai até ${formatarData(dataLimite)}. Assine antes disso pra não parar.`
          : 'Assine pra continuar com as cobranças automáticas rodando.'
      }
    }
    if (bloqueado) {
      return {
        variant: 'danger', rotulo: 'Vencida', alerta: true,
        titulo: dataLimite ? `Venceu em ${formatarData(dataLimite)}` : 'Sua assinatura venceu',
        frase: 'Enquanto está em aberto, as cobranças automáticas dos seus alunos ficam pausadas.'
      }
    }
    if (diasRestantes <= 3) {
      return {
        variant: 'warning', rotulo: 'Vence em breve', alerta: true,
        titulo: diasRestantes === 0 ? 'Sua assinatura vence hoje' : `Vence em ${plural(diasRestantes, 'dia', 'dias')}`,
        frase: dataLimite
          ? `Renove até ${formatarData(dataLimite)} pra não pausar as cobranças dos seus alunos.`
          : 'Renove pra não pausar as cobranças dos seus alunos.'
      }
    }
    // Tudo em dia não vira faixa nenhuma: o badge no título já diz.
    return { variant: 'success', rotulo: 'Ativa', alerta: false }
  }, [trialStatus, eraPagante, bloqueado, diasRestantes, dataLimite])

  const ctaPrincipal = eraPagante
    ? (bloqueado ? 'Reativar meu plano' : 'Renovar agora')
    : 'Assinar o Mensalli'

  const abrirCheckout = (plano, motivo) => {
    setVerPlanos(false)
    setCheckout({ plano, motivo })
  }

  const pagarPlanoAtual = () =>
    abrirCheckout(planoAtual, eraPagante ? 'renovacao' : 'assinatura')

  const trocarDePlano = (plano) => {
    // Troca já agendada no cartão: voltar ao plano de hoje DESFAZ a troca pela
    // mesma via (próxima cobrança, nada cobrado agora) — nunca abre o checkout,
    // que cobraria de novo um mês já pago.
    if (trocaAgendada && !bloqueado) {
      setVerPlanos(false)
      if (plano !== trocaAgendada.plano) setTrocaNoCartao(plano)
      return
    }
    if (plano === planoAtual) {
      pagarPlanoAtual()
      return
    }
    // Cartão ativo no Asaas: a troca vale na PRÓXIMA cobrança do cartão, sem
    // cobrança extra agora (decisão do dono). Não abre o checkout.
    if (gateway === 'asaas' && cartaoAsaas?.status === 'ativa') {
      setVerPlanos(false)
      setTrocaNoCartao(plano)
      return
    }
    abrirCheckout(plano, nivelDoPlano(plano) > nivelDoPlano(planoAtual) ? 'upgrade' : 'downgrade')
  }

  const confirmarTrocaNoCartao = async () => {
    setTrocandoPlano(true)
    try {
      const r = await asaasMensalliService.trocarPlano(trocaNoCartao)
      showSuccess(`Pronto! A partir da próxima cobrança do cartão, seu plano será o ${nomeDoPlano(r?.plano || trocaNoCartao)}.`)
      recarregarGateway()
    } catch (e) {
      showError(e.message || 'Não consegui trocar o plano agora. Chame o suporte no WhatsApp.')
    } finally {
      setTrocandoPlano(false)
      setTrocaNoCartao(null)
    }
  }

  const cancelarAssinatura = async () => {
    setCancelando(true)
    try {
      // Cancelar a renovação automática não tira o acesso nem muda o valor.
      // Com cartão vivo nos DOIS (durante a troca MP → Asaas), cancela os dois.
      if (cartaoAsaasVivo) {
        await asaasMensalliService.cancelar()
        recarregarGateway()
      }
      let parcial = false
      if (assinatura || cartaoMpAtivo) {
        const r = await mercadoPagoService.cancelarAssinatura()
        // cancel-subscription devolve success:false quando algum cartão do MP
        // da conta não cancelou (os outros cancelaram).
        parcial = r?.success === false
        setAssinatura(null)
        recarregarGateway()
      }
      if (parcial) {
        showError('Não conseguimos cancelar um dos seus cartões. Fale com o suporte no WhatsApp para não ser cobrado.')
      } else {
        showSuccess('Assinatura cancelada. Você segue com acesso até o fim do período já pago.')
      }
    } catch (e) {
      showError(e.message || 'Não consegui cancelar agora. Chame o suporte no WhatsApp.')
    } finally {
      setCancelando(false)
      setConfirmarCancelamento(false)
    }
  }

  const aoPagar = useCallback(() => {
    refreshUserData()
    carregarCobranca()
    recarregarGateway()
  }, [refreshUserData, carregarCobranca, recarregarGateway])

  const temCartao = !!assinatura || cartaoAsaasVivo

  // No celular a coluna "Forma" sai: as quatro colunas empurravam o status
  // pra fora da tela, e hoje 100% dos pagamentos são Pix — é a coluna que
  // menos informa.
  const colunasHistorico = useMemo(() => [
    {
      key: 'data',
      label: 'Data',
      render: (p) => formatarData(p.data_aprovacao || p.data_pagamento || p.created_at) || '—'
    },
    ...(isMobile ? [] : [{ key: 'metodo', label: 'Forma', render: (p) => metodoLegivel(p) }]),
    {
      key: 'valor',
      label: 'Valor',
      align: 'right',
      render: (p) => <span className="ma-tabela__valor">{formatarBRL(p.valor)}</span>
    },
    {
      key: 'status',
      label: 'Status',
      align: 'right',
      render: (p) => {
        const r = ROTULO_STATUS_PAGAMENTO[p.status] || { texto: p.status, variant: 'default' }
        return <Badge variant={r.variant} size="sm">{r.texto}</Badge>
      }
    }
  ], [isMobile])

  const conteudo = (
    <div className="ma">
      <div className="ma-card">
        {/* ---------- Cabeçalho ---------- */}
        <header className="ma-topo">
          <div className="ma-topo__nome">
            <h2>Plano {nomeDoPlano(planoAtual)}</h2>
            <Badge variant={situacao.variant} size="sm">{situacao.rotulo}</Badge>
          </div>
          <p className="ma-topo__preco">
            {valorMensal != null ? formatarBRL(valorMensal) : '…'}<span>/mês</span>
          </p>
          {valorMensal == null && erroPrecos && (
            <PrecosIndisponiveis erro={erroPrecos} onTentarDeNovo={tentarDeNovo} />
          )}
          {infoPlano && (
            <p className="ma-topo__resumo">
              {infoPlano.subtitulo} — até {numero(infoPlano.limiteClientes)} clientes ativos e{' '}
              {numero(infoPlano.limiteMensagens)} mensagens por mês
            </p>
          )}
        </header>

        {/* ---------- Ficha: rótulo → valor ---------- */}
        <dl className="ma-ficha">
          <div className="ma-ficha__linha">
            <dt>
              <Icon icon="mdi:calendar-month-outline" width="18" />
              {bloqueado ? 'Venceu em' : (eraPagante ? 'Próxima cobrança' : 'Teste grátis até')}
            </dt>
            <dd>
              {formatarData(dataLimite) || '—'}
              {!bloqueado && dataLimite && (
                <span className="ma-ficha__nota">faltam {plural(diasRestantes, 'dia', 'dias')}</span>
              )}
              {!bloqueado && trocaAgendada && (
                <span className="ma-ficha__nota ma-ficha__nota--troca">
                  muda para o {nomeDoPlano(trocaAgendada.plano)}
                  {Number.isFinite(trocaAgendada.valor) && trocaAgendada.valor > 0
                    ? ` (${formatarBRL(trocaAgendada.valor)})` : ''}
                </span>
              )}
            </dd>
          </div>
          <div className="ma-ficha__linha">
            <dt><Icon icon={temCartao ? 'mdi:credit-card-outline' : 'mdi:qrcode'} width="18" />Forma de pagamento</dt>
            <dd>
              {temCartao ? 'Cartão de crédito' : 'Pix'}
              <span className="ma-ficha__nota">
                {cartaoAsaas?.status === 'aguardando_cartao'
                  ? 'aguardando o cartão'
                  : (temCartao ? 'renova sozinho' : 'você renova a cada mês')}
              </span>
            </dd>
          </div>
          <div className="ma-ficha__linha">
            <dt><Icon icon="mdi:receipt-text-outline" width="18" />Último pagamento</dt>
            <dd>
              {ultimoPagamento ? formatarBRL(ultimoPagamento.valor) : '—'}
              <span className="ma-ficha__nota">
                {ultimoPagamento
                  ? formatarData(ultimoPagamento.data_aprovacao || ultimoPagamento.data_pagamento)
                  : 'nenhum confirmado'}
              </span>
            </dd>
          </div>
          <div className="ma-ficha__linha">
            <dt><Icon icon="mdi:headset" width="18" />Suporte</dt>
            <dd>WhatsApp</dd>
          </div>
        </dl>

        {/* ---------- Uso do plano ---------- */}
        <section className="ma-painel ma-uso">
          <header className="ma-painel__head">
            <h3><Icon icon="mdi:chart-donut" width="16" />Uso do plano</h3>
            {dataLimite && (
              <span className="ma-painel__meta">
                {bloqueado ? 'Venceu em' : (eraPagante ? 'Renova em' : 'Teste até')}{' '}
                {formatarData(dataLimite)}
              </span>
            )}
          </header>
          <BarraUso
            rotulo="Clientes ativos"
            usado={uso.clientes}
            limite={infoPlano?.limiteClientes}
          />
          <BarraUso
            rotulo="Mensagens este mês"
            usado={uso.mensagens}
            limite={infoPlano?.limiteMensagens}
          />
        </section>

        {/* ---------- Volta do pagamento no Asaas ---------- */}
        {retornoPagamento && (
          <div className={`ma-alerta ma-alerta--${retornoPagamento === 'confirmado' ? 'success' : (retornoPagamento === 'processando' ? 'warning' : 'info')}`} role="status">
            <Icon
              icon={retornoPagamento === 'confirmado' ? 'mdi:check-circle-outline'
                : (retornoPagamento === 'processando' ? 'mdi:clock-outline' : 'mdi:timer-sand')}
              width="20"
            />
            <div>
              <strong>
                {retornoPagamento === 'confirmado' && 'Pagamento confirmado!'}
                {retornoPagamento === 'confirmando' && 'Pagamento recebido, confirmando…'}
                {retornoPagamento === 'processando' && 'Seu pagamento está sendo processado'}
              </strong>
              <p>
                {retornoPagamento === 'confirmado' && 'Tudo certo com a sua assinatura.'}
                {retornoPagamento === 'confirmando' && 'Isso leva só alguns segundos.'}
                {retornoPagamento === 'processando' && 'Atualize esta página em alguns minutos.'}
              </p>
            </div>
          </div>
        )}

        {/* ---------- Alerta (só quando há o que resolver) ---------- */}
        {situacao.alerta && (
          <div className={`ma-alerta ma-alerta--${situacao.variant}`}>
            <Icon icon={ICONE_POR_SITUACAO[situacao.variant]} width="20" />
            <div>
              <strong>{situacao.titulo}</strong>
              <p>{situacao.frase}</p>
            </div>
          </div>
        )}

        {/* ---------- Ações ---------- */}
        <section className="ma-painel">
          <header className="ma-painel__head">
            <h3><Icon icon="mdi:tune-variant" width="16" />Gerenciar assinatura</h3>
          </header>
          <div className="ma-painel__acoes">
            <Button variant="outline" icon="mdi:lightning-bolt-outline" onClick={pagarPlanoAtual}>
              {ctaPrincipal}{precoDe(planoAtual) != null ? ` · ${formatarBRL(precoDe(planoAtual))}` : ''}
            </Button>
            {eraPagante && (
              <Button variant="ghost" onClick={() => setVerPlanos(true)}>
                Mudar de plano
              </Button>
            )}
            {gateway === 'asaas' && !cartaoAsaasVivo && (
              <Button variant="ghost" onClick={() => abrirCheckout(planoAtual, eraPagante ? 'renovacao' : 'assinatura')}>
                Cadastrar cartão
              </Button>
            )}
            {temCartao && (
              <Button variant="ghost" onClick={() => setConfirmarCancelamento(true)}>
                Cancelar renovação automática
              </Button>
            )}
          </div>
          {gateway === 'asaas' && cartaoMpAtivo && !cartaoAsaasVivo && (
            <p className="ma-painel__nota">
              <Icon icon="mdi:information-outline" width="15" />
              Seu cartão está no Mercado Pago. Cadastre o cartão no novo sistema de cobrança: o valor do seu plano
              continua o mesmo, e o cartão antigo é cancelado automaticamente, sem cobrança em dobro.
            </p>
          )}
          {!temCartao && !(gateway === 'asaas' && cartaoMpAtivo) && (
            <p className="ma-painel__nota">
              <Icon icon="mdi:information-outline" width="15" />
              Pagando no cartão, a renovação vira automática.
            </p>
          )}
        </section>

        {/* ---------- Histórico ---------- */}
        {(carregandoCobranca || historico.length > 0) && (
          <section className="ma-painel">
            <header className="ma-painel__head">
              <h3><Icon icon="mdi:receipt-text-outline" width="16" />Histórico de pagamentos</h3>
            </header>
            <Table
              columns={colunasHistorico}
              data={historico.slice(0, MAX_PAGAMENTOS)}
              rowKey="id"
              loading={carregandoCobranca}
              loadingRows={3}
              hoverable={false}
              size="sm"
              emptyIcon="mdi:receipt-text-outline"
              emptyTitle="Nenhum pagamento ainda"
              emptyMessage="Quando você pagar a primeira mensalidade, ela aparece aqui."
            />
          </section>
        )}

        {/* ---------- Rodapé do card ---------- */}
        <footer className="ma-rodape">
          <span>
            <Icon icon="mdi:shield-check-outline" width="16" />
            Pagamento processado pelo {gateway === 'asaas' ? 'Asaas' : 'Mercado Pago'}
          </span>
          <span>
            <Icon icon="mdi:check-circle-outline" width="16" />
            Cancele quando quiser, sem multa
          </span>
          <a href={WHATSAPP_SUPORTE} target="_blank" rel="noreferrer" className="ma-rodape__suporte">
            <Icon icon="mdi:whatsapp" width="16" />
            Falar com o suporte
          </a>
        </footer>
      </div>

      {/* ---------- Escolher plano (só quem nunca pagou) ----------
          Pra conta em teste, escolher um plano É a ação principal da tela:
          a grade fica aberta. Cliente que já pagou chega aqui pra cuidar do
          plano que já tem, e pra ele a grade virou o botão "Mudar de plano". */}
      {!eraPagante && (
        <section className="ma-secao">
          <header className="ma-secao__head">
            <h3 className="ds-text-h4">Escolha seu plano</h3>
            <p className="ds-text-body-sm ma-muted">
              Pagando, o plano escolhido vale por 30 dias a partir de agora.
            </p>
          </header>

          {!precosProntos ? (
            <PrecosIndisponiveis erro={erroPrecos} onTentarDeNovo={tentarDeNovo} />
          ) : (
          <div className="ma-planos">
            {PLANOS.map((plano) => (
              <PlanoCard
                key={plano.id}
                nome={plano.nome}
                description={plano.subtitulo}
                preco={precoDe(plano.id)}
                features={plano.features}
                destaque={plano.destaque}
                cta={`Assinar o ${plano.nome}`}
                onCtaClick={() => trocarDePlano(plano.id)}
              />
            ))}
          </div>
          )}
        </section>
      )}

      {verPlanos && (
        <ModalPlanos
          planoAtual={planoAtual}
          bloqueado={bloqueado}
          ctaPlanoAtual={ctaPrincipal}
          precoDe={precoDe}
          erroPrecos={erroPrecos}
          onTentarDeNovo={tentarDeNovo}
          onEscolher={trocarDePlano}
          onClose={() => setVerPlanos(false)}
          planoAgendado={!bloqueado && trocaAgendada ? trocaAgendada.plano : null}
          dataAgendada={formatarData(dataLimite) || ''}
        />
      )}

      {checkout && (
        <CheckoutPlano
          plano={checkout.plano}
          valor={checkout.plano ? precoDe(checkout.plano) : null}
          erroPrecos={erroPrecos}
          onTentarDeNovo={tentarDeNovo}
          motivo={checkout.motivo}
          gateway={gateway}
          temDocumento={temDocumento}
          onClose={() => setCheckout(null)}
          onPago={aoPagar}
        />
      )}

      <ConfirmModal
        isOpen={!!trocaNoCartao}
        onClose={() => setTrocaNoCartao(null)}
        onConfirm={confirmarTrocaNoCartao}
        title={`Mudar para o ${nomeDoPlano(trocaNoCartao)}`}
        message={`A mudança vale a partir da próxima cobrança do cartão${precoDe(trocaNoCartao) != null ? `, no valor de ${formatarBRL(precoDe(trocaNoCartao))}/mês` : ''}. Nada é cobrado agora.`}
        confirmText={trocandoPlano ? 'Mudando...' : 'Confirmar'}
        cancelText="Voltar"
      />

      <ConfirmModal
        isOpen={confirmarCancelamento}
        onClose={() => setConfirmarCancelamento(false)}
        onConfirm={cancelarAssinatura}
        title="Cancelar renovação automática"
        message="Você continua com acesso até o fim do período já pago. Depois disso, precisará renovar na mão pelo Pix ou assinar de novo."
        confirmText={cancelando ? 'Cancelando...' : 'Sim, cancelar'}
        cancelText="Voltar"
        type="danger"
      />
    </div>
  )

  // Embutido na Configuração a aba já tem cabeçalho próprio; como rota, a
  // página põe o título. A barra "Voltar para o sistema" saiu junto com a
  // mudança pra dentro do Dashboard — o menu lateral faz esse papel agora.
  if (!comoPagina) return conteudo

  return (
    <main className="ma-pagina">
      <h1 className="ds-text-h1 ma-pagina__titulo">Minha assinatura</h1>
      {conteudo}
    </main>
  )
}
