import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import { useUser } from '../contexts/UserContext'
import { showToast } from '../Toast'
import Button from '../design-system/components/Button'
import Modal from '../design-system/components/Modal'
import Input from '../design-system/components/Input'
import Select from '../design-system/components/Select'
import Chips from '../design-system/components/Chips'
import ChoiceCard from '../design-system/components/ChoiceCard'
import { TEMPLATES_PADRAO } from '../data/templatesPadrao'
import {
  TOTAL_TELAS, TITULOS_TELAS, TIPOS_NEGOCIO, FAIXAS_ALUNOS, DIAS_VENCIMENTO,
  MENSAGENS_COBRANCA, MENSAGENS_EXTRAS, TIPOS_CHAVE_PIX,
  proximoVencimento, formatarTelefone, formatarMoeda, lerValor,
  validarAluno, validarChavePix, deduzirTipoChave, preencherExemplo, telaInicial, faixaAcimaDe50,
} from './onboardingDados'
import { validarTelefone } from '../utils/validators'
import { carregarConfigEvolution, gerarQrCode, verificarEstado, salvarConexao } from '../services/whatsappConexao'
import { modoEnsaio, marcarEnsaioAberto } from './ensaio'
import { lerRascunho, gravarRascunho, apagarRascunho } from './rascunho'
import { marcarFechado as presenteJaVisto } from './ChecklistJogo'
import './OnboardingJogo.css'

/* --------------------------------------------------------------------------
   Onboarding estilo jogo — /app/onboarding (etapa 2: telas 0 a 3).
   As telas 4 a 6 chegam nas etapas 3 e 4. Ninguém é mandado para cá ainda:
   a entrada automática das contas novas só liga na virada (etapa 5).

   Modo ensaio (src/onboarding/ensaio.js): no localhost do npm start nada é
   gravado e cada refresh começa da tela 0, com qualquer conta.

   O progresso fica no banco (usuarios.onboarding_jogo_passo = tela onde a
   pessoa recomeça) e cada tela vista/concluída vira um evento em
   onboarding_eventos, para medir onde as pessoas param.
-------------------------------------------------------------------------- */

// supabase-js só executa com await/then: sem isso o insert nunca sai.
function registrarEvento(userId, tipo, tela, dados = {}) {
  if (!userId) return
  supabase
    .from('onboarding_eventos')
    .insert({ user_id: userId, tipo, tela, dados })
    .then(({ error }) => { if (error) console.warn('[onboarding] evento', tipo, error.message) })
}

// Coluna de usuarios → nome que o onboarding_status devolve (e as telas leem)
// Recusas de onboarding_cadastrar_aluno, em português para o toast
const MOTIVO_CADASTRO = {
  nome_invalido: 'confira o nome',
  telefone_invalido: 'confira o WhatsApp',
  valor_invalido: 'confira o valor',
  vencimento_invalido: 'confira o dia do vencimento',
  plano_invalido: 'tente de novo',
  sem_sessao: 'entre na sua conta de novo',
  sem_conta: 'entre na sua conta de novo',
}

const STATUS_DA_COLUNA = { onboarding_aluno_id: 'aluno_id', onboarding_faixa_alunos: 'faixa' }

// Campos do rascunho de cada tela. Saem do rascunho quando a tela é concluída:
// daí em diante quem manda é o banco (ou, no ensaio, o que foi "salvo").
const CAMPOS_DA_TELA = {
  0: ['tipo_negocio', 'tipo_negocio_outro', 'faixa'],
  1: ['nome', 'telefone', 'valor', 'dia'],
  2: ['chave_pix', 'tipo_chave', 'chave_base'],
}

