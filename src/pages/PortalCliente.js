import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { QRCodeSVG } from 'qrcode.react'
import { gerarPixCopiaCola, gerarTxId } from '../services/pixService'
import { baixarRecibo } from '../utils/pdfGenerator'
import { FUNCTIONS_URL, SUPABASE_ANON_KEY as ANON_KEY } from '../supabaseClient'
import PublicPage from '../design-system/components/PublicPage'
import Button from '../design-system/components/Button'
import Input from '../design-system/components/Input'
import Card from '../design-system/components/Card'
import Badge from '../design-system/components/Badge'
import Chips from '../design-system/components/Chips'

// Máscara progressiva de CPF: 000.000.000-00 conforme o aluno digita
function maskCpf(value) {
  const d = String(value || '').replace(/\D/g, '').slice(0, 11)
  if (d.length > 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
  if (d.length > 6) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`
  if (d.length > 3) return `${d.slice(0, 3)}.${d.slice(3)}`
  return d
}

export default function PortalCliente() {
  const { token } = useParams()
  const [loading, setLoading] = useState(true)
  const [portalToast, setPortalToast] = useState(null) // { msg, tipo }
  const mostrarPortalToast = (msg, tipo = 'info') => { setPortalToast({ msg, tipo }); setTimeout(() => setPortalToast(null), 4000) }
  const [erro, setErro] = useState(null)
  const [dados, setDados] = useState(null)
  const [expandedId, setExpandedId] = useState(null)
  const [pixData, setPixData] = useState(null)
  const [pixCopied, setPixCopied] = useState(false)
  const [pagandoId, setPagandoId] = useState(null)

  // Pedido de CPF inline na hora de pagar (quando o aluno ainda não tem CPF)
  const [cpfPrompt, setCpfPrompt] = useState(null) // id da mensalidade aguardando CPF
  const [cpfInput, setCpfInput] = useState('')
  const [cpfErro, setCpfErro] = useState(null)
  const [cpfPromptMetodo, setCpfPromptMetodo] = useState('pix') // método escolhido antes de pedir o CPF

  // Tabs
  const [activeTab, setActiveTab] = useState('home')

  // Ficha editável (o próprio aluno preenche os dados dele)
  const [editandoFicha, setEditandoFicha] = useState(false)
  const [salvandoFicha, setSalvandoFicha] = useState(false)
  const [fichaForm, setFichaForm] = useState({})

  // Menu lateral
  const [menuAberto, setMenuAberto] = useState(false)

  // Agendamento (dentro do portal)
  const [agendamentoAulas, setAgendamentoAulas] = useState([])
  const [agendamentoDiasFrente, setAgendamentoDiasFrente] = useState(14)
  const [agendamentoContagem, setAgendamentoContagem] = useState({})
  const [agendamentoFixos, setAgendamentoFixos] = useState({})
  const [agendamentoFila, setAgendamentoFila] = useState({})
  const [meusAgendamentos, setMeusAgendamentos] = useState([])
  const [minhasFilas, setMinhasFilas] = useState([])
  const [agendamentoDia, setAgendamentoDia] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })
  const [agendando, setAgendando] = useState(null)
  const [cancelando, setCancelando] = useState(null)
  const [entrandoFila, setEntrandoFila] = useState(null)
  const [saindoFila, setSaindoFila] = useState(null)
  const [agendamentoTab, setAgendamentoTab] = useState('agendar') // 'agendar' | 'minhas' | 'frequencia'
  const [agendamentoCarregado, setAgendamentoCarregado] = useState(false)
  const [agendamentoBloqueado, setAgendamentoBloqueado] = useState(false)

  // O convite de instalacao do PWA saiu daqui: virou o InstalarAppPrompt
  // global (montado no App.js), que ja cobre /portal alem do /app.

  useEffect(() => {
    carregarDados()
  }, []) // eslint-disable-line

  async function carregarDados() {
    try {
      const res = await fetch(`${FUNCTIONS_URL}/portal-dados?token=${token}`, {
        headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
      })
      if (!res.ok) throw new Error('Erro')
      const json = await res.json()
      if (json.error) { setErro(json.error); setLoading(false); return }
      setDados(json)
      // Salvar token pra redirect do PWA (cookie compartilha entre Safari e standalone)
      localStorage.setItem('portal_token', token)
      document.cookie = `portal_token=${token}; path=/; max-age=${365 * 24 * 60 * 60}; SameSite=Lax`
      setLoading(false)
    } catch {
      setErro('Erro ao carregar dados. Tente novamente.')
      setLoading(false)
    }
  }

  // Abre a ficha em modo edição já preenchida com o que existe hoje
  function iniciarEdicaoFicha() {
    const d = (dados && dados.devedor) || {}
    setFichaForm({
      cpf: d.cpf ? maskCpf(d.cpf) : '',
      data_nascimento: d.data_nascimento || '',
      email: d.email || '',
      responsavel_nome: d.responsavel_nome || '',
      cep: d.cep || '',
      endereco: d.endereco || '',
      numero: d.numero || '',
      complemento: d.complemento || '',
      bairro: d.bairro || '',
      cidade: d.cidade || '',
      estado: d.estado || '',
    })
    setEditandoFicha(true)
  }

  async function salvarFicha() {
    setSalvandoFicha(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/portal-atualizar-ficha`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
        body: JSON.stringify({ token, ficha: fichaForm })
      })
      const json = await res.json()
      if (json.success) {
        await carregarDados() // recarrega pra refletir o estado real salvo no banco
        setEditandoFicha(false)
        mostrarPortalToast(json.atualizado === false ? 'Nada novo pra salvar' : 'Dados salvos! Obrigado 😊', json.atualizado === false ? 'info' : 'success')
      } else {
        mostrarPortalToast(json.error || 'Não foi possível salvar', 'error')
      }
    } catch {
      mostrarPortalToast('Erro ao salvar. Tente novamente.', 'error')
    } finally {
      setSalvandoFicha(false)
    }
  }

  // Quando o link vem com ?editar=ficha (botão "Pedir ficha" da escola),
  // abre direto na aba de dados em modo edição.
  useEffect(() => {
    if (!dados) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('editar') === 'ficha') {
      setActiveTab('perfil')
      iniciarEdicaoFicha()
    }
  }, [dados]) // eslint-disable-line

  const handlePagar = async (mensalidade, cpfManual, metodo) => {
    // Clique no card já aberto = fechar (mas não quando é retentativa com CPF ou escolha de método)
    if (expandedId === mensalidade.id && !cpfManual && !metodo) {
      setExpandedId(null); setPixData(null); setPixCopied(false); setCpfPrompt(null); return
    }

    if (dados.asaas_configurado && dados.metodo_pagamento === 'asaas_link') {
      const formasPg = dados.formas_pagamento || { pix: true }
      const temOutrasFormas = formasPg.cartao || formasPg.boleto
      // Se o gestor liberou mais de uma forma e o aluno ainda não escolheu, abre o seletor
      if (temOutrasFormas && !metodo) {
        setExpandedId(mensalidade.id)
        setPixData(null); setCpfPrompt(null)
        return
      }
      const metodoFinal = metodo || 'pix'
      setPagandoId(mensalidade.id)
      setExpandedId(mensalidade.id)
      setPixData(null)
      try {
        const body = { token, mensalidade_id: mensalidade.id, metodo: metodoFinal }
        if (cpfManual) body.cpf = cpfManual.replace(/\D/g, '')
        const res = await fetch(`${FUNCTIONS_URL}/portal-pagar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` },
          body: JSON.stringify(body)
        })
        const json = await res.json()
        if (json.success) {
          setCpfPrompt(null)
          const enc = { valorBase: json.valor_base, multa: json.multa, juros: json.juros, valorTotal: json.valor_total, diasAtraso: json.dias_atraso }
          if (json.pix_copia_cola) {
            setPixData({ pixCode: json.pix_copia_cola, qrImage: json.pix_qr_code || null, invoiceUrl: json.invoice_url, metodo: json.metodo || metodoFinal, ...enc })
          } else if (json.invoice_url) {
            setPixData({ invoiceUrl: json.invoice_url, metodo: json.metodo || metodoFinal, ...enc })
            window.open(json.invoice_url, '_blank')
          }
          await carregarDados()
        } else if (json.code === 'cpf_required' || json.code === 'cpf_invalid') {
          // Falta CPF (ou veio inválido): abre o campo inline em vez de só avisar
          setCpfPrompt(mensalidade.id)
          setCpfPromptMetodo(metodoFinal) // guarda o método pra retomar após o CPF
          setCpfErro(json.code === 'cpf_invalid' ? 'CPF inválido. Confira os números.' : null)
        } else { mostrarPortalToast(json.error || 'Erro ao gerar pagamento', 'error'); setExpandedId(null) }
      } catch { mostrarPortalToast('Erro ao processar pagamento', 'error'); setExpandedId(null) }
      finally { setPagandoId(null) }
      return
    }

    if (!dados.empresa.chave_pix) {
      mostrarPortalToast('Chave PIX não configurada. Entre em contato com o estabelecimento.', 'error'); return
    }

    const pixCode = gerarPixCopiaCola({
      chavePix: dados.empresa.chave_pix,
      valor: parseFloat(mensalidade.valor),
      nomeRecebedor: dados.empresa.nome || 'Empresa',
      cidadeRecebedor: 'SAO PAULO',
      txid: gerarTxId(mensalidade.id)
    })
    setExpandedId(mensalidade.id)
    setPixData({ pixCode })
    setPixCopied(false)
  }

  const copiarPix = async () => {
    if (!pixData?.pixCode) return
    try {
      await navigator.clipboard.writeText(pixData.pixCode)
      setPixCopied(true); setTimeout(() => setPixCopied(false), 3000)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = pixData.pixCode; document.body.appendChild(ta)
      ta.select(); document.execCommand('copy'); document.body.removeChild(ta)
      setPixCopied(true); setTimeout(() => setPixCopied(false), 3000)
    }
  }

  const handleBaixarRecibo = async (mensalidade) => {
    try {
      await baixarRecibo({
        nomeEmpresa: dados.empresa.nome, nomeCliente: dados.devedor.nome,
        valor: mensalidade.valor, dataVencimento: mensalidade.data_vencimento,
        dataPagamento: mensalidade.updated_at, formaPagamento: mensalidade.forma_pagamento || 'PIX',
        chavePix: dados.empresa.chave_pix,
        cpfCnpj: dados.empresa.cnpj || dados.empresa.cpf_cnpj || '',
        emailEmpresa: dados.empresa.email_empresa || dados.empresa.email || '',
        telefoneEmpresa: dados.empresa.telefone || '',
        logoUrl: dados.empresa.logo_url || '',
        descricao: 'Mensalidade'
      })
    } catch (error) { console.error('Erro ao gerar recibo:', error); mostrarPortalToast('Erro ao gerar recibo', 'error') }
  }

  const formatarValor = (valor) => parseFloat(valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  const formatarData = (data) => {
    if (!data) return '-'
    const d = new Date(data + 'T00:00:00')
    return d.toLocaleDateString('pt-BR')
  }

  const getStatusInfo = (mensalidade) => {
    if (mensalidade.status === 'pago') return { label: 'Pago', color: 'var(--color-brand-fill)', bg: 'var(--mensalli-green-50)', icon: 'mdi:check-circle' }
    const h = new Date(); h.setHours(0, 0, 0, 0)
    const v = new Date(mensalidade.data_vencimento + 'T00:00:00')
    const diff = Math.floor((h - v) / (1000 * 60 * 60 * 24))
    if (v < h) return { label: 'Atrasado', color: 'var(--danger-700)', bg: 'var(--danger-50)', icon: 'mdi:alert-circle', diasAtraso: diff }
    if (v.getTime() === h.getTime()) return { label: 'Vence hoje', color: 'var(--warning-500)', bg: 'var(--warning-50)', icon: 'mdi:clock-alert' }
    return { label: 'Em aberto', color: 'var(--info-500)', bg: 'var(--info-50)', icon: 'mdi:clock-outline' }
  }

  // Carregando e link inválido: molde comum das páginas do aluno
  if (loading) return <PublicPage.Carregando />

  if (erro) return <PublicPage.Erro titulo="Link inválido" descricao={erro} />

  const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
  const diasAteVencer = (m) => {
    const vencimento = new Date(m.data_vencimento + 'T00:00:00')
    return Math.ceil((vencimento - hoje) / (1000 * 60 * 60 * 24))
  }
  // Pendente = o que ja e cobravel (vencido, vence hoje ou nos proximos 3 dias).
  // E o que alimenta os contadores/badges de pendencia, entao nao entra fatura futura aqui.
  const pendentes = dados.mensalidades.filter(m => m.status !== 'pago' && diasAteVencer(m) <= 3)
  // Futuras = ainda longe do vencimento, mas pagaveis por antecipacao numa secao separada
  const futuras = dados.mensalidades
    .filter(m => m.status !== 'pago' && diasAteVencer(m) > 3)
    .sort((a, b) => a.data_vencimento.localeCompare(b.data_vencimento))
  const pagas = dados.mensalidades.filter(m => m.status === 'pago')
  const temAtrasadas = pendentes.some(m => new Date(m.data_vencimento + 'T00:00:00') < hoje)
  const inicialEmpresa = (dados.empresa.nome || 'E').charAt(0).toUpperCase()
  const primeiroNome = dados.devedor.nome.split(' ')[0]

  // Stats
  const totalPago = pagas.reduce((acc, m) => acc + parseFloat(m.valor), 0)
  const presencasTotal = dados.presencas?.length || 0
  const presencasPresente = dados.presencas?.filter(p => p.presente).length || 0
  const pctFrequencia = presencasTotal > 0 ? Math.round((presencasPresente / presencasTotal) * 100) : null

  // Avisos reais do banco (vem da edge function portal-dados)
  const TIPOS_PORTAL = {
    aviso: { icon: 'mdi:alert-circle-outline', badge: 'warning', cor: 'var(--warning-700)', fundo: 'var(--warning-50)' },
    evento: { icon: 'mdi:trophy-outline', badge: 'info', cor: 'var(--info-700)', fundo: 'var(--info-50)' },
    novidade: { icon: 'mdi:plus-circle-outline', badge: 'success', cor: 'var(--color-brand-fill)', fundo: 'var(--mensalli-green-50)' },
    promocao: { icon: 'mdi:tag-outline', badge: 'danger', cor: 'var(--danger-700)', fundo: 'var(--danger-50)' },
    geral: { icon: 'mdi:chat-outline', badge: 'default', cor: 'var(--neutral-600)', fundo: 'var(--neutral-100)' }
  }
  const avisosReais = (dados.avisos || []).map(a => {
    const tipoInfo = TIPOS_PORTAL[a.tipo] || TIPOS_PORTAL.geral
    return {
      id: a.id,
      tipo: a.tipo || 'geral',
      titulo: a.titulo,
      conteudo: a.conteudo || '',
      criado_em: a.created_at ? a.created_at.split('T')[0] : '',
      autor: dados.empresa.nome,
      icone: a.fixado ? 'mdi:pin' : tipoInfo.icon,
      badge: tipoInfo.badge,
      cor: tipoInfo.cor,
      fundo: tipoInfo.fundo,
      imagem_url: a.imagem_url || null
    }
  })

  const formatarDataRelativa = (dataStr) => {
    const data = new Date(dataStr + 'T00:00:00')
    const agora = new Date(); agora.setHours(0, 0, 0, 0)
    const diff = Math.floor((agora - data) / (1000 * 60 * 60 * 24))
    if (diff === 0) return 'Hoje'
    if (diff === 1) return 'Ontem'
    if (diff < 7) return `${diff} dias atras`
    return data.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })
  }

  // Avisos não lidos (compara com último visto salvo no localStorage)
  const ultimoAvisoVisto = localStorage.getItem(`avisos_visto_${token}`)
  const avisosNaoLidos = avisosReais.filter(a => !ultimoAvisoVisto || a.id > ultimoAvisoVisto).length

  // === AGENDAMENTO ===
  const agHeaders = { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
  const slug = dados?.agendamento_slug
  const devedorId = dados?.devedor_id

  const carregarAgendamento = async () => {
    if (!slug || !devedorId) return
    try {
      const [dadosRes, idRes] = await Promise.all([
        fetch(`${FUNCTIONS_URL}/agendamento-dados?slug=${slug}`, { headers: agHeaders }),
        fetch(`${FUNCTIONS_URL}/agendamento-identificar`, {
          method: 'POST', headers: agHeaders,
          body: JSON.stringify({ slug, telefone: dados.devedor_telefone || '0', devedor_id: devedorId })
        })
      ])
      const dadosJson = await dadosRes.json()
      const idJson = await idRes.json()

      setAgendamentoAulas(dadosJson.aulas || [])
      setAgendamentoDiasFrente(dadosJson.empresa?.dias_frente ?? 14)
      setAgendamentoContagem(dadosJson.agendamentos_contagem || {})
      setAgendamentoFixos(dadosJson.fixos_contagem || {})
      setAgendamentoFila(dadosJson.fila_contagem || {})

      if (idJson.bloqueado) setAgendamentoBloqueado(true)
      if (idJson.encontrado) {
        setMeusAgendamentos(idJson.agendamentos || [])
        setMinhasFilas(idJson.filas || [])
      }
      setAgendamentoCarregado(true)
    } catch (e) { console.error('Erro carregar agendamento:', e) }
  }

  const agendarAula = async (aula, data) => {
    setAgendando(`${aula.id}_${data}`)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-agendar`, {
        method: 'POST', headers: agHeaders,
        body: JSON.stringify({ slug, devedor_id: devedorId, aula_id: aula.id, data })
      })
      const json = await res.json()
      if (json.sucesso) {
        const chave = `${aula.id}_${data}`
        setAgendamentoContagem(prev => ({ ...prev, [chave]: (prev[chave] || 0) + 1 }))
        setMeusAgendamentos(prev => [...prev, { ...json.agendamento, aula: { dia_semana: aula.dia_semana, horario: aula.horario, descricao: aula.descricao } }])
      } else {
        mostrarPortalToast(json.error || 'Erro ao agendar', 'error')
      }
    } catch { mostrarPortalToast('Erro ao agendar', 'error') }
    finally { setAgendando(null) }
  }

  const cancelarAgendamento = async (agendamento) => {
    setCancelando(agendamento.id)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-cancelar`, {
        method: 'POST', headers: agHeaders,
        body: JSON.stringify({ slug, devedor_id: devedorId, agendamento_id: agendamento.id })
      })
      const json = await res.json()
      if (json.sucesso) {
        const chave = `${agendamento.aula_id}_${agendamento.data}`
        setAgendamentoContagem(prev => ({ ...prev, [chave]: Math.max(0, (prev[chave] || 1) - 1) }))
        setMeusAgendamentos(prev => prev.filter(a => a.id !== agendamento.id))
      } else { mostrarPortalToast(json.error || 'Erro ao cancelar', 'error') }
    } catch { mostrarPortalToast('Erro ao cancelar', 'error') }
    finally { setCancelando(null) }
  }

  const entrarNaFila = async (aula, data) => {
    setEntrandoFila(`${aula.id}_${data}`)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fila-entrar`, {
        method: 'POST', headers: agHeaders,
        body: JSON.stringify({ slug, devedor_id: devedorId, aula_id: aula.id, data })
      })
      const json = await res.json()
      if (json.sucesso) {
        setMinhasFilas(prev => [...prev, { id: json.fila_id, aula_id: aula.id, data, posicao: json.posicao, status: 'aguardando', aula: { dia_semana: aula.dia_semana, horario: aula.horario, descricao: aula.descricao } }])
        const key = `${aula.id}_${data}`
        setAgendamentoFila(prev => ({ ...prev, [key]: (prev[key] || 0) + 1 }))
      } else { mostrarPortalToast(json.error || 'Erro ao entrar na fila', 'error') }
    } catch { mostrarPortalToast('Erro ao entrar na fila', 'error') }
    finally { setEntrandoFila(null) }
  }

  const sairDaFila = async (fila) => {
    setSaindoFila(fila.id)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fila-sair`, {
        method: 'POST', headers: agHeaders,
        body: JSON.stringify({ slug, devedor_id: devedorId, fila_id: fila.id })
      })
      const json = await res.json()
      if (json.sucesso) {
        setMinhasFilas(prev => prev.filter(f => f.id !== fila.id))
        const key = `${fila.aula_id}_${fila.data}`
        setAgendamentoFila(prev => ({ ...prev, [key]: Math.max(0, (prev[key] || 1) - 1) }))
      } else { mostrarPortalToast(json.error || 'Erro', 'error') }
    } catch { mostrarPortalToast('Erro', 'error') }
    finally { setSaindoFila(null) }
  }

  // Helpers agendamento
  const agVagasRestantes = (aulaId, data) => {
    const aula = agendamentoAulas.find(a => a.id === aulaId)
    if (!aula) return 0
    return aula.capacidade - (agendamentoFixos[aulaId] || 0) - (agendamentoContagem[`${aulaId}_${data}`] || 0)
  }
  const agJaAgendou = (aulaId, data) => meusAgendamentos.some(a => a.aula_id === aulaId && a.data === data)
  const agNaFila = (aulaId, data) => minhasFilas.find(f => f.aula_id === aulaId && f.data === data && (f.status === 'aguardando' || f.status === 'notificado'))
  const agFilaCount = (aulaId, data) => agendamentoFila[`${aulaId}_${data}`] || 0

  const gerarProximasDatasAg = () => {
    const datas = []
    const hoje = new Date()
    // Limite de dias à frente da empresa (Configurações > Agendamento online)
    for (let i = 0; i <= agendamentoDiasFrente; i++) {
      const d = new Date(hoje)
      d.setDate(d.getDate() + i)
      if (agendamentoAulas.some(a => a.dia_semana === d.getDay())) datas.push(d)
    }
    return datas
  }

  const DIAS_SEMANA_AG = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
  const DIAS_SEMANA_FULL = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']

  // Troca de aba (Aulas carrega o agendamento na primeira vez; Avisos marca como lido)
  const handleTabChange = (tabId) => {
    setActiveTab(tabId)
    if (tabId === 'aulas' && !agendamentoCarregado && dados?.agendamento_ativo && isPremium) carregarAgendamento()
    if (tabId === 'aulas' && agendamentoTab === 'agendar' && !isPremium) setAgendamentoTab('agendar')
    if (tabId === 'feed' && avisosReais.length > 0) {
      localStorage.setItem(`avisos_visto_${token}`, avisosReais[0].id)
    }
  }

  // Plano do admin (controla features do portal)
  const planoAdmin = dados?.plano_admin || 'starter'
  const isStarter = planoAdmin === 'starter'
  const isPremium = planoAdmin === 'premium'

  // Tab content — todas visíveis, bloqueio por plano dentro do conteúdo
  // ===== Helpers da ficha editável =====
  const fichaLabelStyle = { fontSize: 11, color: 'var(--neutral-400)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 4, display: 'block' }

  const campoView = (label, valor, full) => valor ? (
    <div style={{ gridColumn: full ? '1 / -1' : 'auto' }}>
      <div style={fichaLabelStyle}>{label}</div>
      <div style={{ fontSize: 14, color: 'var(--neutral-900)', fontWeight: 500, wordBreak: 'break-word' }}>{valor}</div>
    </div>
  ) : null

  const campoInput = (label, key, opts = {}) => (
    <div style={{ gridColumn: opts.full ? '1 / -1' : 'auto' }}>
      <Input
        label={label}
        type={opts.type || 'text'}
        inputMode={opts.inputMode}
        value={fichaForm[key] || ''}
        onChange={e => setFichaForm(f => ({ ...f, [key]: opts.mask ? opts.mask(e.target.value) : e.target.value }))}
        placeholder={opts.placeholder || ''}
        maxLength={opts.maxLength}
        fullWidth
      />
    </div>
  )

  const campoTravado = (label, valor, full) => valor ? (
    <div style={{ gridColumn: full ? '1 / -1' : 'auto' }}>
      <Input label={label} value={valor} disabled readOnly iconRight="mdi:lock-outline" fullWidth />
    </div>
  ) : null

  const tabs = [
    { id: 'home', icon: 'mdi:home-variant', label: 'Inicio' },
    { id: 'feed', icon: 'mdi:newspaper-variant-outline', label: 'Avisos' },
    { id: 'pagamentos', icon: 'mdi:credit-card-outline', label: 'Pagar' },
    { id: 'aulas', icon: 'mdi:calendar-check', label: 'Aulas' }
  ]

  return (
    <div style={{ minHeight: '100vh', background: 'var(--neutral-100)', paddingBottom: 80 }}>
      {/* Toast */}
      {portalToast && (
        <div style={{
          position: 'fixed', top: 20, left: '50%', transform: 'translateX(-50%)',
          padding: '10px 20px', borderRadius: 10, zIndex: 9999,
          backgroundColor: portalToast.tipo === 'error' ? 'var(--danger-50)' : portalToast.tipo === 'success' ? 'var(--mensalli-green-50)' : 'var(--neutral-50)',
          color: portalToast.tipo === 'error' ? 'var(--danger-700)' : portalToast.tipo === 'success' ? 'var(--color-brand-fill)' : 'var(--neutral-800)',
          border: `1px solid ${portalToast.tipo === 'error' ? 'var(--danger-100)' : portalToast.tipo === 'success' ? 'var(--mensalli-green-100)' : 'var(--neutral-200)'}`,
          fontSize: 13, fontWeight: 600, boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
          maxWidth: '90%', textAlign: 'center', animation: 'fadeIn 0.2s ease'
        }}>{portalToast.msg}</div>
      )}

      <style>{`
        @keyframes spin { to { transform: rotate(360deg) } }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: translateY(0) } }
        @keyframes expandIn { from { max-height: 0; opacity: 0 } to { max-height: 700px; opacity: 1 } }
        @keyframes pulse { 0%, 100% { transform: scale(1) } 50% { transform: scale(1.05) } }
        .hide-scrollbar::-webkit-scrollbar { display: none; }
        @keyframes shimmer { 0% { background-position: -200% 0 } 100% { background-position: 200% 0 } }
        .ptab { animation: fadeIn 0.3s ease both; }
        .ptab > *:nth-child(1) { animation: fadeIn 0.3s ease 0.05s both; }
        .ptab > *:nth-child(2) { animation: fadeIn 0.3s ease 0.1s both; }
        .ptab > *:nth-child(3) { animation: fadeIn 0.3s ease 0.15s both; }
        .ptab > *:nth-child(4) { animation: fadeIn 0.3s ease 0.2s both; }
        .ptab > *:nth-child(5) { animation: fadeIn 0.3s ease 0.25s both; }
      `}</style>

      {/* Top App Bar fixo */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'linear-gradient(135deg, var(--neutral-900) 0%, var(--neutral-800) 100%)',
        padding: '12px 16px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        boxShadow: '0 2px 10px rgba(0,0,0,0.2)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {dados.empresa.logo_url ? (
            <div style={{
              width: 36, height: 36, borderRadius: 10,
              background: 'var(--neutral-0)', overflow: 'hidden',
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
            }}>
              <img src={dados.empresa.logo_url} alt={dados.empresa.nome}
                style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 3 }} />
            </div>
          ) : (
            <div style={{
              width: 36, height: 36, borderRadius: 10,
              background: 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 16, fontWeight: 800, color: 'var(--neutral-0)', flexShrink: 0
            }}>
              {inicialEmpresa}
            </div>
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{
              fontSize: 15, fontWeight: 700, color: 'var(--neutral-0)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200
            }}>
              {dados.empresa.nome}
            </div>
          </div>
        </div>
        {/* Avatar com dropdown */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setMenuAberto(!menuAberto)}
            style={{
              width: 34, height: 34, borderRadius: '50%',
              background: 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))',
              border: '2px solid rgba(255,255,255,0.3)',
              cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'var(--neutral-0)', fontSize: 14, fontWeight: 700, padding: 0
            }}
          >
            {primeiroNome.charAt(0).toUpperCase()}
          </button>

          {/* Dropdown */}
          {menuAberto && (
            <>
              <div onClick={() => setMenuAberto(false)} style={{ position: 'fixed', inset: 0, zIndex: 199 }} />
              <div style={{
                position: 'absolute', top: 42, right: 0, zIndex: 200,
                background: 'var(--neutral-0)', borderRadius: 12, padding: '6px',
                boxShadow: '0 4px 20px rgba(0,0,0,0.15)', border: '1px solid var(--neutral-200)',
                minWidth: 180, animation: 'fadeIn 0.15s ease'
              }}>
                <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--neutral-100)' }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--neutral-900)' }}>{dados.devedor.nome}</div>
                  <div style={{ fontSize: 12, color: 'var(--neutral-400)', marginTop: 1 }}>{dados.devedor.plano_nome || 'Aluno'}</div>
                </div>
                <button
                  onClick={() => { setActiveTab('perfil'); setMenuAberto(false) }}
                  style={{
                    width: '100%', padding: '10px 12px', background: 'transparent',
                    border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10,
                    borderRadius: 8, fontSize: 13, fontWeight: 500, color: 'var(--neutral-700)'
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--neutral-50)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icon icon="mdi:account-circle-outline" width="18" style={{ color: 'var(--neutral-500)' }} />
                  Meus Dados
                </button>
                <button
                  onClick={() => {
                    localStorage.removeItem('portal_token')
                    document.cookie = 'portal_token=; path=/; max-age=0'
                    window.location.href = '/'
                  }}
                  style={{
                    width: '100%', padding: '10px 12px', background: 'transparent',
                    border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10,
                    borderRadius: 8, fontSize: 13, fontWeight: 500, color: 'var(--danger-500)'
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--danger-50)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icon icon="mdi:logout" width="18" style={{ color: 'var(--danger-500)' }} />
                  Sair
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Hero section - esconde na tab feed */}
      <div style={{
        background: 'linear-gradient(135deg, var(--neutral-900) 0%, var(--neutral-800) 50%, var(--neutral-900) 100%)',
        padding: (activeTab === 'feed' || activeTab === 'pagamentos' || activeTab === 'aulas') ? '0' : '16px 20px 40px',
        maxHeight: (activeTab === 'feed' || activeTab === 'pagamentos' || activeTab === 'aulas') ? '0' : '300px',
        overflow: 'hidden', transition: 'all 0.3s ease',
        position: 'relative'
      }}>
        <div style={{
          position: 'absolute', top: -40, right: -40, width: 160, height: 160,
          borderRadius: '50%', background: 'rgba(34,197,94,0.08)'
        }} />
        <div style={{
          position: 'absolute', bottom: -20, left: -20, width: 100, height: 100,
          borderRadius: '50%', background: 'rgba(59,130,246,0.06)'
        }} />

        <div style={{ position: 'relative', zIndex: 1 }}>
          <div style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)', marginBottom: 2 }}>Ola,</div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--neutral-0)', letterSpacing: '-0.5px' }}>{primeiroNome}!</div>
        </div>

        <div style={{ marginTop: 16, position: 'relative', zIndex: 1 }}>
          {pendentes.length === 0 ? (
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 8,
              background: 'rgba(34,197,94,0.15)', backdropFilter: 'blur(8px)',
              padding: '8px 16px', borderRadius: 24, border: '1px solid rgba(34,197,94,0.2)'
            }}>
              <Icon icon="mdi:check-circle" width="18" style={{ color: 'var(--mensalli-green-300)' }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--mensalli-green-300)' }}>Tudo em dia</span>
            </div>
          ) : (
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 8,
              background: temAtrasadas ? 'rgba(239,68,68,0.15)' : 'rgba(251,191,36,0.15)',
              backdropFilter: 'blur(8px)',
              padding: '8px 16px', borderRadius: 24,
              border: `1px solid ${temAtrasadas ? 'rgba(239,68,68,0.2)' : 'rgba(251,191,36,0.2)'}`
            }}>
              <Icon icon={temAtrasadas ? 'mdi:alert-circle' : 'mdi:clock-outline'} width="18"
                style={{ color: temAtrasadas ? 'var(--danger-300)' : 'var(--warning-100)' }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: temAtrasadas ? 'var(--danger-300)' : 'var(--warning-100)' }}>
                {pendentes.length} {pendentes.length === 1 ? 'pendencia' : 'pendencias'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Content area com overlap */}
      <div style={{ maxWidth: 480, margin: '-16px auto 0', padding: '0 16px', position: 'relative', zIndex: 2 }}>

        {/* ===== TAB HOME ===== */}
        {activeTab === 'home' && (
          <div className="ptab">
            {/* Quick Stats */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              {/* Plano card */}
              <div style={{
                background: 'var(--neutral-0)', borderRadius: 16, padding: '16px 14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                border: '1px solid rgba(0,0,0,0.04)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <div style={{
                    width: 32, height: 32, borderRadius: 10,
                    background: 'linear-gradient(135deg, var(--info-100), var(--info-100))',
                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                  }}>
                    <Icon icon="mdi:star-four-points" width="16" style={{ color: 'var(--info-500)' }} />
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--neutral-400)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Plano</span>
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)', lineHeight: 1.2 }}>
                  {dados.devedor.plano_nome || 'Sem plano'}
                </div>
                {dados.devedor.plano_valor && (
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginTop: 2 }}>{formatarValor(dados.devedor.plano_valor)}/mes</div>
                )}
              </div>

              {/* Próxima Aula */}
              <div onClick={() => handleTabChange('aulas')} style={{
                background: 'var(--neutral-0)', borderRadius: 16, padding: '16px 14px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                border: '1px solid rgba(0,0,0,0.04)', cursor: 'pointer'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <div style={{
                    width: 32, height: 32, borderRadius: 10,
                    background: 'linear-gradient(135deg, var(--info-50), var(--info-100))',
                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                  }}>
                    <Icon icon="mdi:calendar-clock" width="16" style={{ color: 'var(--info-500)' }} />
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--neutral-400)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Proxima aula</span>
                </div>
                {dados.grade_horarios && dados.grade_horarios.length > 0 ? (() => {
                  const hojeDia = new Date().getDay()
                  const diasAbrev = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab']
                  for (let offset = 0; offset < 7; offset++) {
                    const dia = (hojeDia + offset) % 7
                    const aulas = dados.grade_horarios.filter(g => g.dia_semana === dia)
                    if (aulas.length > 0) {
                      const sorted = [...aulas].sort((a, b) => (a.horario || '').localeCompare(b.horario || ''))
                      const h = sorted[0].horario ? sorted[0].horario.slice(0, 5) : '--:--'
                      const label = offset === 0 ? 'Hoje' : offset === 1 ? 'Amanha' : diasAbrev[dia]
                      return (
                        <div key="prox">
                          <div style={{ fontSize: 15, fontWeight: 700, color: offset === 0 ? 'var(--info-500)' : 'var(--neutral-900)', lineHeight: 1.2 }}>
                            {label} as {h}
                          </div>
                          {sorted[0].descricao && (
                            <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginTop: 2 }}>
                              {sorted[0].descricao}
                            </div>
                          )}
                        </div>
                      )
                    }
                  }
                  return <div style={{ fontSize: 13, color: 'var(--neutral-400)' }}>Sem aulas</div>
                })() : (
                  <div style={{ fontSize: 13, color: 'var(--neutral-400)' }}>Sem aulas</div>
                )}
              </div>
            </div>

            {/* Frequencia + Aulas restantes row */}
            <div style={{ display: 'grid', gridTemplateColumns: pctFrequencia !== null && dados.devedor.aulas_restantes != null ? '1fr 1fr' : '1fr', gap: 10, marginBottom: 12 }}>
              {/* Frequencia mini */}
              {pctFrequencia !== null && (
                <div style={{
                  background: 'var(--neutral-0)', borderRadius: 16, padding: '16px 14px',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                  border: '1px solid rgba(0,0,0,0.04)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <div style={{
                      width: 32, height: 32, borderRadius: 10,
                      background: `linear-gradient(135deg, ${pctFrequencia >= 75 ? 'var(--mensalli-green-50), var(--mensalli-green-100)' : pctFrequencia >= 50 ? 'var(--warning-50), var(--warning-100)' : 'var(--danger-50), var(--danger-100)'})`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      <Icon icon="mdi:chart-arc" width="16" style={{ color: pctFrequencia >= 75 ? 'var(--color-brand-fill)' : pctFrequencia >= 50 ? 'var(--warning-700)' : 'var(--danger-700)' }} />
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--neutral-400)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Frequencia</span>
                  </div>
                  <div style={{ fontSize: 28, fontWeight: 800, color: pctFrequencia >= 75 ? 'var(--color-brand-fill)' : pctFrequencia >= 50 ? 'var(--warning-700)' : 'var(--danger-700)', lineHeight: 1 }}>
                    {pctFrequencia}%
                  </div>
                  <div style={{
                    height: 4, borderRadius: 2, background: 'var(--neutral-200)', marginTop: 8, overflow: 'hidden'
                  }}>
                    <div style={{
                      height: '100%', borderRadius: 2, transition: 'width 0.5s ease',
                      width: `${pctFrequencia}%`,
                      background: pctFrequencia >= 75 ? 'var(--color-brand-fill)' : pctFrequencia >= 50 ? 'var(--warning-700)' : 'var(--danger-700)'
                    }} />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginTop: 6, fontWeight: 600 }}>
                    {presencasPresente}/{presencasTotal} aula{presencasTotal !== 1 ? 's' : ''}
                    {pctFrequencia === 100 ? ' - Nenhuma falta!' : presencasTotal - presencasPresente === 1 ? ' - 1 falta' : ` - ${presencasTotal - presencasPresente} faltas`}
                  </div>
                </div>
              )}

              {/* Aulas restantes mini */}
              {dados.devedor.aulas_restantes != null && (
                <div style={{
                  background: 'var(--neutral-0)', borderRadius: 16, padding: '16px 14px',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                  border: `1px solid ${dados.devedor.aulas_restantes <= 0 ? 'rgba(239,68,68,0.2)' : dados.devedor.aulas_restantes <= 2 ? 'rgba(217,119,6,0.2)' : 'rgba(0,0,0,0.04)'}`
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <div style={{
                      width: 32, height: 32, borderRadius: 10,
                      background: dados.devedor.aulas_restantes <= 0 ? 'linear-gradient(135deg, var(--danger-50), var(--danger-100))' : dados.devedor.aulas_restantes <= 2 ? 'linear-gradient(135deg, var(--warning-50), var(--warning-100))' : 'linear-gradient(135deg, var(--info-50), var(--info-100))',
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      <Icon icon="mdi:ticket-confirmation-outline" width="16" style={{
                        color: dados.devedor.aulas_restantes <= 0 ? 'var(--danger-700)' : dados.devedor.aulas_restantes <= 2 ? 'var(--warning-700)' : 'var(--info-500)'
                      }} />
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--neutral-400)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Creditos</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                    <span style={{
                      fontSize: 28, fontWeight: 800, lineHeight: 1,
                      color: dados.devedor.aulas_restantes <= 0 ? 'var(--danger-700)' : dados.devedor.aulas_restantes <= 2 ? 'var(--warning-700)' : 'var(--info-500)'
                    }}>
                      {dados.devedor.aulas_restantes}
                    </span>
                    <span style={{ fontSize: 14, color: 'var(--neutral-400)', fontWeight: 500 }}>/{dados.devedor.aulas_total}</span>
                  </div>
                  <div style={{
                    height: 4, borderRadius: 2, background: 'var(--neutral-200)', marginTop: 8, overflow: 'hidden'
                  }}>
                    <div style={{
                      height: '100%', borderRadius: 2, transition: 'width 0.5s ease',
                      width: `${dados.devedor.aulas_total > 0 ? Math.max((dados.devedor.aulas_restantes / dados.devedor.aulas_total) * 100, 0) : 0}%`,
                      background: dados.devedor.aulas_restantes <= 0 ? 'var(--danger-700)' : dados.devedor.aulas_restantes <= 2 ? 'var(--warning-700)' : 'var(--info-500)'
                    }} />
                  </div>
                  {dados.devedor.aulas_restantes <= 0 && (
                    <div style={{ fontSize: 11, color: 'var(--danger-700)', fontWeight: 600, marginTop: 6 }}>Pacote esgotado</div>
                  )}
                </div>
              )}
            </div>

            {/* Barra de alerta de pendencias */}
            {pendentes.length > 0 && (
              <div
                onClick={() => { setActiveTab('pagamentos'); setTimeout(() => handlePagar(pendentes[0]), 150) }}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '12px 16px', borderRadius: 12, marginBottom: 12, cursor: 'pointer',
                  background: temAtrasadas ? 'linear-gradient(135deg, var(--danger-50), var(--danger-50))' : 'linear-gradient(135deg, var(--warning-50), var(--warning-50))',
                  border: `1px solid ${temAtrasadas ? 'var(--danger-100)' : 'var(--warning-100)'}`,
                  transition: 'transform 0.15s'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Icon icon={temAtrasadas ? 'mdi:alert-circle' : 'mdi:clock-outline'} width="20"
                    style={{ color: temAtrasadas ? 'var(--danger-700)' : 'var(--warning-700)' }} />
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: temAtrasadas ? 'var(--danger-800)' : 'var(--warning-700)' }}>
                      {pendentes.length === 1
                        ? `Mensalidade de ${formatarValor(pendentes[0].valor)} pendente`
                        : `${pendentes.length} mensalidades pendentes`
                      }
                    </div>
                    {temAtrasadas && (
                      <div style={{ fontSize: 11, color: 'var(--danger-700)', marginTop: 1 }}>
                        {(() => { const info = getStatusInfo(pendentes[0]); return info.diasAtraso > 0 ? `${info.diasAtraso} dia${info.diasAtraso !== 1 ? 's' : ''} de atraso` : '' })()}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{
                  padding: '6px 14px', borderRadius: 20, fontSize: 12, fontWeight: 700,
                  background: temAtrasadas ? 'var(--danger-700)' : 'var(--warning-700)', color: 'var(--neutral-0)',
                  whiteSpace: 'nowrap'
                }}>
                  Pagar agora
                </div>
              </div>
            )}

            {/* Próxima mensalidade (entrou no lugar do mural; com pendência, a barra acima já avisa) */}
            {pendentes.length === 0 && (futuras.length > 0 || pagas.length > 0) && (() => {
              const proxima = futuras[0]
              const ultimaPaga = !proxima
                ? [...pagas].sort((x, y) => y.data_vencimento.localeCompare(x.data_vencimento))[0]
                : null
              const m = proxima || ultimaPaga
              return (
                <Card padding="default" style={{ marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                    <Icon icon={proxima ? 'mdi:calendar-clock' : 'mdi:receipt-text-check-outline'} width="16" style={{ color: 'var(--color-brand-fill)' }} />
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-brand-fill)', textTransform: 'uppercase', letterSpacing: '0.3px' }}>
                      {proxima ? 'Próxima mensalidade' : 'Último pagamento'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--neutral-900)', lineHeight: 1.2 }}>{formatarValor(m.valor)}</div>
                      <div style={{ fontSize: 13, color: 'var(--neutral-500)', marginTop: 2 }}>
                        {proxima
                          ? `Vence em ${formatarData(m.data_vencimento)} · faltam ${diasAteVencer(m)} dias`
                          : `Referente a ${formatarData(m.data_vencimento)} · pago`}
                      </div>
                    </div>
                    {proxima ? (
                      <Button variant="outline" size="sm" onClick={() => setActiveTab('pagamentos')}>
                        Ver
                      </Button>
                    ) : (
                      <Button variant="outline" size="sm" icon="mdi:download" onClick={() => handleBaixarRecibo(m)}>
                        Recibo
                      </Button>
                    )}
                  </div>
                </Card>
              )
            })()}

            {/* Último aviso do mural (se houver) */}
            {avisosReais.length > 0 && (
              <Card
                padding="default"
                role="button"
                tabIndex={0}
                aria-label="Abrir o mural de avisos"
                onClick={() => setActiveTab('feed')}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActiveTab('feed') } }}
                style={{ marginBottom: 12, cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icon icon="mdi:newspaper-variant-outline" width="16" style={{ color: 'var(--color-brand-fill)' }} />
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-brand-fill)', textTransform: 'uppercase', letterSpacing: '0.3px' }}>Mural</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--color-brand-dark)', fontSize: 12, fontWeight: 600 }}>
                    {avisosReais.length > 1 && `+${avisosReais.length - 1} `}
                    Ver todos <Icon icon="mdi:chevron-right" width="14" />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  {avisosReais[0].imagem_url ? (
                    <img src={avisosReais[0].imagem_url} alt="" style={{
                      width: 48, height: 48, objectFit: 'cover',
                      borderRadius: 'var(--radius-lg)', flexShrink: 0, border: '1px solid var(--neutral-200)'
                    }} />
                  ) : (
                    <div style={{
                      width: 48, height: 48, borderRadius: 'var(--radius-lg)', flexShrink: 0,
                      background: avisosReais[0].fundo,
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      <Icon icon={avisosReais[0].icone} width="20" style={{ color: avisosReais[0].cor }} />
                    </div>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-text-primary)', lineHeight: 1.3 }}>{avisosReais[0].titulo}</div>
                    {avisosReais[0].conteudo && (
                      <div style={{
                        fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2, lineHeight: 1.3,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                      }}>
                        {avisosReais[0].conteudo}
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            )}

          </div>
        )}

        {/* ===== TAB FEED/AVISOS ===== */}
        {activeTab === 'feed' && (
          <div className="ptab" style={{ marginTop: 40 }}>
            {isStarter ? (
              <div style={{ position: 'relative' }}>
                <div style={{ filter: 'blur(6px)', pointerEvents: 'none', opacity: 0.5 }}>
                  <div style={{ background: 'var(--neutral-0)', borderRadius: 16, padding: 20 }}>
                    <div style={{ height: 20, width: '40%', background: 'var(--neutral-200)', borderRadius: 8, marginBottom: 16 }} />
                    <div style={{ height: 80, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 8 }} />
                    <div style={{ height: 80, background: 'var(--neutral-100)', borderRadius: 10 }} />
                  </div>
                </div>
                <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center', zIndex: 1 }}>
                  <Icon icon="mdi:lock" width={36} style={{ color: 'var(--warning-500)', marginBottom: 8 }} />
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)', marginBottom: 4 }}>Recurso do plano Pro</div>
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)' }}>Peça ao seu professor para ativar</div>
                </div>
              </div>
            ) : (
            <>
            <Card padding="default" style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <Icon icon="mdi:newspaper-variant-outline" width="20" style={{ color: 'var(--color-brand-fill)' }} />
                <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--color-text-primary)' }}>Mural de avisos</h2>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Fique por dentro das novidades</div>
            </Card>

            {avisosReais.map((aviso, index) => (
              <Card key={aviso.id} padding="none" style={{
                marginBottom: 10, overflow: 'hidden',
                animation: `fadeIn 0.3s ease ${index * 0.05}s both`
              }}>
                {/* Barra de cor do tipo */}
                <div style={{ height: 3, background: aviso.cor }} />

                <div style={{ padding: '16px 18px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <div style={{
                      width: 40, height: 40, borderRadius: 'var(--radius-lg)',
                      background: aviso.fundo,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                    }}>
                      <Icon icon={aviso.icone} width="20" style={{ color: aviso.cor }} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 2 }}>
                        <Badge variant={aviso.badge} size="sm">{aviso.tipo}</Badge>
                        <span style={{ fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 500 }}>
                          {formatarDataRelativa(aviso.criado_em)}
                        </span>
                      </div>
                      <h3 style={{ margin: '4px 0 0', fontSize: 15, fontWeight: 700, color: 'var(--color-text-primary)', lineHeight: 1.3 }}>
                        {aviso.titulo}
                      </h3>
                    </div>
                  </div>

                  {aviso.conteudo && (
                    <div style={{
                      fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6,
                      marginTop: 12, paddingLeft: 52, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'
                    }}>
                      {aviso.conteudo}
                    </div>
                  )}

                  {aviso.imagem_url && (
                    <div style={{ marginTop: 12, paddingLeft: 52 }}>
                      <img src={aviso.imagem_url} alt="" style={{
                        width: '100%', borderRadius: 'var(--radius-lg)',
                        border: '1px solid var(--neutral-200)'
                      }} />
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, paddingLeft: 52 }}>
                    <div style={{
                      width: 18, height: 18, borderRadius: 6,
                      background: 'var(--color-brand-fill)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 9, fontWeight: 800, color: 'var(--neutral-0)'
                    }}>
                      {inicialEmpresa}
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 500 }}>{aviso.autor}</span>
                  </div>
                </div>
              </Card>
            ))}

            <div style={{ textAlign: 'center', padding: '16px 0 8px', fontSize: 12, color: 'var(--color-text-muted)' }}>
              {avisosReais.length === 0 ? 'Nenhum aviso por enquanto.' : 'Você está atualizado!'}
            </div>
            </>
            )}
          </div>
        )}

        {/* ===== TAB PAGAMENTOS ===== */}
        {activeTab === 'pagamentos' && (
          <div className="ptab" style={{ marginTop: 40 }}>
            {isStarter ? (
              <div style={{ position: 'relative' }}>
                <div style={{ filter: 'blur(6px)', pointerEvents: 'none', opacity: 0.5 }}>
                  <div style={{ background: 'var(--neutral-0)', borderRadius: 16, padding: 20, marginBottom: 12 }}>
                    <div style={{ height: 20, width: '60%', background: 'var(--neutral-200)', borderRadius: 8, marginBottom: 12 }} />
                    <div style={{ height: 60, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 8 }} />
                    <div style={{ height: 60, background: 'var(--neutral-100)', borderRadius: 10 }} />
                  </div>
                </div>
                <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center', zIndex: 1 }}>
                  <Icon icon="mdi:lock" width={36} style={{ color: 'var(--warning-500)', marginBottom: 8 }} />
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)', marginBottom: 4 }}>Recurso do plano Pro</div>
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)' }}>Peça ao seu professor para ativar</div>
                </div>
              </div>
            ) : (
            <>
            {/* Nada cobravel agora: as futuras aparecem logo abaixo, em "Proximas faturas" */}
            {pendentes.length === 0 && (
              <div style={{
                background: 'var(--neutral-0)', borderRadius: 16, padding: '32px 20px', marginBottom: 12,
                boxShadow: '0 1px 3px rgba(0,0,0,0.06)', textAlign: 'center',
                border: '1px solid rgba(0,0,0,0.04)'
              }}>
                <div style={{
                  width: 56, height: 56, borderRadius: '50%', background: 'var(--mensalli-green-50)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px'
                }}>
                  <Icon icon="mdi:check-circle" width="32" style={{ color: 'var(--mensalli-green-500)' }} />
                </div>
                <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--mensalli-green-900)' }}>Nenhuma pendencia!</div>
                <div style={{ fontSize: 13, color: 'var(--mensalli-green-300)', marginTop: 4 }}>Voce esta em dia</div>
              </div>
            )}

            {/* Pendentes (cobravel agora) + Proximas faturas (pagamento antecipado) */}
            {[
              { chave: 'pendentes', titulo: 'Pendentes', icone: 'mdi:clock-outline', cor: 'var(--warning-500)', lista: pendentes, antecipado: false },
              { chave: 'futuras', titulo: 'Proximas faturas', icone: 'mdi:calendar-clock', cor: 'var(--info-500)', lista: futuras, antecipado: true }
            ].filter(secao => secao.lista.length > 0).map(secao => (
              <div key={secao.chave} style={{
                background: 'var(--neutral-0)', borderRadius: 16, padding: '20px', marginBottom: 12,
                boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                border: '1px solid rgba(0,0,0,0.04)'
              }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)', marginBottom: secao.antecipado ? 4 : 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Icon icon={secao.icone} width="20" style={{ color: secao.cor }} />
                  {secao.titulo}
                </div>
                {secao.antecipado && (
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginBottom: 16 }}>
                    Quer adiantar? Da pra pagar antes do vencimento, sem multa nem juros.
                  </div>
                )}
                {secao.lista.map(m => {
                  const info = getStatusInfo(m)
                  const diasParaVencer = diasAteVencer(m)
                  const isExpanded = expandedId === m.id
                  const formasPg = dados.formas_pagamento || { pix: true }
                  const multiMetodo = dados.asaas_configurado && dados.metodo_pagamento === 'asaas_link' && (formasPg.cartao || formasPg.boleto)
                  return (
                    <div key={m.id} style={{
                      borderRadius: 14, marginBottom: 10, overflow: 'hidden',
                      border: isExpanded ? '2px solid var(--mensalli-green-500)' : '1px solid var(--neutral-200)',
                      transition: 'all 0.2s ease'
                    }}>
                      <div style={{ padding: '16px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--neutral-900)' }}>{formatarValor(m.valor)}</span>
                          <span style={{
                            padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600,
                            color: info.color, backgroundColor: info.bg,
                            display: 'flex', alignItems: 'center', gap: 4
                          }}>
                            <Icon icon={info.icon} width="13" /> {info.label}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--neutral-500)', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <Icon icon="mdi:calendar-outline" width="14" /> Vencimento: {formatarData(m.data_vencimento)}
                        </div>
                        {info.diasAtraso > 0 && (
                          <div style={{ fontSize: 12, color: 'var(--danger-700)', fontWeight: 600, marginTop: 4 }}>
                            {info.diasAtraso} dia{info.diasAtraso !== 1 ? 's' : ''} de atraso
                          </div>
                        )}
                        {secao.antecipado && (
                          <div style={{ fontSize: 12, color: 'var(--info-500)', fontWeight: 600, marginTop: 4 }}>
                            Vence em {diasParaVencer} dia{diasParaVencer !== 1 ? 's' : ''}
                          </div>
                        )}
                        <Button
                          variant={isExpanded ? 'outline' : 'primary'}
                          size="lg"
                          fullWidth
                          loading={pagandoId === m.id}
                          icon={isExpanded ? 'mdi:chevron-up' : (multiMetodo ? 'mdi:wallet-outline' : 'mdi:qrcode')}
                          onClick={() => handlePagar(m)}
                          style={{ marginTop: 14 }}
                        >
                          {isExpanded ? 'Fechar' : (secao.antecipado ? 'Pagar antecipado' : 'Pagar agora')}
                        </Button>
                      </div>

                      {/* Seletor de forma de pagamento (quando o gestor libera mais de uma) */}
                      {isExpanded && multiMetodo && !pixData && cpfPrompt !== m.id && (
                        <div style={{
                          borderTop: '1px solid var(--neutral-200)', padding: '16px 16px 20px',
                          background: 'var(--neutral-50)', animation: 'expandIn 0.3s ease-out'
                        }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--neutral-900)', marginBottom: 12, textAlign: 'center' }}>
                            Como você quer pagar?
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {[
                              formasPg.pix !== false && { metodo: 'pix', icon: 'mdi:qrcode', cor: 'var(--color-brand-fill)', titulo: 'PIX', sub: 'Aprovação na hora' },
                              formasPg.cartao && { metodo: 'cartao', icon: 'mdi:credit-card-outline', cor: 'var(--info-500)', titulo: 'Cartão de crédito', sub: 'Pague parcelado' },
                              formasPg.boleto && { metodo: 'boleto', icon: 'mdi:barcode', cor: 'var(--warning-700)', titulo: 'Boleto bancário', sub: 'Compensa em 1–3 dias úteis' }
                            ].filter(Boolean).map(opt => (
                              <button
                                key={opt.metodo}
                                onClick={() => handlePagar(m, null, opt.metodo)}
                                disabled={pagandoId === m.id}
                                style={{
                                  display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left',
                                  padding: '14px', borderRadius: 12, border: '1px solid var(--neutral-200)',
                                  background: 'var(--neutral-0)', cursor: pagandoId === m.id ? 'wait' : 'pointer',
                                  opacity: pagandoId === m.id ? 0.6 : 1
                                }}
                              >
                                <div style={{
                                  width: 40, height: 40, borderRadius: 10, flexShrink: 0,
                                  background: `color-mix(in srgb, ${opt.cor} 8%, transparent)`, display: 'flex', alignItems: 'center', justifyContent: 'center'
                                }}>
                                  <Icon icon={opt.icon} width="22" style={{ color: opt.cor }} />
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--neutral-900)' }}>{opt.titulo}</div>
                                  <div style={{ fontSize: 12, color: 'var(--neutral-500)' }}>{opt.sub}</div>
                                </div>
                                {pagandoId === m.id
                                  ? <div style={{ width: 18, height: 18, borderRadius: '50%', border: '2px solid var(--neutral-200)', borderTopColor: 'var(--neutral-400)', animation: 'spin 0.8s linear infinite' }} />
                                  : <Icon icon="mdi:chevron-right" width="20" style={{ color: 'var(--neutral-300)' }} />}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* PIX Expandido */}
                      {isExpanded && pixData && pixData.pixCode && (
                        <div style={{
                          borderTop: '1px solid var(--neutral-200)', padding: '20px',
                          background: 'var(--neutral-50)', animation: 'expandIn 0.3s ease-out'
                        }}>
                          {/* Valor em destaque (com multa/juros se houver) */}
                          <div style={{ textAlign: 'center', marginBottom: 16 }}>
                            <div style={{ fontSize: 12, color: 'var(--neutral-500)', fontWeight: 600, marginBottom: 4 }}>Valor a pagar</div>
                            <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--neutral-900)' }}>{formatarValor(pixData.valorTotal ?? m.valor)}</div>
                            {(pixData.multa > 0 || pixData.juros > 0) && (
                              <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginTop: 6, lineHeight: 1.6 }}>
                                Mensalidade {formatarValor(pixData.valorBase)}
                                {pixData.multa > 0 && <> + multa {formatarValor(pixData.multa)}</>}
                                {pixData.juros > 0 && <> + juros {formatarValor(pixData.juros)}</>}
                                {pixData.diasAtraso > 0 && <span style={{ color: 'var(--danger-700)' }}> · {pixData.diasAtraso} dias de atraso</span>}
                              </div>
                            )}
                          </div>

                          {/* Botão copiar PIX - principal */}
                          <Button
                            variant="primary"
                            size="lg"
                            fullWidth
                            icon={pixCopied ? 'mdi:check-circle' : 'mdi:content-copy'}
                            onClick={copiarPix}
                            style={{ marginBottom: 12 }}
                          >
                            {pixCopied ? 'Código copiado!' : 'Copiar Pix copia e cola'}
                          </Button>
                          <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{pixCopied ? 'Código Pix copiado' : ''}</span>

                          {/* Instruções compactas */}
                          <div style={{
                            display: 'flex', gap: 8, justifyContent: 'center', marginBottom: 16
                          }}>
                            {['1. Copie o código', '2. Abra seu banco', '3. Pague com Pix'].map((text, i) => (
                              <div key={i} style={{
                                fontSize: 11, color: 'var(--neutral-500)', fontWeight: 500,
                                display: 'flex', alignItems: 'center', gap: 4
                              }}>
                                {i > 0 && <Icon icon="mdi:chevron-right" width="12" style={{ color: 'var(--neutral-300)' }} />}
                                {text}
                              </div>
                            ))}
                          </div>

                        </div>
                      )}

                      {/* Asaas fallback */}
                      {isExpanded && pixData && !pixData.pixCode && pixData.invoiceUrl && (
                        <div style={{
                          borderTop: '1px solid var(--neutral-200)', padding: '24px 20px',
                          background: 'var(--neutral-50)', textAlign: 'center', animation: 'expandIn 0.3s ease-out'
                        }}>
                          <Icon icon={pixData.metodo === 'boleto' ? 'mdi:barcode' : 'mdi:credit-card-outline'} width="32" style={{ color: 'var(--info-500)', marginBottom: 10 }} />
                          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)', marginBottom: 4 }}>
                            {pixData.metodo === 'boleto' ? 'Boleto gerado' : pixData.metodo === 'cartao' ? 'Pagamento por cartão' : 'Pagamento aberto'}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--neutral-500)', marginBottom: 16 }}>
                            {pixData.metodo === 'boleto' ? 'Abra o boleto pra copiar a linha digitável ou baixar o PDF' : 'Conclua o pagamento na página que foi aberta'}
                          </div>
                          <Button variant="outline" icon="mdi:open-in-new" onClick={() => window.open(pixData.invoiceUrl, '_blank')}>
                            {pixData.metodo === 'boleto' ? 'Abrir boleto' : 'Abrir novamente'}
                          </Button>
                        </div>
                      )}

                      {/* Pedir CPF inline quando falta pra gerar a cobrança */}
                      {isExpanded && cpfPrompt === m.id && !pixData && (
                        <div style={{
                          borderTop: '1px solid var(--neutral-200)', padding: '20px',
                          background: 'var(--neutral-50)', animation: 'expandIn 0.3s ease-out'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                            <Icon icon="mdi:card-account-details-outline" width="18" style={{ color: 'var(--info-500)' }} />
                            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--neutral-900)' }}>Informe seu CPF</span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--neutral-500)', marginBottom: 12 }}>
                            Precisamos do seu CPF só uma vez pra gerar a cobrança. Fica salvo pras próximas.
                          </div>
                          <Input
                            aria-label="CPF"
                            value={cpfInput}
                            onChange={e => { setCpfInput(maskCpf(e.target.value)); setCpfErro(null) }}
                            placeholder="000.000.000-00"
                            inputMode="numeric"
                            maxLength={14}
                            autoFocus
                            error={cpfErro || undefined}
                            fullWidth
                          />
                          <Button
                            variant="primary"
                            size="lg"
                            fullWidth
                            icon="mdi:arrow-right"
                            loading={pagandoId === m.id}
                            disabled={cpfInput.replace(/\D/g, '').length !== 11}
                            onClick={() => handlePagar(m, cpfInput, cpfPromptMetodo)}
                            style={{ marginTop: 12 }}
                          >
                            Continuar
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}

            {/* Historico */}
            {pagas.length > 0 && (
              <div style={{
                background: 'var(--neutral-0)', borderRadius: 16, overflow: 'hidden',
                boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
                border: '1px solid rgba(0,0,0,0.04)'
              }}>
                <div style={{
                  padding: '16px 20px', fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)',
                  display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--neutral-100)'
                }}>
                  <Icon icon="mdi:receipt-text-check-outline" width="20" style={{ color: 'var(--color-brand-fill)' }} />
                  Historico
                  <span style={{
                    background: 'var(--mensalli-green-50)', color: 'var(--color-brand-fill)',
                    padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700
                  }}>{pagas.length}</span>
                </div>
                {pagas.map(m => (
                  <div key={m.id} style={{
                    padding: '14px 20px', borderBottom: '1px solid var(--neutral-50)',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                  }}>
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)' }}>{formatarValor(m.valor)}</div>
                      <div style={{ fontSize: 12, color: 'var(--neutral-400)', marginTop: 2 }}>{formatarData(m.data_vencimento)}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Badge variant="success" size="sm">Pago</Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="mdi:download"
                        iconOnly
                        aria-label={`Baixar recibo de ${formatarData(m.data_vencimento)}`}
                        title="Baixar recibo"
                        onClick={() => handleBaixarRecibo(m)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
            </>
            )}
          </div>
        )}

        {/* ===== TAB AULAS (Unificada) ===== */}
        {activeTab === 'aulas' && (
          <div className="ptab" style={{ marginTop: 40 }}>
            {isStarter ? (
              <div style={{ position: 'relative' }}>
                <div style={{ filter: 'blur(6px)', pointerEvents: 'none', opacity: 0.5 }}>
                  <div style={{ background: 'var(--mensalli-green-50)', borderRadius: 12, padding: 16, marginBottom: 16, height: 50 }} />
                  <div style={{ background: 'var(--neutral-0)', borderRadius: 16, padding: 20 }}>
                    <div style={{ height: 40, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 12 }} />
                    <div style={{ height: 50, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 8 }} />
                    <div style={{ height: 50, background: 'var(--neutral-100)', borderRadius: 10 }} />
                  </div>
                </div>
                <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center', zIndex: 1 }}>
                  <Icon icon="mdi:lock" width={36} style={{ color: 'var(--warning-500)', marginBottom: 8 }} />
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)', marginBottom: 4 }}>Recurso do plano Pro</div>
                  <div style={{ fontSize: 12, color: 'var(--neutral-500)' }}>Peça ao seu professor para ativar</div>
                </div>
              </div>
            ) : (
            <>
            {/* Card Próxima Aula — compacto */}
            {(() => {
              const diasSemana = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
              const hojeDia = new Date().getDay()
              const proximaAula = dados.grade_horarios?.sort((a, b) => {
                const diffA = ((a.dia_semana - hojeDia + 7) % 7) || 7
                const diffB = ((b.dia_semana - hojeDia + 7) % 7) || 7
                return diffA === diffB ? (a.horario || '').localeCompare(b.horario || '') : diffA - diffB
              })?.[0]
              // Se tem aula hoje com horário futuro, priorizar
              const aulaHoje = dados.grade_horarios?.find(g => {
                if (g.dia_semana !== hojeDia) return false
                if (!g.horario) return false
                const [h, m] = g.horario.split(':').map(Number)
                return new Date().getHours() < h || (new Date().getHours() === h && new Date().getMinutes() < m)
              })
              const aula = aulaHoje || proximaAula
              if (!aula) return null
              const isHoje = aula.dia_semana === hojeDia
              return (
                <div style={{
                  background: 'linear-gradient(135deg, var(--mensalli-green-50), var(--mensalli-green-50))', borderRadius: 12, padding: '12px 16px',
                  marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  border: '1px solid var(--mensalli-green-100)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Icon icon="mdi:clock-outline" width={20} style={{ color: 'var(--color-brand-fill)' }} />
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--color-brand-fill)', fontWeight: 600 }}>Próxima aula</div>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--neutral-800)' }}>
                        {aula.horario?.slice(0, 5)} {aula.descricao && `- ${aula.descricao}`}
                      </div>
                    </div>
                  </div>
                  <span style={{ fontSize: 12, fontWeight: 600, color: isHoje ? 'var(--color-brand-fill)' : 'var(--neutral-500)' }}>
                    {isHoje ? 'Hoje' : diasSemana[aula.dia_semana]}
                  </span>
                </div>
              )
            })()}

            {/* Card único — sistema coeso */}
            <div style={{
              background: 'var(--neutral-0)', borderRadius: 16, overflow: 'hidden',
              boxShadow: '0 1px 3px rgba(0,0,0,0.04), 0 4px 12px rgba(0,0,0,0.03)',
              border: '1px solid rgba(0,0,0,0.04)'
            }}>

            {/* Sub-abas — Chips (opções lado a lado dentro da tela) */}
            <div style={{ padding: '14px 14px 0' }}>
              <Chips
                aria-label="Seção de aulas"
                value={agendamentoTab}
                onChange={setAgendamentoTab}
                items={[
                  { value: 'agendar', label: 'Agendar' },
                  { value: 'minhas', label: 'Minhas aulas' },
                  { value: 'frequencia', label: 'Frequência' }
                ]}
              />
            </div>

            {/* Conteúdo do card */}
            <div style={{ padding: '16px' }}>

            {/* === Sub-aba: Agendar === */}
            {agendamentoTab === 'agendar' && (
              <div>
                {!isPremium ? (
                  <div style={{ position: 'relative' }}>
                    <div style={{ filter: 'blur(6px)', pointerEvents: 'none', opacity: 0.5 }}>
                      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                        {[1,2,3,4,5].map(i => (
                          <div key={i} style={{ minWidth: 56, height: 60, background: 'var(--neutral-100)', borderRadius: 10 }} />
                        ))}
                      </div>
                      <div style={{ height: 50, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 8 }} />
                      <div style={{ height: 50, background: 'var(--neutral-100)', borderRadius: 10, marginBottom: 8 }} />
                      <div style={{ height: 50, background: 'var(--neutral-100)', borderRadius: 10 }} />
                    </div>
                    <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center', zIndex: 1 }}>
                      <Icon icon="mdi:lock" width={36} style={{ color: 'var(--warning-500)', marginBottom: 8 }} />
                      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)', marginBottom: 4 }}>Recurso do plano Premium</div>
                      <div style={{ fontSize: 12, color: 'var(--neutral-500)' }}>Peça ao seu professor para ativar</div>
                    </div>
                  </div>
                ) : agendamentoBloqueado ? (
                  <div style={{
                    padding: '24px 16px', borderRadius: 10, backgroundColor: 'var(--danger-50)',
                    border: '1px solid var(--danger-100)', textAlign: 'center'
                  }}>
                    <Icon icon="mdi:lock" width={32} style={{ color: 'var(--danger-500)', marginBottom: 8 }} />
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--danger-700)', marginBottom: 6 }}>Agendamento bloqueado</div>
                    <div style={{ fontSize: 13, color: 'var(--danger-800)', lineHeight: 1.5 }}>Regularize sua mensalidade em atraso para agendar novas aulas.</div>
                  </div>
                ) : (
                  <>
                {/* Seletor de datas */}
                <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2, marginBottom: 16, scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch' }} className="hide-scrollbar">
                  {gerarProximasDatasAg().map(d => {
                    const str = d.toISOString().split('T')[0]
                    const isHoje = str === new Date().toISOString().split('T')[0]
                    const sel = agendamentoDia === str
                    return (
                      <button key={str} onClick={() => setAgendamentoDia(str)} style={{
                        minWidth: 56, padding: '8px 4px', borderRadius: 10, border: 'none', cursor: 'pointer',
                        backgroundColor: sel ? 'var(--mensalli-green-500)' : 'var(--neutral-0)', color: sel ? 'var(--neutral-0)' : 'var(--neutral-800)',
                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                        boxShadow: '0 1px 3px rgba(0,0,0,0.06)', flexShrink: 0
                      }}>
                        <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.7 }}>{DIAS_SEMANA_AG[d.getDay()]}</span>
                        <span style={{ fontSize: 18, fontWeight: 700 }}>{d.getDate()}</span>
                        {isHoje && <span style={{ fontSize: 9, fontWeight: 700 }}>Hoje</span>}
                      </button>
                    )
                  })}
                </div>

                {/* Aulas do dia */}
                {agendamentoDia ? (() => {
                  const dataSel = new Date(agendamentoDia + 'T12:00:00')
                  const hoje = new Date()
                  const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`
                  const aulaDoDia = agendamentoAulas.filter(a => {
                    if (a.dia_semana !== dataSel.getDay()) return false
                    if (agendamentoDia === hojeStr && a.horario) {
                      const [h, m] = a.horario.split(':').map(Number)
                      const horarioAula = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate(), h, m)
                      if (horarioAula.getTime() - hoje.getTime() < 60 * 60 * 1000) return false
                    }
                    return true
                  })

                  return (
                    <>
                      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--neutral-800)', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Icon icon="mdi:calendar" width={16} style={{ color: 'var(--mensalli-green-500)' }} />
                        {DIAS_SEMANA_FULL[dataSel.getDay()]}, {dataSel.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}
                        <span style={{ fontSize: 12, color: 'var(--neutral-400)', fontWeight: 400 }}>{aulaDoDia.length} aula{aulaDoDia.length !== 1 ? 's' : ''}</span>
                      </div>

                      {aulaDoDia.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: 32, color: 'var(--neutral-400)', fontSize: 13 }}>
                          <Icon icon="mdi:calendar-blank" width={40} style={{ color: 'var(--neutral-200)', marginBottom: 8 }} />
                          <p style={{ margin: 0 }}>Sem aulas disponíveis</p>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {aulaDoDia.map((aula, idx) => {
                            const vagas = agVagasRestantes(aula.id, agendamentoDia)
                            const lotado = vagas <= 0
                            const agendado = agJaAgendou(aula.id, agendamentoDia)
                            const filaAtiva = agNaFila(aula.id, agendamentoDia)
                            const nFila = agFilaCount(aula.id, agendamentoDia)
                            const isAgendando = agendando === `${aula.id}_${agendamentoDia}`
                            const isEntrandoFila = entrandoFila === `${aula.id}_${agendamentoDia}`

                            return (
                              <div key={aula.id} style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                padding: '12px 14px', borderRadius: 10,
                                background: agendado ? 'var(--mensalli-green-50)' : filaAtiva ? 'var(--warning-50)' : 'var(--neutral-0)',
                                border: agendado ? '1px solid var(--mensalli-green-100)' : filaAtiva ? '1px solid var(--warning-100)' : '1px solid var(--neutral-200)',
                                opacity: lotado && !agendado && !filaAtiva ? 0.55 : 1
                              }}>
                                {/* Horário + descrição + vagas */}
                                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                                  <div style={{
                                    minWidth: 48, height: 48, borderRadius: 10,
                                    backgroundColor: agendado ? 'var(--mensalli-green-50)' : lotado ? 'var(--danger-50)' : 'var(--neutral-50)',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                                  }}>
                                    <span style={{ fontSize: 15, fontWeight: 800, color: agendado ? 'var(--color-brand-fill)' : lotado ? 'var(--danger-500)' : 'var(--neutral-800)' }}>
                                      {aula.horario?.substring(0, 5)}
                                    </span>
                                  </div>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    {aula.descricao && <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--neutral-800)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{aula.descricao}</div>}
                                    <div style={{ fontSize: 11, color: lotado ? 'var(--danger-500)' : vagas <= 3 ? 'var(--warning-500)' : 'var(--neutral-400)', fontWeight: 500, marginTop: 2 }}>
                                      {lotado ? 'Esgotado' : `${vagas} vaga${vagas !== 1 ? 's' : ''} disponíve${vagas !== 1 ? 'is' : 'l'}`}
                                      {lotado && nFila > 0 && ` · ${nFila} na fila`}
                                    </div>
                                  </div>
                                </div>

                                {/* Ação à direita */}
                                <div style={{ flexShrink: 0, marginLeft: 8 }}>
                                  {agendado ? (
                                    <Badge variant="success" icon="mdi:check">Agendado</Badge>
                                  ) : filaAtiva ? (
                                    <Button variant="outline" size="sm" icon="mdi:clock-outline" loading={saindoFila === filaAtiva.id} onClick={() => sairDaFila(filaAtiva)}>
                                      {filaAtiva.posicao}º · Sair
                                    </Button>
                                  ) : lotado ? (
                                    <Button variant="outline" size="sm" icon="mdi:clock-plus-outline" loading={isEntrandoFila} onClick={() => entrarNaFila(aula, agendamentoDia)}>
                                      Fila
                                    </Button>
                                  ) : (
                                    <Button variant="primary" size="sm" icon="mdi:plus" loading={isAgendando} onClick={() => agendarAula(aula, agendamentoDia)}>
                                      Agendar
                                    </Button>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </>
                  )
                })() : (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--neutral-400)' }}>
                    <Icon icon="mdi:gesture-tap" width={40} style={{ color: 'var(--neutral-200)', marginBottom: 8 }} />
                    <p style={{ margin: 0, fontSize: 13 }}>Selecione um dia acima</p>
                  </div>
                )}
              </>
            )}
              </div>
            )}

            {/* === Sub-aba: Minhas Aulas (agendamentos + fila) === */}
            {agendamentoTab === 'minhas' && (
              <div>
                {meusAgendamentos.length === 0 && minhasFilas.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 32, color: 'var(--neutral-400)' }}>
                    <Icon icon="mdi:calendar-blank" width={36} style={{ color: 'var(--neutral-200)', marginBottom: 8 }} />
                    <div style={{ fontSize: 13, fontWeight: 500 }}>Nenhum agendamento</div>
                    <div style={{ fontSize: 12, color: 'var(--neutral-300)', marginTop: 4 }}>Agende uma aula na aba "Agendar"</div>
                  </div>
                ) : (
                  <>
                    {meusAgendamentos.map((ag, idx) => (
                      <div key={ag.id} style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '10px 0', borderTop: idx > 0 ? '1px solid var(--neutral-100)' : 'none'
                      }}>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--neutral-800)' }}>
                            {ag.aula?.horario?.substring(0, 5)} {ag.aula?.descricao && `- ${ag.aula.descricao}`}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--neutral-500)' }}>
                            {new Date(ag.data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })}
                          </div>
                        </div>
                        <Button variant="danger-outline" size="sm" loading={cancelando === ag.id} onClick={() => cancelarAgendamento(ag)}>
                          Cancelar
                        </Button>
                      </div>
                    ))}
                    {minhasFilas.length > 0 && (
                      <div style={{ marginTop: meusAgendamentos.length > 0 ? 8 : 0 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--warning-700)', marginBottom: 6, textTransform: 'uppercase' }}>Na fila</div>
                        {minhasFilas.map((f, idx) => (
                          <div key={f.id} style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                            padding: '10px 0', borderTop: idx > 0 ? '1px solid var(--neutral-100)' : 'none',
                            background: 'var(--warning-50)', margin: '0 -16px', padding: '10px 16px'
                          }}>
                            <div>
                              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--warning-700)' }}>
                                {f.aula?.horario?.substring(0, 5)} {f.aula?.descricao && `- ${f.aula.descricao}`}
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--warning-700)' }}>
                                {f.posicao}º da fila — {new Date(f.data + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })}
                              </div>
                            </div>
                            <Button variant="outline" size="sm" loading={saindoFila === f.id} onClick={() => sairDaFila(f)}>
                              Sair da fila
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* === Sub-aba: Frequência === */}
            {agendamentoTab === 'frequencia' && (
              <div>
                {/* Aproveitamento — destaque principal */}
                <div style={{ textAlign: 'center', marginBottom: 20 }}>
                  <div style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    width: 80, height: 80, borderRadius: '50%',
                    background: pctFrequencia >= 75 ? 'linear-gradient(135deg, var(--mensalli-green-50), var(--mensalli-green-50))' : pctFrequencia >= 50 ? 'linear-gradient(135deg, var(--warning-50), var(--warning-50))' : 'linear-gradient(135deg, var(--danger-50), var(--danger-50))',
                    border: `3px solid ${pctFrequencia >= 75 ? 'var(--mensalli-green-500)' : pctFrequencia >= 50 ? 'var(--warning-500)' : 'var(--danger-500)'}`,
                    marginBottom: 8
                  }}>
                    <span style={{
                      fontSize: 24, fontWeight: 800,
                      color: pctFrequencia >= 75 ? 'var(--color-brand-fill)' : pctFrequencia >= 50 ? 'var(--warning-700)' : 'var(--danger-700)'
                    }}>{pctFrequencia || 0}%</span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--neutral-500)' }}>Aproveitamento</div>

                  {/* Stats inline */}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 16, marginTop: 12 }}>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-brand-fill)' }}>{presencasPresente}</div>
                      <div style={{ fontSize: 11, color: 'var(--neutral-400)' }}>Presenças</div>
                    </div>
                    <div style={{ width: 1, backgroundColor: 'var(--neutral-200)' }} />
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--danger-700)' }}>{presencasTotal - presencasPresente}</div>
                      <div style={{ fontSize: 11, color: 'var(--neutral-400)' }}>Faltas</div>
                    </div>
                    <div style={{ width: 1, backgroundColor: 'var(--neutral-200)' }} />
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--neutral-700)' }}>{presencasTotal}</div>
                      <div style={{ fontSize: 11, color: 'var(--neutral-400)' }}>Total</div>
                    </div>
                  </div>
                </div>

                {/* Barra de progresso com legenda */}
                <div style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--neutral-400)' }}>Frequência</span>
                    <span style={{ fontSize: 11, fontWeight: 600, color: pctFrequencia >= 75 ? 'var(--color-brand-fill)' : pctFrequencia >= 50 ? 'var(--warning-700)' : 'var(--danger-700)' }}>{pctFrequencia || 0}%</span>
                  </div>
                  <div style={{ height: 4, borderRadius: 2, background: 'var(--neutral-100)', overflow: 'hidden' }}>
                    <div style={{
                      height: '100%', borderRadius: 2, transition: 'width 0.5s ease',
                      width: `${pctFrequencia || 0}%`,
                      background: pctFrequencia >= 75 ? 'linear-gradient(90deg, var(--mensalli-green-500), var(--color-brand-fill))' : pctFrequencia >= 50 ? 'linear-gradient(90deg, var(--warning-100), var(--warning-700))' : 'linear-gradient(90deg, var(--danger-300), var(--danger-700))'
                    }} />
                  </div>
                </div>

                {/* Histórico */}
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--neutral-500)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Histórico</div>

                {dados.presencas && dados.presencas.length > 0 ? (
                  <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                    {dados.presencas.map((p, idx) => (
                      <div key={p.id} style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '10px 0',
                        borderTop: idx > 0 ? '1px solid var(--neutral-100)' : 'none',
                        background: p.presente ? 'transparent' : '#fef2f230'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                          <div style={{
                            width: 32, height: 32, borderRadius: 8, flexShrink: 0,
                            backgroundColor: p.presente ? 'var(--mensalli-green-50)' : 'var(--danger-50)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                          }}>
                            <Icon icon={p.presente ? 'mdi:check' : 'mdi:close'} width={16}
                              style={{ color: p.presente ? 'var(--color-brand-fill)' : 'var(--danger-700)' }} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--neutral-800)' }}>{formatarData(p.data)}</div>
                            {p.observacao && <div style={{ fontSize: 11, color: 'var(--neutral-400)', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.observacao}</div>}
                          </div>
                        </div>
                        <span style={{
                          fontSize: 11, fontWeight: 700, flexShrink: 0,
                          color: p.presente ? 'var(--color-brand-fill)' : 'var(--danger-700)',
                          backgroundColor: p.presente ? 'var(--mensalli-green-50)' : 'var(--danger-50)',
                          padding: '3px 8px', borderRadius: 6
                        }}>
                          {p.presente ? 'Presente' : 'Falta'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: 32, color: 'var(--neutral-400)' }}>
                    <Icon icon="mdi:chart-line" width={36} style={{ color: 'var(--neutral-200)', marginBottom: 8 }} />
                    <div style={{ fontSize: 13, fontWeight: 500 }}>Nenhum registro de frequência</div>
                  </div>
                )}
              </div>
            )}
            </div>{/* fim padding */}
            </div>{/* fim card branco */}
            </>
            )}
          </div>
        )}

        {/* ===== TAB PERFIL ===== */}
        {activeTab === 'perfil' && (
          <div className="ptab">
            {/* Dados pessoais */}
            <div style={{
              background: 'var(--neutral-0)', borderRadius: 16, padding: '20px', marginBottom: 12,
              boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
              border: '1px solid rgba(0,0,0,0.04)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Icon icon="mdi:account-circle-outline" width="20" style={{ color: 'var(--info-500)' }} />
                  <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)' }}>Meus Dados</span>
                </div>
                {!editandoFicha && (
                  <Button variant="outline" size="sm" icon="mdi:pencil-outline" onClick={iniciarEdicaoFicha}>
                    Editar
                  </Button>
                )}
              </div>

              {!editandoFicha ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                  {campoView('Nome', dados.devedor.nome, true)}
                  {dados.devedor.plano_nome && campoView('Plano', `${dados.devedor.plano_nome}${dados.devedor.plano_valor ? ' - ' + formatarValor(dados.devedor.plano_valor) : ''}`)}
                  {dados.devedor.dia_vencimento && campoView('Vencimento', `Todo dia ${dados.devedor.dia_vencimento}`)}
                  {campoView('Telefone', dados.devedor.telefone)}
                  {campoView('E-mail', dados.devedor.email)}
                  {campoView('CPF', maskCpf(dados.devedor.cpf))}
                  {dados.devedor.data_nascimento && campoView('Nascimento', formatarData(dados.devedor.data_nascimento))}
                  {(dados.devedor.responsavel_nome || dados.devedor.responsavel_telefone) && campoView('Responsável', `${dados.devedor.responsavel_nome || ''}${dados.devedor.responsavel_telefone ? ' - ' + dados.devedor.responsavel_telefone : ''}`, true)}
                  {campoView('Endereço', [dados.devedor.endereco, dados.devedor.numero, dados.devedor.complemento, dados.devedor.bairro, dados.devedor.cidade, dados.devedor.estado, dados.devedor.cep].filter(Boolean).join(', '), true)}
                  {dados.devedor.membro_desde && campoView('Aluno desde', formatarData(dados.devedor.membro_desde))}
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: 10, background: 'var(--info-50)', border: '1px solid var(--info-100)', marginBottom: 16 }}>
                    <Icon icon="mdi:information-outline" width="16" style={{ color: 'var(--info-700)', flexShrink: 0 }} />
                    <span style={{ fontSize: 12, color: 'var(--info-700)' }}>Preencha seus dados abaixo. Nome e telefone só a escola altera.</span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '14px' }}>
                    {campoTravado('Nome', dados.devedor.nome, true)}
                    {campoTravado('Telefone', dados.devedor.telefone, true)}
                    {campoInput('E-mail', 'email', { type: 'email', full: true, placeholder: 'seu@email.com' })}
                    {campoInput('CPF', 'cpf', { placeholder: '000.000.000-00', maxLength: 14, mask: maskCpf, inputMode: 'numeric' })}
                    {campoInput('Nascimento', 'data_nascimento', { type: 'date' })}
                    {campoInput('Nome do responsável', 'responsavel_nome', { full: true, placeholder: 'Se menor de idade' })}
                    {dados.devedor.responsavel_telefone && campoTravado('Tel. do responsável', dados.devedor.responsavel_telefone)}
                    {campoInput('CEP', 'cep', { placeholder: '00000-000', maxLength: 9 })}
                    {campoInput('Número', 'numero', { maxLength: 10 })}
                    {campoInput('Endereço', 'endereco', { full: true, placeholder: 'Rua, avenida...' })}
                    {campoInput('Complemento', 'complemento', { full: true, placeholder: 'Apto, bloco...' })}
                    {campoInput('Bairro', 'bairro')}
                    {campoInput('Cidade', 'cidade')}
                    {campoInput('Estado', 'estado', { placeholder: 'UF', maxLength: 2 })}
                  </div>

                  <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
                    <Button variant="outline" disabled={salvandoFicha} onClick={() => setEditandoFicha(false)} style={{ flex: 1 }}>
                      Voltar
                    </Button>
                    <Button variant="primary" icon="mdi:check" loading={salvandoFicha} onClick={salvarFicha} style={{ flex: 2 }}>
                      Salvar
                    </Button>
                  </div>
                </>
              )}
            </div>

            {/* Info da empresa */}
            <div style={{
              background: 'var(--neutral-0)', borderRadius: 16, padding: '20px',
              boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.04)',
              border: '1px solid rgba(0,0,0,0.04)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                <Icon icon="mdi:store-outline" width="20" style={{ color: 'var(--warning-500)' }} />
                <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-900)' }}>{dados.empresa.nome}</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {dados.empresa.cnpj && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--neutral-600)' }}>
                    <Icon icon="mdi:card-account-details-outline" width="16" style={{ color: 'var(--neutral-400)', flexShrink: 0 }} />
                    {dados.empresa.cnpj}
                  </div>
                )}
                {dados.empresa.endereco && (
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 13, color: 'var(--neutral-600)' }}>
                    <Icon icon="mdi:map-marker-outline" width="16" style={{ color: 'var(--neutral-400)', flexShrink: 0, marginTop: 1 }} />
                    <span>{dados.empresa.endereco}</span>
                  </div>
                )}
                {dados.empresa.telefone && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--neutral-600)' }}>
                    <Icon icon="mdi:phone-outline" width="16" style={{ color: 'var(--neutral-400)', flexShrink: 0 }} />
                    {dados.empresa.telefone}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div style={{ textAlign: 'center', padding: '24px 16px 16px' }}>
        <div style={{ fontSize: 11, color: 'var(--neutral-400)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
          <Icon icon="mdi:shield-lock-outline" width="12" style={{ color: 'var(--neutral-300)' }} />
          Powered by <span style={{ fontWeight: 700, color: 'var(--color-brand-fill)' }}>Mensalli</span>
        </div>
      </div>

      {/* Botão flutuante WhatsApp */}
      {dados.empresa.telefone && (
        <a
          href={`https://wa.me/55${dados.empresa.telefone.replace(/\D/g, '')}`}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            position: 'fixed', bottom: 76, right: 16, zIndex: 99,
            width: 48, height: 48, borderRadius: '50%',
            background: '#25D366', color: 'var(--neutral-0)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 4px 12px rgba(37,211,102,0.4)',
            textDecoration: 'none', transition: 'transform 0.2s'
          }}
          onMouseEnter={e => e.currentTarget.style.transform = 'scale(1.1)'}
          onMouseLeave={e => e.currentTarget.style.transform = 'scale(1)'}
        >
          <Icon icon="mdi:whatsapp" width="26" />
        </a>
      )}

      {/* Bottom Tab Bar */}
      <div style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        background: 'var(--neutral-0)',
        borderTop: '1px solid var(--neutral-200)',
        display: 'flex', justifyContent: 'space-around',
        padding: '10px 16px env(safe-area-inset-bottom, 16px)',
        zIndex: 100,
        boxShadow: '0 -2px 10px rgba(0,0,0,0.05)'
      }}>
        {tabs.map(tab => {
          const isActive = activeTab === tab.id
          const hasNotif = (tab.id === 'pagamentos' && pendentes.length > 0) || (tab.id === 'feed' && avisosNaoLidos > 0)
          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                display: 'flex', flexDirection: 'column', alignItems: 'center',
                padding: '6px 16px', position: 'relative',
                transition: 'all 0.2s ease'
              }}
            >
              <div style={{ position: 'relative' }}>
                <Icon
                  icon={tab.icon}
                  width="24"
                  style={{
                    color: isActive ? 'var(--mensalli-green-500)' : 'var(--neutral-400)',
                    transition: 'color 0.2s ease'
                  }}
                />
                {hasNotif && (
                  <div style={{
                    position: 'absolute', top: -2, right: -6,
                    width: 16, height: 16, borderRadius: '50%',
                    background: 'var(--danger-500)', color: 'var(--neutral-0)',
                    fontSize: 9, fontWeight: 700,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    border: '2px solid var(--neutral-0)'
                  }}>
                    {tab.id === 'pagamentos' ? pendentes.length : avisosNaoLidos}
                  </div>
                )}
              </div>
              <span style={{
                fontSize: 10, fontWeight: isActive ? 700 : 500, marginTop: 2,
                color: isActive ? 'var(--mensalli-green-500)' : 'var(--neutral-400)',
                transition: 'color 0.2s ease'
              }}>
                {tab.label}
              </span>
              {isActive && (
                <div style={{
                  position: 'absolute', top: 0, left: '50%', transform: 'translateX(-50%)',
                  width: 20, height: 3, borderRadius: 2, background: 'var(--mensalli-green-500)'
                }} />
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
