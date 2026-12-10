import { useState, useEffect, useMemo } from 'react'
import { useUser } from './contexts/UserContext'
import { useUserPlan } from './hooks/useUserPlan'
import { supabase } from './supabaseClient'
import useWindowSize from './hooks/useWindowSize'
import whatsappService from './services/whatsappService'
import { showToast } from './Toast'
import ConfirmModal from './ConfirmModal'
import Button from './design-system/components/Button'
import Checkbox from './design-system/components/Checkbox'
import Select from './design-system/components/Select'
import Modal from './design-system/components/Modal'
import Tabs from './design-system/components/Tabs'
import Chips from './design-system/components/Chips'
import SearchInput from './design-system/components/SearchInput'
import Input from './design-system/components/Input'
import Textarea from './design-system/components/Textarea'
import Badge from './design-system/components/Badge'
import Alert from './design-system/components/Alert'
import EmptyState from './design-system/components/EmptyState'
import DateField from './components/DateField'
import './CRM.css'

// Colunas do CRM de Leads (fluxo manual/bot/landing)
const COLUNAS_LEADS = [
  { id: 'novo', titulo: 'Novo', cor: 'var(--info-500)' },
  { id: 'em_contato', titulo: 'Em contato', cor: 'var(--warning-500)' },
  { id: 'convertido', titulo: 'Convertido', cor: 'var(--mensalli-green-500)' },
  { id: 'perdido', titulo: 'Perdido', cor: 'var(--neutral-400)' }
]

// Colunas do CRM de Experimentais (fluxo do link de agendamento)
// "nao_marcou / agendado / compareceu" são derivadas de agendamentos (read-only)
// "convertido / perdido" são ações manuais (drag habilita)
const COLUNAS_EXP = [
  { id: 'nao_marcou', titulo: 'Não marcou', cor: 'var(--neutral-400)', derivada: true },
  { id: 'agendado', titulo: 'Agendado', cor: 'var(--info-500)', derivada: true },
  { id: 'compareceu', titulo: 'Compareceu', cor: 'var(--info-700)', derivada: true },
  { id: 'convertido', titulo: 'Convertido', cor: 'var(--mensalli-green-500)', derivada: false },
  { id: 'perdido', titulo: 'Perdido', cor: 'var(--neutral-400)', derivada: false }
]

// Colunas do CRM de Alunos (alunos ativos — pipeline de retenção/frequência)
// Todas derivadas (read-only): classificadas por agendamentos + mensalidade vencida.
// Precedência: em_risco > agendado > nao_retorno (atraso nunca fica escondido)
const COLUNAS_ALUNOS = [
  { id: 'agendado', titulo: 'Agendados', cor: 'var(--info-500)' },
  { id: 'nao_retorno', titulo: 'Não retorno', cor: 'var(--warning-500)' },
  { id: 'em_risco', titulo: 'Em atraso', cor: 'var(--danger-500)' }
]

// Dias sem aula a partir dos quais um aluno em "Não retorno" vira alerta (vermelho)
const DIAS_ALERTA_RETORNO = 14

const ORIGEM_LABEL = {
  manual: 'Manual',
  whatsapp_bot: 'Bot WhatsApp',
  landing_page: 'Landing Page',
  agendamento: 'Link de Agendamento',
  indicacao: 'Indicação'
}