export default function OnboardingJogo() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { userId: userIdReal, userData, nomeEmpresa, refreshUserData } = useUser()
  // Ensaio decidido uma vez por carga da página
  const [ensaio] = useState(() => modoEnsaio(params))
  // Já está no onboarding (com ou sem ?gravar=1): a Home não precisa desviar
  useEffect(() => { marcarEnsaioAberto() }, [])
  // No ensaio os eventos não saem (registrarEvento ignora userId vazio)
  const userIdEventos = ensaio ? null : userIdReal
  const userId = userIdReal
  // Rascunho (src/onboarding/rascunho.js): o que foi digitado em cada tela
  // e, no ensaio, também o que seria gravado (aluno, chave) e a tela atual.
  // Voltar, pular ou fechar não apagam; no ensaio o refresh zera.
  const [rascunho, setRascunho] = useState({ campos: {} })
  const guardar = useCallback((parcial) => {
    setRascunho((r) => {
      const novo = { ...r, ...parcial }
      gravarRascunho(userIdReal, ensaio, novo)
      return novo
    })
  }, [userIdReal, ensaio])
  const guardarCampos = useCallback((parcial) => {
    setRascunho((r) => {
      const novo = { ...r, campos: { ...(r.campos || {}), ...parcial } }
      gravarRascunho(userIdReal, ensaio, novo)
      return novo
    })
  }, [userIdReal, ensaio])
  const campos = rascunho.campos || {}
  const rascunhoRef = useRef(rascunho)
  rascunhoRef.current = rascunho

  const [carregando, setCarregando] = useState(true)
  const [tela, setTela] = useState(0)
  const [status, setStatus] = useState(null)
  const [erroStatus, setErroStatus] = useState(false)
  const [tentativa, setTentativa] = useState(0)
  const [confirmarPular, setConfirmarPular] = useState(false)
  const vistas = useRef(new Set())

  // Carrega por onde recomeçar (e o que já existe) uma vez por conta
  useEffect(() => {
    if (!userId) return
    if (ensaio) {
      marcarEnsaioAberto()
      // Pulou e voltou sem refresh: retoma de onde parou
      const r = lerRascunho(null, true) || { campos: {} }
      setRascunho(r)
      setStatus({ ok: true, passo: r.passo || 0, aluno_id: null, condicoes: {}, ...(r.salvo || {}) })
      setTela(telaInicial(r.tela || 0, null))
      setCarregando(false)
      return
    }
    setRascunho(lerRascunho(userId, false) || { campos: {} })
    let cancelado = false
    ;(async () => {
      setCarregando(true)
      setErroStatus(false)
      const { data, error } = await supabase.rpc('onboarding_status')
      if (cancelado) return
      if (error || !data?.ok) {
        // Sem saber o passo e o aluno, abrir as telas poderia voltar o passo
        // para trás e cadastrar o aluno de novo: só "Tentar de novo" e "Pular".
        console.error('[onboarding] status', error?.message || data?.motivo)
        setErroStatus(true)
        setCarregando(false)
        return
      }
      // Conta antiga (antes da virada) ou que já pagou / cancelou sem ter
      // ganhado o prêmio: o onboarding não é para ela, nem pelo endereço direto.
      // Quem acabou de ganhar o prêmio (premio_em) continua até a tela 6.
      if (!data.novo || (!data.pode_premio && !data.premio_em)) {
        navigate('/app/home', { replace: true })
        return
      }
      setStatus(data)
      setTela(telaInicial(data.passo, params.get('tela')))
      setCarregando(false)
    })()
    return () => { cancelado = true }
    // params só na primeira carga: trocar de tela não relê o status
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, tentativa])

  useEffect(() => {
    if (carregando || erroStatus || vistas.current.has(tela)) return
    vistas.current.add(tela)
    registrarEvento(userIdEventos, 'tela_vista', tela)
  }, [tela, carregando, erroStatus, userIdEventos])

  // No ensaio a tela atual também fica no rascunho (na conta real vem do banco)
  useEffect(() => {
    if (carregando || !ensaio) return
    guardar({ tela, passo: Number(status?.passo) || 0 })
  }, [tela, carregando, ensaio, status?.passo, guardar])

  // Conclui a tela: grava o passo (nunca volta atrás) e o evento, e avança
  // salvoNaTela: o que a tela gravou e as telas leem depois (ex.: tipo de
  // negócio, que só vai no evento). Fica no status; no ensaio, no rascunho.
  const concluir = useCallback(async (telaAtual, dados = {}, extrasUsuario = {}, salvoNaTela = {}) => {
    const proxima = Math.min(telaAtual + 1, TOTAL_TELAS - 1)
    const passoNovo = Math.max(proxima, Number(status?.passo) || 0)
    if (!ensaio) {
      const { error } = await supabase
        .from('usuarios')
        .update({ onboarding_jogo_passo: passoNovo, ...extrasUsuario })
        .eq('id', userId)
      if (error) {
        showToast('Não conseguimos salvar. Tente de novo.', 'error')
        return false
      }
    }
    registrarEvento(userIdEventos, 'tela_concluida', telaAtual, dados)
    const noStatus = { ...salvoNaTela }
    Object.entries(extrasUsuario).forEach(([coluna, valor]) => {
      if (STATUS_DA_COLUNA[coluna]) noStatus[STATUS_DA_COLUNA[coluna]] = valor
    })
    setStatus((s) => ({ ...(s || {}), passo: passoNovo, ...noStatus }))
    setRascunho((r) => {
      const camposRestantes = { ...(r.campos || {}) }
      ;(CAMPOS_DA_TELA[telaAtual] || []).forEach((c) => { delete camposRestantes[c] })
      const novo = { ...r, campos: camposRestantes }
      if (ensaio) novo.salvo = { ...(r.salvo || {}), ...noStatus }
      gravarRascunho(userIdReal, ensaio, novo)
      return novo
    })
    setTela(proxima)
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return true
  }, [status, userId, userIdReal, userIdEventos, ensaio])

  // Tela 1: o aluno já existe no banco antes de o passo ser gravado. Marca
  // na hora, para uma nova tentativa cair no resumo e não num 2º cadastro.
  const marcarAluno = useCallback((id) => {
    setStatus((s) => ({ ...(s || {}), aluno_id: id }))
  }, [])

  // Tela 4: resultado de cada envio sobe para o status, para a tela remontada
  // (Voltar e avançar) nascer em "enviado" e com o contador certo. No ensaio,
  // vai também para rascunho.salvo (reaplicado ao reabrir sem refresh).
  const marcarTeste = useCallback(({ enviado, restantes }) => {
    const aplicar = (base) => ({
      ...(base || {}),
      ...(typeof restantes === 'number' ? { teste_restantes: restantes } : {}),
      // O servidor só manda o teste depois de conferir aluno e Pix: enviado
      // prova os dois (o status lido ao abrir a página pode estar velho).
      condicoes: {
        ...(base?.condicoes || {}),
        teste: !!enviado || !!base?.condicoes?.teste,
        ...(enviado ? { aluno: true, pix: true } : {}),
      },
    })
    setStatus((s) => aplicar(s))
    if (ensaio) {
      setRascunho((r) => {
        const novo = { ...r, salvo: aplicar(r.salvo) }
        gravarRascunho(userIdReal, ensaio, novo)
        return novo
      })
    }
  }, [ensaio, userIdReal])

  // Tela 5: depois de conectar, relê o status (o banco dá o prêmio sozinho ao
  // marcar mensallizap.conectado). No ensaio, simula a mesma regra.
  const marcarConectado = useCallback(async () => {
    if (ensaio) {
      // Como numa conta nova (criada agora): fim = criação + 7 dias. Só sai
      // com as outras 3 condições, como no banco.
      const agora = Date.now()
      const fim = new Date(agora + 7 * 86400000).toISOString()
      const aplicar = (base) => {
        const c = base?.condicoes || {}
        const ganha = !base?.premio_em && !!c.teste && !!rascunhoRef.current.aluno && !!rascunhoRef.current.chave
        return {
          ...(base || {}),
          condicoes: { ...c, whatsapp: true },
          ...(ganha ? { premio_em: new Date(agora).toISOString(), trial_fim: fim } : {}),
        }
      }
      setStatus((st) => aplicar(st))
      setRascunho((r) => {
        const novo = { ...r, salvo: aplicar(r.salvo) }
        gravarRascunho(userIdReal, ensaio, novo)
        return novo
      })
      return
    }
    const { data, error } = await supabase.rpc('onboarding_status')
    if (error || !data?.ok) {
      setStatus((st) => ({ ...(st || {}), condicoes: { ...(st?.condicoes || {}), whatsapp: true } }))
      return
    }
    setStatus((st) => ({ ...(st || {}), ...data }))
  }, [ensaio, userIdReal])

  // Tela 6: fim do onboarding. O rascunho guarda nome, WhatsApp e Pix no
  // aparelho: apaga ao terminar.
  // Relê a conta antes de sair: com o prêmio o trial_fim mudou, e com o
  // contexto velho o Dashboard travaria de novo quem estava com o teste vencido.
  const terminar = useCallback(async () => {
    registrarEvento(userIdEventos, 'tela_concluida', 6, { fim: true })
    apagarRascunho(userIdReal, ensaio)
    if (!ensaio) { try { await refreshUserData?.() } catch { /* segue */ } }
    navigate('/app/home')
  }, [userIdEventos, userIdReal, ensaio, navigate, refreshUserData])

  const pular = async () => {
    registrarEvento(userIdEventos, 'pulou', tela)
    // Já confirmou que quer pular: na Home fica só o presente no canto, sem
    // abrir o aviso dos 4 dias logo em seguida
    presenteJaVisto(userIdReal, ensaio)
    if (!ensaio) {
      const { error } = await supabase.from('usuarios')
        .update({ onboarding_jogo_pulou_em: new Date().toISOString() }).eq('id', userId)
      if (error) console.warn('[onboarding] pulou_em', error.message) // só a métrica se perde
      try { await refreshUserData?.() } catch { /* segue */ }
    }
    navigate('/app/home')
  }

  if (carregando) {
    return (
      <div className="onbj">
        <div className="onbj-cartao onbj-carregando">Carregando…</div>
      </div>
    )
  }

  if (erroStatus) {
    return (
      <div className="onbj">
        <main className="onbj-cartao">
          <h1 className="onbj-titulo">Não conseguimos carregar sua configuração</h1>
          <p className="onbj-texto">Confira sua internet e tente de novo.</p>
          <Button variant="primary" size="lg" fullWidth onClick={() => setTentativa((n) => n + 1)}>
            Tentar de novo
          </Button>
          <button type="button" className="onbj-pular onbj-pular--centro" onClick={pular}>
            Pular por agora
          </button>
        </main>
      </div>
    )
  }

  // Prêmio só é prometido a quem ainda pode ganhar: as outras 3 condições do
  // banco (aluno, Pix, teste pela master) já valem e ele ainda não saiu.
  const cond = status?.condicoes || {}
  const podeGanhar = !status?.premio_em && !!cond.teste &&
    (ensaio ? (!!rascunho.aluno && !!rascunho.chave) : (!!cond.aluno && !!cond.pix))

  const progresso = Math.round(((tela + 1) / TOTAL_TELAS) * 100)

  // Pular com o prêmio ainda em jogo: confirma antes, lembrando dos 4 dias
  const premioEmJogo = !status?.premio_em && (ensaio || !!status?.pode_premio)
  const pedirPular = () => (premioEmJogo ? setConfirmarPular(true) : pular())

  return (
    <div className="onbj">
      <Modal isOpen={confirmarPular} onClose={() => setConfirmarPular(false)} size="sm" hideHeader centered
             aria-labelledby="onbj-pular-titulo">
        <Modal.Body>
          <div className="onbj-modal-pular">
            <Icon icon="mdi:gift-outline" width="36" className="onbj-modal-pular-icone" />
            <h2 id="onbj-pular-titulo" className="onbj-titulo">Quer mesmo pular?</h2>
            <p className="onbj-texto">
              Termine a configuração agora e seu teste ganha <strong>mais 4 dias</strong>.
              Se sair, você fica sem esses dias até voltar e terminar.
            </p>
            <Button variant="primary" size="lg" fullWidth onClick={() => setConfirmarPular(false)}>
              Continuar configurando
            </Button>
            <button type="button" className="onbj-pular onbj-pular--centro"
                    onClick={() => { setConfirmarPular(false); pular() }}>
              Sim, quero pular e ficar sem os dias
            </button>
          </div>
        </Modal.Body>
      </Modal>
      {ensaio && (
        <div className="onbj-ensaio" role="note">
          Modo ensaio (só no localhost): nada é gravado. Dê refresh para começar do zero.
        </div>
      )}
      <header className="onbj-topo">
        <div className="onbj-topo-linha">
          {tela > 0 ? (
            <button type="button" className="onbj-voltar" onClick={() => setTela((t) => Math.max(0, t - 1))}>
              <Icon icon="mdi:arrow-left" width="18" /> Voltar
            </button>
          ) : <span />}
          <span className="onbj-contagem">Passo {tela + 1} de {TOTAL_TELAS}</span>
          <button type="button" className="onbj-pular" onClick={pedirPular}>Pular por agora</button>
        </div>
        <div className="onbj-barra" role="progressbar" aria-valuemin={0} aria-valuemax={100}
             aria-valuenow={progresso} aria-label={`Configuração: ${TITULOS_TELAS[tela]}`}>
          <span style={{ width: `${progresso}%` }} />
        </div>
      </header>

      <main className="onbj-cartao">
        {tela === 0 && <Tela0 status={status} campos={campos} guardarCampos={guardarCampos} onConcluir={concluir} />}
        {tela === 1 && (
          <Tela1 status={status} userId={userId} userData={userData} onConcluir={concluir} onAlunoCriado={marcarAluno}
                 ensaio={ensaio} alunoEnsaio={rascunho.aluno || null} guardar={guardar}
                 campos={campos} guardarCampos={guardarCampos} />
        )}
        {tela === 2 && (
          <Tela2 userId={userId} chaveAtual={ensaio ? (rascunho.chave || '') : (userData?.chave_pix || '')}
                 refreshUserData={refreshUserData} onConcluir={concluir}
                 ensaio={ensaio} guardar={guardar} campos={campos} guardarCampos={guardarCampos} />
        )}
        {tela === 3 && (
          <Tela3 status={status} userId={userId} nomeEmpresa={nomeEmpresa}
                 chavePix={ensaio ? (rascunho.chave || '') : (userData?.chave_pix || '')} onConcluir={concluir}
                 alunoEnsaio={ensaio ? (rascunho.aluno || null) : undefined} />
        )}
        {tela === 4 && (
          <Tela4 status={status} userId={userId} ensaio={ensaio} userIdEventos={userIdEventos}
                 alunoEnsaio={rascunho.aluno || null} onTeste={marcarTeste}
                 guardar={guardar} onConcluir={concluir} irPara={setTela} />
        )}
        {tela === 5 && (
          <Tela5 status={status} podeGanhar={podeGanhar} userId={userId} ensaio={ensaio}
                 telefoneInicial={userData?.telefone || rascunho.aluno?.telefone || ''}
                 onConectado={marcarConectado} onConcluir={concluir} onDepois={pedirPular} />
        )}
        {tela === 6 && (
          <Tela6 status={status} podeGanhar={podeGanhar} ensaio={ensaio} alunoEnsaio={rascunho.aluno || null}
                 irPara={setTela} onFim={terminar} />
        )}
      </main>
    </div>
  )
}

