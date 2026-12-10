import { useState, useEffect, useCallback, useRef } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { showToast } from './Toast'
import ConfirmModal from './ConfirmModal'
import whatsappService from './services/whatsappService'
import { exportarClientes, exportarClientesPDF } from './utils/exportUtils'
import TagInput from './components/TagInput'
import TagFormModal from './components/TagFormModal'
import { corTextoContrastante } from './utils/tagColors'
import CsvImportModal from './components/CsvImportModal'
import LinkPortalConta from './components/LinkPortalConta'
import LinkLojaConta from './components/LinkLojaConta'
import EnviarProdutoModal from './components/EnviarProdutoModal'
import AnamneseSection from './components/AnamneseSection'
import ContratosSection from './ContratosSection'
import { validarTelefone, validarCPF } from './utils/validators'
import { criarMatcherBusca } from './utils/busca'
import { valorEfetivoMensalidade, resumoValorEfetivo, corValorEfetivo } from './utils/multaJuros'
import { SkeletonList, SkeletonTable } from './components/Skeleton'
import useWindowSize from './hooks/useWindowSize'
import { useUserPlan } from './hooks/useUserPlan'
import { useUser } from './contexts/UserContext'
import SearchInput from './design-system/components/SearchInput'
import Input from './design-system/components/Input'
import Button from './design-system/components/Button'
import Select from './design-system/components/Select'
import Switch from './design-system/components/Switch'
import Checkbox from './design-system/components/Checkbox'
import Dropdown from './design-system/components/Dropdown'
import Tabs from './design-system/components/Tabs'
import Badge from './design-system/components/Badge'
import StatCard from './design-system/components/StatCard'
import Table from './design-system/components/Table'
import Alert from './design-system/components/Alert'
import DateField from './components/DateField'
import RadarEvasao from './components/RadarEvasao'
import AprovacaoCadastros from './components/AprovacaoCadastros'
import { hojeISO } from './utils/dataLocal'
import { reduzirImagem } from './utils/upload'
import './FichaAluno.css'

// Soft-delete: mensalidades na lixeira têm lixo = true.
// SEMPRE busque mensalidades para exibição/contagem/edição por aqui, para o filtro
// nunca divergir entre Resumo, Histórico e Lista — bug recorrente de "X/Y pagas"
// (Resumo contava soft-deletadas que o Histórico escondia).
const FILTRO_NAO_LIXO = 'lixo.is.null,lixo.eq.false'
const queryMensalidadesAtivas = (colunas = '*') =>
  supabase.from('mensalidades').select(colunas).or(FILTRO_NAO_LIXO)

function calcularIdade(dataNascimento) {
  if (!dataNascimento) return null
  const nasc = new Date(dataNascimento + 'T00:00:00')
  if (isNaN(nasc)) return null
  const hoje = new Date()
  let idade = hoje.getFullYear() - nasc.getFullYear()
  const m = hoje.getMonth() - nasc.getMonth()
  if (m < 0 || (m === 0 && hoje.getDate() < nasc.getDate())) idade--
  return idade >= 0 && idade < 130 ? idade : null
}