function formatarData(dataIso) {
  if (!dataIso) return ''
  const d = new Date(dataIso + 'T12:00:00')
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

function diasAtras(dataIso) {
  if (!dataIso) return null
  const d = new Date(dataIso + 'T00:00:00')
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  return Math.floor((hoje - d) / (1000 * 60 * 60 * 24))
}


export default function CRM() {
  const { userId } = useUser()
  const { isLocked } = useUserPlan()
  const { isMobile } = useWindowSize()
  const crmLocked = isLocked('premium')

  const [activeTab, setActiveTab] = useState('leads') // 'leads' | 'experimentais' | 'alunos'
  const [leads, setLeads] = useState([])
  const [alunos, setAlunos] = useState([])
  const [mensalidadePorAluno, setMensalidadePorAluno] = useState({})
  const [agendamentosPorDevedor, setAgendamentosPorDevedor] = useState({})
  const [aulasMap, setAulasMap] = useState({})
  const [planos, setPlanos] = useState([])
  const [loading, setLoading] = useState(true)
  const [modalAberto, setModalAberto] = useState(false)
  const [leadEditando, setLeadEditando] = useState(null)
  const [busca, setBusca] = useState('')

  // Modal de conversão
  const [modalConverter, setModalConverter] = useState(null)
  const [convPlanoId, setConvPlanoId] = useState('')
  const [convDataInicio, setConvDataInicio] = useState('')
  const [convDataVenc, setConvDataVenc] = useState('')
  const [convEnviarBoasVindas, setConvEnviarBoasVindas] = useState(true)
  const [convMostrarEdicaoBoasVindas, setConvMostrarEdicaoBoasVindas] = useState(false)
  const [convMensagemBoasVindasCustom, setConvMensagemBoasVindasCustom] = useState('')
  const [convertendo, setConvertendo] = useState(false)

  // Modal de envio de WhatsApp
  const [modalMsg, setModalMsg] = useState({ aberto: false, lead: null, texto: '', enviando: false })
  const [confirm, setConfirm] = useState(null) // { title, message, confirmText, type, onConfirm }

  useEffect(() => {
    if (userId && !crmLocked) carregarTudo()
  }, [userId, crmLocked])

  const carregarTudo = async () => {
    setLoading(true)
    // Alunos ativos = mesmo conjunto da tela de Alunos (não-lixo, não-experimental)
    const [{ data: leadsData }, { data: planosData }, { data: alunosData }] = await Promise.all([
      supabase.from('leads').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
      supabase.from('planos').select('id, nome, valor, tipo, numero_aulas, ciclo_cobranca').eq('user_id', userId),
      supabase.from('devedores')
        .select('id, nome, telefone, email, assinatura_ativa, experimental')
        .eq('user_id', userId)
        .or('lixo.is.null,lixo.eq.false')
        .order('nome', { ascending: true })
    ])

    const leadsList = leadsData || []
    // Aluno = pagante (assinatura ativa) OU já não-experimental.
    // Quem tem assinatura ativa deixa de ser experimental automaticamente,
    // mesmo que o flag `experimental` não tenha sido virado manualmente.
    const alunosList = (alunosData || []).filter(d => d.assinatura_ativa === true || !d.experimental)
    setLeads(leadsList)
    setPlanos(planosData || [])
    setAlunos(alunosList)

    // Mensalidades em aberto/atrasadas dos alunos — pra marcar "Em risco"
    if (alunosList.length > 0) {
      const { data: mens } = await supabase
        .from('mensalidades')
        .select('devedor_id, data_vencimento, status')
        .eq('user_id', userId)
        .in('status', ['pendente', 'atrasado'])
        .order('data_vencimento', { ascending: true })
      // Guarda só a mais próxima por aluno (mesma lógica da tela de Alunos)
      const mensMap = {}
      ;(mens || []).forEach(m => { if (!mensMap[m.devedor_id]) mensMap[m.devedor_id] = m })
      setMensalidadePorAluno(mensMap)
    } else {
      setMensalidadePorAluno({})
    }

    // Agendamentos de TODOS os devedores relevantes (experimentais + alunos ativos)
    const devedorIds = [
      ...leadsList.map(l => l.convertido_em_devedor_id).filter(Boolean),
      ...alunosList.map(a => a.id)
    ]
    if (devedorIds.length > 0) {
      const { data: ags } = await supabase
        .from('agendamentos')
        .select('id, devedor_id, aula_id, data, status')
        .in('devedor_id', Array.from(new Set(devedorIds)))
        .order('data', { ascending: false })

      const porDev = {}
      const aulaIds = new Set()
      ;(ags || []).forEach(a => {
        if (!porDev[a.devedor_id]) porDev[a.devedor_id] = []
        porDev[a.devedor_id].push(a)
        aulaIds.add(a.aula_id)
      })
      setAgendamentosPorDevedor(porDev)

      if (aulaIds.size > 0) {
        const { data: aulas } = await supabase
          .from('aulas')
          .select('id, descricao, horario, dia_semana')
          .in('id', Array.from(aulaIds))
        const amap = {}
        ;(aulas || []).forEach(a => { amap[a.id] = a })
        setAulasMap(amap)
      }
    } else {
      setAgendamentosPorDevedor({})
    }

    setLoading(false)
  }

  // Separar leads por aba
  const leadsManual = useMemo(() => leads.filter(l => l.origem !== 'agendamento'), [leads])
  const leadsExperimental = useMemo(() => {
    // Quem já é aluno (assinatura ativa) sai de Experimentais e aparece em Alunos
    const alunoIds = new Set(alunos.map(a => a.id))
    return leads.filter(l => l.origem === 'agendamento' && !alunoIds.has(l.convertido_em_devedor_id))
  }, [leads, alunos])

  // Calcular badge + coluna-derivada de cada experimental
  const situacaoExperimental = useMemo(() => {
    const map = {}
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)

    leadsExperimental.forEach(lead => {
      const ags = agendamentosPorDevedor[lead.convertido_em_devedor_id] || []
      const confirmados = ags.filter(a => a.status === 'confirmado')
      const futuros = confirmados.filter(a => new Date(a.data + 'T00:00:00') >= hoje)
      const passados = confirmados.filter(a => new Date(a.data + 'T00:00:00') < hoje)

      let badge = null
      let colunaDerivada = 'nao_marcou'

      if (futuros.length > 0) {
        const proxima = futuros.sort((a, b) => a.data.localeCompare(b.data))[0]
        const dias = Math.floor((new Date(proxima.data + 'T00:00:00') - hoje) / (1000 * 60 * 60 * 24))
        badge = {
          texto: dias === 0 ? 'Aula hoje' : dias === 1 ? 'Aula amanhã' : `Aula em ${dias}d`,
          tom: 'info', data: proxima.data, aula_id: proxima.aula_id
        }
        colunaDerivada = 'agendado'
      } else if (passados.length > 0) {
        const ultima = passados.sort((a, b) => b.data.localeCompare(a.data))[0]
        const dias = diasAtras(ultima.data)
        badge = {
          texto: dias === 0 ? 'Fez aula hoje' : `Fez aula há ${dias}d`,
          tom: 'default', data: ultima.data, aula_id: ultima.aula_id
        }
        colunaDerivada = 'compareceu'
      } else {
        const dias = diasAtras(lead.created_at?.substring(0, 10))
        badge = {
          texto: dias > 0 ? `Não marcou aula • há ${dias}d` : 'Não marcou aula • hoje',
          tom: 'default', icone: 'mdi:calendar-remove'
        }
        colunaDerivada = 'nao_marcou'
      }

      // Se já foi convertido ou perdido manualmente, sobrescreve
      if (lead.status === 'convertido') colunaDerivada = 'convertido'
      else if (lead.status === 'perdido') colunaDerivada = 'perdido'

      map[lead.id] = { badge, totalAulas: confirmados.length, futuros: futuros.length, passados: passados.length, colunaDerivada }
    })
    return map
  }, [leadsExperimental, agendamentosPorDevedor])

  // Classificar cada aluno ativo no pipeline de retenção
  // Precedência: em_risco (mensalidade vencida) > agendado (aula futura) > nao_retorno
  const situacaoAluno = useMemo(() => {
    const map = {}
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)

    alunos.forEach(aluno => {
      const ags = agendamentosPorDevedor[aluno.id] || []
      const confirmados = ags.filter(a => a.status === 'confirmado')
      const futuros = confirmados.filter(a => new Date(a.data + 'T00:00:00') >= hoje)
      const passados = confirmados.filter(a => new Date(a.data + 'T00:00:00') < hoje)

      // Mensalidade vencida?
      const m = mensalidadePorAluno[aluno.id]
      let atrasado = false
      if (m) {
        const dv = new Date(m.data_vencimento + (m.data_vencimento.length === 10 ? 'T00:00:00' : ''))
        dv.setHours(0, 0, 0, 0)
        atrasado = m.status === 'atrasado' || dv < hoje
      }

      let coluna, badge
      if (atrasado) {
        coluna = 'em_risco'
        const dias = diasAtras(m.data_vencimento.substring(0, 10))
        badge = {
          texto: dias > 0 ? `Vencido há ${dias}d` : 'Vence hoje',
          tom: 'danger', icone: 'mdi:cash-remove'
        }
      } else if (futuros.length > 0) {
        coluna = 'agendado'
        const proxima = futuros.sort((a, b) => a.data.localeCompare(b.data))[0]
        const dias = Math.floor((new Date(proxima.data + 'T00:00:00') - hoje) / (1000 * 60 * 60 * 24))
        badge = {
          texto: dias === 0 ? 'Aula hoje' : dias === 1 ? 'Aula amanhã' : `Aula em ${dias}d`,
          tom: 'info', data: proxima.data, aula_id: proxima.aula_id
        }
      } else {
        coluna = 'nao_retorno'
        if (passados.length > 0) {
          const ultima = passados.sort((a, b) => b.data.localeCompare(a.data))[0]
          const dias = diasAtras(ultima.data)
          const alerta = dias > DIAS_ALERTA_RETORNO
          badge = {
            texto: dias === 0 ? 'Fez aula hoje' : `Fez aula há ${dias}d`,
            tom: alerta ? 'warning' : 'default',
            data: ultima.data, aula_id: ultima.aula_id, icone: alerta ? 'mdi:alert' : 'mdi:calendar-check'
          }
        } else {
          badge = { texto: 'Sem aula agendada', tom: 'warning', icone: 'mdi:calendar-remove' }
        }
      }

      map[aluno.id] = { coluna, badge, futuros: futuros.length, passados: passados.length }
    })
    return map
  }, [alunos, agendamentosPorDevedor, mensalidadePorAluno])

  const abrirNovo = () => {
    setLeadEditando({ nome: '', telefone: '', email: '', interesse: '', observacoes: '', status: 'novo', origem: 'manual' })
    setModalAberto(true)
  }

  const abrirLead = (lead) => {
    setLeadEditando({ ...lead })
    setModalAberto(true)
  }

  const salvarLead = async () => {
    if (!leadEditando.nome) return showToast('Nome é obrigatório', 'error')
    if (leadEditando.id) {
      const { id, created_at, updated_at, user_id, ...resto } = leadEditando
      await supabase.from('leads').update(resto).eq('id', id)
    } else {
      await supabase.from('leads').insert({ ...leadEditando, user_id: userId })
    }
    setModalAberto(false)
    carregarTudo()
  }

  const excluirLead = () => {
    if (!leadEditando.id) return
    const id = leadEditando.id
    setConfirm({
      title: 'Excluir lead',
      message: 'Tem certeza que deseja excluir este lead? Esta ação não pode ser desfeita.',
      confirmText: 'Excluir',
      type: 'danger',
      onConfirm: async () => {
        await supabase.from('leads').delete().eq('id', id)
        setModalAberto(false)
        carregarTudo()
      }
    })
  }

  // Drag no CRM Leads: atualiza leads.status
  const moverLeadManual = async (leadId, novoStatus) => {
    await supabase.from('leads').update({ status: novoStatus }).eq('id', leadId)
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, status: novoStatus } : l))
  }

  // Drag no CRM Experimental:
  // - nao_marcou/agendado/compareceu: read-only (ignora drop)
  // - convertido: abre modal de conversão
  // - perdido: confirma descarte
  const moverExperimental = async (leadId, colunaDestino) => {
    const lead = leads.find(l => l.id === leadId)
    if (!lead) return
    if (colunaDestino === 'convertido') {
      abrirConverter(lead)
    } else if (colunaDestino === 'perdido') {
      descartarLead(lead)
    }
    // demais colunas: ignora
  }

  const gerarMsgPadrao = (lead) => {
    const situ = situacaoExperimental[lead.id]
    if (situ?.badge?.texto?.startsWith('Fez aula há') || situ?.badge?.texto === 'Fez aula hoje') {
      return `Oi ${lead.nome}! Tudo bem? Vi que você fez uma aula experimental com a gente. Como foi a experiência? Que tal voltar essa semana? 😊`
    }
    if (situ?.futuros > 0) {
      return `Oi ${lead.nome}! Só confirmando sua aula experimental. Te espero lá! 😊`
    }
    return `Oi ${lead.nome}! Tudo bem? Vi que você se interessou por uma aula experimental. Posso te ajudar a agendar?`
  }

  const abrirWhatsApp = (lead) => {
    if (!lead.telefone) return showToast('Lead sem telefone', 'error')
    setModalMsg({ aberto: true, lead, texto: gerarMsgPadrao(lead), enviando: false })
  }

  const gerarMsgAluno = (aluno) => {
    const situ = situacaoAluno[aluno.id]
    const nome = (aluno.nome || '').split(' ')[0]
    if (situ?.coluna === 'em_risco') {
      return `Oi ${nome}! Tudo bem? Notei que sua mensalidade está em aberto. Posso te ajudar a regularizar? 😊`
    }
    if (situ?.coluna === 'nao_retorno') {
      return `Oi ${nome}! Sentimos sua falta por aqui. Que tal marcar sua próxima aula essa semana? 😊`
    }
    return `Oi ${nome}! Só passando pra confirmar sua próxima aula. Te espero lá! 😊`
  }

  const abrirWhatsAppAluno = (aluno) => {
    if (!aluno.telefone) return showToast('Aluno sem telefone', 'error')
    setModalMsg({ aberto: true, lead: aluno, texto: gerarMsgAluno(aluno), enviando: false })
  }

  const enviarMensagemWhatsApp = async () => {
    if (!modalMsg.texto.trim() || !modalMsg.lead?.telefone) return
    setModalMsg(prev => ({ ...prev, enviando: true }))
    try {
      const resultado = await whatsappService.enviarMensagem(modalMsg.lead.telefone, modalMsg.texto.trim())
      if (resultado.sucesso) {
        showToast(`Mensagem enviada pra ${(modalMsg.lead.nome || '').split(' ')[0]}!`, 'success')
        setModalMsg({ aberto: false, lead: null, texto: '', enviando: false })
      } else {
        showToast(resultado.erro || 'Erro ao enviar mensagem', 'error')
        setModalMsg(prev => ({ ...prev, enviando: false }))
      }
    } catch (err) {
      showToast('Erro ao enviar: ' + (err.message || 'erro desconhecido'), 'error')
      setModalMsg(prev => ({ ...prev, enviando: false }))
    }
  }

  const abrirConverter = async (lead) => {
    if (!lead.convertido_em_devedor_id) {
      return showToast('Este lead não tem aluno vinculado. Cadastre-o como cliente manualmente.', 'error')
    }
    const { data: devedor } = await supabase
      .from('devedores').select('*').eq('id', lead.convertido_em_devedor_id).single()
    if (!devedor) return showToast('Aluno vinculado não encontrado', 'error')

    setModalConverter({ lead, devedor })
    setConvEnviarBoasVindas(true)
    setConvMostrarEdicaoBoasVindas(false)
    setConvMensagemBoasVindasCustom('')
    setConvPlanoId(planos[0]?.id || '')
    const hoje = new Date()
    setConvDataInicio(hoje.toISOString().split('T')[0])
    const venc = new Date(hoje)
    venc.setMonth(venc.getMonth() + 1)
    setConvDataVenc(venc.toISOString().split('T')[0])
    setModalAberto(false)
  }

  const atualizarDataInicio = (novoInicio) => {
    setConvDataInicio(novoInicio)
    if (novoInicio) {
      const d = new Date(novoInicio + 'T12:00:00')
      d.setMonth(d.getMonth() + 1)
      setConvDataVenc(d.toISOString().split('T')[0])
    }
  }

  const confirmarConversao = async () => {
    if (!convPlanoId) return showToast('Selecione um plano', 'error')
    if (!convDataVenc) return showToast('Defina a data de vencimento', 'error')
    const plano = planos.find(p => p.id === convPlanoId)
    if (!plano) return showToast('Plano inválido', 'error')

    setConvertendo(true)
    try {
      const { lead, devedor } = modalConverter
      const isPacote = plano.tipo === 'pacote'

      await supabase.from('devedores').update({
        experimental: false,
        assinatura_ativa: true,
        plano_id: plano.id,
        aulas_restantes: isPacote ? plano.numero_aulas : null,
        aulas_total: isPacote ? plano.numero_aulas : null
      }).eq('id', devedor.id)

      await supabase.from('mensalidades').insert({
        user_id: userId,
        devedor_id: devedor.id,
        valor: plano.valor,
        data_vencimento: convDataVenc,
        status: 'pendente',
        is_mensalidade: true,
        numero_mensalidade: 1
      })

      await supabase.from('leads').update({ status: 'convertido' }).eq('id', lead.id)

      setModalConverter(null)

      // Enviar boas-vindas (não bloqueia a conversão se o WhatsApp falhar)
      if (convEnviarBoasVindas) {
        try {
          const resultado = await whatsappService.enviarBoasVindas(devedor.id, convMensagemBoasVindasCustom)
          if (resultado.sucesso) {
            showToast('Aluno convertido e boas-vindas enviada!', 'success')
          } else if (resultado.erro && resultado.erro.includes('desconectado')) {
            showToast('Aluno convertido! Boas-vindas não enviada: WhatsApp desconectado. Reconecte em WhatsApp > Conexão.', 'warning')
          } else if (resultado.erro && resultado.erro.includes('não existe no WhatsApp')) {
            showToast('Aluno convertido! Boas-vindas não enviada: número não tem WhatsApp.', 'warning')
          } else {
            showToast('Aluno convertido! (Não foi possível enviar boas-vindas: ' + resultado.erro + ')', 'warning')
          }
        } catch (waErr) {
          console.error('Erro ao enviar boas-vindas:', waErr)
          showToast('Aluno convertido! (Erro ao enviar boas-vindas)', 'warning')
        }
      } else {
        showToast('Aluno convertido com sucesso!', 'success')
      }

      carregarTudo()
    } catch (err) {
      showToast('Erro ao converter: ' + err.message, 'error')
    } finally {
      setConvertendo(false)
    }
  }

  const descartarLead = (lead) => {
    setConfirm({
      title: 'Descartar lead',
      message: `Descartar ${lead.nome}? O aluno experimental será arquivado.`,
      confirmText: 'Descartar',
      type: 'warning',
      onConfirm: async () => {
        await supabase.from('leads').update({ status: 'perdido' }).eq('id', lead.id)
        if (lead.convertido_em_devedor_id) {
          const devedorId = lead.convertido_em_devedor_id
          await supabase.from('devedores').update({
            lixo: true,
            deletado_em: new Date().toISOString()
          }).eq('id', devedorId)
          // Limpa vínculos da Agenda — senão sobram órfãos apontando pro devedor em lixo
          await Promise.all([
            supabase.from('aulas_fixos').delete().eq('devedor_id', devedorId),
            supabase.from('agendamentos').delete().eq('devedor_id', devedorId).eq('status', 'confirmado'),
            supabase.from('aulas').update({ ativo: false }).eq('devedor_id', devedorId)
          ])
        }
        setModalAberto(false)
        carregarTudo()
      }
    })
  }

  const filtrarPorBusca = (lista) => busca
    ? lista.filter(l => l.nome.toLowerCase().includes(busca.toLowerCase()) || (l.telefone || '').includes(busca))
    : lista

  if (crmLocked) {
    return (
      <div className="crm-pagina">
        <EmptyState
          variant="forbidden"
          size="large"
          title="CRM"
          description={<>Capture leads do bot e experimentais do link de agendamento em um funil visual. Disponível no plano <strong>Premium</strong>.</>}
          action={<Button variant="primary" onClick={() => { window.location.href = '/app/configuracao?aba=assinatura' }}>Fazer upgrade</Button>}
        />
      </div>
    )
  }

  // Contadores das abas
  const countLeads = leadsManual.length
  const countExp = leadsExperimental.length
  const countAlunos = alunos.length

  const TITULOS = {
    leads: { titulo: 'Leads', sub: `${countLeads} ${countLeads === 1 ? 'lead' : 'leads'} do bot do WhatsApp, landing page ou cadastro manual` },
    experimentais: { titulo: 'Experimentais', sub: `${countExp} ${countExp === 1 ? 'pessoa veio' : 'pessoas vieram'} pelo link de agendamento e ainda não ${countExp === 1 ? 'virou' : 'viraram'} aluno` },
    alunos: { titulo: 'Alunos', sub: `${countAlunos} ${countAlunos === 1 ? 'aluno ativo' : 'alunos ativos'}: quem tem aula marcada, quem sumiu e quem está com pagamento atrasado` }
  }

  const situLeadModal = leadEditando?.id && leadEditando.origem === 'agendamento' ? situacaoExperimental[leadEditando.id] : null
  const aulaLeadModal = situLeadModal?.badge?.aula_id ? aulasMap[situLeadModal.badge.aula_id] : null
  const experimentalAberto = leadEditando?.id && leadEditando.origem === 'agendamento' && leadEditando.status !== 'convertido' && leadEditando.status !== 'perdido'

  return (
    <div className="crm-pagina">
      <div className="crm-cabecalho">
        <h2>{TITULOS[activeTab].titulo}</h2>
        <p>{TITULOS[activeTab].sub}</p>
      </div>

      <div className="crm-barra">
        <Tabs
          variant="segmented"
          value={activeTab}
          onChange={setActiveTab}
          fullWidth={isMobile}
          items={[
            { value: 'leads', label: 'Leads', icon: isMobile ? undefined : 'mdi:account-multiple-outline' },
            { value: 'experimentais', label: 'Experimentais', icon: isMobile ? undefined : 'mdi:calendar-account-outline' },
            { value: 'alunos', label: 'Alunos', icon: isMobile ? undefined : 'mdi:account-school-outline' }
          ]}
        />
        <div className="crm-acoes">
          <SearchInput
            className="crm-busca"
            placeholder="Buscar nome ou telefone..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
          {activeTab === 'leads' && (
            <Button variant="primary" icon="mdi:plus" onClick={abrirNovo}>Novo lead</Button>
          )}
        </div>
      </div>

      {activeTab === 'leads' && (
        <AbaLeads
          leads={filtrarPorBusca(leadsManual)}
          buscando={!!busca}
          abrirNovo={abrirNovo} abrirLead={abrirLead}
          moverLead={moverLeadManual} loading={loading}
          isMobile={isMobile}
        />
      )}
      {activeTab === 'experimentais' && (
        <AbaExperimentais
          leads={filtrarPorBusca(leadsExperimental)}
          buscando={!!busca}
          abrirLead={abrirLead}
          moverLead={moverExperimental}
          situacao={situacaoExperimental}
          aulasMap={aulasMap}
          abrirWhatsApp={abrirWhatsApp}
          abrirConverter={abrirConverter}
          loading={loading}
          isMobile={isMobile}
        />
      )}
      {activeTab === 'alunos' && (
        <AbaAlunos
          alunos={filtrarPorBusca(alunos)}
          buscando={!!busca}
          situacao={situacaoAluno}
          aulasMap={aulasMap}
          abrirWhatsApp={abrirWhatsAppAluno}
          loading={loading}
          isMobile={isMobile}
        />
      )}

      {/* Modal de edição do lead */}
      <Modal
        isOpen={modalAberto && !!leadEditando}
        onClose={() => setModalAberto(false)}
        title={leadEditando?.id ? 'Editar lead' : 'Novo lead'}
        size="md"
      >
        {leadEditando && (
          <>
            <Modal.Body>
              <div className="crm-form">
                {situLeadModal?.badge && (
                  <div className="crm-situacao">
                    <Badge variant={situLeadModal.badge.tom || 'default'} icon={situLeadModal.badge.icone || 'mdi:calendar-clock'}>
                      {situLeadModal.badge.texto}
                    </Badge>
                    {situLeadModal.badge.data && aulaLeadModal && (
                      <span>{formatarData(situLeadModal.badge.data)} · {aulaLeadModal.horario?.substring(0, 5)} · {aulaLeadModal.descricao || 'Aula'}</span>
                    )}
                    <span>{situLeadModal.passados} {situLeadModal.passados === 1 ? 'aula feita' : 'aulas feitas'} · {situLeadModal.futuros} {situLeadModal.futuros === 1 ? 'agendada' : 'agendadas'}</span>
                  </div>
                )}

                <Input label="Nome" required value={leadEditando.nome || ''}
                  onChange={(e) => setLeadEditando({ ...leadEditando, nome: e.target.value })} />
                <Input label="Telefone" type="tel" value={leadEditando.telefone || ''}
                  onChange={(e) => setLeadEditando({ ...leadEditando, telefone: e.target.value })} />
                <Input label="E-mail" type="email" value={leadEditando.email || ''}
                  onChange={(e) => setLeadEditando({ ...leadEditando, email: e.target.value })} />
                <Input label="Interesse" value={leadEditando.interesse || ''}
                  placeholder="Ex.: aula experimental, valores..."
                  onChange={(e) => setLeadEditando({ ...leadEditando, interesse: e.target.value })} />
                {leadEditando.origem !== 'agendamento' && (
                  <Select
                    label="Etapa"
                    value={leadEditando.status === 'experimental' ? 'em_contato' : (leadEditando.status || 'novo')}
                    onChange={(v) => setLeadEditando({ ...leadEditando, status: v })}
                    options={COLUNAS_LEADS.map(c => ({ value: c.id, label: c.titulo }))}
                  />
                )}
                <Textarea label="Observações" rows={3} value={leadEditando.observacoes || ''}
                  onChange={(e) => setLeadEditando({ ...leadEditando, observacoes: e.target.value })} />

                {experimentalAberto && (
                  <div className="crm-form__acoes">
                    {leadEditando.telefone && (
                      <Button variant="whatsapp" icon="ic:baseline-whatsapp" onClick={() => abrirWhatsApp(leadEditando)}>WhatsApp</Button>
                    )}
                    {leadEditando.convertido_em_devedor_id && (
                      <Button variant="outline" icon="mdi:check-circle-outline" onClick={() => abrirConverter(leadEditando)}>Converter em aluno</Button>
                    )}
                    <Button variant="ghost" icon="mdi:close-circle-outline" onClick={() => descartarLead(leadEditando)}>Descartar</Button>
                  </div>
                )}
                {leadEditando.id && leadEditando.status === 'convertido' && (
                  <Alert variant="success">Já convertido em aluno pagante. Gerencie pela tela de Alunos.</Alert>
                )}
                {leadEditando.id && leadEditando.origem === 'agendamento' && leadEditando.status === 'perdido' && (
                  <Alert variant="neutral" icon="mdi:close-circle-outline">Descartado. O aluno experimental foi arquivado.</Alert>
                )}
              </div>
            </Modal.Body>
            <Modal.Footer align="between">
              {leadEditando.id ? (
                <Button variant="ghost" icon="mdi:delete-outline" onClick={excluirLead}>Excluir</Button>
              ) : <span />}
              <div className="crm-rodape-botoes">
                <Button variant="outline" onClick={() => setModalAberto(false)}>Cancelar</Button>
                <Button variant="primary" onClick={salvarLead}>Salvar</Button>
              </div>
            </Modal.Footer>
          </>
        )}
      </Modal>

      {/* Modal de conversão */}
      <Modal
        isOpen={!!modalConverter}
        onClose={() => !convertendo && setModalConverter(null)}
        closeOnBackdrop={!convertendo}
        title="Converter em aluno pagante"
        subtitle={modalConverter ? `${modalConverter.lead.nome} vai sair do CRM e virar aluno ativo com mensalidade.` : undefined}
        size="md"
      >
        {modalConverter && (
          <>
            <Modal.Body>
              {planos.length === 0 ? (
                <Alert variant="warning">Você ainda não tem planos cadastrados. Vá em Configuração → Planos para criar um antes de converter.</Alert>
              ) : (
                <div className="crm-form">
                  <Select
                    label="Plano"
                    required
                    value={convPlanoId}
                    onChange={(v) => setConvPlanoId(v)}
                    options={planos.map(p => ({
                      value: p.id,
                      label: `${p.nome} — R$ ${Number(p.valor).toFixed(2)} ${p.tipo === 'pacote' ? `(${p.numero_aulas} aulas)` : `(${p.ciclo_cobranca || 'mensal'})`}`
                    }))}
                  />
                  <div className="crm-datas">
                    <DateField label="Início" required value={convDataInicio} onChange={(v) => atualizarDataInicio(v)} />
                    <DateField label="Vencimento da 1ª mensalidade" required value={convDataVenc} onChange={(v) => setConvDataVenc(v)} />
                  </div>

                  {/* Boas-vindas */}
                  <div className="crm-boasvindas">
                    <div className="crm-boasvindas__topo">
                      <Checkbox
                        checked={convEnviarBoasVindas}
                        onChange={(e) => setConvEnviarBoasVindas(e.target.checked)}
                        label="Enviar mensagem de boas-vindas no WhatsApp"
                      />
                      {convEnviarBoasVindas && (
                        <Button
                          variant="ghost"
                          size="xs"
                          icon={convMostrarEdicaoBoasVindas ? 'mdi:chevron-up' : 'mdi:pencil-outline'}
                          onClick={() => setConvMostrarEdicaoBoasVindas(!convMostrarEdicaoBoasVindas)}
                        >
                          {convMostrarEdicaoBoasVindas ? 'Fechar' : 'Editar'}
                        </Button>
                      )}
                    </div>
                    {convEnviarBoasVindas && convMostrarEdicaoBoasVindas && (
                      <>
                        <Textarea
                          label="Mensagem"
                          rows={8}
                          value={convMensagemBoasVindasCustom || `Olá, ${(modalConverter.lead.nome || '').trim().split(' ')[0] || '[Nome]'}! 👋\n\nSeja muito bem-vindo(a)!\n\nEste é nosso canal oficial de comunicação pelo WhatsApp. Por aqui você receberá:\n\n✅ Lembretes de vencimento\n✅ Confirmações de pagamento\n✅ Comunicados importantes\n\n*Salve nosso número* para não perder nenhuma mensagem!\n\nQualquer dúvida, estamos à disposição.`}
                          onChange={(e) => setConvMensagemBoasVindasCustom(e.target.value)}
                        />
                        {convMensagemBoasVindasCustom && (
                          <Button variant="ghost" size="xs" onClick={() => setConvMensagemBoasVindasCustom('')}>
                            Restaurar padrão
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="outline" disabled={convertendo} onClick={() => setModalConverter(null)}>Cancelar</Button>
              <Button variant="primary" loading={convertendo} disabled={planos.length === 0} onClick={confirmarConversao}>
                Confirmar conversão
              </Button>
            </Modal.Footer>
          </>
        )}
      </Modal>

      {/* Modal de envio de WhatsApp */}
      <Modal
        isOpen={modalMsg.aberto}
        onClose={() => !modalMsg.enviando && setModalMsg(prev => ({ ...prev, aberto: false }))}
        closeOnBackdrop={!modalMsg.enviando}
        title="Enviar mensagem"
        subtitle={modalMsg.lead ? `Para: ${modalMsg.lead.nome} · ${modalMsg.lead.telefone}` : undefined}
        size="md"
      >
        <Modal.Body>
          <Textarea
            label="Mensagem"
            rows={6}
            value={modalMsg.texto}
            disabled={modalMsg.enviando}
            placeholder="Digite sua mensagem..."
            onChange={e => setModalMsg(prev => ({ ...prev, texto: e.target.value }))}
          />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" disabled={modalMsg.enviando} onClick={() => setModalMsg(prev => ({ ...prev, aberto: false }))}>Cancelar</Button>
          <Button variant="whatsapp" icon="ic:baseline-whatsapp" loading={modalMsg.enviando}
            disabled={!modalMsg.texto.trim()} onClick={enviarMensagemWhatsApp}>
            Enviar
          </Button>
        </Modal.Footer>
      </Modal>

      <ConfirmModal
        isOpen={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm?.onConfirm()}
        title={confirm?.title}
        message={confirm?.message}
        confirmText={confirm?.confirmText}
        type={confirm?.type}
      />
    </div>
  )
}

// ============================================================
// Quadro de etapas — o mesmo para as três abas.
//   Computador: colunas lado a lado (arrastar onde a coluna aceita).
//   Celular: uma etapa por vez, escolhida nas abas de cima (decidido
//   pelo dono em 02/12/2026: as colunas lado a lado ficavam cortadas).
// ============================================================
function Quadro({ colunas, itens, colunaDe, renderCard, aceitaDrop, onDrop, isMobile, vazio }) {
  const contagem = useMemo(() => {
    const c = {}
    colunas.forEach(col => { c[col.id] = 0 })
    itens.forEach(i => { const k = colunaDe(i); if (k in c) c[k] += 1 })
    return c
  }, [colunas, itens, colunaDe])

  // No celular abre na primeira etapa que tem alguém
  const primeiraComItem = colunas.find(col => contagem[col.id] > 0)?.id || colunas[0].id
  const [etapa, setEtapa] = useState(null)
  const etapaAtual = etapa && colunas.some(c => c.id === etapa) ? etapa : primeiraComItem

  if (isMobile) {
    const lista = itens.filter(i => colunaDe(i) === etapaAtual)
    return (
      <div className="crm-etapas">
        <Chips
          aria-label="Etapa"
          className="crm-chips"
          value={etapaAtual}
          onChange={setEtapa}
          items={colunas.map(col => ({ value: col.id, label: col.titulo, count: contagem[col.id] }))}
        />
        {lista.length === 0 ? (
          <p className="crm-vazio">{vazio}</p>
        ) : (
          <div className="crm-lista">{lista.map(renderCard)}</div>
        )}
      </div>
    )
  }

  return (
    <div className="crm-quadro">
      {colunas.map(col => {
        const lista = itens.filter(i => colunaDe(i) === col.id)
        const recebe = aceitaDrop ? aceitaDrop(col) : false
        return (
          <section key={col.id} className="crm-coluna"
            onDragOver={(e) => { if (recebe) e.preventDefault() }}
            onDrop={(e) => {
              if (!recebe) return
              e.preventDefault()
              const id = e.dataTransfer.getData('leadId')
              if (id) onDrop(id, col.id)
            }}>
            <header className="crm-coluna__topo">
              <span className="crm-coluna__ponto" style={{ backgroundColor: col.cor }} />
              <h3>{col.titulo}</h3>
              <span className="crm-coluna__conta">{lista.length}</span>
            </header>
            <div className="crm-lista">
              {lista.map(renderCard)}
              {lista.length === 0 && <p className="crm-vazio crm-vazio--coluna">{recebe ? 'Arraste cards aqui' : 'Vazio'}</p>}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function Carregando() {
  return <p className="crm-vazio">Carregando...</p>
}

// Linha de apoio do card: telefone · origem
function Sub({ partes }) {
  const texto = partes.filter(Boolean).join(' · ')
  return texto ? <span className="crm-card__sub">{texto}</span> : null
}

function SituacaoCard({ badge, aula }) {
  if (!badge) return null
  return (
    <div className="crm-card__situacao">
      <Badge variant={badge.tom || 'default'} icon={badge.icone || 'mdi:calendar-clock'}>{badge.texto}</Badge>
      {badge.data && (
        <span className="crm-card__sub">
          {formatarData(badge.data)}
          {aula?.horario && ` · ${aula.horario.substring(0, 5)}`}
          {aula?.descricao && ` · ${aula.descricao}`}
        </span>
      )}
    </div>
  )
}

// ============================================================
// Aba: CRM de Leads (manual / bot / landing)
// ============================================================
function AbaLeads({ leads, buscando, abrirNovo, abrirLead, moverLead, loading, isMobile }) {
  // Leads antigos com status 'experimental' caem em 'em_contato' pra não ficarem órfãos
  const colunaDe = useMemo(() => (l) => (l.status === 'experimental' ? 'em_contato' : l.status), [])

  if (loading) return <Carregando />
  if (leads.length === 0) {
    return buscando
      ? <EmptyState variant="no-results" size="compact" title="Nenhum lead com essa busca" />
      : <EmptyState variant="first-use" title="Nenhum lead ainda"
          description="Os contatos do bot do WhatsApp e da landing page aparecem aqui. Você também pode cadastrar na mão."
          action={<Button variant="primary" icon="mdi:plus" onClick={abrirNovo}>Novo lead</Button>} />
  }

  return (
    <Quadro
      colunas={COLUNAS_LEADS}
      itens={leads}
      colunaDe={colunaDe}
      aceitaDrop={() => true}
      onDrop={moverLead}
      isMobile={isMobile}
      vazio="Nenhum lead nesta etapa."
      renderCard={(lead) => (
        <div key={lead.id} className="crm-card" role="button" tabIndex={0}
          draggable={!isMobile}
          onDragStart={(e) => e.dataTransfer.setData('leadId', lead.id)}
          onClick={() => abrirLead(lead)}
          onKeyDown={(e) => { if (e.key === 'Enter') abrirLead(lead) }}>
          <span className="crm-card__nome">{lead.nome}</span>
          <Sub partes={[lead.telefone, ORIGEM_LABEL[lead.origem] || lead.origem]} />
          {lead.interesse && <span className="crm-card__nota">{lead.interesse}</span>}
        </div>
      )}
    />
  )
}

// ============================================================
// Aba: CRM de Experimentais (origem=agendamento)
// ============================================================
function AbaExperimentais({ leads, buscando, abrirLead, moverLead, situacao, aulasMap, abrirWhatsApp, abrirConverter, loading, isMobile }) {
  const colunaDe = useMemo(() => (l) => situacao[l.id]?.colunaDerivada, [situacao])

  if (loading) return <Carregando />
  if (leads.length === 0) {
    return buscando
      ? <EmptyState variant="no-results" size="compact" title="Ninguém com essa busca" />
      : <EmptyState variant="first-use" icon="mdi:calendar-blank-outline" title="Nenhum experimental por aqui"
          description="Quando alguém usar seu link de agendamento, aparece aqui." />
  }

  return (
    <Quadro
      colunas={COLUNAS_EXP}
      itens={leads}
      colunaDe={colunaDe}
      aceitaDrop={(col) => !col.derivada}
      onDrop={moverLead}
      isMobile={isMobile}
      vazio="Ninguém nesta etapa."
      renderCard={(lead) => {
        const situ = situacao[lead.id]
        const aula = situ?.badge?.aula_id ? aulasMap[situ.badge.aula_id] : null
        const coluna = situ?.colunaDerivada
        const emAberto = coluna !== 'convertido' && coluna !== 'perdido'
        return (
          <div key={lead.id} className="crm-card" role="button" tabIndex={0}
            draggable={!isMobile}
            onDragStart={(e) => e.dataTransfer.setData('leadId', lead.id)}
            onClick={() => abrirLead(lead)}
            onKeyDown={(e) => { if (e.key === 'Enter') abrirLead(lead) }}>
            <span className="crm-card__nome">{lead.nome}</span>
            <Sub partes={[lead.telefone]} />
            <SituacaoCard badge={situ?.badge} aula={aula} />
            {emAberto && lead.telefone && (
              <div className="crm-card__acoes" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                <Button variant="whatsapp" size="sm" icon="ic:baseline-whatsapp" onClick={() => abrirWhatsApp(lead)}>WhatsApp</Button>
                {lead.convertido_em_devedor_id && (
                  <Button variant="outline" size="sm" onClick={() => abrirConverter(lead)}>Converter</Button>
                )}
              </div>
            )}
          </div>
        )
      }}
    />
  )
}

// ============================================================
// Aba: CRM de Alunos (alunos ativos — pipeline de retenção/frequência)
// Tudo derivado (read-only). Classificação em situacaoAluno.
// ============================================================
function AbaAlunos({ alunos, buscando, situacao, aulasMap, abrirWhatsApp, loading, isMobile }) {
  const colunaDe = useMemo(() => (a) => situacao[a.id]?.coluna, [situacao])

  if (loading) return <Carregando />
  if (alunos.length === 0) {
    return buscando
      ? <EmptyState variant="no-results" size="compact" title="Nenhum aluno com essa busca" />
      : <EmptyState variant="first-use" icon="mdi:account-school-outline" title="Nenhum aluno ativo"
          description="Converta experimentais ou cadastre alunos para acompanhá-los aqui." />
  }

  return (
    <Quadro
      colunas={COLUNAS_ALUNOS}
      itens={alunos}
      colunaDe={colunaDe}
      isMobile={isMobile}
      vazio="Nenhum aluno nesta etapa."
      renderCard={(aluno) => {
        const situ = situacao[aluno.id]
        const aula = situ?.badge?.aula_id ? aulasMap[situ.badge.aula_id] : null
        return (
          <div key={aluno.id} className="crm-card crm-card--estatico">
            <span className="crm-card__nome">{aluno.nome}</span>
            <Sub partes={[aluno.telefone]} />
            <SituacaoCard badge={situ?.badge} aula={aula} />
            <div className="crm-card__acoes">
              {aluno.telefone && (
                <Button variant="whatsapp" size="sm" icon="ic:baseline-whatsapp" onClick={() => abrirWhatsApp(aluno)}>WhatsApp</Button>
              )}
              <Button variant="outline" size="sm" onClick={() => { window.location.href = `/app/clientes?abrir=${aluno.id}` }}>Ver ficha</Button>
            </div>
          </div>
        )
      }}
    />
  )
}