/* ------------------------------ Tela 0 ------------------------------------ */
function Tela0({ status, campos, guardarCampos, onConcluir }) {
  // Rascunho primeiro; sem rascunho, o que já foi gravado
  const tipo = campos.tipo_negocio ?? status?.tipo_negocio ?? ''
  const faixa = campos.faixa ?? status?.faixa ?? ''
  const setTipo = (v) => guardarCampos({ tipo_negocio: v })
  // "Outro": campo opcional para saber quais negócios estão fora da lista
  const outro = campos.tipo_negocio_outro ?? status?.tipo_negocio_outro ?? ''
  const setOutro = (v) => guardarCampos({ tipo_negocio_outro: v.slice(0, 60) })
  const setFaixa = (v) => guardarCampos({ faixa: v })
  const [salvando, setSalvando] = useState(false)

  const comecar = async () => {
    if (!faixa || salvando) return
    setSalvando(true)
    const qualOutro = tipo === 'outro' ? outro.trim().replace(/\s+/g, ' ') : ''
    await onConcluir(0, {
      tipo_negocio: tipo || null,
      ...(qualOutro ? { tipo_negocio_outro: qualOutro } : {}),
      faixa,
    }, { onboarding_faixa_alunos: faixa }, { tipo_negocio: tipo || null, tipo_negocio_outro: qualOutro })
    setSalvando(false)
  }

  return (
    <>
      <h1 className="onbj-titulo">Em 4 minutos seu sistema fica pronto para cobrar sozinho</h1>
      <div className="onbj-premio">
        <Icon icon="mdi:gift-outline" width="22" />
        <span>Termine a configuração e ganhe <strong>mais 4 dias de teste</strong></span>
      </div>

      <section className="onbj-bloco">
        <h2 className="onbj-pergunta">Qual é o seu negócio?</h2>
        <Chips items={TIPOS_NEGOCIO} value={tipo} onChange={setTipo} />
        {tipo === 'outro' && (
          <Input label="Conta pra gente qual (opcional)" value={outro} maxLength={60}
                 placeholder="Ex.: aula de reforço, música, idiomas"
                 onChange={(e) => setOutro(e.target.value)} autoFocus />
        )}
      </section>

      <section className="onbj-bloco">
        <h2 className="onbj-pergunta">Quantos alunos você tem hoje?</h2>
        <div className="onbj-faixas" role="radiogroup" aria-label="Quantos alunos você tem hoje">
          {FAIXAS_ALUNOS.map((f) => (
            <ChoiceCard key={f.value} title={f.titulo} selected={faixa === f.value} onSelect={() => setFaixa(f.value)} />
          ))}
        </div>
      </section>

      <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
              onClick={comecar} loading={salvando} disabled={!faixa || salvando}>
        Começar
      </Button>
    </>
  )
}