export default function Clientes() {
  const { isMobile, isTablet, isSmallScreen } = useWindowSize()
  const { limiteClientes, plano, isLocked, loading: loadingPlano } = useUserPlan()
  // Só dá pra aplicar o limite quando o plano realmente carregou — enquanto isso o
  // hook devolve o padrão starter (50) e bloquearia uma conta pro/premium à toa
  const planoConhecido = !loadingPlano && !!plano
  const { userId, nomeEmpresa, loading: loadingUser } = useUser()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const [abaAtiva, setAbaAtiva] = useState(searchParams.get('aba') || 'alunos')
  const [clientes, setClientes] = useState([])
  const [clientesFiltrados, setClientesFiltrados] = useState([])
  const [loading, setLoading] = useState(true)
  const [clienteSelecionado, setClienteSelecionado] = useState(null)
  const [mostrarModal, setMostrarModal] = useState(false)
  const [abaPerfil, setAbaPerfil] = useState('dados')
  const [mensalidadesCliente, setMensalidadesCliente] = useState([])
  const [multaJurosConfig, setMultaJurosConfig] = useState({ ativo: false, multa_percent: 0, juros_mes_percent: 0 })
  const [cobrancasAvulsasCliente, setCobrancasAvulsasCliente] = useState([])
  const [nomeEdit, setNomeEdit] = useState('')
  const [telefoneEdit, setTelefoneEdit] = useState('')
  const [cpfEdit, setCpfEdit] = useState('')
  const [dataNascimentoEdit, setDataNascimentoEdit] = useState('')
  const [emailEdit, setEmailEdit] = useState('')
  const [responsavelNomeEdit, setResponsavelNomeEdit] = useState('')
  const [responsavelTelefoneEdit, setResponsavelTelefoneEdit] = useState('')
  // Mesmo toggle do cadastro: ligado mostra os campos do responsável e o telefone
  // do aluno passa a ser o do responsável (campo travado, igual ao modal)
  const [menorEdit, setMenorEdit] = useState(false)
  const [cepEdit, setCepEdit] = useState('')
  const [enderecoEdit, setEnderecoEdit] = useState('')
  const [numeroEnderecoEdit, setNumeroEnderecoEdit] = useState('')
  const [complementoEdit, setComplementoEdit] = useState('')
  const [bairroEdit, setBairroEdit] = useState('')
  const [cidadeEdit, setCidadeEdit] = useState('')
  const [estadoEdit, setEstadoEdit] = useState('')
  const [buscandoCepEdit, setBuscandoCepEdit] = useState(false)
  const [busca, setBusca] = useState(searchParams.get('busca') || '')

  // Filtros
  const [mostrarFiltros, setMostrarFiltros] = useState(false)
  const [filtroStatus, setFiltroStatus] = useState(searchParams.get('status') || 'todos')
  const [filtroPlano, setFiltroPlano] = useState(searchParams.get('plano') || 'todos')
  const [filtroAssinatura, setFiltroAssinatura] = useState(searchParams.get('assinatura') || 'todos')
  const [filtroInadimplente, setFiltroInadimplente] = useState(searchParams.get('inadimplente') === 'true')
  const [filtroVencimentoDe, setFiltroVencimentoDe] = useState('')
  const [filtroVencimentoAte, setFiltroVencimentoAte] = useState('')
  const [filtroAniversariante, setFiltroAniversariante] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState({ show: false, cliente: null })
  const [excluirMensalidades, setExcluirMensalidades] = useState(false)
  const [mostrarModalNovoCliente, setMostrarModalNovoCliente] = useState(searchParams.get('novo') === 'true')
  const [novoClienteNome, setNovoClienteNome] = useState('')
  const [novoClienteTelefone, setNovoClienteTelefone] = useState('')
  const [novoClienteCpf, setNovoClienteCpf] = useState('')
  const [novoClienteDataNascimento, setNovoClienteDataNascimento] = useState('')
  const [novoClienteEmail, setNovoClienteEmail] = useState('')
  const [novoClienteResponsavelNome, setNovoClienteResponsavelNome] = useState('')
  const [novoClienteResponsavelTelefone, setNovoClienteResponsavelTelefone] = useState('')
  const [novoClienteTags, setNovoClienteTags] = useState([])
  const [tagsEdit, setTagsEdit] = useState([])
  const [filtroTag, setFiltroTag] = useState(searchParams.get('tag') || 'todas')
  const [tagsDisponiveis, setTagsDisponiveis] = useState([])
  const [tagFormModal, setTagFormModal] = useState({ show: false, tag: null, contexto: null })
  const [confirmDeleteTag, setConfirmDeleteTag] = useState({ show: false, tag: null })
  const [novoClienteCep, setNovoClienteCep] = useState('')
  const [novoClienteEndereco, setNovoClienteEndereco] = useState('')
  const [novoClienteNumero, setNovoClienteNumero] = useState('')
  const [novoClienteComplemento, setNovoClienteComplemento] = useState('')
  const [novoClienteBairro, setNovoClienteBairro] = useState('')
  const [novoClienteCidade, setNovoClienteCidade] = useState('')
  const [novoClienteEstado, setNovoClienteEstado] = useState('')
  const [buscandoCepNovo, setBuscandoCepNovo] = useState(false)
  const [temResponsavel, setTemResponsavel] = useState(false)
  const [stepCadastro, setStepCadastro] = useState(1)
  const [criarAssinatura, setCriarAssinatura] = useState(false)
  const [novoClienteBolsista, setNovoClienteBolsista] = useState(false)
  const [dataInicioAssinatura, setDataInicioAssinatura] = useState('')
  const [dataVencimentoAssinatura, setDataVencimentoAssinatura] = useState('')
  const [planoSelecionado, setPlanoSelecionado] = useState('')
  const [planos, setPlanos] = useState([])
  const [mostrarModalCriarPlano, setMostrarModalCriarPlano] = useState(false)
  const [mostrarImportModal, setMostrarImportModal] = useState(false)
  const [mostrarLinkPortal, setMostrarLinkPortal] = useState(false)
  // Loja (Mensalli Vendas): link geral da loja e envio de um item pela ficha
  const [mostrarLinkLoja, setMostrarLinkLoja] = useState(false)
  const [mostrarEnviarProduto, setMostrarEnviarProduto] = useState(false)
  const [novoPlanoNome, setNovoPlanoNome] = useState('')
  const [novoPlanoValor, setNovoPlanoValor] = useState('')
  const [novoPlanoCiclo, setNovoPlanoCiclo] = useState('mensal')
  const [novoPlanoDescricao, setNovoPlanoDescricao] = useState('')
  const [novoPlanoTipo, setNovoPlanoTipo] = useState('recorrente')
  const [novoPlanoNumeroAulas, setNovoPlanoNumeroAulas] = useState('')
  const [enviarBoasVindas, setEnviarBoasVindas] = useState(true)
  const [mostrarEdicaoBoasVindas, setMostrarEdicaoBoasVindas] = useState(false)
  const [mensagemBoasVindasCustom, setMensagemBoasVindasCustom] = useState('')

  // Aprovação de cadastro (link de cadastro / experimental do agendamento):
  // o modal de Novo aluno abre preenchido e, ao salvar, atualiza esse devedor
  // em vez de criar outro.
  const [aprovandoDevedor, setAprovandoDevedor] = useState(null)
  const [recarregarPendentes, setRecarregarPendentes] = useState(0)
  const [mostrarLinkCadastro, setMostrarLinkCadastro] = useState(false)

  // Estados para modais de confirmação
  const [confirmAssinatura, setConfirmAssinatura] = useState({ show: false, clienteId: null, novoStatus: false })
  const [confirmBolsista, setConfirmBolsista] = useState({ show: false, clienteId: null, novoStatus: false })
  const [mostrarModalSelecionarPlano, setMostrarModalSelecionarPlano] = useState({ show: false, clienteId: null })
  const [planoParaAtivar, setPlanoParaAtivar] = useState('')
  const [dataInicioAssinaturaModal, setDataInicioAssinaturaModal] = useState('')
  const [dataVencimentoAssinaturaModal, setDataVencimentoAssinaturaModal] = useState('')
  // Troca de plano: mensalidade pendente ainda não vencida que pode receber o valor novo
  const [mensalidadeAbertaTroca, setMensalidadeAbertaTroca] = useState(null)
  const [aplicarValorNaAberta, setAplicarValorNaAberta] = useState(true)
  // Troca de plano: a próxima mensalidade em aberto (vencida ou não). O campo
  // "Vencimento" do modal começa com a data dela e, se mudar, move ela.
  const [mensalidadeProximaTroca, setMensalidadeProximaTroca] = useState(null)
  const [erroModalNovoCliente, setErroModalNovoCliente] = useState('')
  const [salvandoCliente, setSalvandoCliente] = useState(false)

  // Modal de Mensalidade
  const [mostrarModalMensalidade, setMostrarModalMensalidade] = useState(false)
  const [mensalidadeSelecionada, setMensalidadeSelecionada] = useState(null)
  const [clienteMensalidade, setClienteMensalidade] = useState(null)

  // Frequência do aluno
  const [presencasAluno, setPresencasAluno] = useState([])
  const [mostrarFrequencia, setMostrarFrequencia] = useState(false)

  // Recarregar créditos (pacote)
  const [mostrarRecarregar, setMostrarRecarregar] = useState(false)
  const [planoRecarregar, setPlanoRecarregar] = useState('')

  // Paginação
  const [paginaAtual, setPaginaAtual] = useState(1)
  const itensPorPagina = 20

  useEffect(() => {
    if (userId) {
      carregarClientes()
      carregarPlanos()
      carregarTags()
      // Config de multa/juros: só pra exibir o valor com acréscimo no histórico
      supabase
        .from('usuarios')
        .select('asaas_multa_juros')
        .eq('id', userId)
        .single()
        .then(({ data }) => {
          if (data?.asaas_multa_juros) setMultaJurosConfig(data.asaas_multa_juros)
        })
    }
  }, [userId])

  // Auto-abrir ficha quando vier da busca global (?abrir=<id>)
  // Estratégia:
  //   1) Tenta achar em `clientes` (cache local — caso comum)
  //   2) Se `clientes` já carregou MAS o aluno não está lá (lixo/experimental),
  //      busca direto no banco e abre mesmo assim
  useEffect(() => {
    const abrirId = searchParams.get('abrir')
    if (!abrirId || !userId) return

    let cancelado = false

    const tentarAbrir = async () => {
      const alvo = clientes.find(c => c.id === abrirId)
      if (alvo) {
        if (cancelado) return
        setAbaAtiva('alunos')
        handleClienteClick(alvo)
        const next = new URLSearchParams(searchParams)
        next.delete('abrir')
        setSearchParams(next, { replace: true })
        return
      }
      // Se clientes ainda não carregou, espera a próxima rodada
      if (clientes.length === 0) return

      // clientes carregou MAS não achou — busca direto (cobre lixo/experimental)
      const { data } = await supabase
        .from('devedores')
        .select(`
          id, nome, telefone, cpf, assinatura_ativa, bolsista, plano_id, created_at,
          email, responsavel_nome, responsavel_telefone, bloquear_mensagens, comunicacoes_ativas,
          data_nascimento, portal_token, aulas_restantes, aulas_total,
          foto_url, tags, cep, endereco, numero, complemento, bairro,
          cidade, estado, lixo, experimental,
          planos:plano_id (nome, tipo, numero_aulas, valor, ciclo_cobranca)
        `)
        .eq('id', abrirId)
        .eq('user_id', userId)
        .maybeSingle()

      if (cancelado) return
      if (data) {
        setAbaAtiva('alunos')
        handleClienteClick(data)
      } else {
        showToast('Aluno não encontrado', 'warning')
      }
      const next = new URLSearchParams(searchParams)
      next.delete('abrir')
      setSearchParams(next, { replace: true })
    }

    tentarAbrir()
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientes, searchParams, userId])

  // Fechar popover ao clicar fora
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (mostrarFiltros && !event.target.closest('.popover-filtros') && !event.target.closest('.btn-filtrar')
          && !event.target.closest('.ds-select-dropdown')) {
        setMostrarFiltros(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [mostrarFiltros])

  useEffect(() => {
    // Filtrar clientes quando busca ou filtros mudarem
    let filtrados = [...clientes]

    // Filtro de busca por nome ou telefone (ignora acentos e máscara do telefone)
    if (busca.trim() !== '') {
      const casa = criarMatcherBusca(busca)
      filtrados = filtrados.filter(cliente =>
        casa(cliente.nome, cliente.telefone, cliente.responsavel_nome, cliente.responsavel_telefone)
      )
    }

    // Filtro de Status (baseado em mensalidades e assinatura)
    if (filtroStatus !== 'todos') {
      filtrados = filtrados.filter(cliente => {
        if (filtroStatus === 'ativo') {
          // Cliente ativo = assinatura ativa OU status Em dia/Sem mensalidade (não atrasado)
          return cliente.assinatura_ativa || cliente.bolsista || cliente.status === 'Em dia' || cliente.status === 'Sem mensalidade'
        } else if (filtroStatus === 'inadimplente') {
          return cliente.status === 'Atrasado'
        } else if (filtroStatus === 'cancelado') {
          return !cliente.assinatura_ativa && !cliente.bolsista
        } else if (filtroStatus === 'bolsista') {
          return !!cliente.bolsista
        }
        return true
      })
    }

    // Filtro de Plano
    if (filtroPlano !== 'todos') {
      filtrados = filtrados.filter(cliente => cliente.plano_id === filtroPlano)
    }

    // Filtro de Tag
    if (filtroTag !== 'todas') {
      filtrados = filtrados.filter(cliente => Array.isArray(cliente.tags) && cliente.tags.includes(filtroTag))
    }

    // Filtro de Assinatura Ativa/Desativada
    if (filtroAssinatura === 'ativada') {
      filtrados = filtrados.filter(cliente => cliente.assinatura_ativa === true)
    } else if (filtroAssinatura === 'desativada') {
      filtrados = filtrados.filter(cliente => cliente.assinatura_ativa === false && !cliente.bolsista)
    }

    // Filtro de Inadimplente (query parameter da Home)
    if (filtroInadimplente) {
      filtrados = filtrados.filter(cliente => cliente.status === 'Atrasado')
    }

    // Filtro por data de vencimento
    if (filtroVencimentoDe) {
      filtrados = filtrados.filter(cliente =>
        cliente.proxima_mensalidade && cliente.proxima_mensalidade >= filtroVencimentoDe
      )
    }
    if (filtroVencimentoAte) {
      filtrados = filtrados.filter(cliente =>
        cliente.proxima_mensalidade && cliente.proxima_mensalidade <= filtroVencimentoAte
      )
    }

    // Filtro de aniversariantes do mês
    if (filtroAniversariante) {
      const mesAtual = new Date().getMonth() + 1
      filtrados = filtrados.filter(cliente => {
        if (!cliente.data_nascimento) return false
        const mesNasc = new Date(cliente.data_nascimento + 'T00:00:00').getMonth() + 1
        return mesNasc === mesAtual
      })
    }

    setClientesFiltrados(filtrados)
    setPaginaAtual(1) // Resetar para primeira página quando filtros mudam
  }, [busca, clientes, filtroStatus, filtroPlano, filtroTag, filtroAssinatura, filtroInadimplente, filtroVencimentoDe, filtroVencimentoAte, filtroAniversariante])

  // Calcular dados de paginação
  const totalPaginas = Math.ceil(clientesFiltrados.length / itensPorPagina)
  const indiceInicio = (paginaAtual - 1) * itensPorPagina
  const indiceFim = indiceInicio + itensPorPagina
  const clientesPaginados = clientesFiltrados.slice(indiceInicio, indiceFim)

  const carregarPlanos = useCallback(async () => {
    if (!userId) return

    try {
      const { data, error } = await supabase
        .from('planos')
        .select('*')
        .eq('user_id', userId)
        .eq('ativo', true)
        .order('nome', { ascending: true })

      if (error) throw error

      setPlanos(data || [])
    } catch (error) {
      console.error('Erro ao carregar planos:', error)
    }
  }, [userId])

  const carregarTags = useCallback(async () => {
    if (!userId) return
    try {
      const { data, error } = await supabase
        .from('tags')
        .select('id, nome, cor')
        .eq('user_id', userId)
        .order('nome', { ascending: true })
      if (error) throw error
      setTagsDisponiveis(data || [])
    } catch (error) {
      console.error('Erro ao carregar tags:', error)
    }
  }, [userId])

  const handleSalvarTag = async ({ nome, cor }) => {
    if (!userId) return
    const tagAtual = tagFormModal.tag
    const contexto = tagFormModal.contexto
    const ehEdicao = !!(tagAtual && tagAtual.id)
    try {
      if (ehEdicao) {
        const nomeAntigo = tagAtual.nome
        const { error } = await supabase
          .from('tags')
          .update({ nome, cor })
          .eq('id', tagAtual.id)
        if (error) throw error

        if (nomeAntigo !== nome) {
          const afetados = clientes.filter(c => Array.isArray(c.tags) && c.tags.includes(nomeAntigo))
          await Promise.all(afetados.map(c =>
            supabase.from('devedores')
              .update({ tags: c.tags.map(t => t === nomeAntigo ? nome : t) })
              .eq('id', c.id)
          ))
          if (tagsEdit.includes(nomeAntigo)) setTagsEdit(tagsEdit.map(t => t === nomeAntigo ? nome : t))
          if (novoClienteTags.includes(nomeAntigo)) setNovoClienteTags(novoClienteTags.map(t => t === nomeAntigo ? nome : t))
          if (filtroTag === nomeAntigo) setFiltroTag(nome)
        }
        showToast('Tag atualizada!', 'success')
      } else {
        const { error } = await supabase
          .from('tags')
          .insert({ user_id: userId, nome, cor })
        if (error) {
          if (error.code === '23505') {
            showToast('Já existe uma tag com este nome', 'warning')
            return
          }
          throw error
        }
        if (contexto === 'novo') setNovoClienteTags([...novoClienteTags, nome])
        else if (contexto === 'edit') setTagsEdit([...tagsEdit, nome])
        showToast('Tag adicionada!', 'success')
      }
      await carregarTags()
      await carregarClientes()
      setTagFormModal({ show: false, tag: null, contexto: null })
    } catch (error) {
      showToast('Erro ao salvar tag: ' + error.message, 'error')
    }
  }

  const handleDeletarTag = async () => {
    const tag = confirmDeleteTag.tag
    if (!tag || !userId) return
    try {
      const afetados = clientes.filter(c => Array.isArray(c.tags) && c.tags.includes(tag.nome))
      await Promise.all(afetados.map(c =>
        supabase.from('devedores')
          .update({ tags: c.tags.filter(t => t !== tag.nome) })
          .eq('id', c.id)
      ))
      const { error } = await supabase.from('tags').delete().eq('id', tag.id)
      if (error) throw error

      if (tagsEdit.includes(tag.nome)) setTagsEdit(tagsEdit.filter(t => t !== tag.nome))
      if (novoClienteTags.includes(tag.nome)) setNovoClienteTags(novoClienteTags.filter(t => t !== tag.nome))
      if (filtroTag === tag.nome) setFiltroTag('todas')

      await carregarTags()
      await carregarClientes()
      setConfirmDeleteTag({ show: false, tag: null })
      showToast('Tag excluída', 'success')
    } catch (error) {
      showToast('Erro ao excluir tag: ' + error.message, 'error')
    }
  }

  const carregarClientes = useCallback(async () => {
    if (!userId) return

    setLoading(true)
    try {
      // OTIMIZAÇÃO: Executar queries em paralelo
      const [
        { data: clientesData, error: clientesError },
        { data: mensalidadesData, error: mensalidadesError }
      ] = await Promise.all([
        // Buscar clientes com dados do plano (apenas ativos, lixo = false)
        supabase
          .from('devedores')
          .select(`
            id,
            nome,
            telefone,
            cpf,
            assinatura_ativa,
            bolsista,
            plano_id,
            created_at,
            email,
            responsavel_nome,
            responsavel_telefone,
            bloquear_mensagens,
            comunicacoes_ativas,
            data_nascimento,
            portal_token,
            aulas_restantes,
            aulas_total,
            foto_url,
            tags,
            cep,
            endereco,
            numero,
            complemento,
            bairro,
            cidade,
            estado,
            planos:plano_id (nome, tipo, numero_aulas, valor, ciclo_cobranca)
          `)
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false')
          .or('experimental.is.null,experimental.eq.false')
          .order('nome', { ascending: true }),

        // Buscar próximas mensalidades (apenas futuras ou pendentes)
        queryMensalidadesAtivas('devedor_id, data_vencimento, status, is_mensalidade')
          .eq('user_id', userId)
          .in('status', ['pendente', 'atrasado'])
          .order('data_vencimento', { ascending: true })
      ])

      if (clientesError) throw clientesError
      if (mensalidadesError) throw mensalidadesError

      // OTIMIZAÇÃO: Usar Map para lookup O(1) ao invés de .find() O(N)
      // Isso elimina o padrão N+1 de busca
      const mensalidadesMap = new Map()
      mensalidadesData?.forEach(m => {
        // Só guarda a primeira (mais próxima) mensalidade por cliente
        if (!mensalidadesMap.has(m.devedor_id)) {
          mensalidadesMap.set(m.devedor_id, m)
        }
      })

      // Processar dados dos clientes - agora O(N) ao invés de O(N²)
      const hoje = new Date()
      hoje.setHours(0, 0, 0, 0)

      const clientesComDados = clientesData.map(cliente => {
        const proximaMensalidade = mensalidadesMap.get(cliente.id)

        // Calcular status baseado na próxima mensalidade
        let status = 'Sem mensalidade'
        if (cliente.bolsista) {
          // Bolsa integral: não paga, então nunca fica atrasado
          status = 'Bolsista'
        } else if (proximaMensalidade) {
          const dataVenc = new Date(proximaMensalidade.data_vencimento)
          dataVenc.setHours(0, 0, 0, 0)

          if (proximaMensalidade.status === 'atrasado' || dataVenc < hoje) {
            status = 'Atrasado'
          } else {
            status = 'Em dia'
          }
        } else if (cliente.assinatura_ativa) {
          // Cliente com assinatura ativa mas sem mensalidade pendente = Em dia
          status = 'Em dia'
        }

        return {
          ...cliente,
          plano_nome: cliente.planos?.nome || null,
          proxima_mensalidade: proximaMensalidade?.data_vencimento || null,
          status
        }
      })

      setClientes(clientesComDados)
    } catch (error) {
      console.error('Erro ao carregar clientes:', error)
      alert('Erro ao carregar alunos: ' + error.message)
    } finally {
      setLoading(false)
    }
  }, [userId])

  // Calcular status e ordenar: atrasado > aberto > pago
  const ordenarMensalidadesCliente = (data) => {
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)

    const mensalidadesComStatus = (data || []).map(mensalidade => {
      let status = mensalidade.status

      if (status === 'pendente') {
        const vencimento = new Date(mensalidade.data_vencimento)
        vencimento.setHours(0, 0, 0, 0)
        status = vencimento < hoje ? 'atrasado' : 'aberto'
      }

      return { ...mensalidade, statusCalculado: status }
    })

    // Ordenar por prioridade: atrasado (1), aberto (2), pago (3)
    mensalidadesComStatus.sort((a, b) => {
      const prioridade = { atrasado: 1, aberto: 2, pago: 3 }
      if (prioridade[a.statusCalculado] !== prioridade[b.statusCalculado]) {
        return prioridade[a.statusCalculado] - prioridade[b.statusCalculado]
      }
      // Se mesmo status, ordenar por data de vencimento (mais próximo primeiro)
      return new Date(a.data_vencimento) - new Date(b.data_vencimento)
    })

    return mensalidadesComStatus
  }

  const carregarMensalidadesCliente = async (clienteId) => {
    try {
      const { data, error } = await queryMensalidadesAtivas('*')
        .eq('devedor_id', clienteId)
        .order('data_vencimento', { ascending: true })

      if (error) throw error

      setMensalidadesCliente(ordenarMensalidadesCliente(data))
    } catch (error) {
      console.error('Erro ao carregar mensalidades:', error)
    }
  }

  // Id da ficha aberta por último: se o usuário clica em outro aluno antes da
  // carga terminar, a resposta antiga é descartada em vez de sobrescrever a nova.
  const fichaAbertaRef = useRef(null)

  // A ficha abre na hora com o que a lista já tem (aba Dados não depende de
  // mais nada) e as estatísticas chegam em seguida. Antes eram 5 requisições
  // em fila — mensalidades, avulsas, logs, presenças e mensalidades de novo —
  // e o modal só aparecia no fim, então o clique parecia não responder.
  const handleClienteClick = async (cliente) => {
    if (!cliente || !cliente.id) {
      console.error('Cliente inválido:', cliente)
      showToast('Erro ao abrir ficha do aluno', 'error')
      return
    }

    fichaAbertaRef.current = cliente.id

    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)

    // Calcular tempo de casa (data de cadastro do aluno)
    let tempoDeCasa = null
    let tempoDeCasaDias = null
    if (cliente.created_at) {
      const dataCadastro = new Date(cliente.created_at)
      dataCadastro.setHours(0, 0, 0, 0)
      const diffMs = hoje - dataCadastro
      const diffDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
      tempoDeCasaDias = diffDays
      tempoDeCasa = Math.floor(diffDays / 30)
    }

    setClienteSelecionado({ ...cliente, tempoDeCasa, tempoDeCasaDias })
    setMensalidadesCliente([])
    setCobrancasAvulsasCliente([])
    setPresencasAluno([])
    setMostrarFrequencia(false)
    setNomeEdit(cliente.nome || '')
    setTelefoneEdit(cliente.telefone || '')
    setCpfEdit(cliente.cpf || '')
    setDataNascimentoEdit(cliente.data_nascimento || '')
    setEmailEdit(cliente.email || '')
    setResponsavelNomeEdit(cliente.responsavel_nome || '')
    setResponsavelTelefoneEdit(cliente.responsavel_telefone || '')
    // Quem já tem responsável preenchido vem com o toggle ligado
    setMenorEdit(!!((cliente.responsavel_nome || '').trim() || (cliente.responsavel_telefone || '').trim()))
    setTagsEdit(Array.isArray(cliente.tags) ? cliente.tags : [])
    setCepEdit(cliente.cep || '')
    setEnderecoEdit(cliente.endereco || '')
    setNumeroEnderecoEdit(cliente.numero || '')
    setComplementoEdit(cliente.complemento || '')
    setBairroEdit(cliente.bairro || '')
    setCidadeEdit(cliente.cidade || '')
    setEstadoEdit(cliente.estado || '')
    setAbaPerfil('dados')
    setMostrarModal(true)

    try {
      const [mensalidadesRes, avulsasRes, logsRes, presencasRes] = await Promise.all([
        queryMensalidadesAtivas('*')
          .eq('devedor_id', cliente.id)
          .order('data_vencimento', { ascending: true }),

        // Vendas avulsas vinculadas a este aluno (seção separada na ficha)
        supabase
          .from('cobrancas_avulsas')
          .select('*')
          .eq('devedor_id', cliente.id)
          .or('lixo.is.null,lixo.eq.false')
          .order('created_at', { ascending: false }),

        // Logs de mensagens enviadas para este cliente — só a contagem e a
        // última, sem baixar o histórico inteiro.
        // Sem filtro de status isso contava falha como contato: com 26% de falha
        // na base, "último contato" apontava para uma mensagem que o aluno nunca
        // recebeu. `falha_classe = 'nao_falha'` entra porque É entrega — JID
        // canônico BR sem o 9, que o guard do n8n acusa errado
        // (ver docs/fix-guard-jid-n8n.md).
        supabase
          .from('logs_mensagens')
          .select('enviado_em', { count: 'exact' })
          .eq('devedor_id', cliente.id)
          .or('status.eq.enviado,falha_classe.eq.nao_falha')
          .order('enviado_em', { ascending: false })
          .limit(1),

        // Presenças do aluno
        supabase
          .from('presencas')
          .select('*, grade_horarios(horario, descricao, dia_semana), aulas(horario, descricao, dia_semana)')
          .eq('devedor_id', cliente.id)
          .order('data', { ascending: false })
          .limit(50)
      ])

      if (fichaAbertaRef.current !== cliente.id) return
      if (mensalidadesRes.error) throw mensalidadesRes.error

      // Calcular estatísticas
      const mensalidades = mensalidadesRes.data || []
      const totalMensalidades = mensalidades.length
      const mensalidadesPagas = mensalidades.filter(m => m.status === 'pago').length
      const valorDevido = mensalidades
        .filter(m => m.status === 'pendente' || m.status === 'atrasado')
        .reduce((total, m) => total + parseFloat(m.valor || 0), 0)

      const valorPago = mensalidades
        .filter(m => m.status === 'pago')
        .reduce((total, m) => total + parseFloat(m.valor || 0), 0)

      const estaAtrasada = (m) => {
        if (m.status === 'pago') return false
        const vencimento = new Date(m.data_vencimento)
        vencimento.setHours(0, 0, 0, 0)
        return vencimento < hoje
      }
      const mensalidadesAtrasadas = mensalidades.filter(estaAtrasada).length
      const valorAtrasado = mensalidades
        .filter(estaAtrasada)
        .reduce((total, m) => total + parseFloat(m.valor || 0), 0)

      const parcelasPendentes = totalMensalidades - mensalidadesPagas

      // Vendas avulsas entram nos totais financeiros do aluno (separadas das parcelas)
      const avulsas = avulsasRes.data || []
      const avulsaEmAberto = (a) => a.status !== 'pago' && a.status !== 'cancelado'
      const avulsaAtrasada = (a) => {
        if (!avulsaEmAberto(a) || !a.data_vencimento) return false
        const v = new Date(a.data_vencimento)
        v.setHours(0, 0, 0, 0)
        return v < hoje
      }
      const avulsasValorPago = avulsas.filter(a => a.status === 'pago').reduce((t, a) => t + parseFloat(a.valor || 0), 0)
      const avulsasValorDevido = avulsas.filter(avulsaEmAberto).reduce((t, a) => t + parseFloat(a.valor || 0), 0)
      const avulsasValorAtrasado = avulsas.filter(avulsaAtrasada).reduce((t, a) => t + parseFloat(a.valor || 0), 0)

      const totalMensagensEnviadas = logsRes.count || 0
      const ultimoContato = logsRes.data?.[0]?.enviado_em || null

      // Presenças: se o join com grade/aulas falhar, cai pra consulta simples
      let presencas = presencasRes.data || []
      if (presencasRes.error) {
        const { data: presencasFallback } = await supabase
          .from('presencas')
          .select('*')
          .eq('devedor_id', cliente.id)
          .order('data', { ascending: false })
          .limit(50)
        if (fichaAbertaRef.current !== cliente.id) return
        presencas = presencasFallback || []
      }

      setCobrancasAvulsasCliente(avulsas)
      setPresencasAluno(presencas)
      setMensalidadesCliente(ordenarMensalidadesCliente(mensalidades))
      setClienteSelecionado(prev => (prev?.id === cliente.id ? {
        ...prev,
        totalMensalidades,
        mensalidadesPagas,
        valorDevido: valorDevido + avulsasValorDevido,
        valorPago: valorPago + avulsasValorPago,
        mensalidadesAtrasadas,
        valorAtrasado: valorAtrasado + avulsasValorAtrasado,
        parcelasPendentes,
        totalMensagensEnviadas,
        ultimoContato
      } : prev))
    } catch (error) {
      console.error('Erro ao abrir ficha do cliente:', error)
      showToast('Erro ao carregar dados do aluno', 'error')
    }
  }

  const handleSalvarEdicao = async () => {
    if (menorEdit) {
      if (!responsavelNomeEdit.trim() || !responsavelTelefoneEdit.trim()) {
        showToast('Preencha nome e telefone do responsável', 'warning')
        return
      }
      if (!validarTelefone(responsavelTelefoneEdit)) {
        showToast('Telefone do responsável inválido. Use o formato (XX) XXXXX-XXXX', 'warning')
        return
      }
    }

    // Aluno menor: o contato do aluno é o do responsável (mesma regra do cadastro)
    const telefoneFinal = menorEdit ? responsavelTelefoneEdit.trim() : telefoneEdit.trim()

    if (!nomeEdit.trim() || !telefoneFinal) {
      showToast('Preencha nome e telefone', 'warning')
      return
    }

    // Validar telefone
    if (!validarTelefone(telefoneFinal)) {
      showToast('Telefone inválido. Use o formato (XX) XXXXX-XXXX', 'warning')
      return
    }

    // Validar CPF se preenchido
    if (cpfEdit.trim() && !validarCPF(cpfEdit)) {
      showToast('CPF inválido', 'warning')
      return
    }

    if (!userId) return

    try {
      // Verificar se já existe outro cliente com o mesmo telefone
      // Permite duplicata quando o aluno tem responsável (telefone é do responsável)
      // Ficha de menor (com responsável) não "ocupa" o número: o pai/mãe pode ter ficha própria
      if (!menorEdit) {
        const telefoneFormatado = telefoneFinal.replace(/\D/g, '')
        const duplicado = clientes.find(c =>
          c.id !== clienteSelecionado.id &&
          !c.responsavel_telefone?.trim() &&
          c.telefone?.replace(/\D/g, '') === telefoneFormatado
        )

        if (duplicado) {
          showToast(`Já existe um aluno com este telefone (${duplicado.nome})`, 'warning')
          return
        }
      }

      const { error } = await supabase
        .from('devedores')
        .update({
          nome: nomeEdit.trim(),
          telefone: telefoneFinal,
          cpf: cpfEdit.trim() || null,
          data_nascimento: dataNascimentoEdit || null,
          email: emailEdit.trim() || null,
          // Toggle desligado = sem responsável (igual ao modal)
          responsavel_nome: menorEdit ? (responsavelNomeEdit.trim() || null) : null,
          responsavel_telefone: menorEdit ? (responsavelTelefoneEdit.trim() || null) : null,
          tags: tagsEdit.length > 0 ? tagsEdit : null,
          cep: cepEdit.trim() || null,
          endereco: enderecoEdit.trim() || null,
          numero: numeroEnderecoEdit.trim() || null,
          complemento: complementoEdit.trim() || null,
          bairro: bairroEdit.trim() || null,
          cidade: cidadeEdit.trim() || null,
          estado: estadoEdit.trim() || null
        })
        .eq('id', clienteSelecionado.id)

      if (error) throw error

      showToast('Aluno atualizado com sucesso!', 'success')

      // Se telefone mudou ou não tem foto, tentar puxar do WhatsApp (fire-and-forget)
      const telefoneMudou = telefoneFinal !== clienteSelecionado.telefone
      if ((telefoneMudou || !clienteSelecionado.foto_url) && telefoneFinal) {
        whatsappService.buscarFotoPerfil(telefoneFinal).then(async (fotoUrl) => {
          if (fotoUrl) {
            await supabase.from('devedores').update({ foto_url: fotoUrl }).eq('id', clienteSelecionado.id)
            carregarClientes()
          }
        }).catch(() => {})
      }

      setMostrarModal(false)
      carregarClientes()
    } catch (error) {
      showToast('Erro ao atualizar aluno: ' + error.message, 'error')
    }
  }

  // Baixa de mensalidade não acontece mais aqui: o histórico da ficha é só leitura
  // e as baixas são dadas no /financeiro (uma porta só, sem replicar ação).

  const handleExcluirCliente = (cliente, event) => {
    event.stopPropagation()
    setConfirmDelete({ show: true, cliente })
  }

  const confirmarExclusao = async () => {
    const cliente = confirmDelete.cliente
    if (!cliente) return

    try {
      const agoraISO = new Date().toISOString()

      // As mensalidades em aberto vão junto SEMPRE. Antes isso dependia do
      // checkbox, que nem chegava a aparecer quando a exclusão saía da lista
      // (totalMensalidades só é calculado ao abrir a ficha) — a parcela órfã
      // continuava no Financeiro e o cron gerava a do mês seguinte em cima
      // dela, indefinidamente (caso Chalana SD / AG nataçao, 17/06/2026).
      const { error: pendentesError } = await supabase
        .from('mensalidades')
        .update({ lixo: true, deletado_em: agoraISO })
        .eq('devedor_id', cliente.id)
        .eq('status', 'pendente')
        .or('lixo.is.null,lixo.eq.false')

      if (pendentesError) throw pendentesError

      // O checkbox decide só o histórico pago: apagar isso tira receita já
      // recebida dos relatórios do mês, então continua sendo escolha explícita.
      if (excluirMensalidades) {
        await supabase
          .from('mensalidades')
          .update({ lixo: true, deletado_em: agoraISO })
          .eq('devedor_id', cliente.id)
          .eq('status', 'pago')
          .or('lixo.is.null,lixo.eq.false')
      }

      // Soft delete: marcar cliente como lixo = true. `assinatura_ativa` cai
      // junto porque é ela que o cron de geração e as views de cobrança olham —
      // a exclusão não desligava a assinatura, então o aluno seguia elegível.
      const { error: clienteError } = await supabase
        .from('devedores')
        .update({
          lixo: true,
          assinatura_ativa: false,
          deletado_em: agoraISO
        })
        .eq('id', cliente.id)

      if (clienteError) throw clienteError

      // Limpar TODA a presença do aluno na Agenda — senão sobram vínculos
      // órfãos apontando pra um devedor em lixo (aparecem como perfil deletado).
      // Presenças históricas (tabela `presencas`) continuam preservadas.
      await Promise.all([
        // turmas fixas (roster recorrente)
        supabase.from('aulas_fixos').delete().eq('devedor_id', cliente.id),
        // agendamentos online confirmados (avulsos, datados no futuro/passado)
        supabase.from('agendamentos').delete().eq('devedor_id', cliente.id).eq('status', 'confirmado'),
        // aulas individuais (slot próprio do aluno) — desativa em vez de apagar
        supabase.from('aulas').update({ ativo: false }).eq('devedor_id', cliente.id)
      ])

      const mensagem = excluirMensalidades
        ? 'Aluno e mensalidades excluídos com sucesso!'
        : 'Aluno excluído com sucesso!'
      showToast(mensagem, 'success')

      // Fechar o modal de detalhes do cliente
      setMostrarModal(false)
      setClienteSelecionado(null)

      // Fechar o modal de confirmação e resetar checkbox
      setConfirmDelete({ show: false, cliente: null })
      setExcluirMensalidades(false)

      // Recarregar lista de clientes
      carregarClientes()
    } catch (error) {
      showToast('Erro ao excluir aluno: ' + error.message, 'error')
    }
  }

  const handleAlterarAssinatura = (clienteId, novoStatus) => {
    // Se está tentando ativar a assinatura, sempre abrir modal com datas
    if (novoStatus) {
      const cliente = clientes.find(c => c.id === clienteId) || clienteSelecionado
      const hoje = new Date()
      setDataInicioAssinaturaModal(hoje.toISOString().split('T')[0])
      const vencimento = new Date(hoje)
      vencimento.setDate(vencimento.getDate() + 30)
      setDataVencimentoAssinaturaModal(vencimento.toISOString().split('T')[0])
      // Pré-selecionar plano se já tiver
      setPlanoParaAtivar(cliente?.plano_id || '')
      setMostrarModalSelecionarPlano({ show: true, clienteId })
      return
    }
    // Se está desativando, mostrar confirmação normal
    setConfirmAssinatura({ show: true, clienteId, novoStatus })
  }

  // Só a próxima parcela ainda não vencida: vencida é período já usado no plano
  // antigo, e trocar o valor dela cobraria o plano novo retroativamente.
  const carregarMensalidadeAbertaTroca = async (clienteId) => {
    setMensalidadeAbertaTroca(null)
    setMensalidadeProximaTroca(null)
    setAplicarValorNaAberta(true)
    const [{ data }, { data: proxima }] = await Promise.all([
      queryMensalidadesAtivas('id, valor, data_vencimento')
        .eq('devedor_id', clienteId)
        .eq('status', 'pendente')
        .eq('is_mensalidade', true)
        .gte('data_vencimento', hojeISO())
        .order('data_vencimento', { ascending: true })
        .limit(1),
      queryMensalidadesAtivas('id, data_vencimento')
        .eq('devedor_id', clienteId)
        .eq('status', 'pendente')
        .eq('is_mensalidade', true)
        .order('data_vencimento', { ascending: true })
        .limit(1)
    ])
    setMensalidadeAbertaTroca(data?.[0] || null)
    const prox = proxima?.[0] || null
    setMensalidadeProximaTroca(prox)
    // O campo de vencimento passa a mostrar a data real da próxima mensalidade
    // (antes mostrava hoje + 30 e era ignorado quando já havia uma em aberto)
    if (prox) setDataVencimentoAssinaturaModal(prox.data_vencimento)
  }

  const fecharModalSelecionarPlano = () => {
    setMostrarModalSelecionarPlano({ show: false, clienteId: null })
    setPlanoParaAtivar('')
    setDataInicioAssinaturaModal('')
    setDataVencimentoAssinaturaModal('')
    setMensalidadeAbertaTroca(null)
    setMensalidadeProximaTroca(null)
  }

  const confirmarAtivarAssinaturaComPlano = async () => {
    const { clienteId, alterar } = mostrarModalSelecionarPlano
    if (!clienteId || !planoParaAtivar || !dataInicioAssinaturaModal || !dataVencimentoAssinaturaModal) {
      showToast('Selecione um plano, data de início e data de vencimento', 'warning')
      return
    }

    if (!userId) return

    try {
      const plano = planos.find(p => p.id === planoParaAtivar)

      if (!plano) {
        showToast('Plano não encontrado', 'error')
        return
      }

      // Atualizar o cliente com o plano e ativar a assinatura
      // Ativar plano pago encerra a bolsa
      const updateData = {
        assinatura_ativa: true,
        bolsista: false,
        plano_id: planoParaAtivar
      }

      // Se for plano tipo pacote, setar créditos de aulas
      if (plano.tipo === 'pacote' && plano.numero_aulas) {
        updateData.aulas_restantes = plano.numero_aulas
        updateData.aulas_total = plano.numero_aulas
      } else {
        updateData.aulas_restantes = null
        updateData.aulas_total = null
      }

      const { error } = await supabase
        .from('devedores')
        .update(updateData)
        .eq('id', clienteId)

      if (error) throw error

      // Troca de plano: leva o valor novo pra parcela em aberto, se a escola marcou.
      // A cobrança Asaas antiga (se houver) é substituída pelo portal-pagar quando
      // o valor dela não bate mais com o da mensalidade.
      const novoValor = parseFloat(plano.valor)
      if (alterar && aplicarValorNaAberta && mensalidadeAbertaTroca && plano.tipo !== 'pacote' &&
          Math.abs(parseFloat(mensalidadeAbertaTroca.valor) - novoValor) >= 0.01) {
        const { error: erroValor } = await supabase
          .from('mensalidades')
          .update({ valor: novoValor })
          .eq('id', mensalidadeAbertaTroca.id)
          .eq('status', 'pendente')

        if (erroValor) {
          console.error('Erro ao atualizar mensalidade em aberto:', erroValor)
          showToast('Plano alterado, mas houve erro ao atualizar a mensalidade em aberto', 'warning')
        } else {
          await supabase.from('log_auditoria').insert({
            user_id: userId,
            devedor_id: clienteId,
            acao: 'mensalidade_valor_troca_plano',
            campo: 'valor',
            valor_anterior: String(mensalidadeAbertaTroca.valor),
            valor_novo: String(novoValor),
            detalhes: `Troca para o plano ${plano.nome} aplicada na mensalidade de ${mensalidadeAbertaTroca.data_vencimento}`
          }).then(() => {}).catch(e => console.error('Erro log auditoria:', e))
          showToast(`Plano alterado e mensalidade em aberto atualizada para R$ ${formatCurrency(novoValor)}`, 'success')
        }
      } else if (alterar && plano.tipo !== 'pacote') {
        showToast(aplicarValorNaAberta && mensalidadeAbertaTroca
          ? 'Plano alterado!'
          : 'Plano alterado! O novo valor vale a partir da próxima mensalidade gerada.', 'success')
      }

      // Troca de plano com data nova: move a próxima mensalidade em aberto. As
      // seguintes nascem dela (gerar_proximas_mensalidades soma o ciclo à última),
      // então o dia novo vale daqui pra frente. Os avisos da régua voltam a valer
      // para a data nova (senão "3 dias antes" já enviado travaria o lembrete).
      if (alterar && mensalidadeProximaTroca &&
          dataVencimentoAssinaturaModal !== mensalidadeProximaTroca.data_vencimento) {
        const { error: erroData } = await supabase
          .from('mensalidades')
          .update({
            data_vencimento: dataVencimentoAssinaturaModal,
            enviado_3dias: false,
            enviado_no_dia: false,
            enviado_3dias_depois: false
          })
          .eq('id', mensalidadeProximaTroca.id)
          .eq('status', 'pendente')

        if (erroData) {
          console.error('Erro ao mudar vencimento da próxima mensalidade:', erroData)
          showToast('Plano salvo, mas houve erro ao mudar a data da próxima mensalidade', 'warning')
        } else {
          const [a, m, d] = dataVencimentoAssinaturaModal.split('-')
          await supabase.from('log_auditoria').insert({
            user_id: userId,
            devedor_id: clienteId,
            acao: 'mensalidade_vencimento_troca_plano',
            campo: 'data_vencimento',
            valor_anterior: mensalidadeProximaTroca.data_vencimento,
            valor_novo: dataVencimentoAssinaturaModal,
            detalhes: 'Vencimento da próxima mensalidade alterado no Alterar plano'
          }).then(() => {}).catch(e => console.error('Erro log auditoria:', e))
          showToast(`Próxima mensalidade agora vence em ${d}/${m}/${a}`, 'success')
        }
      }

      // Verificar se já existe mensalidade pendente para não duplicar
      if (plano.tipo !== 'pacote') {
        const { data: existentes } = await queryMensalidadesAtivas('id')
          .eq('devedor_id', clienteId)
          .eq('status', 'pendente')
          .eq('is_mensalidade', true)
          .limit(1)

        if (!existentes || existentes.length === 0) {
          const { error: mensalidadeError } = await supabase
            .from('mensalidades')
            .insert({
              user_id: userId,
              devedor_id: clienteId,
              valor: parseFloat(plano.valor),
              data_vencimento: dataVencimentoAssinaturaModal,
              status: 'pendente',
              is_mensalidade: true,
              numero_mensalidade: 1
            })

          if (mensalidadeError) {
            console.error('Erro ao criar mensalidade:', mensalidadeError)
            showToast('Assinatura ativada, mas houve erro ao criar mensalidade', 'warning')
          } else {
            showToast('Assinatura ativada e primeira mensalidade criada!', 'success')
          }
        } else if (!alterar) {
          showToast('Assinatura ativada! Ja existe mensalidade pendente.', 'success')
        }
      } else {
        showToast('Assinatura ativada com plano pacote!', 'success')
      }

      // Log de auditoria
      await supabase.from('log_auditoria').insert({
        user_id: userId,
        devedor_id: clienteId,
        acao: 'assinatura_ativada',
        campo: 'assinatura_ativa',
        valor_anterior: 'false',
        valor_novo: 'true',
        detalhes: `Ativada com plano: ${plano.nome}`
      }).then(() => {}).catch(e => console.error('Erro log auditoria:', e))

      // Atualizar cliente selecionado se existir
      if (clienteSelecionado?.id === clienteId) {
        setClienteSelecionado(prev => ({
          ...prev,
          assinatura_ativa: true,
          bolsista: false,
          plano_id: planoParaAtivar,
          plano_nome: plano?.nome,
          aulas_restantes: plano.tipo === 'pacote' ? plano.numero_aulas : prev.aulas_restantes,
          aulas_total: plano.tipo === 'pacote' ? plano.numero_aulas : prev.aulas_total
        }))
      }

      // Recarregar lista de clientes e mensalidades
      await carregarClientes()
      if (clienteSelecionado?.id === clienteId) {
        await carregarMensalidadesCliente(clienteId)
      }
    } catch (error) {
      console.error('Erro ao ativar assinatura:', error)
      showToast('Erro ao ativar assinatura: ' + error.message, 'error')
    } finally {
      fecharModalSelecionarPlano()
    }
  }

  const confirmarAlteracaoAssinatura = async () => {
    const { clienteId, novoStatus } = confirmAssinatura
    if (!clienteId) return

    try {
      const { error } = await supabase
        .from('devedores')
        .update({ assinatura_ativa: novoStatus })
        .eq('id', clienteId)

      if (error) throw error

      // Log de auditoria
      await supabase.from('log_auditoria').insert({
        user_id: userId,
        devedor_id: clienteId,
        acao: novoStatus ? 'assinatura_ativada' : 'assinatura_desativada',
        campo: 'assinatura_ativa',
        valor_anterior: String(!novoStatus),
        valor_novo: String(novoStatus),
        detalhes: `Assinatura ${novoStatus ? 'ativada' : 'desativada'} manualmente`
      }).then(() => {}).catch(e => console.error('Erro log auditoria:', e))

      showToast(
        novoStatus ? 'Assinatura ativada com sucesso!' : 'Assinatura desativada!',
        'success'
      )

      // Atualizar cliente selecionado se existir
      if (clienteSelecionado?.id === clienteId) {
        setClienteSelecionado(prev => ({ ...prev, assinatura_ativa: novoStatus }))
      }

      // Recarregar lista de clientes
      await carregarClientes()
    } catch (error) {
      console.error('Erro ao alterar assinatura:', error)
      showToast('Erro ao alterar assinatura: ' + error.message, 'error')
    } finally {
      setConfirmAssinatura({ show: false, clienteId: null, novoStatus: false })
    }
  }

  // Bolsa integral: o aluno fica sem plano e com assinatura desligada — é isso
  // que o cron de geração e as views da fila de mensagens olham, então nada é
  // gerado nem cobrado. Ao virar bolsista, as pendentes vão pra lixeira (senão
  // ficam "atrasadas" e contam como inadimplência). As pagas ficam no histórico.
  const confirmarAlteracaoBolsista = async () => {
    const { clienteId, novoStatus } = confirmBolsista
    if (!clienteId || !userId) return

    try {
      const updateData = novoStatus
        ? { bolsista: true, assinatura_ativa: false, plano_id: null, aulas_restantes: null, aulas_total: null }
        : { bolsista: false }

      const { error } = await supabase
        .from('devedores')
        .update(updateData)
        .eq('id', clienteId)

      if (error) throw error

      if (novoStatus) {
        const { error: pendentesError } = await supabase
          .from('mensalidades')
          .update({ lixo: true, deletado_em: new Date().toISOString() })
          .eq('devedor_id', clienteId)
          .eq('status', 'pendente')
          .or('lixo.is.null,lixo.eq.false')
        if (pendentesError) console.error('Erro ao remover pendentes do bolsista:', pendentesError)
      }

      await supabase.from('log_auditoria').insert({
        user_id: userId,
        devedor_id: clienteId,
        acao: novoStatus ? 'bolsa_ativada' : 'bolsa_removida',
        campo: 'bolsista',
        valor_anterior: String(!novoStatus),
        valor_novo: String(novoStatus),
        detalhes: novoStatus ? 'Marcado como bolsista (bolsa integral)' : 'Bolsa removida'
      }).then(() => {}).catch(e => console.error('Erro log auditoria:', e))

      showToast(
        novoStatus ? 'Aluno marcado como bolsista — não será cobrado' : 'Bolsa removida. Ative um plano para voltar a cobrar.',
        'success'
      )

      if (clienteSelecionado?.id === clienteId) {
        setClienteSelecionado(prev => ({ ...prev, ...updateData, ...(novoStatus ? { plano_nome: null } : {}) }))
      }

      await carregarClientes()
      if (clienteSelecionado?.id === clienteId) {
        await carregarMensalidadesCliente(clienteId)
      }
    } catch (error) {
      console.error('Erro ao alterar bolsa:', error)
      showToast('Erro ao alterar bolsa: ' + error.message, 'error')
    } finally {
      setConfirmBolsista({ show: false, clienteId: null, novoStatus: false })
    }
  }

  const formatarTelefone = (value) => {
    const numbers = value.replace(/\D/g, '')
    if (numbers.length <= 11) {
      return numbers
        .replace(/^(\d{2})(\d)/, '($1) $2')
        .replace(/(\d{5})(\d)/, '$1-$2')
    }
    return value
  }

  const formatarCpfCnpj = (value) => {
    const numeros = value.replace(/\D/g, '')
    if (numeros.length <= 11) {
      // CPF: 000.000.000-00
      if (numeros.length <= 3) return numeros
      if (numeros.length <= 6) return numeros.replace(/(\d{3})(\d+)/, '$1.$2')
      if (numeros.length <= 9) return numeros.replace(/(\d{3})(\d{3})(\d+)/, '$1.$2.$3')
      return numeros.replace(/(\d{3})(\d{3})(\d{3})(\d+)/, '$1.$2.$3-$4')
    } else {
      // CNPJ: 00.000.000/0000-00
      if (numeros.length <= 2) return numeros
      if (numeros.length <= 5) return numeros.replace(/(\d{2})(\d+)/, '$1.$2')
      if (numeros.length <= 8) return numeros.replace(/(\d{2})(\d{3})(\d+)/, '$1.$2.$3')
      if (numeros.length <= 12) return numeros.replace(/(\d{2})(\d{3})(\d{3})(\d+)/, '$1.$2.$3/$4')
      return numeros.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d+)/, '$1.$2.$3/$4-$5').slice(0, 18)
    }
  }

  const formatarCep = (value) => {
    const numeros = value.replace(/\D/g, '').slice(0, 8)
    if (numeros.length <= 5) return numeros
    return numeros.replace(/(\d{5})(\d+)/, '$1-$2')
  }

  const buscarCep = async (cep, contexto) => {
    const apenasNumeros = cep.replace(/\D/g, '')
    if (apenasNumeros.length !== 8) return

    const setBuscando = contexto === 'edit' ? setBuscandoCepEdit : setBuscandoCepNovo
    setBuscando(true)
    try {
      const resp = await fetch(`https://viacep.com.br/ws/${apenasNumeros}/json/`)
      const data = await resp.json()
      if (data.erro) {
        showToast('CEP não encontrado', 'warning')
        return
      }
      if (contexto === 'edit') {
        setEnderecoEdit(data.logradouro || '')
        setBairroEdit(data.bairro || '')
        setCidadeEdit(data.localidade || '')
        setEstadoEdit(data.uf || '')
      } else {
        setNovoClienteEndereco(data.logradouro || '')
        setNovoClienteBairro(data.bairro || '')
        setNovoClienteCidade(data.localidade || '')
        setNovoClienteEstado(data.uf || '')
      }
    } catch {
      showToast('Erro ao buscar CEP', 'error')
    } finally {
      setBuscando(false)
    }
  }

  const handleMensalidadeClick = async (cliente, event) => {
    event.stopPropagation()

    if (!cliente.proxima_mensalidade) return

    try {
      // Buscar a mensalidade do cliente
      const { data: mensalidade, error } = await queryMensalidadesAtivas('*')
        .eq('devedor_id', cliente.id)
        .eq('data_vencimento', cliente.proxima_mensalidade)
        .single()

      if (error) throw error

      // Calcular status
      let statusCalculado = mensalidade.status
      if (statusCalculado === 'pendente') {
        const hoje = new Date()
        hoje.setHours(0, 0, 0, 0)
        const vencimento = new Date(mensalidade.data_vencimento)
        vencimento.setHours(0, 0, 0, 0)
        statusCalculado = vencimento < hoje ? 'atrasado' : 'aberto'
      }

      setMensalidadeSelecionada({ ...mensalidade, statusCalculado })
      setClienteMensalidade(cliente)
      setMostrarModalMensalidade(true)
    } catch (error) {
      console.error('Erro ao carregar mensalidade:', error)
      showToast('Erro ao carregar detalhes da mensalidade', 'error')
    }
  }

  const handleCriarPlanoRapido = async () => {
    if (!novoPlanoNome.trim() || !novoPlanoValor || parseFloat(novoPlanoValor) <= 0) {
      showToast('Preencha o nome e valor do plano', 'warning')
      return
    }

    if (novoPlanoTipo === 'pacote' && (!novoPlanoNumeroAulas || parseInt(novoPlanoNumeroAulas) <= 0)) {
      showToast('Preencha o número de aulas do pacote', 'warning')
      return
    }

    if (!userId) return

    try {
      const { data, error } = await supabase.from('planos').insert({
        user_id: userId,
        nome: novoPlanoNome.trim(),
        valor: parseFloat(novoPlanoValor),
        ciclo_cobranca: novoPlanoTipo === 'pacote' ? 'mensal' : novoPlanoCiclo,
        descricao: novoPlanoDescricao.trim() || null,
        tipo: novoPlanoTipo,
        numero_aulas: novoPlanoTipo === 'pacote' ? parseInt(novoPlanoNumeroAulas) : null,
        ativo: true
      }).select()

      if (error) throw error

      showToast('Plano criado com sucesso!', 'success')
      setMostrarModalCriarPlano(false)
      setNovoPlanoNome('')
      setNovoPlanoValor('')
      setNovoPlanoCiclo('mensal')
      setNovoPlanoDescricao('')
      setNovoPlanoTipo('recorrente')
      setNovoPlanoNumeroAulas('')

      // Recarregar planos e selecionar o recém-criado
      await carregarPlanos()
      if (data && data.length > 0) {
        setPlanoSelecionado(data[0].id)
      }
    } catch (error) {
      console.error('Erro ao criar plano:', error)
      showToast('Erro ao criar plano: ' + error.message, 'error')
    }
  }

  // Aprovar cadastro pendente: abre o modal de Novo aluno com a ficha que o
  // aluno preencheu. O professor revisa, escolhe plano e vencimento e salva.
  const abrirAprovacao = (p) => {
    const temResp = !!p.responsavel_nome
    setAprovandoDevedor(p)
    setErroModalNovoCliente('')
    setNovoClienteNome(p.nome || '')
    setNovoClienteTelefone(temResp ? '' : formatarTelefone(p.telefone || ''))
    setNovoClienteCpf(p.cpf ? formatarCpfCnpj(p.cpf) : '')
    setNovoClienteDataNascimento(p.data_nascimento || '')
    setNovoClienteEmail(p.email || '')
    setNovoClienteResponsavelNome(p.responsavel_nome || '')
    setNovoClienteResponsavelTelefone(temResp ? formatarTelefone(p.responsavel_telefone || p.telefone || '') : '')
    setNovoClienteTags(p.tags || [])
    setNovoClienteCep(p.cep || ''); setNovoClienteEndereco(p.endereco || ''); setNovoClienteNumero(p.numero || '')
    setNovoClienteComplemento(p.complemento || ''); setNovoClienteBairro(p.bairro || '')
    setNovoClienteCidade(p.cidade || ''); setNovoClienteEstado(p.estado || '')
    // Abre nos Dados: o professor revisa o que o aluno preencheu e completa
    // o que faltar (tags, endereço) antes de escolher o plano
    setTemResponsavel(temResp); setStepCadastro(1)
    setCriarAssinatura(true); setNovoClienteBolsista(false); setDataInicioAssinatura(''); setDataVencimentoAssinatura('')
    setPlanoSelecionado(''); setEnviarBoasVindas(true)
    setMostrarEdicaoBoasVindas(false); setMensagemBoasVindasCustom('')
    setMostrarModalNovoCliente(true)
  }

  const handleCriarCliente = async () => {
    if (salvandoCliente) return
    setErroModalNovoCliente('')

    // Validar campos obrigatórios
    if (temResponsavel) {
      if (!novoClienteNome.trim() || !novoClienteResponsavelNome.trim() || !novoClienteResponsavelTelefone.trim()) {
        setErroModalNovoCliente('Preencha nome do aluno, nome e telefone do responsável')
        return
      }
      if (!validarTelefone(novoClienteResponsavelTelefone)) {
        setErroModalNovoCliente('Telefone do responsável inválido. Use o formato (XX) XXXXX-XXXX')
        return
      }
    } else {
      if (!novoClienteNome.trim() || !novoClienteTelefone.trim()) {
        setErroModalNovoCliente('Preencha nome e telefone')
        return
      }
      if (!validarTelefone(novoClienteTelefone)) {
        setErroModalNovoCliente('Telefone inválido. Use o formato (XX) XXXXX-XXXX')
        return
      }
    }

    // Validar CPF apenas se preenchido (opcional no cadastro)
    if (novoClienteCpf.trim() && !validarCPF(novoClienteCpf)) {
      setErroModalNovoCliente('CPF inválido')
      return
    }

    if (criarAssinatura && (!dataInicioAssinatura || !dataVencimentoAssinatura || !planoSelecionado)) {
      setErroModalNovoCliente('Preencha a data de início, data de vencimento e selecione um plano')
      return
    }

    // Verificar limite de clientes do plano (assinatura ativa e bolsistas contam)
    const clientesAtivos = clientes.filter(c => (c.assinatura_ativa || c.bolsista) && !c.deleted_at).length
    if (planoConhecido && clientesAtivos >= limiteClientes) {
      setErroModalNovoCliente(`Limite de ${limiteClientes} alunos ativos atingido no plano ${plano?.toUpperCase() || 'atual'}. Faça upgrade para adicionar mais alunos.`)
      return
    }

    if (!userId) return

    setSalvandoCliente(true)
    try {
      // Definir telefone principal: se tem responsável, usa o do responsável
      const telefoneParaSalvar = temResponsavel ? novoClienteResponsavelTelefone.trim() : novoClienteTelefone.trim()

      // Verificar se já existe cliente com o mesmo telefone
      // Permite duplicata quando o aluno tem responsável (telefone é do responsável)
      // Ficha de menor (com responsável) não "ocupa" o número: o pai/mãe pode ter ficha própria
      if (!temResponsavel) {
        const telefoneFormatado = telefoneParaSalvar.replace(/\D/g, '')
        const duplicado = clientes.find(c =>
          !c.responsavel_telefone?.trim() &&
          c.telefone?.replace(/\D/g, '') === telefoneFormatado
        )

        if (duplicado) {
          setErroModalNovoCliente(`Já existe um aluno com este telefone (${duplicado.nome})`)
          return
        }
      }

      // Criar cliente — ou, na aprovação de cadastro, promover o pendente
      const dadosAluno = {
        nome: novoClienteNome.trim(),
        telefone: telefoneParaSalvar,
        cpf: novoClienteCpf.trim() || null,
        data_nascimento: novoClienteDataNascimento || null,
        email: novoClienteEmail.trim() || null,
        responsavel_nome: novoClienteResponsavelNome.trim() || null,
        responsavel_telefone: novoClienteResponsavelTelefone.trim() || null,
        cep: novoClienteCep.trim() || null,
        endereco: novoClienteEndereco.trim() || null,
        numero: novoClienteNumero.trim() || null,
        complemento: novoClienteComplemento.trim() || null,
        bairro: novoClienteBairro.trim() || null,
        cidade: novoClienteCidade.trim() || null,
        estado: novoClienteEstado.trim() || null,
        assinatura_ativa: criarAssinatura,
        bolsista: novoClienteBolsista,
        plano_id: criarAssinatura ? planoSelecionado : null,
        aulas_restantes: criarAssinatura && planos.find(p => p.id === planoSelecionado)?.tipo === 'pacote' ? planos.find(p => p.id === planoSelecionado)?.numero_aulas : null,
        aulas_total: criarAssinatura && planos.find(p => p.id === planoSelecionado)?.tipo === 'pacote' ? planos.find(p => p.id === planoSelecionado)?.numero_aulas : null,
        tags: novoClienteTags.length > 0 ? novoClienteTags : null
      }

      const { data: clienteData, error: clienteError } = aprovandoDevedor
        ? await supabase
          .from('devedores')
          .update({ ...dadosAluno, experimental: false })
          .eq('id', aprovandoDevedor.id)
          .select()
        : await supabase
          .from('devedores')
          .insert({
            ...dadosAluno,
            user_id: userId,
            valor_devido: 0,
            data_vencimento: new Date().toISOString().split('T')[0],
            status: 'pendente',
            portal_token: crypto.randomUUID().replace(/-/g, '')
          })
          .select()

      if (clienteError) throw clienteError

      // Aprovado: o lead do CRM (experimental do agendamento) vira convertido,
      // igual à conversão feita pelo próprio CRM
      if (aprovandoDevedor) {
        await supabase.from('leads').update({ status: 'convertido' }).eq('convertido_em_devedor_id', aprovandoDevedor.id)
      }

      // Se criar assinatura, criar primeira mensalidade
      if (criarAssinatura && clienteData && clienteData.length > 0) {
        const planoEncontrado = planos.find(p => p.id === planoSelecionado)
        if (!planoEncontrado) {
          showToast('Plano não encontrado', 'error')
          return
        }

        // Usar data de vencimento definida pelo usuário
        const { error: mensalidadeError } = await supabase
          .from('mensalidades')
          .insert({
            user_id: userId,
            devedor_id: clienteData[0].id,
            valor: planoEncontrado.valor,
            data_vencimento: dataVencimentoAssinatura,
            status: 'pendente',
            is_mensalidade: true,
            numero_mensalidade: 1
          })

        if (mensalidadeError) throw mensalidadeError
      }

      // Tentar puxar foto do WhatsApp (fire-and-forget, uma vez só)
      if (clienteData && clienteData.length > 0) {
        whatsappService.buscarFotoPerfil(novoClienteTelefone.trim()).then(async (fotoUrl) => {
          if (fotoUrl) {
            await supabase.from('devedores').update({ foto_url: fotoUrl }).eq('id', clienteData[0].id)
          }
        }).catch(() => {})
      }

      // Enviar mensagem de boas-vindas se opção estiver ativa
      if (enviarBoasVindas && clienteData && clienteData.length > 0) {
        try {
          // Verificar se WhatsApp está conectado
          const statusWhatsApp = await whatsappService.verificarStatus()

          if (statusWhatsApp.conectado) {
            // Buscar nome da empresa
            const { data: usuarioData } = await supabase
              .from('usuarios')
              .select('nome_empresa')
              .eq('id', userId)
              .maybeSingle()

            const nomeEmpresa = usuarioData?.nome_empresa || 'nossa empresa'
            const primeiroNomeAluno = novoClienteNome.trim().split(' ')[0]
            const primeiroNomeResp = (novoClienteResponsavelNome || '').trim().split(' ')[0]
            // {{nomeCliente}} / {{nomeAluno}}: nome do responsável quando há um
            // cadastrado, senão o nome do próprio aluno (fallback automático).
            // {{nomeResponsavel}}: responsável se houver, senão vazio (uso explícito).
            const primeiroNome = temResponsavel ? primeiroNomeResp : primeiroNomeAluno

            // Buscar template de boas-vindas salvo
            const { data: templateWelcome } = await supabase
              .from('templates')
              .select('mensagem')
              .eq('user_id', userId)
              .eq('tipo', 'welcome')
              .eq('ativo', true)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle()

            // Usar mensagem personalizada inline > template salvo > padrão
            let mensagemFinal
            if (mensagemBoasVindasCustom && mensagemBoasVindasCustom.trim()) {
              mensagemFinal = mensagemBoasVindasCustom
                .replace(/\[Nome\]/g, primeiroNome)
                .replace(/\{\{nomeCliente\}\}/g, primeiroNome)
                .replace(/\{\{nomeAlunoReal\}\}/g, primeiroNomeAluno)
                .replace(/\{\{nomeAluno\}\}/g, primeiroNome)
                .replace(/\{\{nomeResponsavel\}\}/g, temResponsavel ? primeiroNomeResp : '')
                .replace(/\{\{nomeEmpresa\}\}/g, nomeEmpresa)
            } else if (templateWelcome?.mensagem) {
              mensagemFinal = templateWelcome.mensagem
                .replace(/\{\{nomeCliente\}\}/g, primeiroNome)
                .replace(/\{\{nomeAlunoReal\}\}/g, primeiroNomeAluno)
                .replace(/\{\{nomeAluno\}\}/g, primeiroNome)
                .replace(/\{\{nomeResponsavel\}\}/g, temResponsavel ? primeiroNomeResp : '')
                .replace(/\{\{nomeEmpresa\}\}/g, nomeEmpresa)
            } else {
              mensagemFinal = `Olá, ${primeiroNome}! 👋

Seja muito bem-vindo(a) à ${nomeEmpresa}!

Este é nosso canal oficial de comunicação pelo WhatsApp. Por aqui você receberá:

✅ Lembretes de vencimento
✅ Confirmações de pagamento
✅ Comunicados importantes

*Salve nosso número* para não perder nenhuma mensagem!

Qualquer dúvida, estamos à disposição.

Abraços,
Equipe ${nomeEmpresa}`
            }

            // enviarBoasVindas em vez de enviarMensagem: só o primeiro grava em
            // logs_mensagens. Com o envio direto, a boas-vindas saía de verdade
            // mas não existia na Central de Mensagens — o gestor não tinha como
            // saber se chegou. Ele também resolve sozinho o destinatário
            // (responsável > aluno) e a instância do dono do registro.
            const resultado = await whatsappService.enviarBoasVindas(
              clienteData[0].id,
              mensagemFinal
            )

            if (resultado.sucesso) {
              showToast('Aluno criado e mensagem de boas-vindas enviada!', 'success')
            } else if (resultado.erro && resultado.erro.includes('desconectado')) {
              showToast('Aluno criado! Boas-vindas não enviada: WhatsApp desconectado. Reconecte em WhatsApp > Conexão.', 'warning')
            } else if (resultado.erro && resultado.erro.includes('não existe no WhatsApp')) {
              showToast('Aluno criado! Boas-vindas não enviada: número não tem WhatsApp.', 'warning')
            } else {
              showToast('Aluno criado! (Não foi possível enviar boas-vindas: ' + resultado.erro + ')', 'warning')
            }
          } else {
            showToast('Aluno criado! (WhatsApp desconectado - boas-vindas não enviada)', 'warning')
          }
        } catch (whatsappError) {
          console.error('Erro ao enviar boas-vindas:', whatsappError)
          showToast('Aluno criado! (Erro ao enviar boas-vindas)', 'warning')
        }
      } else {
        showToast(aprovandoDevedor ? 'Cadastro aprovado!' : 'Aluno criado com sucesso!', 'success')
      }

      if (aprovandoDevedor) {
        setAprovandoDevedor(null)
        setRecarregarPendentes(n => n + 1)
      }
      setMostrarModalNovoCliente(false)
      setNovoClienteNome('')
      setNovoClienteTelefone('')
      setNovoClienteCpf('')
      setNovoClienteDataNascimento('')
      setNovoClienteEmail('')
      setNovoClienteResponsavelNome('')
      setNovoClienteResponsavelTelefone('')
      setNovoClienteTags([])
      setNovoClienteCep('')
      setNovoClienteEndereco('')
      setNovoClienteNumero('')
      setNovoClienteComplemento('')
      setNovoClienteBairro('')
      setNovoClienteCidade('')
      setNovoClienteEstado('')
      setTemResponsavel(false)
      setStepCadastro(1)
      setCriarAssinatura(true)
      setNovoClienteBolsista(false)
      setDataInicioAssinatura('')
      setDataVencimentoAssinatura('')
      setPlanoSelecionado('')
      setEnviarBoasVindas(true)
      setMostrarEdicaoBoasVindas(false)
      setMensagemBoasVindasCustom('')
      carregarClientes()
    } catch (error) {
      showToast('Erro ao criar aluno: ' + error.message, 'error')
    } finally {
      setSalvandoCliente(false)
    }
  }

  const formatCurrency = (value) => {
    return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }

  // Com o "R$" na frente — formato que os helpers de valor efetivo esperam receber
  const fmtReal = (value) => `R$ ${formatCurrency(parseFloat(value) || 0)}`

  const formatDate = (dateString) => {
    const date = new Date(dateString + 'T00:00:00')
    return date.toLocaleDateString('pt-BR')
  }


  if (loading) {
    return (
      <div style={{ flex: 1, padding: isSmallScreen ? '16px' : '25px 30px', backgroundColor: '#ffffff', minHeight: '100vh' }}>
        {isSmallScreen ? (
          <SkeletonList count={8} />
        ) : (
          <SkeletonTable rows={10} columns={5} />
        )}
      </div>
    )
  }

  // Verificar se existem filtros ativos
  const temFiltrosAtivos = filtroStatus !== 'todos' || filtroPlano !== 'todos' ||
                           filtroTag !== 'todas' ||
                           filtroAssinatura !== 'todos' || filtroInadimplente

  const TABS_CLIENTES = [
    { id: 'alunos', label: 'Alunos', icon: 'fluent:people-24-regular' },
    { id: 'radar', label: 'Radar de Evasão', icon: 'mdi:shield-alert-outline' }
  ]

  // Abas (dropdown no mobile, segmented no desktop) — usado tanto na linha única
  // da aba Alunos quanto sozinho na aba Radar.
  const tabsEl = isMobile ? (
    <div style={{ position: 'relative' }}>
      <select
        value={abaAtiva}
        onChange={(e) => setAbaAtiva(e.target.value)}
        style={{
          width: '100%',
          padding: '12px 40px 12px 14px',
          backgroundColor: '#f3f4f6',
          border: '1px solid #e5e7eb',
          borderRadius: '10px',
          fontSize: '15px',
          fontWeight: '600',
          color: '#1a1a1a',
          cursor: 'pointer',
          appearance: 'none',
          WebkitAppearance: 'none',
          backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24'%3E%3Cpath fill='%23666' d='M7 10l5 5 5-5z'/%3E%3C/svg%3E")`,
          backgroundRepeat: 'no-repeat',
          backgroundPosition: 'right 12px center',
          backgroundSize: '20px',
          boxSizing: 'border-box'
        }}
      >
        {TABS_CLIENTES.map(tab => (
          <option key={tab.id} value={tab.id}>{tab.label}</option>
        ))}
      </select>
    </div>
  ) : (
    <div style={{
      display: 'inline-flex',
      gap: '4px',
      backgroundColor: '#f3f4f6',
      borderRadius: '10px',
      padding: '4px',
      flexShrink: 0
    }}>
      {TABS_CLIENTES.map(tab => (
        <button
          key={tab.id}
          onClick={() => setAbaAtiva(tab.id)}
          style={{
            padding: '8px 20px',
            backgroundColor: abaAtiva === tab.id ? 'white' : 'transparent',
            color: abaAtiva === tab.id ? '#1a1a1a' : '#555',
            border: 'none',
            borderRadius: '8px',
            cursor: 'pointer',
            fontSize: '14px',
            fontWeight: abaAtiva === tab.id ? '600' : '400',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            whiteSpace: 'nowrap',
            transition: 'all 0.2s',
            boxShadow: abaAtiva === tab.id ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            opacity: abaAtiva === tab.id ? 1 : 0.75,
            flexShrink: 0
          }}
        >
          <Icon icon={tab.icon} width={18} />
          {tab.label}
        </button>
      ))}
    </div>
  )

  return (
    <div style={{ flex: 1, padding: isSmallScreen ? '16px' : '25px 30px', backgroundColor: '#ffffff', minHeight: '100vh' }}>
      {/* Título global (acima das tabs) */}
      <div style={{ marginBottom: isSmallScreen ? '12px' : '16px' }}>
        <h2 style={{ margin: 0, fontSize: isSmallScreen ? '16px' : '18px', fontWeight: '600', color: '#344848' }}>
          Alunos
        </h2>
        <p style={{ margin: '4px 0 0', fontSize: isSmallScreen ? '13px' : '14px', color: '#666' }}>
          {abaAtiva === 'radar'
            ? 'Identifique alunos em risco de cancelamento'
            : `${clientesFiltrados.length} de ${clientes.filter(c => !c.deleted_at).length} aluno(s)`}
        </p>
      </div>

      {/* Tabs */}
      <div style={{ marginBottom: isMobile ? '16px' : '25px' }}>{tabsEl}</div>

      {/* Conteúdo da aba Radar de Evasão */}
      {abaAtiva === 'radar' && <RadarEvasao onAbrirPerfil={async (devedorId) => {
        // O modal de perfil só renderiza na aba "alunos" — troca antes de abrir
        setAbaAtiva('alunos')
        // Busca o cliente completo e abre o modal de perfil
        const cliente = clientes.find(c => c.id === devedorId)
        if (cliente) {
          await handleClienteClick(cliente)
        } else {
          // Se não tá na lista carregada, busca direto
          const { data } = await supabase.from('devedores').select('*').eq('id', devedorId).single()
          if (data) await handleClienteClick(data)
          else showToast('Aluno não encontrado', 'error')
        }
      }} />}

      {/* Conteúdo da aba Alunos (conteúdo original) */}
      {abaAtiva === 'alunos' && <>
      <AprovacaoCadastros
        userId={userId}
        nomeEmpresa={nomeEmpresa}
        isSmallScreen={isSmallScreen}
        onAprovar={abrirAprovacao}
        recarregar={recarregarPendentes}
        mostrarLink={mostrarLinkCadastro}
        onFecharLink={() => setMostrarLinkCadastro(false)}
        abrirLista={searchParams.get('aprovacao') === '1'}
        onListaAberta={() => {
          const next = new URLSearchParams(searchParams)
          next.delete('aprovacao')
          setSearchParams(next, { replace: true })
        }}
      />
      {/* Busca + Botões */}
      <div style={{
        backgroundColor: 'white',
        borderRadius: '0',
        padding: '0',
        marginBottom: isSmallScreen ? '16px' : '25px',
        border: 'none',
        boxShadow: 'none'
      }}>
        {/* Busca + Botões */}
        <div style={{ display: 'flex', flexDirection: isSmallScreen ? 'column' : 'row', alignItems: isSmallScreen ? 'stretch' : 'center', gap: '8px' }}>
          {/* Campo de busca */}
          <SearchInput
            placeholder="Buscar por nome ou telefone..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            style={{ flex: 1 }}
          />

          {/* Botões */}
          <div style={{ display: 'flex', gap: '8px', position: 'relative', alignItems: 'center' }}>
            <Button
              className="btn-filtrar"
              variant={temFiltrosAtivos ? 'secondary' : 'outline'}
              iconRight="mdi:filter-outline"
              onClick={() => setMostrarFiltros(!mostrarFiltros)}
              style={{ flex: isSmallScreen ? 1 : 'none', height: '36px', minHeight: '36px', boxSizing: 'border-box' }}
            >
              Filtrar
              {temFiltrosAtivos && (
                <span style={{
                  position: 'absolute',
                  top: '-6px',
                  right: '-6px',
                  backgroundColor: '#f44336',
                  color: 'white',
                  borderRadius: '50%',
                  width: '20px',
                  height: '20px',
                  fontSize: '11px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: '700',
                  border: '2px solid white'
                }}>
                  {(filtroStatus !== 'todos' ? 1 : 0) + (filtroPlano !== 'todos' ? 1 : 0) +
                   (filtroTag !== 'todas' ? 1 : 0) +
                   (filtroAssinatura !== 'todos' ? 1 : 0) + (filtroInadimplente ? 1 : 0)}
                </span>
              )}
            </Button>

            {/* Ações secundárias num menu só: a barra fica com 3 botões, todos com texto */}
            <Dropdown
              align="end"
              style={{ flex: isSmallScreen ? 1 : 'none' }}
              trigger={
                <Button
                  variant="outline"
                  iconRight="mdi:chevron-down"
                  style={{ width: isSmallScreen ? '100%' : 'auto', height: '36px', minHeight: '36px', boxSizing: 'border-box' }}
                >
                  Ações
                </Button>
              }
            >
              <Dropdown.Group label="Links pros alunos">
                <Dropdown.Item onClick={() => setMostrarLinkCadastro(true)}>
                  Link de autocadastro
                </Dropdown.Item>
                <Dropdown.Item onClick={() => setMostrarLinkPortal(true)}>
                  Link do portal
                </Dropdown.Item>
                <Dropdown.Item onClick={() => setMostrarLinkLoja(true)}>
                  Link da loja
                </Dropdown.Item>
              </Dropdown.Group>
              <Dropdown.Divider />
              <Dropdown.Group label="Planilha">
                <Dropdown.Item onClick={() => setMostrarImportModal(true)}>
                  Importar alunos (CSV)
                </Dropdown.Item>
                <Dropdown.Item onClick={() => exportarClientes(clientesFiltrados)}>
                  Exportar planilha (Excel)
                </Dropdown.Item>
                <Dropdown.Item
                  onClick={() => {
                    const subtitulo = filtroTag !== 'todas' ? `Tag: ${filtroTag}` : ''
                    exportarClientesPDF(clientesFiltrados, { subtitulo })
                  }}
                >
                  Exportar PDF
                </Dropdown.Item>
              </Dropdown.Group>
            </Dropdown>

            <Button
              variant="secondary"
              iconRight="mdi:plus"
              onClick={() => {
                setAprovandoDevedor(null)
                setErroModalNovoCliente('')
                setNovoClienteNome(''); setNovoClienteTelefone(''); setNovoClienteCpf('')
                setNovoClienteDataNascimento(''); setNovoClienteEmail('')
                setNovoClienteResponsavelNome(''); setNovoClienteResponsavelTelefone('')
                setNovoClienteTags([])
                setNovoClienteCep(''); setNovoClienteEndereco(''); setNovoClienteNumero('')
                setNovoClienteComplemento(''); setNovoClienteBairro(''); setNovoClienteCidade(''); setNovoClienteEstado('')
                setTemResponsavel(false); setStepCadastro(1)
                setCriarAssinatura(true); setNovoClienteBolsista(false); setDataInicioAssinatura(''); setDataVencimentoAssinatura('')
                setPlanoSelecionado(''); setEnviarBoasVindas(true)
                setMostrarEdicaoBoasVindas(false); setMensagemBoasVindasCustom('')
                setMostrarModalNovoCliente(true)
              }}
              style={{ flex: isSmallScreen ? 1 : 'none', height: '36px', minHeight: '36px', boxSizing: 'border-box' }}
            >
              Adicionar
            </Button>

            {/* Popover de filtros */}
            {mostrarFiltros && (
              <div
                className="popover-filtros"
                style={{
                  position: isSmallScreen ? 'fixed' : 'absolute',
                  top: isSmallScreen ? 0 : '50px',
                  right: isSmallScreen ? 0 : '0',
                  left: isSmallScreen ? 0 : 'auto',
                  bottom: isSmallScreen ? 0 : 'auto',
                  width: isSmallScreen ? '100%' : '340px',
                  height: isSmallScreen ? '100dvh' : 'auto',
                  maxHeight: isSmallScreen ? '100dvh' : 'calc(100vh - 70px)',
                  backgroundColor: 'white',
                  borderRadius: isSmallScreen ? 0 : '8px',
                  boxShadow: isSmallScreen ? 'none' : '0 4px 12px rgba(0,0,0,0.15)',
                  border: isSmallScreen ? 'none' : '1px solid #e0e0e0',
                  zIndex: 1001,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column'
                }}
              >
                {/* Header do popover */}
                <div style={{
                  padding: '16px',
                  borderBottom: '1px solid #e5e7eb',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  position: 'sticky',
                  top: 0,
                  backgroundColor: 'white',
                  zIndex: 1
                }}>
                  <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '600', color: '#333' }}>
                    Filtros
                  </h3>
                  <button
                    onClick={() => setMostrarFiltros(false)}
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      padding: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      color: '#999'
                    }}
                  >
                    <Icon icon="mdi:close" width="20" height="20" />
                  </button>
                </div>

                {/* Conteúdo dos filtros */}
                <div style={{ padding: '16px' }}>
                  {/* Filtro por Nome */}
                  <div style={{ marginBottom: '16px' }}>
                    <SearchInput
                      label="Nome do Aluno"
                      value={busca}
                      onChange={(e) => setBusca(e.target.value)}
                      placeholder="Buscar por nome..."
                    />
                  </div>

                  {/* Filtro Status */}
                  <div style={{ marginBottom: '16px' }}>
                    <Select
                      label="Status"
                      portal
                      value={filtroStatus}
                      onChange={(v) => setFiltroStatus(v || 'todos')}
                      options={[
                        { value: 'todos', label: 'Todos' },
                        { value: 'ativo', label: 'Ativo' },
                        { value: 'inadimplente', label: 'Inadimplente' },
                        { value: 'cancelado', label: 'Cancelado' },
                        { value: 'bolsista', label: 'Bolsista' },
                      ]}
                    />
                  </div>

                  {/* Filtro Plano */}
                  <div style={{ marginBottom: '16px' }}>
                    <Select
                      label="Plano"
                      portal
                      value={filtroPlano}
                      onChange={(v) => setFiltroPlano(v || 'todos')}
                      options={[
                        { value: 'todos', label: 'Todos os planos' },
                        ...planos.map(plano => ({ value: plano.id, label: plano.nome })),
                      ]}
                    />
                  </div>

                  {/* Filtro Tag / Turma */}
                  {tagsDisponiveis.length > 0 && (
                    <div style={{ marginBottom: '16px' }}>
                      <Select
                        label="Tag / Turma"
                        portal
                        searchable
                        value={filtroTag}
                        onChange={(v) => setFiltroTag(v || 'todas')}
                        options={[
                          { value: 'todas', label: 'Todas as tags' },
                          ...tagsDisponiveis.map(tag => ({ value: tag.nome, label: tag.nome })),
                        ]}
                        searchPlaceholder="Buscar tag…"
                      />
                    </div>
                  )}

                  {/* Filtro Assinatura */}
                  <div style={{ marginBottom: '16px' }}>
                    <Select
                      label="Assinatura"
                      portal
                      value={filtroAssinatura}
                      onChange={(v) => setFiltroAssinatura(v || 'todos')}
                      options={[
                        { value: 'todos', label: 'Todas' },
                        { value: 'ativada', label: 'Ativada' },
                        { value: 'desativada', label: 'Desativada' },
                      ]}
                    />
                  </div>

                  {/* Filtro por Vencimento */}
                  <div style={{ marginBottom: '16px' }}>
                    <label className="ds-input-label" style={{ display: 'block', marginBottom: '8px' }}>
                      Próximo Vencimento
                    </label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <DateField value={filtroVencimentoDe} onChange={setFiltroVencimentoDe} />
                      <span style={{ fontSize: '12px', color: '#999' }}>até</span>
                      <DateField value={filtroVencimentoAte} onChange={setFiltroVencimentoAte} />
                    </div>
                  </div>

                  {/* Filtro Aniversariantes */}
                  <div style={{
                    marginBottom: '16px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '10px 12px',
                    backgroundColor: filtroAniversariante ? '#fef3c7' : '#f9fafb',
                    borderRadius: '8px',
                    border: `1px solid ${filtroAniversariante ? '#fbbf24' : '#e5e7eb'}`
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Icon icon="mdi:cake-variant" width="16" style={{ color: filtroAniversariante ? '#d97706' : '#888' }} />
                      <span style={{ fontSize: '13px', fontWeight: '500', color: filtroAniversariante ? '#92400e' : '#555' }}>
                        Aniversariantes do mês
                      </span>
                    </div>
                    <Switch
                      checked={filtroAniversariante}
                      onChange={(e) => setFiltroAniversariante(e.target.checked)}
                    />
                  </div>

                </div>

                {/* Rodapé fixo: Aplicar + Limpar. Os filtros já valem na hora,
                    mas no celular o painel cobre a tela toda e o dono ficava
                    sem saída — o "Ver alunos" fecha o painel e mostra a lista. */}
                <div style={{
                  position: 'sticky',
                  bottom: 0,
                  marginTop: 'auto',
                  padding: isSmallScreen ? '12px 16px calc(12px + env(safe-area-inset-bottom))' : '12px 16px',
                  borderTop: '1px solid #e5e7eb',
                  backgroundColor: 'white',
                  display: 'flex',
                  gap: '8px'
                }}>
                  <Button
                    variant="gray"
                    icon="mdi:filter-off-outline"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setFiltroStatus('todos')
                      setFiltroPlano('todos')
                      setFiltroTag('todas')
                      setFiltroAssinatura('todos')
                      setFiltroInadimplente(false)
                      setFiltroVencimentoDe('')
                      setFiltroVencimentoAte('')
                      setFiltroAniversariante(false)
                      setBusca('')
                      setSearchParams({})
                    }}
                  >
                    Limpar
                  </Button>
                  <Button
                    variant="primary"
                    icon="mdi:check"
                    style={{ flex: 2 }}
                    onClick={() => setMostrarFiltros(false)}
                  >
                    {`Ver ${clientesFiltrados.length} ${clientesFiltrados.length === 1 ? 'aluno' : 'alunos'}`}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Lista de Alunos */}
      <div style={{
        backgroundColor: isSmallScreen ? 'transparent' : 'white',
        borderRadius: isSmallScreen ? 0 : '8px',
        border: isSmallScreen ? 'none' : '1px solid #e5e7eb',
        boxShadow: 'none',
        overflow: 'hidden'
      }}>
        {clientes.length === 0 ? (
          <div style={{ padding: '60px 20px', textAlign: 'center', backgroundColor: 'white', borderRadius: '8px' }}>
            <Icon icon="mdi:account-off-outline" width="64" height="64" style={{ color: '#ccc', marginBottom: '16px' }} />
            <p style={{ color: '#999', fontSize: '16px', margin: '0' }}>
              Nenhum aluno cadastrado ainda
            </p>
            <p style={{ color: '#ccc', fontSize: '14px', margin: '8px 0 0 0' }}>
              Adicione mensalidades pela tela Financeiro para criar alunos automaticamente
            </p>
          </div>
        ) : clientesFiltrados.length === 0 ? (
          <div style={{ padding: '60px 20px', textAlign: 'center', backgroundColor: 'white', borderRadius: '8px' }}>
            <Icon icon="material-symbols:search-off" width="64" height="64" style={{ color: '#ccc', marginBottom: '16px' }} />
            <p style={{ color: '#999', fontSize: '16px', margin: '0' }}>
              Nenhum aluno encontrado
            </p>
            <p style={{ color: '#ccc', fontSize: '14px', margin: '8px 0 0 0' }}>
              Tente buscar por outro nome ou telefone
            </p>
          </div>
        ) : isSmallScreen ? (
          /* Cards para Mobile */
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {clientesPaginados.map((cliente) => (
              <div
                key={cliente.id}
                onClick={() => handleClienteClick(cliente)}
                style={{
                  backgroundColor: 'white',
                  borderRadius: '8px',
                  padding: '16px',
                  border: '1px solid #e5e7eb',
                  boxShadow: 'none',
                  cursor: 'pointer'
                }}
              >
                {/* Header do card */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{
                      width: '40px',
                      height: '40px',
                      borderRadius: '50%',
                      backgroundColor: '#344848',
                      color: 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '16px',
                      fontWeight: '600',
                      overflow: 'hidden',
                      flexShrink: 0
                    }}>
                      {cliente.foto_url ? (
                        <img src={cliente.foto_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { e.target.style.display = 'none'; e.target.parentElement.textContent = (cliente.nome || 'A').charAt(0).toUpperCase() }} />
                      ) : (
                        cliente.nome.charAt(0).toUpperCase()
                      )}
                    </div>
                    <div>
                      <p style={{ fontSize: '15px', fontWeight: '600', color: '#333', margin: '0 0 2px 0', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span>{cliente.nome}</span>
                        {(() => {
                          const idade = calcularIdade(cliente.data_nascimento)
                          return idade !== null && (
                            <span style={{ fontSize: '11px', fontWeight: '500', color: '#666', backgroundColor: '#f1f5f9', padding: '2px 6px', borderRadius: '8px' }}>
                              {idade} {idade === 1 ? 'ano' : 'anos'}
                            </span>
                          )
                        })()}
                      </p>
                      <p style={{ fontSize: '13px', color: '#666', margin: 0 }}>
                        {cliente.telefone}
                      </p>
                    </div>
                  </div>
                  <span style={{
                    backgroundColor: cliente.bolsista ? '#ede9fe' : cliente.assinatura_ativa ? '#e8f5e9' : '#ffebee',
                    color: cliente.bolsista ? '#6d28d9' : cliente.assinatura_ativa ? '#2e7d32' : '#c62828',
                    padding: '4px 10px',
                    borderRadius: '12px',
                    fontSize: '11px',
                    fontWeight: '600'
                  }}>
                    {cliente.bolsista ? 'Bolsista' : cliente.assinatura_ativa ? 'Ativa' : 'Inativa'}
                  </span>
                </div>

                {/* Tags */}
                {Array.isArray(cliente.tags) && cliente.tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '10px' }}>
                    {cliente.tags.map(nome => {
                      const cor = tagsDisponiveis.find(t => t.nome === nome)?.cor || '#3B82F6'
                      return (
                        <span key={nome} style={{ fontSize: '11px', padding: '2px 8px', backgroundColor: cor, color: corTextoContrastante(cor), borderRadius: '10px', fontWeight: '500' }}>
                          {nome}
                        </span>
                      )
                    })}
                  </div>
                )}

                {/* Info do card */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontSize: '12px', color: '#888', margin: '0 0 2px 0' }}>Plano</p>
                    <p style={{ fontSize: '14px', fontWeight: '500', color: '#333', margin: 0 }}>
                      {cliente.plano_nome || <span style={{ color: '#999', fontStyle: 'italic' }}>Sem plano</span>}
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <p style={{ fontSize: '12px', color: '#888', margin: '0 0 2px 0' }}>Próx. Venc.</p>
                    <p style={{
                      fontSize: '14px',
                      fontWeight: '500',
                      color: cliente.proxima_mensalidade && new Date(cliente.proxima_mensalidade) < new Date() ? '#f44336' : '#333',
                      margin: 0
                    }}>
                      {cliente.proxima_mensalidade
                        ? new Date(cliente.proxima_mensalidade + 'T00:00:00').toLocaleDateString('pt-BR')
                        : '-'}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* Tabela para Desktop */
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ backgroundColor: '#f9f9f9', borderBottom: '1px solid #e5e7eb' }}>
                  <th style={{ padding: '12px 24px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '22%' }}>
                    Aluno
                  </th>
                  <th style={{ padding: '12px 24px', textAlign: 'left', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '16%' }}>
                    Telefone
                  </th>
                  <th style={{ padding: '12px 24px', textAlign: 'center', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '13%' }}>
                    Status
                  </th>
                  <th style={{ padding: '12px 24px', textAlign: 'center', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '17%' }}>
                    Plano
                  </th>
                  <th style={{ padding: '12px 24px', textAlign: 'center', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '20%' }}>
                    Próximo Vencimento
                  </th>
                  <th style={{ padding: '12px 24px', textAlign: 'center', fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', width: '12%' }}>
                    Assinatura
                  </th>
                </tr>
              </thead>
              <tbody>
                {clientesPaginados.map((cliente) => (
                  <tr
                    key={cliente.id}
                    onClick={() => handleClienteClick(cliente)}
                    style={{
                      borderBottom: '1px solid #e5e7eb',
                      cursor: 'pointer',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f9f9f9'}
                    onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'white'}
                  >
                    <td style={{ padding: '16px', fontSize: '14px', color: '#333', fontWeight: '500' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div style={{
                          width: '36px',
                          height: '36px',
                          borderRadius: '50%',
                          backgroundColor: '#344848',
                          color: 'white',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '14px',
                          fontWeight: '600',
                          overflow: 'hidden',
                          flexShrink: 0
                        }}>
                          {cliente.foto_url ? (
                            <img src={cliente.foto_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { e.target.style.display = 'none'; e.target.parentElement.textContent = (cliente.nome || 'A').charAt(0).toUpperCase() }} />
                          ) : (
                            cliente.nome.charAt(0).toUpperCase()
                          )}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span>{cliente.nome}</span>
                            {(() => {
                              const idade = calcularIdade(cliente.data_nascimento)
                              return idade !== null && (
                                <span style={{ fontSize: '11px', fontWeight: '500', color: '#666', backgroundColor: '#f1f5f9', padding: '2px 6px', borderRadius: '8px' }}>
                                  {idade} {idade === 1 ? 'ano' : 'anos'}
                                </span>
                              )
                            })()}
                          </span>
                          {Array.isArray(cliente.tags) && cliente.tags.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px' }}>
                              {cliente.tags.slice(0, 3).map(nome => {
                                const cor = tagsDisponiveis.find(t => t.nome === nome)?.cor || '#3B82F6'
                                return (
                                  <span key={nome} style={{ fontSize: '10px', padding: '1px 6px', backgroundColor: cor, color: corTextoContrastante(cor), borderRadius: '8px', fontWeight: '500' }}>
                                    {nome}
                                  </span>
                                )
                              })}
                              {cliente.tags.length > 3 && (
                                <span style={{ fontSize: '10px', padding: '1px 6px', color: '#666', fontWeight: '500' }}>
                                  +{cliente.tags.length - 3}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td style={{ padding: '16px 24px', fontSize: '14px', color: '#666' }}>
                      {cliente.telefone}
                    </td>
                    <td style={{ padding: '16px 24px', textAlign: 'center' }}>
                      <span style={{
                        backgroundColor: cliente.bolsista ? '#ede9fe' : cliente.assinatura_ativa ? '#e8f5e9' : '#ffebee',
                        color: cliente.bolsista ? '#6d28d9' : cliente.assinatura_ativa ? '#2e7d32' : '#c62828',
                        padding: '4px 12px',
                        borderRadius: '12px',
                        fontSize: '12px',
                        fontWeight: '600',
                        display: 'inline-block'
                      }}>
                        {cliente.bolsista ? 'Bolsista' : cliente.assinatura_ativa ? 'Ativa' : 'Inativa'}
                      </span>
                    </td>
                    <td style={{ padding: '16px 24px', fontSize: '14px', color: '#333', textAlign: 'center' }}>
                      {cliente.bolsista
                        ? <span style={{ color: '#6d28d9' }}>Bolsa integral</span>
                        : cliente.plano_nome || <span style={{ color: '#999', fontStyle: 'italic' }}>Sem plano</span>}
                    </td>
                    <td
                      style={{ padding: '16px 24px', fontSize: '14px', color: '#666', textAlign: 'center' }}
                      onClick={(e) => handleMensalidadeClick(cliente, e)}
                    >
                      {cliente.proxima_mensalidade ? (
                        <span style={{
                          color: new Date(cliente.proxima_mensalidade) < new Date() ? '#f44336' : '#333',
                          cursor: 'pointer',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f0f0f0'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        >
                          {new Date(cliente.proxima_mensalidade + 'T00:00:00').toLocaleDateString('pt-BR')}
                        </span>
                      ) : (
                        <span style={{ color: '#999', fontStyle: 'italic' }}>-</span>
                      )}
                    </td>
                    <td style={{ padding: '16px 24px', textAlign: 'center' }}>
                      <div onClick={(e) => e.stopPropagation()}>
                        <label style={{ position: 'relative', display: 'inline-block', width: '44px', height: '22px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={cliente.assinatura_ativa}
                            onChange={(e) => {
                              e.stopPropagation()
                              handleAlterarAssinatura(cliente.id, e.target.checked)
                            }}
                            onClick={(e) => e.stopPropagation()}
                            style={{ opacity: 0, width: 0, height: 0 }}
                            title={cliente.assinatura_ativa ? 'Desativar assinatura' : 'Ativar assinatura'}
                          />
                        <span style={{
                          position: 'absolute',
                          cursor: 'pointer',
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          backgroundColor: cliente.assinatura_ativa ? '#4CAF50' : '#ccc',
                          transition: '0.3s',
                          borderRadius: '22px'
                        }}>
                          <span style={{
                            position: 'absolute',
                            content: '',
                            height: '16px',
                            width: '16px',
                            left: cliente.assinatura_ativa ? '25px' : '3px',
                            bottom: '3px',
                            backgroundColor: 'white',
                            transition: '0.3s',
                            borderRadius: '50%'
                          }} />
                        </span>
                      </label>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginação */}
        {totalPaginas > 1 && (
          <div style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            gap: '8px',
            marginTop: '24px',
            flexWrap: 'wrap'
          }}>
            <button
              onClick={() => setPaginaAtual(p => Math.max(1, p - 1))}
              disabled={paginaAtual === 1}
              style={{
                padding: '8px 12px',
                border: '1px solid #e0e0e0',
                borderRadius: '6px',
                backgroundColor: paginaAtual === 1 ? '#f5f5f5' : 'white',
                cursor: paginaAtual === 1 ? 'not-allowed' : 'pointer',
                color: paginaAtual === 1 ? '#999' : '#344848',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <Icon icon="mdi:chevron-left" width="20" height="20" />
              {!isMobile && 'Anterior'}
            </button>

            <div style={{ display: 'flex', gap: '4px' }}>
              {Array.from({ length: Math.min(5, totalPaginas) }, (_, i) => {
                let pagina
                if (totalPaginas <= 5) {
                  pagina = i + 1
                } else if (paginaAtual <= 3) {
                  pagina = i + 1
                } else if (paginaAtual >= totalPaginas - 2) {
                  pagina = totalPaginas - 4 + i
                } else {
                  pagina = paginaAtual - 2 + i
                }
                return (
                  <button
                    key={pagina}
                    onClick={() => setPaginaAtual(pagina)}
                    style={{
                      width: '36px',
                      height: '36px',
                      border: paginaAtual === pagina ? 'none' : '1px solid #e0e0e0',
                      borderRadius: '6px',
                      backgroundColor: paginaAtual === pagina ? '#344848' : 'white',
                      color: paginaAtual === pagina ? 'white' : '#344848',
                      cursor: 'pointer',
                      fontWeight: paginaAtual === pagina ? '600' : '400',
                      fontSize: '14px'
                    }}
                  >
                    {pagina}
                  </button>
                )
              })}
            </div>

            <button
              onClick={() => setPaginaAtual(p => Math.min(totalPaginas, p + 1))}
              disabled={paginaAtual === totalPaginas}
              style={{
                padding: '8px 12px',
                border: '1px solid #e0e0e0',
                borderRadius: '6px',
                backgroundColor: paginaAtual === totalPaginas ? '#f5f5f5' : 'white',
                cursor: paginaAtual === totalPaginas ? 'not-allowed' : 'pointer',
                color: paginaAtual === totalPaginas ? '#999' : '#344848',
                display: 'flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              {!isMobile && 'Próxima'}
              <Icon icon="mdi:chevron-right" width="20" height="20" />
            </button>

            <span style={{
              marginLeft: '16px',
              fontSize: '14px',
              color: '#666'
            }}>
              {clientesFiltrados.length} aluno{clientesFiltrados.length !== 1 ? 's' : ''}
            </span>
          </div>
        )}
      </div>

      {/* Modal de Detalhes do Aluno */}
      {mostrarModal && clienteSelecionado && (() => {
        // ===== Ficha do aluno =====
        // Topo: foto, nome, situação e o menu "Enviar" (portal, ficha, produto).
        // Abas: Dados (cadastro + chaves que valem na hora), Financeiro, Documentos, Estatísticas.
        // Só a aba Dados tem rodapé: Excluir e Salvar alterações (o cadastro).
        const c = clienteSelecionado
        const plano = planos.find(p => p.id === c.plano_id)
        const temPlano = !!(c.assinatura_ativa || c.plano_id)
        const urlPortal = c.portal_token ? `${window.location.origin}/portal/${c.portal_token}` : ''
        const telefoneContato = c.responsavel_telefone || c.telefone
        const primeiroNome = c.nome?.split(' ')[0] || 'Aluno'

        const mandarWhatsApp = async (msg, okMsg) => {
          try {
            const resultado = await whatsappService.enviarMensagem(telefoneContato, msg)
            if (resultado.sucesso) showToast(okMsg, 'success')
            else showToast(resultado.erro || 'Erro ao enviar', 'warning')
          } catch {
            showToast('Erro ao enviar WhatsApp', 'error')
          }
        }

        // Situação de uma mensalidade/venda (mesma regra de getStatusBadge), no Badge do DS
        const statusBadge = (m) => {
          let status = m.statusCalculado || m.status
          if (!m.statusCalculado && status === 'pendente') {
            const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
            const venc = new Date(m.data_vencimento); venc.setHours(0, 0, 0, 0)
            status = venc < hoje ? 'atrasado' : 'aberto'
          }
          const cfg = {
            pago: ['success', 'Pago'],
            aberto: ['info', 'Em aberto'],
            atrasado: ['danger', 'Em atraso'],
            pendente: ['warning', 'Pendente'],
            cancelado: ['default', 'Cancelado']
          }[status] || ['warning', 'Pendente']
          return <Badge variant={cfg[0]}>{cfg[1]}</Badge>
        }

        const tempoDeCasa = c.tempoDeCasaDias === null || c.tempoDeCasaDias === undefined ? '-'
          : c.tempoDeCasaDias < 30
            ? (c.tempoDeCasaDias === 0 ? 'Hoje' : `${c.tempoDeCasaDias} dia${c.tempoDeCasaDias !== 1 ? 's' : ''}`)
            : c.tempoDeCasa >= 12
              ? `${Math.floor(c.tempoDeCasa / 12)} ano${Math.floor(c.tempoDeCasa / 12) !== 1 ? 's' : ''}`
              : `${c.tempoDeCasa} ${c.tempoDeCasa === 1 ? 'mês' : 'meses'}`

        const presentes = presencasAluno.filter(p => p.presente).length
        const pctFreq = presencasAluno.length > 0 ? Math.round((presentes / presencasAluno.length) * 100) : 0
        const tomFreq = pctFreq >= 75 ? 'success' : pctFreq >= 50 ? 'warning' : 'danger'

        const temPacote = c.aulas_restantes !== null && c.aulas_restantes !== undefined
        const tomPacote = c.aulas_restantes <= 0 ? 'danger' : c.aulas_restantes <= 2 ? 'warning' : 'success'

        const pctQuitado = c.totalMensalidades > 0 ? Math.round((c.mensalidadesPagas / c.totalMensalidades) * 100) : 0

        const ABAS = [
          { value: 'dados', label: 'Dados' },
          { value: 'financeiro', label: 'Financeiro' },
          { value: 'documentos', label: 'Documentos' },
          { value: 'estatisticas', label: 'Estatísticas' }
        ]

        return (
          <div className="ficha-fundo">
            <div className="ficha" role="dialog" aria-modal="true" aria-label={`Ficha de ${c.nome}`}>
              {/* ---------- Topo ---------- */}
              <header className="ficha__topo">
                <button type="button" className="ficha__foto" title="Trocar foto"
                  onClick={() => document.getElementById('input-foto-aluno')?.click()}>
                  <span className="ficha__inicial">{(c.nome || 'A').charAt(0).toUpperCase()}</span>
                  {c.foto_url && <img src={c.foto_url} alt="" onError={e => { e.target.style.display = 'none' }} />}
                  <span className="ficha__camera"><Icon icon="mdi:camera" width={11} /></span>
                </button>
                <input
                  id="input-foto-aluno"
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const original = e.target.files?.[0]
                    e.target.value = '' // deixa escolher a mesma foto de novo
                    if (!original) return
                    try {
                      // Diminui no navegador (até 800px, JPEG): foto de celular
                      // de 4 MB vira ~200 KB e passa no limite de 2 MB do bucket.
                      const file = await reduzirImagem(original)
                      if (file.size > 2 * 1024 * 1024) {
                        showToast('Não consegui reduzir essa imagem. Tente uma foto em JPG ou PNG.', 'warning')
                        return
                      }
                      const ext = file.type === 'image/jpeg' ? 'jpg' : (file.name.split('.').pop() || 'jpg').toLowerCase()
                      const fileName = `${userId}/${c.id}.${ext}`
                      const { error: uploadError } = await supabase.storage
                        .from('avatars')
                        .upload(fileName, file, { upsert: true, contentType: file.type })
                      if (uploadError) throw uploadError

                      const { data: urlData } = supabase.storage
                        .from('avatars')
                        .getPublicUrl(fileName)
                      const fotoUrl = urlData.publicUrl + '?t=' + Date.now()

                      await supabase.from('devedores').update({ foto_url: fotoUrl }).eq('id', c.id)
                      setClienteSelecionado(prev => ({ ...prev, foto_url: fotoUrl }))
                      carregarClientes()
                      showToast('Foto atualizada!', 'success')
                    } catch (err) {
                      showToast('Erro ao enviar foto: ' + err.message, 'error')
                    }
                  }}
                />

                <div className="ficha__quem">
                  <h2 className="ficha__nome">{c.nome}</h2>
                  <div className="ficha__info">
                    <span className="ficha__tel">{c.telefone}</span>
                    {c.bolsista && <Badge variant="primary">Bolsista</Badge>}
                    {!c.bolsista && temPlano && (
                      <Badge variant={c.assinatura_ativa ? 'success' : 'danger'}>
                        {plano?.nome || 'Plano'} · {c.assinatura_ativa ? 'Ativo' : 'Cancelado'}
                      </Badge>
                    )}
                    {c.mensalidadesAtrasadas > 0 && <Badge variant="danger">{c.mensalidadesAtrasadas} em atraso</Badge>}
                  </div>
                </div>

                <div className="ficha__acoes">
                  {c.portal_token && (
                    <Dropdown align="end" width="md"
                      trigger={<Button variant="outline" size="sm" iconRight="mdi:chevron-down">Enviar</Button>}>
                      <Dropdown.Item onClick={() => {
                        navigator.clipboard.writeText(urlPortal)
                        showToast('Link do portal copiado!', 'success')
                      }}>Copiar link do portal</Dropdown.Item>
                      <Dropdown.Item onClick={() => mandarWhatsApp(
                        `Olá, ${primeiroNome}! 👋\n\nAcesse seu portal de pagamentos pelo link abaixo:\n\n${urlPortal}\n\nPor lá você pode consultar suas mensalidades e realizar pagamentos.`,
                        'Link do portal enviado por WhatsApp!'
                      )}>Mandar o portal no WhatsApp</Dropdown.Item>
                      <Dropdown.Item onClick={() => mandarWhatsApp(
                        `Olá, ${primeiroNome}! 👋\n\nPara mantermos seu cadastro completo, preencha seus dados pelo link abaixo:\n\n${urlPortal}?editar=ficha\n\nÉ rápido e seguro. Qualquer dúvida, é só chamar! 😊`,
                        'Pedido de ficha enviado por WhatsApp!'
                      )}>Pedir para preencher a ficha</Dropdown.Item>
                      <Dropdown.Item onClick={() => setMostrarEnviarProduto(true)}>Mandar um produto da loja</Dropdown.Item>
                    </Dropdown>
                  )}
                  <Button variant="ghost" iconOnly icon="mdi:close" aria-label="Fechar" onClick={() => setMostrarModal(false)} />
                </div>
              </header>

              {/* ---------- Abas ---------- */}
              <div className="ficha__abas">
                <Tabs variant="segmented" value={abaPerfil} onChange={setAbaPerfil} items={ABAS} />
              </div>

              {/* ---------- Corpo ---------- */}
              <div className="ficha__corpo" key={abaPerfil}>

                {/* ===== DADOS ===== */}
                {abaPerfil === 'dados' && <>
                  <section className="ficha-secao ficha-secao--cartao">
                    <h3 className="ficha-secao__titulo">Dados da ficha</h3>
                    <div className="ficha-secao__corpo">
                    <div className="ficha-grade">
                      <Input label="Nome" value={nomeEdit} onChange={(e) => setNomeEdit(e.target.value)} />
                      <Input label="Telefone" type="tel" maxLength={15}
                        disabled={menorEdit}
                        helper={menorEdit ? 'Usa o telefone do responsável' : undefined}
                        value={menorEdit ? responsavelTelefoneEdit : telefoneEdit}
                        onChange={(e) => !menorEdit && setTelefoneEdit(formatarTelefone(e.target.value))} />
                      <Input label="CPF/CNPJ" maxLength={18} placeholder="000.000.000-00" value={cpfEdit} onChange={(e) => setCpfEdit(formatarCpfCnpj(e.target.value))} />
                      <Input label="E-mail" type="email" placeholder="email@exemplo.com" value={emailEdit} onChange={(e) => setEmailEdit(e.target.value)} />
                      <DateField size="md" label="Nascimento" value={dataNascimentoEdit} onChange={setDataNascimentoEdit} />
                    </div>

                    <div className="ficha-caixa">
                      <Switch labelPosition="left" checked={menorEdit} onChange={(e) => setMenorEdit(e.target.checked)}
                        label="Menor de idade" description="As mensagens vão para o responsável." />
                      {menorEdit && (
                        <div className="ficha-grade ficha-caixa__campos">
                          <Input label="Nome do responsável" required placeholder="Nome do responsável"
                            value={responsavelNomeEdit} onChange={(e) => setResponsavelNomeEdit(e.target.value)} />
                          <Input label="Telefone do responsável" required type="tel" maxLength={15} placeholder="(00) 00000-0000"
                            value={responsavelTelefoneEdit} onChange={(e) => setResponsavelTelefoneEdit(formatarTelefone(e.target.value))} />
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="ds-input-label ficha-rotulo">Tags / Turmas</label>
                      <TagInput
                        portal
                        tags={tagsEdit}
                        onChange={setTagsEdit}
                        tagsDisponiveis={tagsDisponiveis}
                        onCriar={(nomeInicial) => setTagFormModal({ show: true, tag: nomeInicial ? { nome: nomeInicial, cor: '#3B82F6' } : null, contexto: 'edit' })}
                        onEditar={(tag) => setTagFormModal({ show: true, tag, contexto: 'edit' })}
                        onDeletar={(tag) => setConfirmDeleteTag({ show: true, tag })}
                      />
                    </div>

                    <details className="ficha-caixa ficha-endereco">
                      <summary>
                        <span className="ficha-endereco__textos">
                          <span className="ficha-endereco__titulo">Endereço</span>
                          <span className="ficha-endereco__resumo">
                            {[enderecoEdit, numeroEnderecoEdit, cidadeEdit].filter(Boolean).join(', ') || 'Não preenchido'}
                          </span>
                        </span>
                        <Icon icon="mdi:chevron-down" width="20" className="ficha-endereco__seta" />
                      </summary>
                      <div className="ficha-endereco__campos">
                        <div className="ficha-grade ficha-grade--cep">
                          <Input label="CEP" maxLength={9} placeholder="00000-000" loading={buscandoCepEdit}
                            value={cepEdit}
                            onChange={(e) => setCepEdit(formatarCep(e.target.value))}
                            onBlur={(e) => buscarCep(e.target.value, 'edit')} />
                          <Input label="Rua" placeholder="Av. Brasil" value={enderecoEdit} onChange={(e) => setEnderecoEdit(e.target.value)} />
                          <Input label="Número" placeholder="123" value={numeroEnderecoEdit} onChange={(e) => setNumeroEnderecoEdit(e.target.value)} />
                        </div>
                        <div className="ficha-grade ficha-grade--cidade">
                          <Input label="Complemento" placeholder="Apto, bloco..." value={complementoEdit} onChange={(e) => setComplementoEdit(e.target.value)} />
                          <Input label="Bairro" placeholder="Centro" value={bairroEdit} onChange={(e) => setBairroEdit(e.target.value)} />
                          <Input label="Cidade" placeholder="São Paulo" value={cidadeEdit} onChange={(e) => setCidadeEdit(e.target.value)} />
                          <Input label="UF" maxLength={2} placeholder="SP" value={estadoEdit} onChange={(e) => setEstadoEdit(e.target.value.toUpperCase().slice(0, 2))} />
                        </div>
                      </div>
                    </details>
                    </div>
                  </section>

                  <section className="ficha-secao ficha-secao--cartao">
                    <h3 className="ficha-secao__titulo">Plano e mensagens</h3>
                    <div className="ficha-secao__corpo ficha-secao__corpo--lista">
                    <div className="ficha-lista">
                      {/* Assinatura: mesmo switch da coluna da lista no computador (no celular a
                          coluna fica escondida, então a ficha tem o switch com rótulo explícito) */}
                      {temPlano && (
                        <div className="ficha-linha">
                          <div className="ficha-linha__textos">
                            <div className="ficha-linha__nome">{c.assinatura_ativa ? 'Assinatura ativa' : 'Assinatura desativada'}</div>
                            <div className="ficha-linha__dica">
                              {plano?.nome || 'Plano não identificado'} · R$ {formatCurrency(parseFloat(plano?.valor || 0))}/mês
                            </div>
                          </div>
                          <div className="ficha-linha__controle">
                            {c.assinatura_ativa && (
                              <Button size="sm" variant="outline" onClick={() => {
                                setPlanoParaAtivar(c.plano_id || '')
                                const hoje = new Date()
                                setDataInicioAssinaturaModal(hoje.toISOString().split('T')[0])
                                const venc = new Date(hoje)
                                venc.setDate(venc.getDate() + 30)
                                setDataVencimentoAssinaturaModal(venc.toISOString().split('T')[0])
                                setMostrarModalSelecionarPlano({ show: true, clienteId: c.id, alterar: true })
                                carregarMensalidadeAbertaTroca(c.id)
                              }}>Editar assinatura</Button>
                            )}
                            <Switch checked={!!c.assinatura_ativa} aria-label="Assinatura ativa"
                              onChange={(e) => handleAlterarAssinatura(c.id, e.target.checked)} />
                          </div>
                        </div>
                      )}

                      {/* Bolsa integral: sem plano, sem mensalidade, sem cobrança */}
                      <div className="ficha-linha">
                        <div className="ficha-linha__textos">
                          <div className="ficha-linha__nome">Bolsista</div>
                          <div className="ficha-linha__dica">Bolsa integral: não gera mensalidade nem cobrança.</div>
                        </div>
                        <div className="ficha-linha__controle">
                          {c.bolsista && (
                            <Button size="sm" variant="outline" onClick={() => handleAlterarAssinatura(c.id, true)}>Ativar plano</Button>
                          )}
                          <Switch checked={!!c.bolsista} aria-label="Bolsista"
                            onChange={(e) => setConfirmBolsista({ show: true, clienteId: c.id, novoStatus: e.target.checked })} />
                        </div>
                      </div>

                      {/* Comunicações ativas — desligado cala tudo que NÃO é cobrança (a régua de
                          cobrança é pausada pela chave de baixo). Ver sql-separar-comunicacoes-cobrancas.sql */}
                      <div className="ficha-linha">
                        <div className="ficha-linha__textos">
                          <div className="ficha-linha__nome">Mensagens automáticas</div>
                          <div className="ficha-linha__dica">Aula, aniversário, boas-vindas e confirmação de pagamento.</div>
                        </div>
                        <div className="ficha-linha__controle">
                          <Switch
                            checked={c.comunicacoes_ativas !== false}
                            aria-label="Mensagens automáticas"
                            onChange={async (e) => {
                              const novoValor = e.target.checked
                              try {
                                await supabase.from('devedores').update({ comunicacoes_ativas: novoValor }).eq('id', c.id)
                                setClienteSelecionado({ ...c, comunicacoes_ativas: novoValor })
                                setClientes(prev => prev.map(x => x.id === c.id ? { ...x, comunicacoes_ativas: novoValor } : x))
                                showToast(novoValor ? 'Comunicações reativadas' : 'Comunicações desativadas — as cobranças continuam', 'success')
                              } catch { showToast('Erro ao atualizar', 'error') }
                            }}
                          />
                        </div>
                      </div>

                      {/* Pausar cobranças */}
                      <div className="ficha-linha">
                        <div className="ficha-linha__textos">
                          <div className="ficha-linha__nome">Lembretes de cobrança</div>
                          <div className="ficha-linha__dica">Avisos de vencimento e de atraso.</div>
                        </div>
                        <div className="ficha-linha__controle">
                          <Switch
                            checked={!c.bloquear_mensagens}
                            aria-label="Lembretes de cobrança"
                            onChange={async (e) => {
                              const novoValor = !e.target.checked
                              try {
                                await supabase.from('devedores').update({ bloquear_mensagens: novoValor }).eq('id', c.id)
                                setClienteSelecionado({ ...c, bloquear_mensagens: novoValor })
                                setClientes(prev => prev.map(x => x.id === c.id ? { ...x, bloquear_mensagens: novoValor } : x))
                                showToast(novoValor ? 'Cobranças pausadas para este aluno' : 'Cobranças reativadas', 'success')
                              } catch { showToast('Erro ao atualizar', 'error') }
                            }}
                          />
                        </div>
                      </div>
                    </div>
                    </div>
                  </section>
                </>}

                {/* ===== FINANCEIRO ===== */}
                {abaPerfil === 'financeiro' && <>
                  <div className="ficha-numeros ficha-numeros--2">
                    <StatCard size="sm" label="Mensalidades pagas" accent="success"
                      value={`${c.mensalidadesPagas || 0} de ${c.totalMensalidades || 0}`}
                      hint={c.totalMensalidades > 0 ? `${pctQuitado}% quitado` : undefined} />
                    <StatCard size="sm" label="Em aberto" accent={c.mensalidadesAtrasadas > 0 ? 'danger' : 'warning'}
                      value={`R$ ${formatCurrency(c.valorDevido || 0)}`}
                      hint={c.mensalidadesAtrasadas > 0 ? `${c.mensalidadesAtrasadas} em atraso` : 'nada em atraso'} />
                  </div>

                  <section className="ficha-secao ficha-secao--cartao">
                    <h3 className="ficha-secao__titulo">Mensalidades ({mensalidadesCliente.length})</h3>
                    <div className="ficha-secao__corpo">
                    {/* Só leitura: a baixa é dada no /financeiro. Mesmo valor efetivo
                        de lá (com multa/juros) pra as duas telas não divergirem. */}
                    {isMobile ? (
                      <ListaCompacta
                        itens={mensalidadesCliente}
                        vazio="Nenhuma mensalidade"
                        render={(m) => {
                          const efetivo = valorEfetivoMensalidade(m, multaJurosConfig)
                          const resumo = resumoValorEfetivo(efetivo, fmtReal)
                          return {
                            titulo: `Vence ${formatDate(m.data_vencimento)}`,
                            sub: m.data_pagamento ? `Pago em ${formatDate(m.data_pagamento)}${m.forma_pagamento ? ` · ${m.forma_pagamento}` : ''}` : (resumo || null),
                            valor: `R$ ${formatCurrency(efetivo.projetado ? efetivo.base : efetivo.total)}`,
                            badge: statusBadge(m)
                          }
                        }}
                      />
                    ) : (
                    <Table
                      size="sm"
                      hoverable={false}
                      rowKey="id"
                      data={mensalidadesCliente}
                      emptyIcon="mdi:calendar-blank-outline"
                      emptyTitle="Nenhuma mensalidade"
                      columns={[
                        { key: 'venc', label: 'Vencimento', render: (m) => formatDate(m.data_vencimento) },
                        {
                          key: 'valor', label: 'Valor', align: 'right', render: (m) => {
                            const efetivo = valorEfetivoMensalidade(m, multaJurosConfig)
                            const resumo = resumoValorEfetivo(efetivo, fmtReal)
                            return (
                              <span className="ficha-valor">
                                R$ {formatCurrency(efetivo.projetado ? efetivo.base : efetivo.total)}
                                {resumo && <span className="ficha-valor__extra" style={{ color: corValorEfetivo(efetivo) }}>{resumo}</span>}
                              </span>
                            )
                          }
                        },
                        { key: 'status', label: 'Situação', align: 'center', render: statusBadge },
                        {
                          key: 'pag', label: 'Pagamento', align: 'center', render: (m) => m.data_pagamento ? (
                            <span className="ficha-valor">
                              {formatDate(m.data_pagamento)}
                              {m.forma_pagamento && <span className="ficha-valor__extra">{m.forma_pagamento}</span>}
                            </span>
                          ) : '—'
                        }
                      ]}
                    />
                    )}
                    </div>
                  </section>

                  <section className="ficha-secao ficha-secao--cartao">
                    <h3 className="ficha-secao__titulo">Vendas avulsas ({cobrancasAvulsasCliente.length})</h3>
                    <div className="ficha-secao__corpo">
                    {isMobile ? (
                      <ListaCompacta
                        itens={cobrancasAvulsasCliente}
                        vazio="Nenhuma venda avulsa"
                        render={(v) => ({
                          titulo: v.descricao || 'Venda',
                          sub: formatDate(v.data_pagamento || v.data_vencimento || v.created_at),
                          valor: `R$ ${formatCurrency(parseFloat(v.valor || 0))}`,
                          badge: statusBadge(v)
                        })}
                      />
                    ) : (
                    <Table
                      size="sm"
                      hoverable={false}
                      rowKey="id"
                      data={cobrancasAvulsasCliente}
                      emptyIcon="mdi:shopping-outline"
                      emptyTitle="Nenhuma venda avulsa"
                      columns={[
                        { key: 'descricao', label: 'Descrição', render: (v) => v.descricao || 'Venda' },
                        { key: 'valor', label: 'Valor', align: 'right', render: (v) => `R$ ${formatCurrency(parseFloat(v.valor || 0))}` },
                        { key: 'status', label: 'Situação', align: 'center', render: statusBadge },
                        { key: 'data', label: 'Data', align: 'center', render: (v) => formatDate(v.data_pagamento || v.data_vencimento || v.created_at) }
                      ]}
                    />
                    )}
                    </div>
                  </section>
                </>}

                {/* ===== DOCUMENTOS ===== */}
                {abaPerfil === 'documentos' && <>
                  <section className="ficha-secao ficha-secao--separada">
                    <AnamneseSection
                      clienteId={c.id}
                      userId={userId}
                      isLocked={isLocked}
                    />
                  </section>
                  <section className="ficha-secao">
                    <ContratosSection
                      clienteId={c.id}
                      devedor={c}
                      userId={userId}
                      nomeEmpresa={nomeEmpresa}
                    />
                  </section>
                </>}

                {/* ===== ESTATÍSTICAS ===== */}
                {abaPerfil === 'estatisticas' && <>
                  <div className="ficha-numeros">
                    <StatCard size="sm" label="Total pago" accent="success" value={`R$ ${formatCurrency(c.valorPago || 0)}`} hint="desde o início" />
                    <StatCard size="sm" label="Tempo de casa" accent="info" value={tempoDeCasa} hint="como aluno" />
                    <StatCard size="sm" label="Mensagens" accent="neutral" value={c.totalMensagensEnviadas || 0} hint="enviadas" />
                    <StatCard size="sm" label="Último contato" accent="neutral"
                      value={c.ultimoContato ? new Date(c.ultimoContato).toLocaleDateString('pt-BR') : 'Nunca'}
                      hint={c.ultimoContato ? new Date(c.ultimoContato).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : 'sem registro'} />
                  </div>

                  {/* Aulas restantes (só para plano tipo pacote) */}
                  {temPacote && (
                    <section className="ficha-bloco">
                      <div className="ficha-bloco__topo">
                        <span className="ficha-bloco__titulo">Aulas restantes</span>
                        <Button variant="outline" size="sm" onClick={() => {
                          setMostrarRecarregar(!mostrarRecarregar)
                          setPlanoRecarregar(c.plano_id || '')
                        }}>Renovar pacote</Button>
                      </div>

                      {mostrarRecarregar && (
                        <div className="ficha-renovar">
                          <Select
                            label="Pacote"
                            portal
                            value={planoRecarregar}
                            onChange={(v) => setPlanoRecarregar(v || '')}
                            placeholder="Escolha o pacote"
                            options={planos.filter(p => p.tipo === 'pacote').map(p => ({
                              value: p.id,
                              label: `${p.nome} · ${p.numero_aulas} aulas · R$ ${formatCurrency(parseFloat(p.valor))}`
                            }))}
                          />
                          <Button
                            variant="primary"
                            disabled={!planoRecarregar}
                            onClick={async () => {
                              const planoNovo = planos.find(p => p.id === planoRecarregar)
                              if (!planoNovo) return
                              try {
                                // 1. Atualizar créditos do aluno
                                await supabase.from('devedores').update({
                                  aulas_restantes: planoNovo.numero_aulas,
                                  aulas_total: planoNovo.numero_aulas,
                                  plano_id: planoNovo.id
                                }).eq('id', c.id)

                                // 2. Criar mensalidade já paga
                                await supabase.from('mensalidades').insert({
                                  user_id: userId,
                                  devedor_id: c.id,
                                  valor: parseFloat(planoNovo.valor),
                                  data_vencimento: new Date().toISOString().split('T')[0],
                                  status: 'pago',
                                  is_mensalidade: true,
                                  numero_mensalidade: 1,
                                  forma_pagamento: 'pix',
                                  data_pagamento: hojeISO()
                                })

                                setClienteSelecionado(prev => ({
                                  ...prev,
                                  aulas_restantes: planoNovo.numero_aulas,
                                  aulas_total: planoNovo.numero_aulas,
                                  plano_id: planoNovo.id
                                }))
                                setMostrarRecarregar(false)
                                showToast(`Pacote renovado: ${planoNovo.numero_aulas} aulas! Pagamento de R$ ${parseFloat(planoNovo.valor).toFixed(2)} registrado.`, 'success')
                                carregarClientes()
                                if (c.id) carregarMensalidadesCliente(c.id)
                              } catch (err) {
                                showToast('Erro ao renovar pacote: ' + err.message, 'error')
                              }
                            }}
                          >
                            Confirmar renovação
                          </Button>
                        </div>
                      )}

                      <div className="ficha-pacote">
                        <span className={`ficha-pacote__numero ficha-tom--${tomPacote}`}>{c.aulas_restantes}</span>
                        <span className="ficha-pacote__total">de {c.aulas_total} aulas</span>
                      </div>
                      <div className="ficha-barra">
                        <div className={`ficha-barra__cheio ficha-fundo--${tomPacote}`}
                          style={{ width: `${c.aulas_total > 0 ? Math.max((c.aulas_restantes / c.aulas_total) * 100, 0) : 0}%` }} />
                      </div>
                      {c.aulas_restantes <= 0 && <Alert variant="danger">Pacote esgotado. Renove para continuar.</Alert>}
                      {c.aulas_restantes > 0 && c.aulas_restantes <= 2 && <Alert variant="warning">Poucas aulas restantes.</Alert>}
                    </section>
                  )}

                  {/* Frequência */}
                  {presencasAluno.length > 0 ? (
                    <section className="ficha-bloco">
                      <button type="button" className="ficha-bloco__topo ficha-bloco__topo--botao"
                        onClick={() => setMostrarFrequencia(!mostrarFrequencia)} aria-expanded={mostrarFrequencia}>
                        <span className="ficha-bloco__titulo">
                          Frequência <Badge variant={tomFreq}>{pctFreq}%</Badge>
                        </span>
                        <span className="ficha-bloco__lado">
                          {presentes} de {presencasAluno.length} aulas
                          <Icon icon={mostrarFrequencia ? 'mdi:chevron-up' : 'mdi:chevron-down'} width="20" />
                        </span>
                      </button>
                      <div className="ficha-barra">
                        <div className={`ficha-barra__cheio ficha-fundo--${tomFreq}`} style={{ width: `${pctFreq}%` }} />
                      </div>
                      {mostrarFrequencia && (
                        <ul className="ficha-presencas">
                          {presencasAluno.map(p => (
                            <li key={p.id} className="ficha-presenca">
                              <Badge variant={p.presente ? 'success' : 'danger'}>{p.presente ? 'Veio' : 'Faltou'}</Badge>
                              <div className="ficha-presenca__textos">
                                <div className="ficha-presenca__linha">
                                  <span className="ficha-presenca__data">
                                    {new Date(p.data + 'T00:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}
                                  </span>
                                  <span className="ficha-presenca__aula">
                                    {(p.aulas?.horario || p.grade_horarios?.horario)?.substring(0, 5)} {(p.aulas?.descricao || p.grade_horarios?.descricao) ? `· ${p.aulas?.descricao || p.grade_horarios?.descricao}` : ''}
                                  </span>
                                </div>
                                {p.observacao && <p className="ficha-presenca__obs">{p.observacao}</p>}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  ) : (
                    <section className="ficha-bloco">
                      <span className="ficha-bloco__titulo">Frequência</span>
                      <p className="ficha-secao__dica">Nenhuma presença marcada ainda.</p>
                    </section>
                  )}
                </>}
              </div>

              {/* ---------- Rodapé (só na aba Dados) ---------- */}
              {abaPerfil === 'dados' && (
                <footer className="ficha__rodape">
                  <Button variant="ghost" className="ficha__excluir" icon="mdi:delete-outline"
                    onClick={(e) => { e.stopPropagation(); handleExcluirCliente(c, e) }}>
                    Excluir aluno
                  </Button>
                  <Button variant="primary" onClick={handleSalvarEdicao}>Salvar alterações</Button>
                </footer>
              )}
            </div>
          </div>
        )
      })()}

      {/* Modal de confirmação de exclusão */}
      <ConfirmModal
        isOpen={confirmDelete.show}
        onClose={() => { setConfirmDelete({ show: false, cliente: null }); setExcluirMensalidades(false) }}
        onConfirm={confirmarExclusao}
        title={`Excluir aluno "${confirmDelete.cliente?.nome}"?`}
        message={
          confirmDelete.cliente?.parcelasPendentes > 0
            ? `As ${confirmDelete.cliente.parcelasPendentes} mensalidade(s) em aberto deste aluno serão canceladas junto.`
            : 'As mensalidades em aberto deste aluno serão canceladas junto.'
        }
        confirmText="Excluir"
        cancelText="Cancelar"
        type="danger"
        showCheckbox={confirmDelete.cliente?.mensalidadesPagas > 0}
        checkboxLabel={`Apagar também o histórico de ${confirmDelete.cliente?.mensalidadesPagas || 0} mensalidade(s) já paga(s) — essa receita sai dos relatórios`}
        checkboxChecked={excluirMensalidades}
        onCheckboxChange={setExcluirMensalidades}
      />

      {/* Modal de confirmação de assinatura */}
      <ConfirmModal
        isOpen={confirmAssinatura.show}
        onClose={() => setConfirmAssinatura({ show: false, clienteId: null, novoStatus: false })}
        onConfirm={confirmarAlteracaoAssinatura}
        title={confirmAssinatura.novoStatus ? 'Ativar Assinatura' : 'Desativar Assinatura'}
        message={
          confirmAssinatura.novoStatus
            ? 'Deseja ativar a assinatura deste aluno?'
            : 'Deseja desativar a assinatura deste aluno?'
        }
        confirmText={confirmAssinatura.novoStatus ? 'Ativar' : 'Desativar'}
        cancelText="Cancelar"
        type={confirmAssinatura.novoStatus ? 'success' : 'warning'}
      />

      {/* Modal de confirmação de bolsa */}
      <ConfirmModal
        isOpen={confirmBolsista.show}
        onClose={() => setConfirmBolsista({ show: false, clienteId: null, novoStatus: false })}
        onConfirm={confirmarAlteracaoBolsista}
        title={confirmBolsista.novoStatus ? 'Marcar como bolsista' : 'Remover bolsa'}
        message={
          confirmBolsista.novoStatus
            ? 'O aluno fica sem plano e para de gerar mensalidades. As mensalidades pendentes vão para a lixeira; as pagas ficam no histórico. Continuar?'
            : 'O aluno deixa de ser bolsista e fica sem plano. Para voltar a cobrar, ative um plano depois. Continuar?'
        }
        confirmText={confirmBolsista.novoStatus ? 'Marcar bolsista' : 'Remover bolsa'}
        cancelText="Cancelar"
        type={confirmBolsista.novoStatus ? 'success' : 'warning'}
      />

      {/* Modal para selecionar plano ao ativar assinatura */}
      {mostrarModalSelecionarPlano.show && (
        <div
          onClick={fecharModalSelecionarPlano}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.5)',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'white',
              borderRadius: '12px',
              width: '90%',
              maxWidth: isSmallScreen ? '100%' : '450px',
              boxShadow: '0 8px 32px rgba(0,0,0,0.2)'
            }}
          >
            {/* Header */}
            <div style={{
              padding: '20px 24px',
              borderBottom: '1px solid #e5e7eb',
              display: 'flex',
              alignItems: 'center',
              gap: '12px'
            }}>
              <div style={{
                width: '40px',
                height: '40px',
                borderRadius: '50%',
                backgroundColor: '#e8f5e9',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}>
                <Icon icon="mdi:card-account-details" width="24" style={{ color: '#4CAF50' }} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '600', color: '#333' }}>
                  {mostrarModalSelecionarPlano.alterar ? 'Editar assinatura' : 'Ativar Assinatura'}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#666' }}>
                  {mostrarModalSelecionarPlano.alterar ? 'Mude o plano ou o vencimento da próxima mensalidade' : 'Defina o plano e as datas da assinatura'}
                </p>
              </div>
            </div>

            {/* Body */}
            <div style={{ padding: '24px' }}>
              {planos.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '20px' }}>
                  <Icon icon="mdi:package-variant-closed" width="48" style={{ color: '#ccc' }} />
                  <p style={{ color: '#666', margin: '12px 0 16px' }}>Nenhum plano cadastrado</p>
                  <Button
                    variant="primary"
                    icon="mdi:plus"
                    onClick={() => {
                      setMostrarModalSelecionarPlano({ show: false, clienteId: null })
                      setMostrarModalCriarPlano(true)
                    }}
                  >
                    Criar Plano
                  </Button>
                </div>
              ) : (
                <>
                  <div style={{ marginBottom: '16px' }}>
                    <Select
                      label="Plano"
                      portal
                      placeholder="Selecione um plano"
                      value={planoParaAtivar}
                      onChange={(v) => setPlanoParaAtivar(v || '')}
                      options={planos.map(plano => ({
                        value: plano.id,
                        label: `${plano.nome} - R$ ${formatCurrency(parseFloat(plano.valor))}${plano.tipo === 'pacote' ? ` (${plano.numero_aulas} aulas)` : '/mês'}`
                      }))}
                    />
                  </div>

                  {(() => {
                    if (!mostrarModalSelecionarPlano.alterar || !mensalidadeAbertaTroca) return null
                    const planoNovo = planos.find(p => p.id === planoParaAtivar)
                    if (!planoNovo || planoNovo.tipo === 'pacote') return null
                    const valorAtual = parseFloat(mensalidadeAbertaTroca.valor)
                    const valorNovo = parseFloat(planoNovo.valor)
                    if (Math.abs(valorAtual - valorNovo) < 0.01) return null
                    const [a, m, d] = mensalidadeAbertaTroca.data_vencimento.split('-')
                    return (
                      <div style={{ marginBottom: '16px', padding: '12px', backgroundColor: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '8px' }}>
                        <Checkbox
                          checked={aplicarValorNaAberta}
                          onChange={e => setAplicarValorNaAberta(e.target.checked)}
                          label="Aplicar o novo valor na mensalidade em aberto"
                          description={`Vencimento ${d}/${m}/${a}: R$ ${formatCurrency(valorAtual)} → R$ ${formatCurrency(valorNovo)}. Desmarcado, o novo valor só vale a partir da próxima.`}
                        />
                      </div>
                    )
                  })()}

                  {/* Na troca de plano a data de início não é usada (não é gravada em lugar nenhum) */}
                  {!mostrarModalSelecionarPlano.alterar && (
                  <div style={{ marginBottom: '16px' }}>
                    <DateField
                      label="Data de Início"
                      value={dataInicioAssinaturaModal}
                      onChange={(v) => {
                        setDataInicioAssinaturaModal(v)
                        if (v) {
                          const inicio = new Date(v + 'T00:00:00')
                          inicio.setDate(inicio.getDate() + 30)
                          setDataVencimentoAssinaturaModal(inicio.toISOString().split('T')[0])
                        }
                      }}
                    />
                  </div>

                  )}

                  <div style={{ marginBottom: '16px' }}>
                    <DateField
                      label={mostrarModalSelecionarPlano.alterar ? 'Vencimento da próxima mensalidade' : 'Data de Vencimento'}
                      // Troca de plano: só dá pra mover para amanhã em diante. Hoje e
                      // antes ficam bloqueados (a data atual, mesmo vencida, segue
                      // aparecendo; sem mexer no campo, nada muda).
                      minDate={mostrarModalSelecionarPlano.alterar ? (() => {
                        const amanha = new Date()
                        amanha.setDate(amanha.getDate() + 1)
                        return `${amanha.getFullYear()}-${String(amanha.getMonth() + 1).padStart(2, '0')}-${String(amanha.getDate()).padStart(2, '0')}`
                      })() : undefined}
                      value={dataVencimentoAssinaturaModal}
                      onChange={setDataVencimentoAssinaturaModal}
                    />
                    <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#888' }}>
                      {!mostrarModalSelecionarPlano.alterar
                        ? 'Data da primeira mensalidade. Auto-preenchido com início + 30 dias.'
                        : mensalidadeProximaTroca
                          ? 'Mudando a data, a mensalidade em aberto passa a vencer nesse dia, e as próximas seguem a partir dela.'
                          : 'Não há mensalidade em aberto: uma nova é criada nessa data.'}
                    </p>
                  </div>

                  <Button
                    variant="outline"
                    icon="mdi:plus"
                    fullWidth
                    onClick={() => {
                      setMostrarModalSelecionarPlano({ show: false, clienteId: null })
                      setMostrarModalCriarPlano(true)
                    }}
                  >
                    Criar novo plano
                  </Button>
                </>
              )}
            </div>

            {/* Footer */}
            <div style={{
              padding: '16px 24px',
              borderTop: '1px solid #e0e0e0',
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '12px'
            }}>
              <Button
                variant="outline"
                onClick={fecharModalSelecionarPlano}
              >
                Cancelar
              </Button>
              <Button
                variant="primary"
                onClick={confirmarAtivarAssinaturaComPlano}
                disabled={!planoParaAtivar || !dataInicioAssinaturaModal || !dataVencimentoAssinaturaModal}
              >
                {mostrarModalSelecionarPlano.alterar ? 'Salvar assinatura' : 'Ativar Assinatura'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de novo aluno */}
      {mostrarModalNovoCliente && (
        <div
          onClick={() => {
            setMostrarModalNovoCliente(false)
            setErroModalNovoCliente('')
          }}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: isSmallScreen ? 'white' : 'rgba(0, 0, 0, 0.5)',
            zIndex: 10000,
            display: 'flex',
            alignItems: isSmallScreen ? 'stretch' : 'center',
            justifyContent: 'center'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'white',
              borderRadius: isSmallScreen ? 0 : '12px',
              padding: isSmallScreen ? '20px' : '28px',
              maxWidth: isSmallScreen ? '100%' : '500px',
              width: isSmallScreen ? '100%' : '90%',
              maxHeight: isSmallScreen ? '100%' : '90vh',
              boxShadow: isSmallScreen ? 'none' : '0 8px 32px rgba(0,0,0,0.2)',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column'
            }}
          >
            {/* Header com steps */}
            <div style={{ marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h3 style={{ margin: 0, fontSize: isSmallScreen ? '18px' : '20px', fontWeight: '600', color: '#1a1a1a' }}>
                  {aprovandoDevedor ? 'Aprovar cadastro' : 'Novo Aluno'}
                </h3>
                <Button variant="ghost" iconOnly icon="mdi:close" aria-label="Fechar"
                  onClick={() => { setMostrarModalNovoCliente(false); setStepCadastro(1); setErroModalNovoCliente('') }} />
              </div>

              {/* Step indicator */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                {[
                  { n: 1, label: 'Dados' },
                  { n: 2, label: 'Plano' },
                  { n: 3, label: 'Confirmar' }
                ].map((s, i) => (
                  <div key={s.n} style={{ display: 'flex', alignItems: 'center', flex: i < 2 ? 1 : 'none' }}>
                    <div style={{
                      width: 28, height: 28, borderRadius: '50%',
                      background: stepCadastro >= s.n ? '#333' : '#e5e7eb',
                      color: stepCadastro >= s.n ? '#fff' : '#999',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: '12px', fontWeight: '700', flexShrink: 0,
                      transition: 'all 0.2s'
                    }}>
                      {stepCadastro > s.n ? <Icon icon="mdi:check" width="16" /> : s.n}
                    </div>
                    <span style={{ fontSize: '12px', fontWeight: stepCadastro === s.n ? '600' : '400', color: stepCadastro >= s.n ? '#333' : '#999', marginLeft: '6px', whiteSpace: 'nowrap' }}>
                      {s.label}
                    </span>
                    {i < 2 && <div style={{ flex: 1, height: '2px', background: stepCadastro > s.n ? '#333' : '#e5e7eb', margin: '0 8px', transition: 'background 0.2s' }} />}
                  </div>
                ))}
              </div>
            </div>

            {/* Mensagem de erro */}
            {erroModalNovoCliente && (
              <div style={{ padding: '10px 14px', borderRadius: '6px', marginBottom: '16px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Icon icon="mdi:alert-circle" width="18" />
                {erroModalNovoCliente}
              </div>
            )}

            {/* ===== STEP 1: Dados do Aluno ===== */}
            {stepCadastro === 1 && (
              <div>
                <div style={{ display: 'grid', gridTemplateColumns: isSmallScreen ? '1fr' : '1fr 1fr', gap: '14px', marginBottom: '16px' }}>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <Input label="Nome do aluno" required placeholder="Nome completo"
                      value={novoClienteNome} onChange={(e) => setNovoClienteNome(e.target.value)} />
                  </div>
                  <Input
                    label="Telefone"
                    required={!temResponsavel}
                    helper={temResponsavel ? 'Usa o telefone do responsável' : undefined}
                    placeholder="(00) 00000-0000"
                    maxLength={15}
                    disabled={temResponsavel}
                    style={{ minWidth: 0 }}
                    value={temResponsavel ? novoClienteResponsavelTelefone : novoClienteTelefone}
                    onChange={(e) => !temResponsavel && setNovoClienteTelefone(formatarTelefone(e.target.value))}
                  />
                  <Input label="CPF" placeholder="000.000.000-00" maxLength={14} style={{ minWidth: 0 }}
                    value={novoClienteCpf} onChange={(e) => setNovoClienteCpf(formatarCpfCnpj(e.target.value))} />
                  <DateField label="Nascimento" value={novoClienteDataNascimento} onChange={setNovoClienteDataNascimento} />
                  <Input label="E-mail" type="email" placeholder="email@exemplo.com" style={{ minWidth: 0 }}
                    value={novoClienteEmail} onChange={(e) => setNovoClienteEmail(e.target.value)} />
                </div>

                {/* Endereço */}
                <details style={{ marginBottom: '16px', backgroundColor: '#fff', borderRadius: '10px', border: '1px solid var(--neutral-300, #CBD5E1)', overflow: 'hidden' }}>
                  <summary className="ds-collapsible-summary" style={{ padding: '12px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '13px', fontWeight: '500', color: '#475569' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      <Icon icon="mdi:map-marker-outline" width="18" style={{ color: '#94a3b8' }} />
                      Endereço
                    </span>
                    <Icon icon="mdi:chevron-down" width="18" className="ds-details-chevron" style={{ color: '#94a3b8' }} />
                  </summary>
                  <div style={{ padding: '0 14px 14px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: isSmallScreen ? '1fr' : '160px 1fr 100px', gap: '12px', marginBottom: '12px' }}>
                      <Input label="CEP" maxLength={9} placeholder="00000-000" loading={buscandoCepNovo} style={{ minWidth: 0 }}
                        value={novoClienteCep}
                        onChange={(e) => setNovoClienteCep(formatarCep(e.target.value))}
                        onBlur={(e) => buscarCep(e.target.value, 'novo')} />
                      <Input label="Rua / Logradouro" placeholder="Av. Brasil" style={{ minWidth: 0 }}
                        value={novoClienteEndereco} onChange={(e) => setNovoClienteEndereco(e.target.value)} />
                      <Input label="Número" placeholder="123" style={{ minWidth: 0 }}
                        value={novoClienteNumero} onChange={(e) => setNovoClienteNumero(e.target.value)} />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: isSmallScreen ? '1fr' : '1fr 1fr 1fr 80px', gap: '12px' }}>
                      <Input label="Complemento" placeholder="Apto, bloco..." style={{ minWidth: 0 }}
                        value={novoClienteComplemento} onChange={(e) => setNovoClienteComplemento(e.target.value)} />
                      <Input label="Bairro" placeholder="Centro" style={{ minWidth: 0 }}
                        value={novoClienteBairro} onChange={(e) => setNovoClienteBairro(e.target.value)} />
                      <Input label="Cidade" placeholder="São Paulo" style={{ minWidth: 0 }}
                        value={novoClienteCidade} onChange={(e) => setNovoClienteCidade(e.target.value)} />
                      <Input label="UF" maxLength={2} placeholder="SP" style={{ minWidth: 0 }}
                        value={novoClienteEstado} onChange={(e) => setNovoClienteEstado(e.target.value.toUpperCase().slice(0, 2))} />
                    </div>
                  </div>
                </details>

                {/* Toggle Responsável */}
                <div style={{ marginBottom: '16px', backgroundColor: '#fff', borderRadius: '10px', border: '1px solid var(--neutral-300, #CBD5E1)', overflow: 'hidden' }}>
                  <div style={{ padding: '12px 14px' }}>
                    <Switch
                      labelPosition="left"
                      checked={temResponsavel}
                      onChange={(e) => {
                        const novo = e.target.checked
                        setTemResponsavel(novo)
                        if (novo) setNovoClienteTelefone('')
                        else { setNovoClienteResponsavelNome(''); setNovoClienteResponsavelTelefone('') }
                      }}
                      label={
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '500', color: '#475569' }}>
                          <Icon icon="mdi:account-child-outline" width="18" style={{ color: '#94a3b8' }} />
                          Aluno menor de idade?
                        </span>
                      }
                    />
                  </div>
                  {temResponsavel && (
                    <div style={{ display: 'grid', gridTemplateColumns: isSmallScreen ? '1fr' : '1fr 1fr', gap: '12px', padding: '0 14px 14px' }}>
                      <Input label="Nome do Responsável" required placeholder="Nome Responsável" style={{ minWidth: 0 }}
                        value={novoClienteResponsavelNome} onChange={(e) => setNovoClienteResponsavelNome(e.target.value)} />
                      <Input label="Telefone do Responsável" required type="tel" maxLength={15} placeholder="(00) 00000-0000" style={{ minWidth: 0 }}
                        value={novoClienteResponsavelTelefone} onChange={(e) => setNovoClienteResponsavelTelefone(formatarTelefone(e.target.value))} />
                    </div>
                  )}
                </div>

                {/* Tags / Turmas */}
                <div style={{ marginBottom: '16px' }}>
                  <label className="ds-input-label" style={{ display: 'block', marginBottom: '6px' }}>
                    Tags / Turmas
                  </label>
                  <TagInput
                    portal
                    tags={novoClienteTags}
                    onChange={setNovoClienteTags}
                    tagsDisponiveis={tagsDisponiveis}
                    onCriar={(nomeInicial) => setTagFormModal({ show: true, tag: nomeInicial ? { nome: nomeInicial, cor: '#3B82F6' } : null, contexto: 'novo' })}
                    onEditar={(tag) => setTagFormModal({ show: true, tag, contexto: 'novo' })}
                    onDeletar={(tag) => setConfirmDeleteTag({ show: true, tag })}
                  />
                </div>
              </div>
            )}

            {/* ===== STEP 2: Plano e Mensalidade ===== */}
            {stepCadastro === 2 && (() => {
              // Auto-preencher datas ao entrar no step 2
              if (criarAssinatura && !dataInicioAssinatura) {
                const hoje = new Date()
                setTimeout(() => {
                  setDataInicioAssinatura(hoje.toISOString().split('T')[0])
                  const venc = new Date(hoje)
                  venc.setDate(venc.getDate() + 30)
                  setDataVencimentoAssinatura(venc.toISOString().split('T')[0])
                }, 0)
              }
              return (
              <div>
                {/* Bolsa integral: sem plano e sem mensalidade */}
                <div style={{ marginBottom: '10px' }}>
                  <Checkbox
                    label="Aluno bolsista (bolsa integral, não paga mensalidade)"
                    checked={novoClienteBolsista}
                    onChange={(e) => {
                      const bolsista = e.target.checked
                      setNovoClienteBolsista(bolsista)
                      setCriarAssinatura(!bolsista)
                      if (bolsista) {
                        setDataInicioAssinatura(''); setDataVencimentoAssinatura(''); setPlanoSelecionado('')
                      } else {
                        const hoje = new Date()
                        setDataInicioAssinatura(hoje.toISOString().split('T')[0])
                        const venc = new Date(hoje)
                        venc.setDate(venc.getDate() + 30)
                        setDataVencimentoAssinatura(venc.toISOString().split('T')[0])
                      }
                    }}
                  />
                </div>

                {/* Toggle configurar depois */}
                {!novoClienteBolsista && (
                <div style={{ marginBottom: '16px' }}>
                  <Checkbox
                    label="Configurar mensalidade depois"
                    checked={!criarAssinatura}
                    onChange={(e) => {
                      const pular = e.target.checked
                      setCriarAssinatura(!pular)
                      if (pular) {
                        setDataInicioAssinatura(''); setDataVencimentoAssinatura(''); setPlanoSelecionado('')
                      } else if (!dataInicioAssinatura) {
                        const hoje = new Date()
                        setDataInicioAssinatura(hoje.toISOString().split('T')[0])
                        const venc = new Date(hoje)
                        venc.setDate(venc.getDate() + 30)
                        setDataVencimentoAssinatura(venc.toISOString().split('T')[0])
                      }
                    }}
                  />
                </div>
                )}

                {novoClienteBolsista ? (
                  <div style={{ padding: '14px', backgroundColor: '#f5f3ff', borderRadius: '8px', border: '1px solid #ddd6fe', fontSize: '13px', color: '#5b21b6', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                    <Icon icon="mdi:school-outline" width="20" style={{ flexShrink: 0, marginTop: '1px' }} />
                    <span>
                      O aluno fica cadastrado como <strong>Bolsista</strong>: sem plano, sem mensalidade e sem mensagens de cobrança.
                      Ele continua contando no limite de alunos do seu plano.
                    </span>
                  </div>
                ) : criarAssinatura ? (
                  <div style={{ padding: '14px', backgroundColor: '#f0f7ff', borderRadius: '8px', border: '1px solid #bbdefb' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: isSmallScreen ? '1fr' : '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                      <DateField
                        label="Data de Início"
                        value={dataInicioAssinatura}
                        onChange={(v) => {
                          setDataInicioAssinatura(v)
                          if (v) {
                            const inicio = new Date(v + 'T00:00:00')
                            inicio.setDate(inicio.getDate() + 30)
                            setDataVencimentoAssinatura(inicio.toISOString().split('T')[0])
                          }
                        }}
                      />
                      <DateField label="Vencimento" value={dataVencimentoAssinatura} onChange={setDataVencimentoAssinatura} />
                    </div>
                    <div>
                      <Select
                        label="Plano"
                        portal
                        placeholder="Selecione um plano"
                        value={planoSelecionado}
                        onChange={(v) => setPlanoSelecionado(v || '')}
                        options={planos.map(plano => ({
                          value: plano.id,
                          label: `${plano.nome} - R$ ${formatCurrency(parseFloat(plano.valor))}${plano.tipo === 'pacote' ? ` (${plano.numero_aulas} aulas)` : '/mês'}`
                        }))}
                      />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '8px' }}>
                        <Button variant="outline" size="sm" icon="mdi:plus" onClick={() => setMostrarModalCriarPlano(true)}>
                          Novo Plano
                        </Button>
                        <span style={{ fontSize: '11px', color: '#888' }}>Vencimento = início + 30 dias</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: '24px 16px', color: '#777', fontSize: '13px', backgroundColor: '#f8f9fa', borderRadius: '8px', border: '1px solid #e5e7eb' }}>
                    <Icon icon="mdi:calendar-clock-outline" width="28" style={{ color: '#999', display: 'block', margin: '0 auto 8px' }} />
                    Voce poderá configurar o plano e mensalidade na ficha do aluno.
                  </div>
                )}
              </div>
              )
            })()}

            {/* ===== STEP 3: Resumo + Boas-vindas ===== */}
            {stepCadastro === 3 && (
              <div>
                {/* Resumo */}
                <div style={{ backgroundColor: '#f8f9fa', borderRadius: '8px', padding: '14px', marginBottom: '16px', border: '1px solid #e5e7eb' }}>
                  <div style={{ fontSize: '12px', fontWeight: '600', color: '#666', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '10px' }}>Resumo do cadastro</div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                      <span style={{ color: '#666' }}>Aluno</span>
                      <span style={{ fontWeight: '600', color: '#333' }}>{novoClienteNome || '-'}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                      <span style={{ color: '#666' }}>Telefone</span>
                      <span style={{ fontWeight: '600', color: '#333' }}>{temResponsavel ? novoClienteResponsavelTelefone : novoClienteTelefone || '-'}</span>
                    </div>
                    {temResponsavel && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                        <span style={{ color: '#666' }}>Responsável</span>
                        <span style={{ fontWeight: '600', color: '#333' }}>{novoClienteResponsavelNome}</span>
                      </div>
                    )}
                    {criarAssinatura && planoSelecionado && (
                      <>
                        <div style={{ height: '1px', background: '#e5e7eb', margin: '4px 0' }} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                          <span style={{ color: '#666' }}>Plano</span>
                          <span style={{ fontWeight: '600', color: '#333' }}>{planos.find(p => p.id === planoSelecionado)?.nome || '-'}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                          <span style={{ color: '#666' }}>Valor</span>
                          <span style={{ fontWeight: '600', color: '#16a34a' }}>R$ {formatCurrency(parseFloat(planos.find(p => p.id === planoSelecionado)?.valor || 0))}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                          <span style={{ color: '#666' }}>Vencimento</span>
                          <span style={{ fontWeight: '600', color: '#333' }}>{dataVencimentoAssinatura ? new Date(dataVencimentoAssinatura + 'T00:00:00').toLocaleDateString('pt-BR') : '-'}</span>
                        </div>
                      </>
                    )}
                    {!criarAssinatura && (
                      <>
                        <div style={{ height: '1px', background: '#e5e7eb', margin: '4px 0' }} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                          <span style={{ color: '#666' }}>Mensalidade</span>
                          {novoClienteBolsista
                            ? <span style={{ fontWeight: '600', color: '#7c3aed' }}>Bolsista (isento)</span>
                            : <span style={{ fontWeight: '500', color: '#999' }}>Não criada</span>}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Boas-vindas */}
                <div style={{ padding: '14px', backgroundColor: '#f0f7ff', borderRadius: '8px', border: '1px solid #bbdefb', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                    <Checkbox
                      checked={enviarBoasVindas}
                      onChange={(e) => setEnviarBoasVindas(e.target.checked)}
                      label={
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <Icon icon="mdi:whatsapp" width="16" style={{ color: '#25D366' }} />
                          Enviar mensagem de boas-vindas
                        </span>
                      }
                    />
                    {enviarBoasVindas && (
                      <Button
                        variant="ghost"
                        size="xs"
                        icon={mostrarEdicaoBoasVindas ? 'mdi:chevron-up' : 'mdi:pencil'}
                        onClick={() => setMostrarEdicaoBoasVindas(!mostrarEdicaoBoasVindas)}
                      >
                        {mostrarEdicaoBoasVindas ? 'Fechar' : 'Editar'}
                      </Button>
                    )}
                  </div>
                  {enviarBoasVindas && mostrarEdicaoBoasVindas && (
                    <div style={{ marginTop: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <label className="ds-input-label" style={{ fontSize: '12px' }}>Personalizar mensagem:</label>
                        {mensagemBoasVindasCustom && (
                          <Button variant="ghost" size="xs" onClick={() => setMensagemBoasVindasCustom('')}>
                            Restaurar padrão
                          </Button>
                        )}
                      </div>
                      <textarea
                        value={mensagemBoasVindasCustom || `Olá, ${novoClienteNome.trim().split(' ')[0] || '[Nome]'}! 👋\n\nSeja muito bem-vindo(a)!\n\nEste é nosso canal oficial de comunicação pelo WhatsApp. Por aqui você receberá:\n\n✅ Lembretes de vencimento\n✅ Confirmações de pagamento\n✅ Comunicados importantes\n\n*Salve nosso número* para não perder nenhuma mensagem!\n\nQualquer dúvida, estamos à disposição.`}
                        onChange={(e) => setMensagemBoasVindasCustom(e.target.value)}
                        style={{ width: '100%', minHeight: '120px', padding: '10px 12px', border: '1px solid var(--neutral-300, #CBD5E1)', borderRadius: 'var(--radius-lg, 8px)', fontSize: '13px', fontFamily: 'inherit', resize: 'vertical', backgroundColor: 'white', boxSizing: 'border-box', lineHeight: '1.5', outline: 'none' }}
                        onFocus={(e) => { e.target.style.borderColor = 'var(--mensalli-green-500, #4CAF50)'; e.target.style.boxShadow = '0 0 0 3px rgba(76,175,80,0.15)' }}
                        onBlur={(e) => { e.target.style.borderColor = 'var(--neutral-300, #CBD5E1)'; e.target.style.boxShadow = 'none' }} />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Botões de navegação */}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'space-between', marginTop: '8px' }}>
              <Button
                variant="outline"
                icon={stepCadastro === 1 ? undefined : 'mdi:chevron-left'}
                onClick={() => {
                  if (stepCadastro === 1) {
                    setMostrarModalNovoCliente(false); setStepCadastro(1); setErroModalNovoCliente('')
                    setNovoClienteNome(''); setNovoClienteTelefone(''); setNovoClienteCpf(''); setNovoClienteDataNascimento('')
                    setNovoClienteEmail(''); setNovoClienteResponsavelNome(''); setNovoClienteResponsavelTelefone('')
                    setNovoClienteCep(''); setNovoClienteEndereco(''); setNovoClienteNumero('')
                    setNovoClienteComplemento(''); setNovoClienteBairro(''); setNovoClienteCidade(''); setNovoClienteEstado('')
                    setTemResponsavel(false); setCriarAssinatura(true); setNovoClienteBolsista(false); setDataInicioAssinatura(''); setDataVencimentoAssinatura(''); setPlanoSelecionado('')
                    setEnviarBoasVindas(true); setMostrarEdicaoBoasVindas(false); setMensagemBoasVindasCustom('')
                  } else {
                    setStepCadastro(stepCadastro - 1)
                    setErroModalNovoCliente('')
                  }
                }}
              >
                {stepCadastro === 1 ? 'Cancelar' : 'Voltar'}
              </Button>

              {stepCadastro < 3 ? (() => {
                const stepCompleto = stepCadastro === 1
                  ? temResponsavel
                    ? !!(novoClienteNome.trim() && novoClienteResponsavelNome.trim() && novoClienteResponsavelTelefone.trim())
                    : !!(novoClienteNome.trim() && novoClienteTelefone.trim())
                  : !criarAssinatura || !!(dataInicioAssinatura && dataVencimentoAssinatura && planoSelecionado)
                return (
                <Button
                  variant="secondary"
                  iconRight="mdi:chevron-right"
                  style={{ opacity: stepCompleto ? 1 : 0.5 }}
                  onClick={() => {
                    setErroModalNovoCliente('')
                    if (stepCadastro === 1) {
                      // Validar step 1
                      if (temResponsavel) {
                        if (!novoClienteNome.trim() || !novoClienteResponsavelNome.trim() || !novoClienteResponsavelTelefone.trim()) {
                          setErroModalNovoCliente('Preencha nome do aluno, nome e telefone do responsável'); return
                        }
                        if (!validarTelefone(novoClienteResponsavelTelefone)) {
                          setErroModalNovoCliente('Telefone do responsável inválido'); return
                        }
                      } else {
                        if (!novoClienteNome.trim() || !novoClienteTelefone.trim()) {
                          setErroModalNovoCliente('Preencha nome e telefone'); return
                        }
                        if (!validarTelefone(novoClienteTelefone)) {
                          setErroModalNovoCliente('Telefone inválido. Use (XX) XXXXX-XXXX'); return
                        }
                      }
                    }
                    if (stepCadastro === 2 && criarAssinatura) {
                      if (!dataInicioAssinatura || !dataVencimentoAssinatura || !planoSelecionado) {
                        setErroModalNovoCliente('Selecione um plano ou marque "Configurar depois"'); return
                      }
                    }
                    setStepCadastro(stepCadastro + 1)
                  }}
                >
                  Próximo
                </Button>
                )
              })() : (
                <Button variant="primary" icon="mdi:check" loading={salvandoCliente} onClick={handleCriarCliente}>
                  {aprovandoDevedor ? 'Aprovar aluno' : 'Criar Aluno'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Detalhes da Mensalidade */}
      {mostrarModalMensalidade && mensalidadeSelecionada && clienteMensalidade && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: isSmallScreen ? 'white' : 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: isSmallScreen ? 'stretch' : 'center',
            justifyContent: 'center',
            zIndex: 2000,
            padding: isSmallScreen ? 0 : '20px'
          }}
          onClick={() => {
            setMostrarModalMensalidade(false)
            setMensalidadeSelecionada(null)
            setClienteMensalidade(null)
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'white',
              borderRadius: isSmallScreen ? 0 : '12px',
              padding: isSmallScreen ? '20px' : '24px',
              maxWidth: isSmallScreen ? '100%' : '400px',
              width: '100%',
              height: isSmallScreen ? '100%' : 'auto',
              boxShadow: isSmallScreen ? 'none' : '0 8px 32px rgba(0,0,0,0.2)',
              display: 'flex',
              flexDirection: 'column'
            }}
          >
            {/* Header */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '20px',
              paddingBottom: '16px',
              borderBottom: '1px solid #e5e7eb'
            }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '600', color: '#344848' }}>
                  Detalhes da Mensalidade
                </h3>
                <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#666' }}>
                  {clienteMensalidade.nome}
                </p>
              </div>
              <button
                onClick={() => {
                  setMostrarModalMensalidade(false)
                  setMensalidadeSelecionada(null)
                  setClienteMensalidade(null)
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: '4px',
                  borderRadius: '4px'
                }}
              >
                <Icon icon="mdi:close" width="20" height="20" style={{ color: '#666' }} />
              </button>
            </div>

            {/* Status Badge */}
            <div style={{ marginBottom: '20px', textAlign: 'center' }}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 16px',
                borderRadius: '20px',
                fontSize: '13px',
                fontWeight: '600',
                backgroundColor: mensalidadeSelecionada.statusCalculado === 'pago'
                  ? '#e8f5e9'
                  : mensalidadeSelecionada.statusCalculado === 'atrasado'
                    ? '#ffebee'
                    : '#fff3e0',
                color: mensalidadeSelecionada.statusCalculado === 'pago'
                  ? '#2e7d32'
                  : mensalidadeSelecionada.statusCalculado === 'atrasado'
                    ? '#c62828'
                    : '#e65100'
              }}>
                <Icon
                  icon={
                    mensalidadeSelecionada.statusCalculado === 'pago'
                      ? 'mdi:check-circle'
                      : mensalidadeSelecionada.statusCalculado === 'atrasado'
                        ? 'mdi:alert-circle'
                        : 'mdi:clock-outline'
                  }
                  width="18"
                />
                {mensalidadeSelecionada.statusCalculado === 'pago'
                  ? 'Pago'
                  : mensalidadeSelecionada.statusCalculado === 'atrasado'
                    ? 'Atrasado'
                    : 'Em Aberto'}
              </span>
            </div>

            {/* Informações */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '24px' }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '12px',
                backgroundColor: '#f9f9f9',
                borderRadius: '8px'
              }}>
                <span style={{ fontSize: '13px', color: '#666' }}>Valor</span>
                <span style={{ fontSize: '16px', fontWeight: '600', color: '#333' }}>
                  R$ {parseFloat(mensalidadeSelecionada.valor).toFixed(2)}
                </span>
              </div>

              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '12px',
                backgroundColor: '#f9f9f9',
                borderRadius: '8px'
              }}>
                <span style={{ fontSize: '13px', color: '#666' }}>Vencimento</span>
                <span style={{ fontSize: '14px', fontWeight: '500', color: '#333' }}>
                  {new Date(mensalidadeSelecionada.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR')}
                </span>
              </div>

              {mensalidadeSelecionada.data_inicio && (
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px',
                  backgroundColor: '#f9f9f9',
                  borderRadius: '8px'
                }}>
                  <span style={{ fontSize: '13px', color: '#666' }}>Início da Assinatura</span>
                  <span style={{ fontSize: '14px', fontWeight: '500', color: '#333' }}>
                    {new Date(mensalidadeSelecionada.data_inicio + 'T00:00:00').toLocaleDateString('pt-BR')}
                  </span>
                </div>
              )}

              {mensalidadeSelecionada.statusCalculado === 'atrasado' && (
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px',
                  backgroundColor: '#ffebee',
                  borderRadius: '8px'
                }}>
                  <span style={{ fontSize: '13px', color: '#c62828' }}>Dias em Atraso</span>
                  <span style={{ fontSize: '14px', fontWeight: '600', color: '#c62828' }}>
                    {Math.floor((new Date() - new Date(mensalidadeSelecionada.data_vencimento + 'T00:00:00')) / (1000 * 60 * 60 * 24))} dias
                  </span>
                </div>
              )}
            </div>

            {/* Baixa é dada só no Financeiro — aqui é consulta */}
            <Button
              variant="outline"
              icon="mdi:cash-register"
              onClick={() => navigate('/app/financeiro')}
              style={{ width: '100%' }}
            >
              Dar baixa no Financeiro
            </Button>
          </div>
        </div>
      )}

      {/* Mini-modal para criar plano rápido */}
      {mostrarModalCriarPlano && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: isSmallScreen ? 'white' : 'rgba(0, 0, 0, 0.6)',
            display: 'flex',
            alignItems: isSmallScreen ? 'stretch' : 'center',
            justifyContent: 'center',
            zIndex: 15000,
            padding: isSmallScreen ? 0 : '20px'
          }}
          onClick={() => {
            setMostrarModalCriarPlano(false)
            setNovoPlanoNome('')
            setNovoPlanoValor('')
            setNovoPlanoCiclo('mensal')
            setNovoPlanoDescricao('')
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'white',
              borderRadius: isSmallScreen ? 0 : '12px',
              padding: isSmallScreen ? '20px' : '24px',
              maxWidth: isSmallScreen ? '100%' : '400px',
              width: '100%',
              height: isSmallScreen ? '100%' : 'auto',
              boxShadow: isSmallScreen ? 'none' : '0 8px 32px rgba(0,0,0,0.2)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'auto'
            }}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '20px'
            }}>
              <h3 style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: '600',
                color: '#1a1a1a',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                <Icon icon="material-symbols:add-circle-outline" width="24" style={{ color: '#2196F3' }} />
                Criar Novo Plano
              </h3>
              {isMobile && (
                <Button
                  variant="ghost"
                  iconOnly
                  icon="mdi:close"
                  aria-label="Fechar"
                  onClick={() => {
                    setMostrarModalCriarPlano(false)
                    setNovoPlanoNome('')
                    setNovoPlanoValor('')
                    setNovoPlanoCiclo('mensal')
                    setNovoPlanoDescricao('')
                  }}
                />
              )}
            </div>

            {/* Nome do plano */}
            <div style={{ marginBottom: '16px' }}>
              <Input
                label="Nome do Plano"
                required
                autoFocus
                placeholder="Ex: Plano Mensal"
                value={novoPlanoNome}
                onChange={(e) => setNovoPlanoNome(e.target.value)}
              />
            </div>

            {/* Valor do plano */}
            <div style={{ marginBottom: '16px' }}>
              <Input
                label="Valor"
                required
                type="number"
                step="0.01"
                min="0"
                prefix="R$"
                placeholder="0,00"
                value={novoPlanoValor}
                onChange={(e) => setNovoPlanoValor(e.target.value)}
              />
            </div>

            {/* Tipo do plano */}
            <div style={{ marginBottom: '16px' }}>
              <label className="ds-input-label" style={{ display: 'block', marginBottom: '8px' }}>
                Tipo do Plano <span style={{ color: 'var(--danger-500, #ef4444)' }}>*</span>
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {[
                  { value: 'recorrente', label: 'Recorrente' },
                  { value: 'pacote', label: 'Pacote de Aulas' }
                ].map(opt => (
                  <Button
                    key={opt.value}
                    variant="outline"
                    selected={novoPlanoTipo === opt.value}
                    selectedTone="info"
                    onClick={() => setNovoPlanoTipo(opt.value)}
                    style={{ flex: 1, fontWeight: 500 }}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            {/* Número de aulas (só para pacote) */}
            {novoPlanoTipo === 'pacote' && (
              <div style={{ marginBottom: '16px' }}>
                <Input
                  label="Número de Aulas"
                  required
                  type="number"
                  min="1"
                  placeholder="Ex: 8"
                  helper="Quantidade de aulas que o aluno pode fazer com este pacote"
                  value={novoPlanoNumeroAulas}
                  onChange={(e) => setNovoPlanoNumeroAulas(e.target.value)}
                />
              </div>
            )}

            {/* Ciclo de cobrança (só para recorrente) */}
            {novoPlanoTipo === 'recorrente' && (
            <div style={{ marginBottom: '16px' }}>
              <Select
                label="Ciclo de Cobrança"
                required
                value={novoPlanoCiclo}
                onChange={(v) => setNovoPlanoCiclo(v || 'mensal')}
                options={[
                  { value: 'mensal', label: 'Mensal' },
                  { value: 'trimestral', label: 'Trimestral' },
                  { value: 'anual', label: 'Anual' },
                ]}
              />
            </div>
            )}

            {/* Descrição/Observação */}
            <div style={{ marginBottom: '24px' }}>
              <label className="ds-input-label" style={{ display: 'block', marginBottom: '6px' }}>
                Observação
              </label>
              <textarea
                value={novoPlanoDescricao}
                onChange={(e) => setNovoPlanoDescricao(e.target.value)}
                placeholder="Descrição ou observação sobre o plano"
                rows="3"
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  border: '1px solid var(--neutral-300, #CBD5E1)',
                  borderRadius: 'var(--radius-lg, 8px)',
                  fontSize: '14px',
                  color: 'var(--color-text-primary, #1e293b)',
                  outline: 'none',
                  transition: 'border-color 0.15s, box-shadow 0.15s',
                  resize: 'vertical',
                  fontFamily: 'inherit',
                  boxSizing: 'border-box'
                }}
                onFocus={(e) => { e.target.style.borderColor = 'var(--mensalli-green-500, #4CAF50)'; e.target.style.boxShadow = '0 0 0 3px rgba(76,175,80,0.15)' }}
                onBlur={(e) => { e.target.style.borderColor = 'var(--neutral-300, #CBD5E1)'; e.target.style.boxShadow = 'none' }}
              />
            </div>

            {/* Botões */}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <Button
                variant="outline"
                onClick={() => {
                  setMostrarModalCriarPlano(false)
                  setNovoPlanoNome('')
                  setNovoPlanoValor('')
                  setNovoPlanoCiclo('mensal')
                  setNovoPlanoDescricao('')
                  setNovoPlanoTipo('recorrente')
                  setNovoPlanoNumeroAulas('')
                }}
              >
                Cancelar
              </Button>
              <Button variant="primary" onClick={handleCriarPlanoRapido}>
                Criar Plano
              </Button>
            </div>
          </div>
        </div>
      )}

      <LinkPortalConta
        isOpen={mostrarLinkPortal}
        onClose={() => setMostrarLinkPortal(false)}
        userId={userId}
      />
      <LinkLojaConta
        isOpen={mostrarLinkLoja}
        onClose={() => setMostrarLinkLoja(false)}
        userId={userId}
      />
      <EnviarProdutoModal
        isOpen={mostrarEnviarProduto}
        onClose={() => setMostrarEnviarProduto(false)}
        userId={userId}
        cliente={clienteSelecionado}
      />

      {/* Modal de Importação CSV */}
      <CsvImportModal
        isOpen={mostrarImportModal}
        onClose={() => setMostrarImportModal(false)}
        onImportComplete={(count) => {
          setMostrarImportModal(false)
          carregarClientes()
          showToast(`${count} alunos importados com sucesso!`, 'success')
        }}
        userId={userId}
        existingClients={clientes}
        planos={planos}
        limiteClientes={planoConhecido ? limiteClientes : null}
        clientesAtivos={clientes.filter(c => (c.assinatura_ativa || c.bolsista) && !c.deleted_at && !c.lixo).length}
      />

      <TagFormModal
        show={tagFormModal.show}
        tag={tagFormModal.tag}
        onClose={() => setTagFormModal({ show: false, tag: null, contexto: null })}
        onSave={handleSalvarTag}
      />

      <ConfirmModal
        isOpen={confirmDeleteTag.show}
        title="Excluir tag"
        message={confirmDeleteTag.tag ? `Tem certeza que deseja excluir a tag "${confirmDeleteTag.tag.nome}"? Ela será removida de todos os alunos que a possuem.` : ''}
        confirmText="Excluir"
        type="danger"
        onConfirm={handleDeletarTag}
        onClose={() => setConfirmDeleteTag({ show: false, tag: null })}
      />
      </>}
    </div>
  )
}

// Lista de cobranças da ficha no celular: uma linha por item (data e situação
// à esquerda, valor à direita), no lugar da tabela que virava cartão comprido.
function ListaCompacta({ itens, vazio, render }) {
  if (!itens.length) return <p className="ficha-secao__dica ficha-lista-vazia">{vazio}</p>
  return (
    <ul className="ficha-compacta">
      {itens.map(item => {
        const l = render(item)
        return (
          <li key={item.id} className="ficha-compacta__item">
            <div className="ficha-compacta__esq">
              <span className="ficha-compacta__titulo">{l.titulo}</span>
              {l.sub && <span className="ficha-compacta__sub">{l.sub}</span>}
            </div>
            <div className="ficha-compacta__dir">
              <span className="ficha-compacta__valor">{l.valor}</span>
              {l.badge}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
