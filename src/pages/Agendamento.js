import { useState, useEffect, useCallback } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { FUNCTIONS_URL, SUPABASE_ANON_KEY as ANON_KEY } from '../supabaseClient'
import { mascaraData, dataNascimentoParaISO } from '../utils/validators'
import PublicPage from '../design-system/components/PublicPage'
import Card from '../design-system/components/Card'
import Button from '../design-system/components/Button'
import Input from '../design-system/components/Input'
import Avatar from '../design-system/components/Avatar'
import Badge from '../design-system/components/Badge'
import Chips from '../design-system/components/Chips'

const DIAS_SEMANA = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
const DIAS_CURTO = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

const headers = { 'Content-Type': 'application/json', 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }

function formatarHorario(h) {
  if (!h) return ''
  return h.substring(0, 5)
}

// diasFrente = quantos dias depois de hoje o aluno pode marcar (config da
// empresa; 0 = só hoje). Com 2, numa quarta mostra quarta, quinta e sexta.
function gerarProximasDatas(aulas, diasFrente = 14) {
  const datas = []
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  for (let i = 0; i <= diasFrente; i++) {
    const d = new Date(hoje)
    d.setDate(d.getDate() + i)
    datas.push(d)
  }
  return datas
}

function formatarDataCurta(date) {
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

function dataParaString(date) {
  return date.toISOString().split('T')[0]
}

export default function Agendamento() {
  const { slug } = useParams()
  const [searchParams] = useSearchParams()
  const confirmarFilaId = searchParams.get('confirmar')

  // Confirmação de vaga (lista de espera)
  const [etapaConfirmacao, setEtapaConfirmacao] = useState(!!confirmarFilaId) // true se veio pelo link de confirmar
  const [confirmando, setConfirmando] = useState(false)
  const [confirmacaoResultado, setConfirmacaoResultado] = useState(null) // 'sucesso' | 'erro' | 'expirado'
  const [confirmacaoMsg, setConfirmacaoMsg] = useState('')

  // Estados
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState(null)
  const [empresa, setEmpresa] = useState(null)
  const [aulas, setAulas] = useState([])
  const [contagemAgendamentos, setContagemAgendamentos] = useState({})
  const [contagemFixos, setContagemFixos] = useState({}) // { aulaId: count }
  const [contagemFila, setContagemFila] = useState({}) // { aulaId_data: count }

  // Identificacao
  const [etapa, setEtapa] = useState('telefone') // telefone | nome | selecionar | grade
  const [telefone, setTelefone] = useState('')
  const [nome, setNome] = useState('')
  const [dataNascimento, setDataNascimento] = useState('') // DD/MM/AAAA
  const [aluno, setAluno] = useState(null)
  const [meusAgendamentos, setMeusAgendamentos] = useState([])
  const [identificando, setIdentificando] = useState(false)
  const [cadastrando, setCadastrando] = useState(false)
  const [multiplosAlunos, setMultiplosAlunos] = useState([]) // quando tem mais de 1 com mesmo telefone
  const [alunoBloqueado, setAlunoBloqueado] = useState(null) // id do aluno bloqueado por inadimplência

  // Lista de espera
  const [minhasFilas, setMinhasFilas] = useState([]) // filas ativas do aluno
  const [entrandoFila, setEntrandoFila] = useState(null) // aula_id_data loading
  const [saindoFila, setSaindoFila] = useState(null)

  // Aulas fixas
  const [aulasFixas, setAulasFixas] = useState([])
  const [ausenciasFixos, setAusenciasFixos] = useState([])
  const [cancelandoFixo, setCancelandoFixo] = useState(null)

  // Agendamento
  const [diaSelecionado, setDiaSelecionado] = useState(null)
  const [agendando, setAgendando] = useState(null)
  const [cancelando, setCancelando] = useState(null)
  const [toast, setToast] = useState(null)

  // Tab
  const [tab, setTab] = useState('agendar') // agendar | meus

  const mostrarToast = useCallback((msg, tipo = 'success') => {
    setToast({ msg, tipo })
    setTimeout(() => setToast(null), 3500)
  }, [])

  // Carregar dados da empresa
  useEffect(() => {
    async function carregar() {
      try {
        const res = await fetch(`${FUNCTIONS_URL}/agendamento-dados?slug=${slug}`, { headers })
        if (!res.ok) {
          const json = await res.json().catch(() => ({}))
          throw new Error(json.error || 'Empresa não encontrada')
        }
        const json = await res.json()
        setEmpresa(json.empresa)
        setAulas(json.aulas)
        setContagemAgendamentos(json.agendamentos_contagem || {})
        setContagemFixos(json.fixos_contagem || {})
        setContagemFila(json.fila_contagem || {})
        setLoading(false)
      } catch (err) {
        setErro(err.message)
        setLoading(false)
      }
    }
    carregar()
  }, [slug])

  // Selecionar primeiro dia com aulas
  useEffect(() => {
    if (aulas.length > 0 && !diaSelecionado) {
      const diasComAula = [...new Set(aulas.map(a => a.dia_semana))]
      // Próximo dia com aula dentro do limite de dias à frente da empresa
      const datas = gerarProximasDatas(aulas, empresa?.dias_frente ?? 14)
      const primeira = datas.find(d => diasComAula.includes(d.getDay()))
      if (primeira) setDiaSelecionado(dataParaString(primeira))
    }
  }, [aulas, diaSelecionado, empresa])

  // Mascara telefone
  const mascaraTelefone = (v) => {
    v = v.replace(/\D/g, '')
    if (v.length <= 2) return `(${v}`
    if (v.length <= 7) return `(${v.slice(0, 2)}) ${v.slice(2)}`
    if (v.length <= 11) return `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7)}`
    return `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7, 11)}`
  }

  // Identificar aluno
  const identificarAluno = async () => {
    const telLimpo = telefone.replace(/\D/g, '')
    if (telLimpo.length < 10) { mostrarToast('Digite um telefone válido', 'error'); return }

    setIdentificando(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-identificar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, telefone: telLimpo })
      })
      const json = await res.json()

      if (json.bloqueado) {
        mostrarToast(json.error || 'Agendamento bloqueado por mensalidade em atraso', 'error')
        return
      }
      if (json.multiplos) {
        setMultiplosAlunos(json.alunos)
        setEtapa('selecionar')
      } else if (json.encontrado) {
        setAluno(json.aluno)
        setMeusAgendamentos(json.agendamentos || [])
        setMinhasFilas(json.filas || [])
        setAulasFixas(json.aulas_fixas || [])
        setAusenciasFixos(json.ausencias_fixos || [])
        setEtapa('grade')
      } else {
        setEtapa('nome')
      }
    } catch {
      mostrarToast('Erro ao buscar. Tente novamente.', 'error')
    } finally {
      setIdentificando(false)
    }
  }

  // Selecionar aluno quando há múltiplos com mesmo telefone
  const selecionarAluno = async (alunoSelecionado) => {
    setIdentificando(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-identificar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, telefone: telefone.replace(/\D/g, ''), devedor_id: alunoSelecionado.id })
      })
      const json = await res.json()

      if (json.bloqueado) {
        setAlunoBloqueado(alunoSelecionado.id)
        return
      }
      if (json.encontrado) {
        setAluno(json.aluno)
        setMeusAgendamentos(json.agendamentos || [])
        setMinhasFilas(json.filas || [])
        setAulasFixas(json.aulas_fixas || [])
        setAusenciasFixos(json.ausencias_fixos || [])
        setEtapa('grade')
      }
    } catch {
      mostrarToast('Erro ao buscar. Tente novamente.', 'error')
    } finally {
      setIdentificando(false)
    }
  }

  // === LISTA DE ESPERA ===
  const naFila = (aulaId, data) => minhasFilas.find(f => f.aula_id === aulaId && f.data === data && (f.status === 'aguardando' || f.status === 'notificado'))
  const filaCount = (aulaId, data) => contagemFila[`${aulaId}_${data}`] || 0

  const entrarNaFila = async (aula, data) => {
    const key = `${aula.id}_${data}`
    setEntrandoFila(key)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fila-entrar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, aula_id: aula.id, data })
      })
      const json = await res.json()
      if (json.sucesso) {
        mostrarToast(`Você é o ${json.posicao}º da fila! Avisaremos por WhatsApp.`, 'success')
        setMinhasFilas(prev => [...prev, { id: json.fila_id, aula_id: aula.id, data, posicao: json.posicao, status: 'aguardando', aula: { dia_semana: aula.dia_semana, horario: aula.horario, descricao: aula.descricao } }])
        setContagemFila(prev => ({ ...prev, [key]: (prev[key] || 0) + 1 }))
      } else {
        mostrarToast(json.error || 'Erro ao entrar na fila', 'error')
      }
    } catch {
      mostrarToast('Erro ao entrar na fila', 'error')
    } finally {
      setEntrandoFila(null)
    }
  }

  const sairDaFila = async (fila) => {
    setSaindoFila(fila.id)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fila-sair`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, fila_id: fila.id })
      })
      const json = await res.json()
      if (json.sucesso) {
        mostrarToast('Você saiu da fila', 'success')
        setMinhasFilas(prev => prev.filter(f => f.id !== fila.id))
        const key = `${fila.aula_id}_${fila.data}`
        setContagemFila(prev => ({ ...prev, [key]: Math.max((prev[key] || 1) - 1, 0) }))
      } else {
        mostrarToast(json.error || 'Erro ao sair da fila', 'error')
      }
    } catch {
      mostrarToast('Erro ao sair da fila', 'error')
    } finally {
      setSaindoFila(null)
    }
  }

  // Cancelar/desfazer ausência de aluno fixo
  const isFixoNaAula = (aulaId) => aulasFixas.some(f => f.aula_id === aulaId)
  const ausenciaFixo = (aulaId, data) => ausenciasFixos.find(a => a.aula_id === aulaId && a.data === data)

  const cancelarAulaFixo = async (aulaId, data) => {
    setCancelandoFixo(`${aulaId}_${data}`)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fixo-cancelar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, aula_id: aulaId, data, acao: 'cancelar' })
      })
      const json = await res.json()
      if (json.sucesso) {
        setAusenciasFixos(prev => [...prev, { id: Date.now().toString(), aula_id: aulaId, data }])
        mostrarToast('Aula cancelada para este dia', 'success')
      } else {
        mostrarToast(json.error || 'Erro ao cancelar', 'error')
      }
    } catch { mostrarToast('Erro ao cancelar', 'error') }
    finally { setCancelandoFixo(null) }
  }

  const desfazerAusenciaFixo = async (aulaId, data) => {
    setCancelandoFixo(`${aulaId}_${data}`)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fixo-cancelar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, aula_id: aulaId, data, acao: 'desfazer' })
      })
      const json = await res.json()
      if (json.sucesso) {
        setAusenciasFixos(prev => prev.filter(a => !(a.aula_id === aulaId && a.data === data)))
        mostrarToast('Presença confirmada novamente', 'success')
      } else {
        mostrarToast(json.error || 'Erro', 'error')
      }
    } catch { mostrarToast('Erro', 'error') }
    finally { setCancelandoFixo(null) }
  }

  // Confirmar vaga da lista de espera (veio pelo link do WhatsApp)
  const confirmarVagaFila = async () => {
    if (!confirmarFilaId) return
    setConfirmando(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-fila-confirmar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, fila_id: confirmarFilaId })
      })
      const json = await res.json()
      if (json.sucesso) {
        setConfirmacaoResultado('sucesso')
        setConfirmacaoMsg('Sua vaga foi confirmada com sucesso!')
      } else if (json.error?.includes('expirou') || json.error?.includes('prazo')) {
        setConfirmacaoResultado('expirado')
        setConfirmacaoMsg(json.error)
      } else {
        setConfirmacaoResultado('erro')
        setConfirmacaoMsg(json.error || 'Erro ao confirmar vaga')
      }
    } catch {
      setConfirmacaoResultado('erro')
      setConfirmacaoMsg('Erro ao confirmar. Tente novamente.')
    } finally {
      setConfirmando(false)
    }
  }

  // Cadastrar novo aluno
  const cadastrarAluno = async () => {
    if (nome.trim().length < 2) { mostrarToast('Digite seu nome completo', 'error'); return }
    const nascimentoISO = dataNascimentoParaISO(dataNascimento)
    if (!nascimentoISO) { mostrarToast('Data de nascimento inválida', 'error'); return }

    setCadastrando(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-cadastrar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, nome: nome.trim(), telefone: telefone.replace(/\D/g, ''), data_nascimento: nascimentoISO })
      })
      const json = await res.json()

      if (json.sucesso) {
        setAluno(json.aluno)
        setMeusAgendamentos([])
        setEtapa('grade')
        mostrarToast('Cadastro realizado!', 'success')
      } else {
        mostrarToast(json.error || 'Erro ao cadastrar', 'error')
      }
    } catch {
      mostrarToast('Erro ao cadastrar. Tente novamente.', 'error')
    } finally {
      setCadastrando(false)
    }
  }

  // Agendar aula
  const agendarAula = async (aula, data) => {
    setAgendando(`${aula.id}_${data}`)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-agendar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, aula_id: aula.id, data })
      })
      const json = await res.json()

      if (json.sucesso) {
        // Atualizar contagem local
        const chave = `${aula.id}_${data}`
        setContagemAgendamentos(prev => ({ ...prev, [chave]: (prev[chave] || 0) + 1 }))
        // Atualizar meus agendamentos
        setMeusAgendamentos(prev => [...prev, { ...json.agendamento, aula: { dia_semana: aula.dia_semana, horario: aula.horario, descricao: aula.descricao } }])
        // Atualizar creditos
        if (json.aulas_restantes !== null) {
          setAluno(prev => ({ ...prev, aulas_restantes: json.aulas_restantes }))
        }
        mostrarToast('Aula agendada!', 'success')
      } else {
        mostrarToast(json.error || 'Erro ao agendar', 'error')
      }
    } catch {
      mostrarToast('Erro ao agendar. Tente novamente.', 'error')
    } finally {
      setAgendando(null)
    }
  }

  // Cancelar agendamento
  const cancelarAgendamento = async (agendamento) => {
    setCancelando(agendamento.id)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/agendamento-cancelar`, {
        method: 'POST', headers,
        body: JSON.stringify({ slug, devedor_id: aluno.id, agendamento_id: agendamento.id })
      })
      const json = await res.json()

      if (json.sucesso) {
        // Atualizar contagem local
        const chave = `${agendamento.aula_id}_${agendamento.data}`
        setContagemAgendamentos(prev => ({ ...prev, [chave]: Math.max(0, (prev[chave] || 1) - 1) }))
        // Remover dos meus agendamentos
        setMeusAgendamentos(prev => prev.filter(a => a.id !== agendamento.id))
        // Atualizar creditos
        if (json.aulas_restantes !== null) {
          setAluno(prev => ({ ...prev, aulas_restantes: json.aulas_restantes }))
        }
        mostrarToast('Aula cancelada', 'success')
      } else {
        mostrarToast(json.error || 'Erro ao cancelar', 'error')
      }
    } catch {
      mostrarToast('Erro ao cancelar. Tente novamente.', 'error')
    } finally {
      setCancelando(null)
    }
  }

  // Calcular datas disponiveis
  const diasFrente = empresa?.dias_frente ?? 14
  const limiteAgendamento = (() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() + diasFrente)
    return d
  })()
  const datasDisponiveis = gerarProximasDatas(aulas, diasFrente).filter(d => {
    return aulas.some(a => a.dia_semana === d.getDay())
  })

  // Aulas do dia selecionado (esconde horários com menos de 1h de antecedência)
  const aulaDoDia = diaSelecionado ? aulas.filter(a => {
    const dataSel = new Date(diaSelecionado + 'T12:00:00')
    if (a.dia_semana !== dataSel.getDay()) return false

    // Se for hoje, esconder aulas que já passaram ou faltam menos de 1h
    const hoje = new Date()
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`
    if (diaSelecionado === hojeStr && a.horario) {
      const [h, m] = a.horario.split(':').map(Number)
      const horarioAula = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate(), h, m)
      const diffMs = horarioAula.getTime() - hoje.getTime()
      if (diffMs < 60 * 60 * 1000) return false // menos de 1h de antecedência
    }

    return true
  }) : []

  // Verificar se aluno ja agendou nesta aula/data
  const jaAgendou = (aulaId, data) => {
    return meusAgendamentos.some(a => a.aula_id === aulaId && a.data === data)
  }

  // Vagas restantes (descontando fixos + agendados)
  const vagasRestantes = (aulaId, data) => {
    const aula = aulas.find(a => a.id === aulaId)
    if (!aula) return 0
    const chave = `${aulaId}_${data}`
    const agendados = contagemAgendamentos[chave] || 0
    const fixos = contagemFixos[aulaId] || 0
    return aula.capacidade - fixos - agendados
  }

  // ===== RENDER =====

  // Aviso rápido (erro/sucesso) — mesmo visual em todas as etapas
  const toastEl = toast && (
    <div role="status" style={{
      position: 'fixed', bottom: etapa === 'grade' ? 72 : 24, left: '50%', transform: 'translateX(-50%)',
      background: toast.tipo === 'error' ? 'var(--danger-700)' : 'var(--color-brand-fill)', color: 'var(--neutral-0)',
      padding: '12px 24px', borderRadius: 'var(--radius-xl)', fontSize: 14, fontWeight: 600,
      boxShadow: 'var(--shadow-lg)', zIndex: 999, maxWidth: 'calc(100% - 32px)', textAlign: 'center'
    }}>
      {toast.msg}
    </div>
  )

  const voltarAoAgendamento = () => { setEtapaConfirmacao(false); window.history.replaceState({}, '', `/agendar/${slug}`) }

  // Ícone redondo no topo dos cartões de aviso
  const iconeRedondo = (icone, cor, fundo) => (
    <div style={{
      width: 64, height: 64, borderRadius: '50%', backgroundColor: fundo,
      display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px'
    }}>
      <Icon icon={icone} width="36" style={{ color: cor }} />
    </div>
  )
  const tituloAviso = { margin: '0 0 8px', fontSize: 20, fontWeight: 700, color: 'var(--color-text-primary)' }
  const textoAviso = { margin: '0 0 24px', fontSize: 14, color: 'var(--color-text-muted)', lineHeight: 1.5 }

  // Tela de confirmação de vaga (veio pelo link do WhatsApp)
  if (etapaConfirmacao) {
    return (
      <PublicPage maxWidth={400}>
        {empresa && <PublicPage.Cabecalho nome={empresa.nome} logoUrl={empresa.logo_url} subtitulo="Agendamento de aulas" />}
        <Card padding="spacious" style={{ textAlign: 'center' }}>
          {confirmacaoResultado === 'sucesso' ? (
            <>
              {iconeRedondo('mdi:check-circle', 'var(--color-brand-fill)', 'var(--mensalli-green-50)')}
              <h2 style={tituloAviso}>Vaga confirmada!</h2>
              <p style={textoAviso}>{confirmacaoMsg}</p>
              <Button variant="primary" size="lg" fullWidth onClick={voltarAoAgendamento}>
                Ver meus agendamentos
              </Button>
            </>
          ) : confirmacaoResultado === 'expirado' ? (
            <>
              {iconeRedondo('mdi:clock-alert', 'var(--warning-700)', 'var(--warning-50)')}
              <h2 style={tituloAviso}>Prazo expirado</h2>
              <p style={textoAviso}>{confirmacaoMsg}</p>
              <Button variant="outline" size="lg" fullWidth onClick={voltarAoAgendamento}>
                Voltar ao agendamento
              </Button>
            </>
          ) : confirmacaoResultado === 'erro' ? (
            <>
              {iconeRedondo('mdi:alert-circle', 'var(--danger-500)', 'var(--danger-50)')}
              <h2 style={tituloAviso}>Não deu para confirmar</h2>
              <p style={textoAviso}>{confirmacaoMsg}</p>
              <Button variant="outline" size="lg" fullWidth onClick={voltarAoAgendamento}>
                Voltar ao agendamento
              </Button>
            </>
          ) : (
            <>
              {iconeRedondo('mdi:calendar-check', 'var(--warning-700)', 'var(--warning-50)')}
              <h2 style={tituloAviso}>Vaga disponível!</h2>
              <p style={{ ...textoAviso, margin: '0 0 8px' }}>
                Uma vaga abriu na aula que você estava esperando.
              </p>
              <p style={{ margin: '0 0 24px', fontSize: 13, color: 'var(--warning-700)', fontWeight: 600 }}>
                Confirme em até 1 hora para garantir sua vaga.
              </p>
              <Button variant="primary" size="lg" fullWidth icon="mdi:check-bold" loading={confirmando} onClick={confirmarVagaFila}>
                Confirmar minha vaga
              </Button>
              <Button variant="ghost" fullWidth onClick={voltarAoAgendamento} style={{ marginTop: 8 }}>
                Não quero mais
              </Button>
            </>
          )}
        </Card>
        {toastEl}
      </PublicPage>
    )
  }

  // Carregando e link indisponível: molde comum das páginas do aluno
  if (loading) return <PublicPage.Carregando />

  if (erro) return <PublicPage.Erro descricao={erro} icone="mdi:calendar-remove" />

  // Tela de identificacao (telefone)
  if (etapa === 'telefone') {
    return (
      <PublicPage maxWidth={400}>
        <PublicPage.Cabecalho nome={empresa.nome} logoUrl={empresa.logo_url} subtitulo="Agende sua aula" />
        <Card padding="spacious">
          <form onSubmit={e => { e.preventDefault(); if (!identificando) identificarAluno() }}>
            <Input
              label="Seu telefone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={telefone}
              onChange={e => setTelefone(mascaraTelefone(e.target.value))}
              placeholder="(00) 00000-0000"
              size="lg"
              fullWidth
              autoFocus
            />
            <Button type="submit" variant="primary" size="lg" fullWidth icon="mdi:arrow-right"
              loading={identificando} style={{ marginTop: 16 }}>
              Continuar
            </Button>
          </form>
        </Card>
        {toastEl}
      </PublicPage>
    )
  }

  // Tela de seleção (múltiplos alunos com mesmo telefone)
  if (etapa === 'selecionar') {
    return (
      <PublicPage maxWidth={400}>
        <PublicPage.Cabecalho nome={empresa.nome} logoUrl={empresa.logo_url} subtitulo="Agende sua aula" />
        <Card padding="spacious">
          <div style={{ textAlign: 'center', marginBottom: 20 }}>
            <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 700, color: 'var(--color-text-primary)' }}>
              Quem vai agendar?
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--color-text-muted)' }}>
              Encontramos mais de um cadastro com esse telefone
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {multiplosAlunos.map(a => {
              const bloqueado = alunoBloqueado === a.id
              return (
              <div key={a.id}>
                <button type="button" onClick={() => !bloqueado && selecionarAluno(a)} disabled={identificando}
                  aria-disabled={bloqueado || undefined}
                  style={{
                    width: '100%', padding: '12px 14px', borderRadius: 'var(--radius-xl)',
                    border: `1px solid ${bloqueado ? 'var(--danger-100)' : 'var(--neutral-200)'}`,
                    backgroundColor: bloqueado ? 'var(--danger-50)' : 'var(--neutral-0)', cursor: bloqueado ? 'default' : 'pointer',
                    display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left'
                  }}
                >
                  {bloqueado ? (
                    <div style={{
                      width: 40, height: 40, borderRadius: '50%', flexShrink: 0, background: 'var(--danger-100)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--danger-700)'
                    }}>
                      <Icon icon="mdi:lock" width="20" />
                    </div>
                  ) : (
                    <Avatar name={a.nome || 'Aluno'} size="md" />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 600, color: bloqueado ? 'var(--danger-700)' : 'var(--color-text-primary)' }}>{a.nome}</div>
                    {bloqueado ? (
                      <div style={{ fontSize: 12, color: 'var(--danger-700)', marginTop: 2 }}>Mensalidade em atraso</div>
                    ) : a.plano_nome ? (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>{a.plano_nome}</div>
                    ) : null}
                  </div>
                  <Icon icon={bloqueado ? 'mdi:alert-circle' : 'mdi:chevron-right'} width="20"
                    style={{ color: bloqueado ? 'var(--danger-500)' : 'var(--neutral-400)', flexShrink: 0 }} />
                </button>
                {bloqueado && (
                  <div style={{
                    marginTop: 4, padding: '8px 12px', borderRadius: 'var(--radius-lg)', backgroundColor: 'var(--danger-50)',
                    fontSize: 12, color: 'var(--danger-700)', textAlign: 'center'
                  }}>
                    Regularize sua mensalidade para agendar aulas.
                  </div>
                )}
              </div>
              )
            })}
          </div>

          <Button variant="ghost" fullWidth icon="mdi:arrow-left" style={{ marginTop: 16 }}
            onClick={() => { setEtapa('telefone'); setMultiplosAlunos([]); setAlunoBloqueado(null) }}>
            Voltar
          </Button>
        </Card>
        {toastEl}
      </PublicPage>
    )
  }

  // Tela de nome (novo aluno)
  if (etapa === 'nome') {
    return (
      <PublicPage maxWidth={400}>
        <PublicPage.Cabecalho nome={empresa.nome} logoUrl={empresa.logo_url} subtitulo="Primeira vez aqui?" />
        <Card padding="spacious">
          <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--color-text-muted)', textAlign: 'center' }}>
            Preencha seus dados para agendar uma aula experimental
          </p>
          <form onSubmit={e => { e.preventDefault(); if (!cadastrando) cadastrarAluno() }}>
            <Input
              label="Seu nome completo"
              type="text"
              autoComplete="name"
              value={nome}
              onChange={e => setNome(e.target.value)}
              placeholder="Ex: João Silva"
              size="lg"
              fullWidth
              autoFocus
            />
            <div style={{ marginTop: 16 }}>
              <Input
                label="Data de nascimento"
                type="text"
                inputMode="numeric"
                autoComplete="bday"
                value={dataNascimento}
                onChange={e => setDataNascimento(mascaraData(e.target.value))}
                placeholder="DD/MM/AAAA"
                size="lg"
                fullWidth
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
              <Button type="button" variant="outline" size="lg" onClick={() => setEtapa('telefone')}>
                Voltar
              </Button>
              <Button type="submit" variant="primary" size="lg" loading={cadastrando} style={{ flex: 1 }}>
                Cadastrar e agendar
              </Button>
            </div>
          </form>
        </Card>
        {toastEl}
      </PublicPage>
    )
  }

  // ===== TELA PRINCIPAL: GRADE DE AGENDAMENTO =====
  return (
    <div style={{ minHeight: '100vh', background: 'var(--neutral-100)', paddingBottom: 80 }}>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg) } }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: translateY(0) } }
        .agp-abas .ds-chip { flex: 1; justify-content: center; }
      `}</style>

      {/* Header */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'linear-gradient(135deg, var(--neutral-900) 0%, var(--neutral-800) 100%)',
        padding: '12px 16px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        boxShadow: '0 2px 10px rgba(0,0,0,0.2)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {empresa.logo_url ? (
            <div style={{
              width: 36, height: 36, borderRadius: 10, background: 'var(--neutral-0)', overflow: 'hidden',
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
            }}>
              <img src={empresa.logo_url} alt={empresa.nome} style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 3 }} />
            </div>
          ) : (
            <div style={{
              width: 36, height: 36, borderRadius: 10,
              background: 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 16, fontWeight: 800, color: 'var(--neutral-0)', flexShrink: 0
            }}>
              {(empresa.nome || 'E').charAt(0).toUpperCase()}
            </div>
          )}
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-0)' }}>{empresa.nome}</div>
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>Olá, {aluno?.nome?.split(' ')[0]}</div>
          </div>
        </div>

        {/* Creditos se for pacote */}
        {aluno?.aulas_restantes !== null && aluno?.aulas_restantes !== undefined && (
          <Badge variant="success" solid size="sm">
            {aluno.aulas_restantes} crédito{aluno.aulas_restantes !== 1 ? 's' : ''}
          </Badge>
        )}
      </div>

      {/* Abas — Chips (opções lado a lado dentro da tela) */}
      <div style={{ background: 'var(--neutral-0)', borderBottom: '1px solid var(--neutral-200)', padding: '10px 16px' }}>
        <div style={{ maxWidth: 480, margin: '0 auto' }}>
          <Chips
            className="agp-abas"
            aria-label="Seção do agendamento"
            value={tab}
            onChange={setTab}
            items={[
              { value: 'agendar', label: 'Agendar' },
              { value: 'meus', label: 'Meus agendamentos', count: meusAgendamentos.length }
            ]}
          />
        </div>
      </div>

      {/* Content */}
      <div style={{ padding: 16, maxWidth: 480, margin: '0 auto' }}>

        {/* ===== TAB AGENDAR ===== */}
        {tab === 'agendar' && (
          <div style={{ animation: 'fadeIn 0.3s ease both' }}>
            {/* Limite de dias à frente (só aparece quando a empresa encurtou) */}
            {diasFrente < 14 && (
              <div style={{
                fontSize: 13, color: 'var(--neutral-600)', background: 'var(--neutral-100)', borderRadius: 10,
                padding: '8px 12px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6
              }}>
                <Icon icon="mdi:calendar-clock" width="16" style={{ color: 'var(--neutral-500)', flexShrink: 0 }} />
                {diasFrente === 0
                  ? 'Agendamentos abertos só para hoje'
                  : `Agendamentos abertos até ${limiteAgendamento.toLocaleDateString('pt-BR', { weekday: 'long' })}, ${formatarDataCurta(limiteAgendamento)}`}
              </div>
            )}

            {/* Seletor de dias */}
            <div style={{
              display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 8,
              WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none',
              msOverflowStyle: 'none'
            }}>
              {datasDisponiveis.map(d => {
                const str = dataParaString(d)
                const isHoje = str === dataParaString(new Date())
                const sel = str === diaSelecionado
                return (
                  <button
                    type="button"
                    aria-pressed={sel}
                    key={str}
                    onClick={() => setDiaSelecionado(str)}
                    style={{
                      minWidth: 56, padding: '8px 4px', border: 'none', borderRadius: 12,
                      background: sel ? 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))' : 'var(--neutral-0)',
                      color: sel ? 'var(--neutral-0)' : 'var(--neutral-600)',
                      cursor: 'pointer', textAlign: 'center', flexShrink: 0,
                      boxShadow: sel ? '0 2px 8px rgba(34,197,94,0.3)' : '0 1px 3px rgba(0,0,0,0.08)',
                      transition: 'all 0.2s'
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, textTransform: 'uppercase' }}>
                      {DIAS_CURTO[d.getDay()]}
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 800, margin: '2px 0' }}>
                      {d.getDate()}
                    </div>
                    <div style={{ fontSize: 9, fontWeight: 500, opacity: 0.6 }}>
                      {isHoje ? 'Hoje' : formatarDataCurta(d)}
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Header do dia */}
            {diaSelecionado && (
              <div style={{ margin: '16px 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon icon="mdi:calendar" width="18" style={{ color: 'var(--mensalli-green-500)' }} />
                <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)' }}>
                  {DIAS_SEMANA[new Date(diaSelecionado + 'T12:00:00').getDay()]}, {formatarDataCurta(new Date(diaSelecionado + 'T12:00:00'))}
                </span>
                <span style={{ fontSize: 13, color: 'var(--neutral-400)', fontWeight: 500 }}>
                  {aulaDoDia.length} aula{aulaDoDia.length !== 1 ? 's' : ''}
                </span>
              </div>
            )}

            {/* Lista de aulas do dia */}
            {aulaDoDia.length === 0 ? (
              <div style={{
                textAlign: 'center', padding: 40, background: 'var(--neutral-0)', borderRadius: 16,
                boxShadow: '0 1px 3px rgba(0,0,0,0.06)'
              }}>
                <Icon icon="mdi:calendar-blank" width="48" style={{ color: 'var(--neutral-300)' }} />
                <p style={{ margin: '12px 0 0', color: 'var(--neutral-400)', fontSize: 14 }}>Sem aulas neste dia</p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {aulaDoDia.map(aula => {
                  const vagas = vagasRestantes(aula.id, diaSelecionado)
                  const lotado = vagas <= 0
                  const agendado = jaAgendou(aula.id, diaSelecionado)
                  const isAgendando = agendando === `${aula.id}_${diaSelecionado}`
                  const filaAtiva = naFila(aula.id, diaSelecionado)
                  const nFila = filaCount(aula.id, diaSelecionado)
                  const isEntrandoFila = entrandoFila === `${aula.id}_${diaSelecionado}`
                  const isSaindoFila = filaAtiva && saindoFila === filaAtiva.id
                  const isFixo = isFixoNaAula(aula.id)
                  const ausencia = ausenciaFixo(aula.id, diaSelecionado)
                  const isCancelandoFixo = cancelandoFixo === `${aula.id}_${diaSelecionado}`

                  return (
                    <div key={aula.id} style={{
                      background: 'var(--neutral-0)', borderRadius: 14, padding: 16,
                      boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
                      border: isFixo && !ausencia ? '2px solid var(--info-500)' : agendado ? '2px solid var(--mensalli-green-500)' : filaAtiva ? '2px solid var(--warning-500)' : ausencia ? '2px solid var(--danger-500)' : '1px solid var(--neutral-100)',
                      opacity: (lotado && !agendado && !filaAtiva && !isFixo) || ausencia ? 0.7 : 1,
                      transition: 'all 0.2s'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div style={{
                            width: 44, height: 44, borderRadius: 12,
                            background: isFixo && !ausencia ? 'linear-gradient(135deg, var(--info-500), var(--info-700))' : ausencia ? 'var(--danger-50)' : agendado ? 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))' : filaAtiva ? 'var(--warning-50)' : lotado ? 'var(--danger-50)' : 'var(--mensalli-green-50)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                          }}>
                            <Icon
                              icon={isFixo && !ausencia ? 'mdi:pin' : ausencia ? 'mdi:close' : agendado ? 'mdi:check' : filaAtiva ? 'mdi:clock-outline' : lotado ? 'mdi:account-group' : 'mdi:dumbbell'}
                              width="22"
                              style={{ color: isFixo && !ausencia ? 'var(--neutral-0)' : ausencia ? 'var(--danger-500)' : agendado ? 'var(--neutral-0)' : filaAtiva ? 'var(--warning-500)' : lotado ? 'var(--danger-500)' : 'var(--mensalli-green-500)' }}
                            />
                          </div>
                          <div>
                            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--neutral-800)' }}>
                              {formatarHorario(aula.horario)}
                            </div>
                            {aula.descricao && (
                              <div style={{ fontSize: 13, color: 'var(--neutral-500)', fontWeight: 500 }}>
                                {aula.descricao}
                              </div>
                            )}
                          </div>
                        </div>

                        <div style={{ textAlign: 'right' }}>
                          {isFixo && !ausencia ? (
                            <Badge variant="info" size="sm" icon="mdi:pin">Fixo</Badge>
                          ) : ausencia ? (
                            <Badge variant="danger" size="sm">Não vou</Badge>
                          ) : agendado ? (
                            <div>
                              <Badge variant="success" size="sm">Agendado</Badge>
                              <div style={{ fontSize: 10, color: 'var(--neutral-400)', marginTop: 2 }}>
                                {aula.capacidade - vagas}/{aula.capacidade} agendados
                              </div>
                            </div>
                          ) : filaAtiva ? (
                            <Badge variant="warning" size="sm">Na fila ({filaAtiva.posicao}º)</Badge>
                          ) : lotado ? (
                            <div>
                              <Badge variant="danger" size="sm">Esgotado</Badge>
                              {nFila > 0 && (
                                <div style={{ fontSize: 10, color: 'var(--neutral-400)', marginTop: 2 }}>
                                  {nFila} na fila
                                </div>
                              )}
                            </div>
                          ) : (
                            <div style={{
                              fontSize: 12, color: vagas <= 3 ? 'var(--warning-500)' : 'var(--neutral-400)', fontWeight: 600
                            }}>
                              {aula.capacidade - vagas}/{aula.capacidade} agendados
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Botão fixo: cancelar ou desfazer */}
                      {isFixo && !ausencia && (
                        <Button variant="danger-outline" fullWidth icon="mdi:calendar-remove" loading={isCancelandoFixo}
                          onClick={() => cancelarAulaFixo(aula.id, diaSelecionado)} style={{ marginTop: 12 }}>
                          Não irei nesta aula
                        </Button>
                      )}

                      {ausencia && (
                        <Button variant="outline" fullWidth icon="mdi:calendar-check" loading={isCancelandoFixo}
                          onClick={() => desfazerAusenciaFixo(aula.id, diaSelecionado)} style={{ marginTop: 12 }}>
                          Irei nesta aula
                        </Button>
                      )}

                      {/* Botão agendar (tem vaga) */}
                      {!agendado && !lotado && !filaAtiva && !isFixo && !ausencia && (
                        <Button variant="primary" fullWidth icon="mdi:calendar-plus" loading={isAgendando}
                          onClick={() => agendarAula(aula, diaSelecionado)} style={{ marginTop: 12 }}>
                          Agendar esta aula
                        </Button>
                      )}

                      {/* Botão entrar na fila (lotado, não está na fila) */}
                      {lotado && !agendado && !filaAtiva && (
                        <Button variant="outline" fullWidth icon="mdi:clock-plus-outline" loading={isEntrandoFila}
                          onClick={() => entrarNaFila(aula, diaSelecionado)} style={{ marginTop: 12 }}>
                          Entrar na lista de espera
                        </Button>
                      )}

                      {/* Estado: na fila — botão sair */}
                      {filaAtiva && (
                        <div style={{ marginTop: 12 }}>
                          <div style={{
                            padding: '10px 14px', borderRadius: 10, backgroundColor: 'var(--warning-50)',
                            fontSize: 13, color: 'var(--warning-700)', textAlign: 'center', marginBottom: 8
                          }}>
                            <Icon icon="mdi:clock-outline" width="14" style={{ verticalAlign: 'middle', marginRight: 4 }} />
                            Você é o <strong>{filaAtiva.posicao}º</strong> da fila. Avisaremos por WhatsApp quando abrir uma vaga!
                          </div>
                          <Button variant="ghost" size="sm" fullWidth loading={isSaindoFila} onClick={() => sairDaFila(filaAtiva)}>
                            Sair da fila
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* ===== TAB MEUS AGENDAMENTOS ===== */}
        {tab === 'meus' && (
          <div style={{ animation: 'fadeIn 0.3s ease both' }}>
            {meusAgendamentos.length === 0 ? (
              <div style={{
                textAlign: 'center', padding: 48, background: 'var(--neutral-0)', borderRadius: 16,
                boxShadow: '0 1px 3px rgba(0,0,0,0.06)'
              }}>
                <Icon icon="mdi:calendar-blank-outline" width="56" style={{ color: 'var(--neutral-300)' }} />
                <p style={{ margin: '16px 0 4px', fontSize: 16, fontWeight: 700, color: 'var(--neutral-600)' }}>Nenhum agendamento</p>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--neutral-400)' }}>Escolha um horário na aba "Agendar"</p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {meusAgendamentos.sort((a, b) => a.data.localeCompare(b.data)).map(ag => {
                  const dataAula = new Date(ag.data + 'T12:00:00')
                  const isCancelando = cancelando === ag.id

                  return (
                    <div key={ag.id} style={{
                      background: 'var(--neutral-0)', borderRadius: 14, padding: 16,
                      boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
                      border: '1px solid var(--neutral-100)'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div style={{
                            width: 44, height: 44, borderRadius: 12,
                            background: 'linear-gradient(135deg, var(--mensalli-green-500), var(--color-brand-fill))',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                          }}>
                            <Icon icon="mdi:check" width="22" style={{ color: 'var(--neutral-0)' }} />
                          </div>
                          <div>
                            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--neutral-800)' }}>
                              {ag.aula?.descricao || 'Aula'} - {formatarHorario(ag.aula?.horario)}
                            </div>
                            <div style={{ fontSize: 13, color: 'var(--neutral-500)' }}>
                              {DIAS_SEMANA[dataAula.getDay()]}, {formatarDataCurta(dataAula)}
                            </div>
                          </div>
                        </div>
                      </div>

                      <Button variant="danger-outline" fullWidth icon="mdi:calendar-remove" loading={isCancelando}
                        onClick={() => cancelarAgendamento(ag)} style={{ marginTop: 12 }}>
                        Cancelar agendamento
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom nav */}
      <div style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        background: 'var(--neutral-0)', borderTop: '1px solid var(--neutral-200)',
        display: 'flex', justifyContent: 'center', padding: '8px 16px',
        paddingBottom: 'max(8px, env(safe-area-inset-bottom))'
      }}>
        <Button variant="ghost" size="sm" icon="mdi:logout"
          onClick={() => { setEtapa('telefone'); setAluno(null); setMeusAgendamentos([]); setTelefone(''); setNome('') }}>
          Trocar conta
        </Button>
      </div>

      {/* Toast (acima do menu de baixo) */}
      {toastEl}
    </div>
  )
}