/* ------------------------------ Tela 1 ------------------------------------ */
function Tela1({ status, userId, userData, onConcluir, onAlunoCriado, ensaio, alunoEnsaio, guardar, campos, guardarCampos }) {
  const [existente, setExistente] = useState(ensaio ? alunoEnsaio : null) // aluno já cadastrado nesta tela
  const [buscando, setBuscando] = useState(!ensaio && !!status?.aluno_id)
  // Digitado e não enviado fica no rascunho; sem rascunho, os dados da conta
  const nome = campos.nome ?? (userData?.nome_completo || '')
  const telefone = campos.telefone ?? formatarTelefone(userData?.telefone || '')
  const valor = campos.valor ?? ''
  const dia = campos.dia ?? '10'
  const setNome = (v) => guardarCampos({ nome: v })
  const setTelefone = (v) => guardarCampos({ telefone: v })
  const setValor = (v) => guardarCampos({ valor: v })
  const setDia = (v) => guardarCampos({ dia: v })
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  // Trava síncrona: o estado "salvando" só chega no próximo render
  const trava = useRef(false)

  useEffect(() => {
    if (ensaio || !status?.aluno_id) return
    let cancelado = false
    supabase.from('devedores').select('id, nome, telefone, valor_devido, lixo')
      .eq('id', status.aluno_id).maybeSingle()
      .then(({ data }) => {
        if (cancelado) return
        if (data && !data.lixo) setExistente(data)
        setBuscando(false)
      })
    return () => { cancelado = true }
  }, [status?.aluno_id, ensaio])

  // Reaproveita um plano ativo com o mesmo valor; senão cria "Mensalidade".
  const garantirPlano = async (v) => {
    const { data: existentes } = await supabase.from('planos').select('id, valor')
      .eq('user_id', userId).eq('ativo', true)
    const igual = (existentes || []).find((p) => Number(p.valor) === v)
    if (igual) return igual
    const { data, error } = await supabase.from('planos')
      .insert({ user_id: userId, nome: 'Mensalidade', valor: v, ativo: true }).select().single()
    if (error) throw error
    return data
  }

  const cadastrar = async () => {
    if (salvando || trava.current) return
    const problema = validarAluno({ nome, telefone, valor })
    setErro(problema || '')
    if (problema) return
    trava.current = true

    const v = lerValor(valor)
    const vencimento = proximoVencimento(Math.min(Math.max(parseInt(dia, 10) || 10, 1), 28))
    if (ensaio) {
      guardar({ aluno: {
        nome: nome.trim(), telefone: telefone.replace(/\D/g, ''), valor_devido: v, data_vencimento: vencimento,
      } })
      await onConcluir(1, { aluno_novo: true })
      trava.current = false
      return
    }
    setSalvando(true)
    try {
      const plano = await garantirPlano(v)
      // O banco trava a conta e só cadastra se ainda não houver aluno do
      // onboarding (outra aba, clique duplo ou resposta perdida não duplicam).
      // Aluno, 1ª mensalidade e vínculo entram juntos (sql-onboarding-jogo-03).
      const { data: res, error } = await supabase.rpc('onboarding_cadastrar_aluno', {
        p_nome: nome.trim(),
        p_telefone: telefone.replace(/\D/g, ''),
        p_valor: v,
        p_vencimento: vencimento,
        p_plano_id: plano.id,
      })
      if (error) throw error
      if (!res?.ok) throw new Error(MOTIVO_CADASTRO[res?.motivo] || 'tente de novo')
      if (res.ja_existia) {
        setExistente({ id: res.aluno_id, nome: res.nome, telefone: res.telefone, valor_devido: res.valor_devido })
        onAlunoCriado?.(res.aluno_id)
        return
      }
      setExistente({ id: res.aluno_id, nome: nome.trim(), telefone: telefone.replace(/\D/g, ''), valor_devido: v })
      onAlunoCriado?.(res.aluno_id)
      await onConcluir(1, { aluno_novo: true }, { onboarding_aluno_id: res.aluno_id })
    } catch (e) {
      showToast('Não conseguimos cadastrar: ' + e.message, 'error')
    } finally {
      setSalvando(false)
      trava.current = false
    }
  }

  // Editar o aluno já cadastrado: só ATUALIZA o mesmo registro (nunca cria
  // outro). Nome e WhatsApp; valor e vencimento se mudam depois em Alunos,
  // porque mexem na 1ª mensalidade e no plano.
  const [editando, setEditando] = useState(false)
  const [edNome, setEdNome] = useState('')
  const [edTelefone, setEdTelefone] = useState('')
  const abrirEdicao = () => {
    setEdNome(existente?.nome || '')
    setEdTelefone(formatarTelefone(existente?.telefone || ''))
    setErro('')
    setEditando(true)
  }
  const salvarEdicao = async () => {
    if (trava.current) return
    // Só nome e WhatsApp: o valor não está nesta tela (valor fixo só para passar)
    const problema = validarAluno({ nome: edNome, telefone: edTelefone, valor: '1' })
    setErro(problema || '')
    if (problema) return
    const novos = { nome: edNome.trim(), telefone: edTelefone.replace(/\D/g, '') }
    trava.current = true
    setSalvando(true)
    try {
      if (ensaio) {
        guardar({ aluno: { ...(alunoEnsaio || {}), ...existente, ...novos } })
      } else {
        const { error } = await supabase.from('devedores').update(novos)
          .eq('id', existente.id).eq('user_id', userId)
        if (error) throw error
      }
      setExistente((a) => ({ ...a, ...novos }))
      setEditando(false)
    } catch (e) {
      showToast('Não conseguimos salvar: ' + e.message, 'error')
    } finally {
      setSalvando(false)
      trava.current = false
    }
  }

  const continuar = async () => {
    if (trava.current) return
    trava.current = true
    setSalvando(true)
    // Regrava o vínculo: cobre o caso em que ele falhou na hora do cadastro
    await onConcluir(1, { aluno_novo: false }, ensaio || !existente?.id ? {} : { onboarding_aluno_id: existente.id })
    setSalvando(false)
    trava.current = false
  }

  if (buscando) return <div className="onbj-carregando">Carregando…</div>

  if (existente && editando) {
    return (
      <>
        <h1 className="onbj-titulo">Corrigir seus dados</h1>
        <p className="onbj-texto">Confira o WhatsApp: é nele que a cobrança de teste vai chegar.</p>
        <div className="onbj-form">
          <Input label="Seu nome" value={edNome} onChange={(e) => setEdNome(e.target.value)} autoComplete="name" />
          <Input label="Seu WhatsApp" value={edTelefone} inputMode="tel" autoComplete="tel"
                 placeholder="(11) 91234-5678"
                 onChange={(e) => setEdTelefone(formatarTelefone(e.target.value))} />
          {erro && <p className="onbj-erro" role="alert">{erro}</p>}
        </div>
        <Button variant="primary" size="lg" fullWidth onClick={salvarEdicao} loading={salvando} disabled={salvando}>
          Salvar
        </Button>
        <button type="button" className="onbj-pular onbj-pular--centro"
                onClick={() => { setEditando(false); setErro('') }} disabled={salvando}>
          Cancelar
        </button>
      </>
    )
  }

  if (existente) {
    return (
      <>
        <h1 className="onbj-titulo">Você já está cadastrado como aluno</h1>
        <div className="onbj-resumo">
          <Icon icon="mdi:account-check-outline" width="26" />
          <div>
            <strong>{existente.nome}</strong>
            <span>{formatarTelefone(existente.telefone)}</span>
            <span>{formatarMoeda(existente.valor_devido)} por mês</span>
          </div>
          <button type="button" className="onbj-editar" onClick={abrirEdicao}>
            <Icon icon="mdi:pencil-outline" width="16" /> Editar
          </button>
        </div>
        <p className="onbj-texto">É nesse WhatsApp que você vai ver a cobrança chegar, do jeito que seu aluno recebe.</p>
        <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
                onClick={continuar} loading={salvando} disabled={salvando}>
          Continuar
        </Button>
        <p className="onbj-nota">Tem muitos alunos? No final a gente cadastra pra você.</p>
      </>
    )
  }

  return (
    <>
      <h1 className="onbj-titulo">Cadastre você como seu primeiro aluno</h1>
      <p className="onbj-texto">
        Use o seu próprio WhatsApp: é nele que você vai ver a cobrança chegar, do jeito que
        seu aluno recebe. Depois, se quiser, é só apagar.
      </p>

      <div className="onbj-form">
        <Input label="Seu nome" value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="name" />
        <Input label="Seu WhatsApp" value={telefone} inputMode="tel" autoComplete="tel"
               placeholder="(11) 91234-5678"
               onChange={(e) => setTelefone(formatarTelefone(e.target.value))} />
        <div className="onbj-form-linha">
          <Input label="Valor da mensalidade" value={valor} inputMode="decimal" prefix="R$"
                 placeholder="150,00" onChange={(e) => setValor(e.target.value)} />
          <Select label="Vence dia" options={DIAS_VENCIMENTO} value={dia} onChange={setDia} />
        </div>
        {erro && <p className="onbj-erro" role="alert">{erro}</p>}
      </div>

      <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
              onClick={cadastrar} loading={salvando} disabled={salvando}>
        Cadastrar e continuar
      </Button>
      <p className="onbj-nota">Tem muitos alunos? No final a gente cadastra pra você.</p>
    </>
  )
}

/* ------------------------------ Tela 2 ------------------------------------ */
function Tela2({ userId, chaveAtual, refreshUserData, onConcluir, ensaio, guardar, campos, guardarCampos }) {
  // Digitado e não enviado fica no rascunho; sem rascunho, a chave salva.
  // O rascunho guarda também a chave que estava salva quando a pessoa começou
  // a digitar: se ela mudou depois (ex.: em Configurações), o rascunho é velho
  // e quem vale é a chave salva.
  const rascunhoValido = campos.chave_base === undefined || campos.chave_base === (chaveAtual || '')
  const chave = (rascunhoValido ? campos.chave_pix : undefined) ?? chaveAtual
  const tipo = (rascunhoValido ? campos.tipo_chave : undefined) ?? (deduzirTipoChave(chaveAtual) || '')
  const setChave = (v) => guardarCampos({ chave_pix: v, tipo_chave: tipo, chave_base: chaveAtual || '' })
  const setTipo = (v) => guardarCampos({ tipo_chave: v, chave_pix: chave, chave_base: chaveAtual || '' })
  const trava = useRef(false)
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  const salvar = async () => {
    if (salvando || trava.current) return
    const problema = validarChavePix(chave, tipo)
    setErro(problema || '')
    if (problema) return
    trava.current = true
    setSalvando(true)
    try {
      const nova = chave.trim()
      if (ensaio) {
        guardar({ chave: nova })
      } else if (nova !== (chaveAtual || '').trim()) {
        const { error } = await supabase.from('usuarios').update({ chave_pix: nova }).eq('id', userId)
        if (error) throw error
        await refreshUserData?.()
      }
      await onConcluir(2, { tipo_chave: tipo })
    } catch (e) {
      showToast('Não conseguimos salvar a chave: ' + e.message, 'error')
    } finally {
      setSalvando(false)
      trava.current = false
    }
  }

  return (
    <>
      <h1 className="onbj-titulo">Sua chave Pix</h1>
      <p className="onbj-texto">É aqui que seus alunos vão pagar. O dinheiro cai direto na sua conta.</p>

      <div className="onbj-form">
        <Select label="Tipo da chave" options={TIPOS_CHAVE_PIX} value={tipo}
                onChange={(v) => { setTipo(v); setErro('') }} placeholder="Escolha" />
        <Input label="Chave Pix" value={chave} onChange={(e) => setChave(e.target.value)}
               inputMode={tipo === 'email' || tipo === 'aleatoria' ? 'text' : 'numeric'}
               autoComplete="off" />
        {erro && <p className="onbj-erro" role="alert">{erro}</p>}
      </div>

      <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
              onClick={salvar} loading={salvando} disabled={salvando}>
        Salvar e continuar
      </Button>
    </>
  )
}

/* ------------------------------ Tela 3 ------------------------------------ */
function Tela3({ status, userId, nomeEmpresa, chavePix, onConcluir, alunoEnsaio }) {
  const [textos, setTextos] = useState(null)
  const [aluno, setAluno] = useState(null)
  const [abertas, setAbertas] = useState(false)

  useEffect(() => {
    let cancelado = false
    const tipos = [...MENSAGENS_COBRANCA, ...MENSAGENS_EXTRAS].map((m) => m.tipo)
    ;(async () => {
      const [{ data: modelos }, { data: devedor }] = await Promise.all([
        supabase.from('templates').select('tipo, mensagem, ativo').eq('user_id', userId).in('tipo', tipos),
        alunoEnsaio !== undefined
          ? Promise.resolve({ data: alunoEnsaio })
          : status?.aluno_id
          ? supabase.from('devedores').select('nome, valor_devido, data_vencimento').eq('id', status.aluno_id).maybeSingle()
          : Promise.resolve({ data: null }),
      ])
      if (cancelado) return
      const mapa = {}
      tipos.forEach((t) => {
        // Modelo da conta (se já existir e estiver preenchido) ou o padrão
        const daConta = (modelos || []).find((m) => m.tipo === t && m.mensagem && m.mensagem.trim())
        mapa[t] = daConta ? daConta.mensagem : (TEMPLATES_PADRAO[t] || '')
      })
      setTextos(mapa)
      setAluno(devedor)
    })()
    return () => { cancelado = true }
  }, [userId, status?.aluno_id, alunoEnsaio])

  if (!textos) return <div className="onbj-carregando">Carregando as mensagens…</div>

  const primeiroNome = (aluno?.nome || 'Maria').trim().split(/\s+/)[0]
  const empresa = nomeEmpresa && nomeEmpresa.trim().toLowerCase() !== 'minha empresa' ? nomeEmpresa.trim() : 'nossa equipe'
  const vencimento = aluno?.data_vencimento || proximoVencimento(10)
  const dados = {
    nomeCliente: primeiroNome,
    nomeAluno: primeiroNome,
    nomeAlunoReal: primeiroNome,
    nomeResponsavel: '',
    valorMensalidade: formatarMoeda(aluno?.valor_devido || 150),
    valorTotal: formatarMoeda(aluno?.valor_devido || 150),
    valor: formatarMoeda(aluno?.valor_devido || 150),
    dataVencimento: new Date(vencimento + 'T00:00:00').toLocaleDateString('pt-BR'),
    diasAtraso: '3',
    nomeEmpresa: empresa,
    chavePix: chavePix || '',
    linkPagamento: 'mensalli.com.br/portal/…',
    portalCliente: 'mensalli.com.br/portal/…',
  }

  return (
    <>
      <h1 className="onbj-titulo">Tudo o que {primeiroNome} recebe, sem você mandar nada</h1>
      <p className="onbj-texto">Estas são as mensagens de cobrança. Saem sozinhas, do seu WhatsApp, e param quando o aluno paga.</p>

      <div className="onbj-msgs">
        {MENSAGENS_COBRANCA.map((m) => <MensagemVitrine key={m.tipo} m={m} texto={preencherExemplo(textos[m.tipo], dados)} />)}
      </div>

      <button type="button" className="onbj-mais" aria-expanded={abertas} onClick={() => setAbertas((a) => !a)}>
        <span>E mais {MENSAGENS_EXTRAS.length} mensagens</span>
        <Icon icon={abertas ? 'mdi:chevron-up' : 'mdi:chevron-down'} width="22" />
      </button>
      {abertas && (
        <div className="onbj-msgs">
          {MENSAGENS_EXTRAS.map((m) => <MensagemVitrine key={m.tipo} m={m} texto={preencherExemplo(textos[m.tipo], dados)} />)}
        </div>
      )}

      <p className="onbj-nota">Dá para personalizar cada texto depois, em Mensagens.</p>
      <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
              onClick={() => onConcluir(3, { abriu_extras: abertas })}>
        Quero ver chegando no meu celular
      </Button>
    </>
  )
}

// Mostra *assim* em negrito, como o WhatsApp faz (sem os asteriscos à mostra)
function comNegrito(texto) {
  return String(texto || '').split(/(\*[^*\n]+\*)/g).map((parte, i) =>
    /^\*[^*\n]+\*$/.test(parte) ? <strong key={i}>{parte.slice(1, -1)}</strong> : parte)
}

function MensagemVitrine({ m, texto }) {
  return (
    <article className="onbj-msg">
      <header className="onbj-msg-cab">
        <h3>{m.titulo}</h3>
        <div className="onbj-selos">
          <span className="onbj-selo onbj-selo--ligada">Ligada no seu teste</span>
          {m.planoPro && <span className="onbj-selo onbj-selo--pro">A partir do Pro</span>}
        </div>
      </header>
      <div className="onbj-balao">{comNegrito(texto)}</div>
    </article>
  )
}

/* ------------------------------ Tela 4 ------------------------------------ */
// Cobrança de teste pela master (edge function onboarding-teste). O número é
// sempre o do aluno da tela 1 no banco; o navegador nunca manda número.
// 3 tentativas por conta, contadas e recusadas pelo servidor.
const SUPORTE_WA = 'https://wa.me/5562981618862?text=' +
  encodeURIComponent('Oi! A cobrança de teste do Mensalli não chegou no meu WhatsApp.')

const AVISOS_TESTE = {
  sem_whatsapp: 'Esse número não tem WhatsApp. Confira e corrija abaixo.',
  falha_envio: 'Não conseguimos enviar agora. Tente de novo em instantes.',
  erro_servidor: 'Não conseguimos enviar agora. Tente de novo em instantes.',
  sem_login: 'Sua sessão expirou. Entre de novo para continuar.',
}

function Tela4({ status, userId, ensaio, userIdEventos, alunoEnsaio, onTeste, guardar, onConcluir, irPara }) {
  const jaEnviado = !!status?.condicoes?.teste
  const [fase, setFase] = useState(jaEnviado ? 'enviado' : 'inicio') // inicio | enviado | nao_chegou | esgotado | bloqueado
  const [restantes, setRestantesLocal] = useState(status?.teste_restantes ?? 3)
  const setRestantes = (n) => { setRestantesLocal(n); onTeste?.({ enviado: false, restantes: n }) }
  const [telefone, setTelefone] = useState(ensaio ? (alunoEnsaio?.telefone || '') : '')
  const [novoTelefone, setNovoTelefone] = useState('')
  const [aviso, setAviso] = useState('')
  const [bloqueio, setBloqueio] = useState(null) // { texto, botao, tela }
  const [enviando, setEnviando] = useState(false)
  const trava = useRef(false)

  // Número atual do aluno (só para mostrar; quem decide o destino é o servidor)
  useEffect(() => {
    if (ensaio || !status?.aluno_id) return
    let cancelado = false
    supabase.from('devedores').select('telefone').eq('id', status.aluno_id).maybeSingle()
      .then(({ data }) => { if (!cancelado) setTelefone(data?.telefone || '') })
    return () => { cancelado = true }
  }, [ensaio, status?.aluno_id])

  useEffect(() => {
    if (fase !== 'inicio' && fase !== 'enviado') return
    if (restantes <= 0 && fase === 'inicio') setFase('esgotado')
  }, [restantes, fase])

  const enviar = async () => {
    if (trava.current) return
    trava.current = true
    setEnviando(true)
    setAviso('')
    try {
      if (ensaio) {
        // Ensaio: simula o envio e conta as tentativas só na memória
        await new Promise((r) => setTimeout(r, 900))
        const sobra = Math.max(0, restantes - 1)
        setRestantesLocal(sobra)
        onTeste?.({ enviado: true, restantes: sobra })
        setFase('enviado')
        return
      }
      const { data, error } = await supabase.functions.invoke('onboarding-teste', { body: {} })
      const r = data || {}
      if (r.ok) {
        if (typeof r.restantes === 'number') setRestantesLocal(r.restantes)
        onTeste?.({ enviado: true, restantes: r.restantes })
        setFase('enviado')
        return
      }
      if (typeof r.restantes === 'number') setRestantes(r.restantes)
      if (r.motivo === 'talvez_enviado') {
        // Demorou demais para responder: pode ter chegado. Olhar antes de reenviar.
        setAviso('Demorou para confirmar. Olhe seu celular antes de mandar de novo.')
        setFase('enviado')
        return
      }
      const motivo = r.motivo || (error ? 'erro_servidor' : 'falha_envio')
      if (motivo === 'sem_tentativas') { setRestantes(0); setFase('esgotado'); return }
      if (motivo === 'sem_aluno' || motivo === 'aluno_sem_telefone') {
        setBloqueio({ texto: 'Falta o seu cadastro como aluno.', botao: 'Voltar ao cadastro', tela: 1 })
        setFase('bloqueado'); return
      }
      if (motivo === 'sem_pix') {
        setBloqueio({ texto: 'Falta a sua chave Pix.', botao: 'Voltar para a chave Pix', tela: 2 })
        setFase('bloqueado'); return
      }
      if (motivo === 'conta_antiga') {
        setBloqueio({ texto: 'A cobrança de teste é só para contas criadas a partir de agora.', botao: null })
        setFase('bloqueado'); return
      }
      if (r.restantes === 0) { setFase('esgotado'); return }
      setAviso(AVISOS_TESTE[motivo] || AVISOS_TESTE.falha_envio)
      if (motivo === 'sem_whatsapp') { setNovoTelefone(formatarTelefone(telefone)); setFase('nao_chegou') }
    } finally {
      setEnviando(false)
      trava.current = false
    }
  }

  const naoChegou = () => {
    registrarEvento(userIdEventos, 'teste_nao_chegou', 4)
    setNovoTelefone(formatarTelefone(telefone))
    setAviso('')
    setFase(restantes > 0 ? 'nao_chegou' : 'esgotado')
  }

  // Corrige o WhatsApp do aluno da tela 1 (mesmo registro, nunca outro) e reenvia
  const corrigirEReenviar = async () => {
    if (trava.current) return
    const digitos = novoTelefone.replace(/\D/g, '')
    if (digitos !== (telefone || '').replace(/\D/g, '')) {
      const problema = validarAluno({ nome: 'x', telefone: novoTelefone, valor: '1' })
      if (problema) { setAviso(problema); return }
      if (ensaio) {
        guardar({ aluno: { ...(alunoEnsaio || {}), telefone: digitos } })
      } else {
        const { error } = await supabase.from('devedores').update({ telefone: digitos })
          .eq('id', status.aluno_id).eq('user_id', userId)
        if (error) { setAviso('Não conseguimos salvar o número. Tente de novo.'); return }
      }
      setTelefone(digitos)
    }
    await enviar()
  }

  const chegou = async () => {
    if (trava.current) return
    trava.current = true
    registrarEvento(userIdEventos, 'teste_chegou', 4)
    await onConcluir(4, { chegou: true })
    trava.current = false
  }

  const numero = telefone ? formatarTelefone(telefone) : 'seu WhatsApp'
  const linhaTentativas = restantes === 1 ? 'Resta 1 tentativa.' : `Restam ${restantes} tentativas.`

  if (fase === 'bloqueado') {
    return (
      <>
        <h1 className="onbj-titulo">Receba no seu WhatsApp</h1>
        <p className="onbj-texto">{bloqueio?.texto}</p>
        {bloqueio?.botao
          ? <Button variant="primary" size="lg" fullWidth onClick={() => irPara(bloqueio.tela)}>{bloqueio.botao}</Button>
          : <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
                    onClick={() => onConcluir(4, { sem_teste: 'conta_antiga' })}>Continuar</Button>}
      </>
    )
  }

  if (fase === 'esgotado') {
    return (
      <>
        <h1 className="onbj-titulo">A cobrança de teste não chegou</h1>
        <p className="onbj-texto">
          Você usou as 3 tentativas. Fale com a gente que a gente resolve com você.
        </p>
        <a className="onbj-link-suporte" href={SUPORTE_WA} target="_blank" rel="noreferrer">
          <Icon icon="mdi:whatsapp" width="20" /> Falar com o suporte
        </a>
        <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
                onClick={() => onConcluir(4, { esgotou: true })}>
          Continuar a configuração
        </Button>
      </>
    )
  }

  if (fase === 'nao_chegou') {
    return (
      <>
        <h1 className="onbj-titulo">Vamos conferir o número</h1>
        <p className="onbj-texto">A cobrança de teste vai para este WhatsApp. Se estiver errado, corrija:</p>
        <div className="onbj-form">
          <Input label="Seu WhatsApp" value={novoTelefone} inputMode="tel" autoComplete="tel"
                 placeholder="(11) 91234-5678"
                 onChange={(e) => setNovoTelefone(formatarTelefone(e.target.value))} />
          {aviso && <p className="onbj-erro" role="alert">{aviso}</p>}
        </div>
        <Button variant="primary" size="lg" fullWidth onClick={corrigirEReenviar} loading={enviando} disabled={enviando}>
          Mandar de novo
        </Button>
        <p className="onbj-nota">{linhaTentativas} Pode levar até 1 minuto para chegar.</p>
      </>
    )
  }

  if (fase === 'enviado') {
    return (
      <>
        <h1 className="onbj-titulo">Chegou? Olha seu celular</h1>
        <div className="onbj-premio">
          <Icon icon="mdi:whatsapp" width="22" />
          <span>Mandamos a cobrança de teste para <strong>{numero}</strong>, do número do Mensalli.</span>
        </div>
        <p className="onbj-texto">É assim que seus alunos vão receber. Pode levar até 1 minuto.</p>
        {aviso && <p className="onbj-erro" role="alert">{aviso}</p>}
        <Button variant="primary" size="lg" fullWidth iconRight="mdi:check" onClick={chegou}>
          Chegou
        </Button>
        <Button variant="outline" size="lg" fullWidth onClick={naoChegou}>
          Não chegou
        </Button>
      </>
    )
  }

  return (
    <>
      <h1 className="onbj-titulo">Veja a cobrança chegando no seu celular</h1>
      <p className="onbj-texto">
        Vamos mandar uma cobrança de teste para <strong>{numero}</strong>, do jeito que seu aluno recebe.
        Ela sai do número do Mensalli; depois que você conectar o seu WhatsApp, sai do seu.
      </p>
      {aviso && <p className="onbj-erro" role="alert">{aviso}</p>}
      <Button variant="primary" size="lg" fullWidth iconRight="mdi:send" onClick={enviar}
              loading={enviando} disabled={enviando}>
        Mandar a cobrança de teste
      </Button>
      {restantes < 3 && <p className="onbj-nota">{linhaTentativas}</p>}
    </>
  )
}

/* ------------------------------ Tela 5 ------------------------------------ */
// Conectar o WhatsApp. Celular: código de 8 dígitos (o QR não dá para ler na
// mesma tela); computador: QR. A Evolution só é chamada quando a pessoa toca
// no botão, e nunca no ensaio.
const SEGUNDOS_CONEXAO = 120

const ehCelular = () => {
  try {
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      window.matchMedia('(max-width: 767px)').matches
  } catch {
    return false
  }
}

const formatarCodigo = (c) => {
  const s = String(c || '').replace(/[^0-9A-Z]/gi, '').toUpperCase()
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s
}

const PASSOS_CONEXAO = {
  codigo: [
    'Abra o WhatsApp e toque nos 3 pontinhos (Android) ou em Configurações (iPhone).',
    'Toque em Dispositivos conectados > Conectar dispositivo > Conectar com número de telefone.',
    'Digite o código acima.',
  ],
  qr: [
    'Abra o WhatsApp no seu celular.',
    'Toque nos 3 pontinhos (Android) ou em Configurações (iPhone) > Dispositivos conectados > Conectar dispositivo.',
    'Aponte a câmera para o QR code.',
  ],
}

const FRASE_SEGURANCA =
  'É a mesma conexão do WhatsApp Web: você continua usando seu WhatsApp normalmente e pode desconectar quando quiser, em Dispositivos conectados.'

function Tela5({ status, podeGanhar, userId, ensaio, telefoneInicial, onConectado, onConcluir, onDepois }) {
  const jaConectado = !!status?.condicoes?.whatsapp
  const mostrarPremio = podeGanhar
  const [modo, setModo] = useState(() => (ehCelular() ? 'codigo' : 'qr'))
  // inicio | gerando | aguardando | expirou | salvando | conectado
  const [fase, setFase] = useState(jaConectado ? 'conectado' : 'inicio')
  const [numero, setNumero] = useState(() => formatarTelefone(telefoneInicial))
  const [codigo, setCodigo] = useState(null)
  const [qr, setQr] = useState(null)
  const [segundos, setSegundos] = useState(SEGUNDOS_CONEXAO)
  const [erro, setErro] = useState('')
  const [copiado, setCopiado] = useState(false)
  const configRef = useRef(null)
  const trava = useRef(false)
  const finalizando = useRef(false)

  const finalizar = useCallback(async () => {
    if (finalizando.current) return
    finalizando.current = true
    setFase('salvando')
    if (!ensaio) {
      try {
        // Semeia os templates antes de marcar conectado (senão a régua sai vazia)
        await salvarConexao(userId, configRef.current)
      } catch (e) {
        console.error('[onboarding] salvar conexão', e?.message)
        setErro('Seu WhatsApp conectou, mas não conseguimos salvar. Toque em Tentar de novo.')
        setFase('erro_salvar')
        finalizando.current = false
        return
      }
    }
    await onConectado()
    setCodigo(null)
    setQr(null)
    setFase('conectado')
  }, [ensaio, userId, onConectado])

  // Espera a pessoa parear: confere o estado a cada 3 s até expirar
  useEffect(() => {
    if (fase !== 'aguardando') return
    const contagem = setInterval(() => setSegundos((n) => (n <= 1 ? 0 : n - 1)), 1000)
    const expira = setTimeout(() => {
      setCodigo(null)
      setQr(null)
      setFase('expirou')
    }, SEGUNDOS_CONEXAO * 1000)
    let parado = false
    const intervalo = ensaio ? null : setInterval(async () => {
      if (parado || !configRef.current) return
      const estado = await verificarEstado(configRef.current)
      if (estado === 'open' && !parado) {
        parado = true
        finalizar()
      }
    }, 3000)
    return () => {
      parado = true
      clearInterval(contagem)
      clearTimeout(expira)
      if (intervalo) clearInterval(intervalo)
    }
  }, [fase, ensaio, finalizar])

  const gerar = async () => {
    if (trava.current) return
    setErro('')
    const digitos = numero.replace(/\D/g, '')
    if (modo === 'codigo' && !validarTelefone(digitos)) {
      setErro('Confira o número: DDD + WhatsApp.')
      return
    }
    trava.current = true
    setFase('gerando')
    setCopiado(false)
    try {
      if (ensaio) {
        await new Promise((r) => setTimeout(r, 700))
        setCodigo(modo === 'codigo' ? 'ENSA1O12' : null)
        setQr(modo === 'qr' ? 'ensaio' : null)
      } else {
        const config = configRef.current || (await carregarConfigEvolution(userId))
        configRef.current = config
        const r = await gerarQrCode(config, {
          userId,
          numeroPareamento: modo === 'codigo' ? `55${digitos}` : null,
          // Conta nova: "religar" daria conectado falso (ver gerarQrCode)
          semRestart: true,
        })
        if (r.jaConectado) {
          trava.current = false
          await finalizar()
          return
        }
        if (modo === 'codigo' && !r.codigo) {
          // A Evolution não mandou o código: sobra o QR
          setModo('qr')
          setErro('Não conseguimos gerar o código agora. Use o QR code ou tente o código de novo.')
        }
        setCodigo(r.codigo || null)
        setQr(r.qr || null)
      }
      setSegundos(SEGUNDOS_CONEXAO)
      setFase('aguardando')
    } catch (e) {
      setErro(e?.message || 'Não conseguimos gerar agora. Tente de novo.')
      setFase('inicio')
    } finally {
      trava.current = false
    }
  }

  const trocarModo = () => {
    setModo((m) => (m === 'codigo' ? 'qr' : 'codigo'))
    setCodigo(null)
    setQr(null)
    setErro('')
    setFase('inicio')
  }

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(String(codigo || '').replace(/[^0-9A-Z]/gi, ''))
      setCopiado(true)
    } catch {
      setCopiado(false)
    }
  }

  // "pulou" com tela 5 já marca quem deixou para conectar depois
  const depois = () => onDepois()

  if (fase === 'erro_salvar') {
    return (
      <>
        <h1 className="onbj-titulo">Quase lá</h1>
        <p className="onbj-erro" role="alert">{erro}</p>
        <Button variant="primary" size="lg" fullWidth onClick={finalizar}>Tentar de novo</Button>
      </>
    )
  }

  if (fase === 'conectado' || fase === 'salvando') {
    return (
      <>
        <h1 className="onbj-titulo">{fase === 'salvando' ? 'Conectando…' : 'WhatsApp conectado!'}</h1>
        <div className="onbj-premio">
          <Icon icon="mdi:check-circle" width="22" />
          <span>Agora as cobranças saem do <strong>seu número</strong>.</span>
        </div>
        <Button variant="primary" size="lg" fullWidth iconRight="mdi:arrow-right"
                loading={fase === 'salvando'} disabled={fase === 'salvando'}
                onClick={() => onConcluir(5, { conectado: true, modo })}>
          Continuar
        </Button>
      </>
    )
  }

  const outroModo = modo === 'codigo' ? 'Usar QR code' : 'Usar código'
  const minutos = `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, '0')}`

  return (
    <>
      <h1 className="onbj-titulo">Conecte seu WhatsApp</h1>
      {mostrarPremio && (
        <div className="onbj-premio">
          <Icon icon="mdi:gift-outline" width="22" />
          <span>Conecte agora e seu teste vai de <strong>3 para 7 dias</strong></span>
        </div>
      )}

      {fase !== 'aguardando' && (
        <p className="onbj-texto">
          Assim as cobranças saem do seu número e seus alunos sabem quem está cobrando.
        </p>
      )}

      {(fase === 'inicio' || fase === 'gerando') && modo === 'codigo' && (
        <div className="onbj-form">
          <Input label="Número do WhatsApp que vai cobrar" value={numero} inputMode="tel" autoComplete="tel"
                 placeholder="(11) 91234-5678" onChange={(e) => setNumero(formatarTelefone(e.target.value))} />
        </div>
      )}

      {fase === 'expirou' && (
        <p className="onbj-erro" role="alert">
          {modo === 'codigo' ? 'O código expirou.' : 'O QR code expirou.'} Gere outro para continuar.
        </p>
      )}
      {erro && <p className="onbj-erro" role="alert">{erro}</p>}

      {fase === 'aguardando' && (
        <>
          {codigo ? (
            <div className="onbj-codigo">
              <span className="onbj-codigo-valor" aria-label="Código de conexão">{formatarCodigo(codigo)}</span>
              <Button variant="outline" size="md" onClick={copiar} icon={copiado ? 'mdi:check' : 'mdi:content-copy'}>
                {copiado ? 'Copiado' : 'Copiar código'}
              </Button>
            </div>
          ) : qr === 'ensaio' ? (
            <div className="onbj-qr onbj-qr--ensaio">QR code (ensaio)</div>
          ) : qr ? (
            <div className="onbj-qr"><img src={qr} alt="QR code para conectar o WhatsApp" /></div>
          ) : null}
          <ol className="onbj-passos">
            {PASSOS_CONEXAO[codigo ? 'codigo' : 'qr'].map((p) => <li key={p}>{p}</li>)}
          </ol>
          <p className="onbj-nota">Expira em {minutos}. A tela avança sozinha quando conectar.</p>
          {ensaio && (
            <Button variant="outline" size="lg" fullWidth onClick={finalizar}>
              Simular conexão (ensaio)
            </Button>
          )}
        </>
      )}

      {fase !== 'aguardando' && (
        <Button variant="primary" size="lg" fullWidth onClick={gerar}
                loading={fase === 'gerando'} disabled={fase === 'gerando'}
                iconRight={modo === 'codigo' ? undefined : 'mdi:qrcode'}>
          {fase === 'expirou' ? (modo === 'codigo' ? 'Gerar outro código' : 'Gerar outro QR code')
            : (modo === 'codigo' ? 'Gerar código' : 'Mostrar QR code')}
        </Button>
      )}

      <p className="onbj-nota onbj-seguranca">
        <Icon icon="mdi:shield-check-outline" width="16" /> {FRASE_SEGURANCA}
      </p>

      <div className="onbj-links">
        <button type="button" className="onbj-pular" onClick={trocarModo}>{outroModo}</button>
        <button type="button" className="onbj-pular" onClick={depois}>Conectar depois</button>
      </div>
    </>
  )
}

/* ------------------------------ Tela 6 ------------------------------------ */
// Prêmio + o mês no automático + "a gente cadastra". A data do prêmio vem do
// banco (premio_onboarding_aplicar); a tela só mostra.
const CADASTRO_WA = 'https://wa.me/5562981618862?text=' +
  encodeURIComponent('Oi! Quero que vocês cadastrem meus alunos no Mensalli. Vou mandar a lista.')

const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']

const dataCurta = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`

const dataLonga = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' })
}

// Janelas do plano Pro (as views vw_parcelas_*): 3 dias antes, no dia e 3 dias depois.
function projecaoDoMes(vencimentoISO) {
  if (!vencimentoISO) return []
  const [a, m, d] = String(vencimentoISO).slice(0, 10).split('-').map(Number)
  if (!a || !m || !d) return []
  const dia = (delta) => {
    const x = new Date(a, m - 1, d + delta)
    return `${dataCurta(x)} (${DIAS_SEMANA[x.getDay()]})`
  }
  return [
    { quando: dia(-3), oque: 'Lembrete 3 dias antes', pro: true },
    { quando: dia(0), oque: 'Cobrança no dia do vencimento', pro: false },
    { quando: dia(3), oque: 'Aviso de atraso, se ainda não pagou', pro: true },
    { quando: 'Quando paga', oque: 'Confirmação do pagamento', pro: false },
  ]
}

function Tela6({ status, podeGanhar, ensaio, alunoEnsaio, irPara, onFim }) {
  const [aluno, setAluno] = useState(ensaio ? alunoEnsaio : null)

  useEffect(() => {
    if (ensaio || !status?.aluno_id) return
    let cancelado = false
    supabase.from('devedores').select('nome, data_vencimento').eq('id', status.aluno_id).maybeSingle()
      .then(({ data }) => { if (!cancelado && data) setAluno(data) })
    return () => { cancelado = true }
  }, [ensaio, status?.aluno_id])

  const premiado = !!status?.premio_em
  const faltaWhatsapp = !status?.condicoes?.whatsapp
  const grande = faixaAcimaDe50(status?.faixa)
  const projecao = projecaoDoMes(aluno?.data_vencimento)

  const quadro = (
    <section className={`onbj-quadro${grande ? ' onbj-quadro--destaque' : ''}`}>
      <h2 className="onbj-pergunta">A gente cadastra o resto pra você</h2>
      <p className="onbj-texto">
        Mande uma foto do caderno, a planilha ou um print da lista pelo WhatsApp. A gente cadastra seus alunos.
      </p>
      <a className={grande ? 'onbj-botao-wa' : 'onbj-link-suporte'} href={CADASTRO_WA} target="_blank" rel="noreferrer">
        <Icon icon="mdi:whatsapp" width="20" /> Mandar minha lista
      </a>
    </section>
  )

  return (
    <>
      {premiado ? (
        <>
          <h1 className="onbj-titulo">Pronto! Seu teste agora vai até {dataLonga(status.trial_fim)}</h1>
          <div className="onbj-premio">
            <Icon icon="mdi:gift-outline" width="22" />
            <span>Você ganhou o prêmio por terminar a configuração.</span>
          </div>
        </>
      ) : faltaWhatsapp ? (
        <>
          <h1 className="onbj-titulo">Falta só conectar o WhatsApp</h1>
          {podeGanhar ? (
            <div className="onbj-premio">
              <Icon icon="mdi:gift-outline" width="22" />
              <span>Conecte e seu teste vai de <strong>3 para 7 dias</strong>.</span>
            </div>
          ) : (
            <p className="onbj-texto">Conecte para as cobranças saírem do seu número.</p>
          )}
          <Button variant="primary" size="lg" fullWidth iconRight="mdi:whatsapp" onClick={() => irPara(5)}>
            Conectar agora
          </Button>
        </>
      ) : (
        <h1 className="onbj-titulo">Pronto! Seu sistema já cobra sozinho</h1>
      )}

      {projecao.length > 0 && (
        <section className="onbj-bloco">
          <h2 className="onbj-pergunta">Seu mês no automático</h2>
          <p className="onbj-texto">O que sai sozinho para o aluno que você cadastrou:</p>
          <ul className="onbj-agenda">
            {projecao.map((p) => (
              <li key={p.oque}>
                <span className="onbj-agenda-quando">{p.quando}</span>
                <span className="onbj-agenda-oque">
                  {p.oque}
                  {p.pro && <span className="onbj-selo onbj-selo--pro">a partir do Pro</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="onbj-nota">Com todos os alunos cadastrados, isso acontece com cada um, sem você mandar nada.</p>
        </section>
      )}

      {quadro}

      <Button variant={grande || (faltaWhatsapp && !premiado) ? 'outline' : 'primary'} size="lg" fullWidth
              iconRight="mdi:arrow-right" onClick={() => onFim()}>
        Começar a usar o Mensalli
      </Button>
    </>
  )
}
