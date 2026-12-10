import { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import { showToast } from '../Toast'
import { useUser } from '../contexts/UserContext'
import useWindowSize from '../hooks/useWindowSize'
import { useUserPlan } from '../hooks/useUserPlan'
import { BioView } from '../pages/BioAcademia'
import {
  FONTES_BIO, todosOsTemas, resolverBio, carregarFontesBio, youtubeId, tipoDaMidia, bioPublicada, TEMA_PADRAO, FONTE_PADRAO
} from '../data/bioTemas'
import { validarSlug, slugificar } from '../utils/slugs'
import Button from '../design-system/components/Button'
import Input from '../design-system/components/Input'
import Textarea from '../design-system/components/Textarea'
import Switch from '../design-system/components/Switch'
import Chips from '../design-system/components/Chips'
import Badge from '../design-system/components/Badge'
import Alert from '../design-system/components/Alert'
import Modal from '../design-system/components/Modal'
import EmptyState from '../design-system/components/EmptyState'
import './BioEditor.css'

// Editor do link na bio (Marketing › Link na bio). Salva em usuarios.bio_config (jsonb).
// Organizado em 4 etapas com checklist (Aparência, Botões, Fotos e vídeos, Publicar):
// só uma fica aberta por vez e cada uma mostra um resumo quando fechada.
// A prévia usa o mesmo BioView da página pública: clicou, mudou.

const MAX_MIDIAS = 8
const MAX_LINKS = 5
const MAX_FOTO = 3 * 1024 * 1024
const MAX_VIDEO = 30 * 1024 * 1024

const REDES = [
  ['instagram', 'mdi:instagram', 'Instagram', 'instagram.com/suaacademia'],
  ['tiktok', 'ic:baseline-tiktok', 'TikTok', 'tiktok.com/@suaacademia'],
  ['facebook', 'mdi:facebook', 'Facebook', 'facebook.com/suaacademia'],
  ['youtube', 'mdi:youtube', 'YouTube', 'youtube.com/@seucanal'],
  ['site', 'mdi:web', 'Site', 'www.seusite.com.br']
]

const linkValido = (l) => (l.titulo || '').trim() && (l.url || '').trim()

// Situação de cada etapa (usada no checklist e para abrir a primeira pendente)
function estadoDaBio({ empresa, bio, salvo, linha, premium, lojaAtiva }) {
  const cfg = resolverBio(empresa, bio)
  const links = Array.isArray(bio.links) ? bio.links : []
  const botoes = [
    premium && empresa.agendamento_ativo && empresa.agendamento_slug && cfg.mostrar.agendar,
    lojaAtiva && cfg.mostrar.loja,
    empresa.telefone && cfg.mostrar.whatsapp,
    empresa.endereco_completo && cfg.mostrar.mapa
  ].filter(Boolean).length
    + Object.values(cfg.redes).filter(v => (v || '').trim()).length
    + links.filter(linkValido).length
  let salvoObj = {}
  try { salvoObj = JSON.parse(salvo || '{}') } catch { salvoObj = {} }
  const slugSalvo = linha.landing_slug || ''
  const prontas = {
    aparencia: !!cfg.capa && !!cfg.frase.trim(),
    botoes: botoes > 0,
    fotos: cfg.midias.length > 0,
    publicar: !!slugSalvo && bioPublicada(salvoObj, linha.landing_ativo)
  }
  const primeiraPendente = ['aparencia', 'botoes', 'fotos', 'publicar'].find(id => !prontas[id]) || null
  return { cfg, botoes, prontas, primeiraPendente }
}

function Etapa({ id, numero, titulo, resumo, pronta, aberta, onToggle, opcional, proxima, onContinuar, children }) {
  return (
    <section id={`bio-etapa-${id}`} className={`bio-etapa${aberta ? ' bio-etapa--aberta' : ''}`}>
      <button type="button" className="bio-etapa__topo" onClick={onToggle} aria-expanded={aberta}>
        <span className={`bio-etapa__num${pronta ? ' bio-etapa__num--ok' : ''}`} aria-hidden="true">
          {pronta ? <Icon icon="mdi:check" width="18" /> : numero}
        </span>
        <span className="bio-etapa__textos">
          <span className="bio-etapa__titulo">
            {titulo}
            {opcional && <span className="bio-etapa__opcional">opcional</span>}
          </span>
          {!aberta && <span className="bio-etapa__resumo">{resumo}</span>}
        </span>
        <Icon icon="mdi:chevron-down" width="22" className="bio-etapa__seta" />
      </button>
      {aberta && (
        <div className="bio-etapa__corpo">
          {children}
          {proxima && (
            <div className="bio-etapa__continuar">
              <Button variant="outline" iconRight="mdi:arrow-right" onClick={onContinuar}>Continuar: {proxima}</Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function Rotulo({ titulo, dica }) {
  return (
    <div className="bio-rotulo">
      <div className="bio-rotulo__titulo">{titulo}</div>
      {dica && <div className="bio-rotulo__dica">{dica}</div>}
    </div>
  )
}

// Linha de um botão fixo: nome, explicação curta e a chave (ou o que falta para ligar)
function LinhaBotao({ nome, dica, children }) {
  return (
    <div className="bio-botao">
      <div className="bio-botao__textos">
        <div className="bio-botao__nome">{nome}</div>
        {dica && <div className="bio-botao__dica">{dica}</div>}
      </div>
      <div className="bio-botao__controle">{children}</div>
    </div>
  )
}

export default function BioEditor({ onIrParaAgendamento }) {
  const { userId, lojaAtiva, agendamentoSlug } = useUser()
  const navigate = useNavigate()
  const { isLocked, loading: planoCarregando } = useUserPlan()
  const { width } = useWindowSize()
  const mobile = width < 980

  const [loading, setLoading] = useState(true)
  const [salvando, setSalvando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [enviandoCapa, setEnviandoCapa] = useState(false)
  const [linha, setLinha] = useState(null)         // linha de usuarios (para montar a empresa)
  const [bio, setBio] = useState({ tema: TEMA_PADRAO, fonte: FONTE_PADRAO })
  const [salvo, setSalvo] = useState('')           // JSON do que está salvo, para detectar mudanças
  const [youtubeCampo, setYoutubeCampo] = useState('')
  const [previewAberto, setPreviewAberto] = useState(false)
  const [copiado, setCopiado] = useState(false)
  const [slugCampo, setSlugCampo] = useState('')       // endereço digitado (landing_slug)
  const [aberta, setAberta] = useState(undefined)      // etapa aberta (undefined = ainda não decidida)
  const capaRef = useRef(null)
  const midiaRef = useRef(null)

  useEffect(() => { carregarFontesBio(FONTES_BIO.map(f => f.id)) }, [])

  useEffect(() => {
    if (!userId) return
    let cancelado = false
    ;(async () => {
      const { data, error } = await supabase.from('usuarios').select('*').eq('id', userId).single()
      if (cancelado) return
      if (error) {
        showToast('Erro ao carregar a bio: ' + error.message, 'error')
      } else {
        setLinha(data)
        setSlugCampo(data.landing_slug || '')
        const inicial = data.bio_config && typeof data.bio_config === 'object' ? data.bio_config : {}
        setBio(inicial)
        setSalvo(JSON.stringify(inicial))
      }
      setLoading(false)
    })()
    return () => { cancelado = true }
  }, [userId])

  // O link de agendamento é exclusivo do Premium (a edge landing-dados aplica a mesma regra)
  const premium = !isLocked('premium')

  // Mesmo formato que a edge function landing-dados devolve
  const empresa = useMemo(() => {
    if (!linha) return null
    return {
      nome_empresa: linha.nome_empresa || 'Sua Academia',
      logo_url: linha.logo_url,
      foto_capa_url: linha.landing_foto_capa_url,
      descricao: linha.landing_descricao,
      hero_subtitulo: linha.landing_hero_subtitulo,
      cor_primaria: linha.landing_cor_primaria || '#344848',
      telefone: linha.telefone,
      instagram_url: linha.instagram_url,
      facebook_url: linha.facebook_url,
      tiktok_url: linha.tiktok_url,
      youtube_url: linha.landing_youtube_url,
      site: linha.site,
      endereco_completo: [linha.endereco, linha.numero, linha.bairro, linha.cidade, linha.estado].filter(Boolean).join(', '),
      agendamento_slug: linha.agendamento_slug || agendamentoSlug,
      agendamento_ativo: !!linha.agendamento_ativo && premium,
      loja_ativa: !!lojaAtiva,
      galeria: Array.isArray(linha.landing_galeria) ? linha.landing_galeria : []
    }
  }, [linha, premium, lojaAtiva, agendamentoSlug])

  // Ao abrir a tela, já abre a primeira etapa que falta (uma vez só, para não pular enquanto a pessoa edita)
  useEffect(() => {
    if (aberta !== undefined || !empresa || planoCarregando) return
    setAberta(estadoDaBio({ empresa, bio, salvo, linha, premium, lojaAtiva }).primeiraPendente)
  }, [aberta, empresa, bio, salvo, linha, premium, lojaAtiva, planoCarregando])

  if (planoCarregando) {
    return <div className="bio-carregando">Carregando...</div>
  }

  // A página pública só abre para Pro e Premium (edge landing-dados): no Starter o link ficaria morto.
  if (isLocked('pro')) {
    return (
      <div className="bio-bloqueado">
        <EmptyState
          variant="forbidden"
          icon="mdi:lock-outline"
          title="Seu link na bio"
          description="Uma página para a bio do Instagram com botão de agendar, WhatsApp, redes e fotos ou vídeos. Disponível a partir do plano Pro."
          action={<Button variant="primary" onClick={() => navigate('/app/configuracao?aba=assinatura')}>Ver planos</Button>}
        />
      </div>
    )
  }

  if (loading || !empresa) {
    return <div className="bio-carregando">Carregando...</div>
  }

  const { cfg, botoes: qtdBotoes, prontas } = estadoDaBio({ empresa, bio, salvo, linha, premium, lojaAtiva })
  const temas = todosOsTemas(empresa.cor_primaria)
  const temaAtual = temas.find(t => t.id === (bio.tema || TEMA_PADRAO)) || temas[0]
  const fonteAtual = FONTES_BIO.find(f => f.id === (bio.fonte || FONTE_PADRAO)) || FONTES_BIO[0]
  // Endereço público da academia (usuarios.landing_slug). A bio abre em /<endereço> (e também em /<endereço>/bio).
  const slugSalvo = linha.landing_slug || ''
  const slugLimpo = slugCampo.trim().toLowerCase()
  const slugMudou = slugLimpo !== slugSalvo
  const avisoSlug = slugMudou && slugLimpo ? validarSlug(slugLimpo) : null
  // Bio no ar: interruptor próprio, independente de o site estar publicado
  const noAr = bioPublicada(bio, linha.landing_ativo)
  const alterado = JSON.stringify(bio) !== salvo || slugMudou
  const linkBio = slugSalvo ? `${window.location.origin}/${slugSalvo}` : ''
  const totalProntas = Object.values(prontas).filter(Boolean).length

  const atualizar = (patch) => setBio(prev => ({ ...prev, ...patch }))
  const setRede = (chave, valor) => setBio(prev => ({ ...prev, redes: { ...(prev.redes || {}), [chave]: valor } }))
  const setMostrar = (chave, valor) => setBio(prev => ({ ...prev, mostrar: { ...(prev.mostrar || {}), [chave]: valor } }))
  // Abre a etapa e rola até o topo dela (no celular a etapa anterior fecha e a tela "pula")
  const abrir = (id) => {
    setAberta(id)
    setTimeout(() => document.getElementById(`bio-etapa-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }
  const alternar = (id) => (aberta === id ? setAberta(null) : abrir(id))

  // Ao mexer na mídia, "congela" a lista atual (inclui as fotos herdadas do site)
  const midias = cfg.midias.map(m => ({ tipo: m.tipo || tipoDaMidia(m.url), url: m.url }))
  const setMidias = (lista) => atualizar({ midias: lista })

  const mover = (i, d) => {
    const j = i + d
    if (j < 0 || j >= midias.length) return
    const novo = [...midias]
    ;[novo[i], novo[j]] = [novo[j], novo[i]]
    setMidias(novo)
  }

  const enviarArquivo = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const video = file.type.startsWith('video/')
    if (!video && !file.type.startsWith('image/')) { showToast('Escolha uma foto ou um vídeo', 'warning'); return }
    if (!video && file.size > MAX_FOTO) { showToast('Foto: máximo 3MB', 'warning'); return }
    if (video && file.size > MAX_VIDEO) { showToast('Vídeo: máximo 30MB. Para vídeos maiores, cole o link do YouTube.', 'warning'); return }
    if (midias.length >= MAX_MIDIAS) { showToast(`Máximo de ${MAX_MIDIAS} itens`, 'warning'); return }
    setEnviando(true)
    try {
      const ext = (file.name.split('.').pop() || (video ? 'mp4' : 'jpg')).toLowerCase()
      const nome = `${userId}/bio-${Date.now()}.${ext}`
      const { error } = await supabase.storage.from('logos').upload(nome, file, { upsert: false })
      if (error) throw error
      const { data } = supabase.storage.from('logos').getPublicUrl(nome)
      setMidias([...midias, { tipo: video ? 'video' : 'foto', url: data.publicUrl }])
    } catch (err) {
      showToast('Erro ao enviar: ' + err.message, 'error')
    } finally {
      setEnviando(false)
    }
  }

  const enviarCapa = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) { showToast('Escolha uma imagem', 'warning'); return }
    if (file.size > MAX_FOTO) { showToast('Capa: máximo 3MB', 'warning'); return }
    setEnviandoCapa(true)
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
      const nome = `${userId}/bio-capa-${Date.now()}.${ext}`
      const { error } = await supabase.storage.from('logos').upload(nome, file, { upsert: false })
      if (error) throw error
      const { data } = supabase.storage.from('logos').getPublicUrl(nome)
      atualizar({ capa: data.publicUrl })
    } catch (err) {
      showToast('Erro ao enviar a capa: ' + err.message, 'error')
    } finally {
      setEnviandoCapa(false)
    }
  }

  const adicionarYoutube = () => {
    const url = youtubeCampo.trim()
    if (!youtubeId(url)) { showToast('Cole um link válido do YouTube', 'warning'); return }
    if (midias.length >= MAX_MIDIAS) { showToast(`Máximo de ${MAX_MIDIAS} itens`, 'warning'); return }
    setMidias([...midias, { tipo: 'youtube', url }])
    setYoutubeCampo('')
  }

  const links = Array.isArray(bio.links) ? bio.links : []
  const setLink = (i, patch) => atualizar({ links: links.map((l, k) => (k === i ? { ...l, ...patch } : l)) })

  const salvar = async () => {
    setSalvando(true)
    try {
      const limpo = {
        ...bio,
        links: links.filter(linkValido)
      }
      if (slugMudou && slugLimpo) {
        const v = validarSlug(slugLimpo)
        if (!v.ok) { showToast(v.erro, 'warning'); abrir('publicar'); return }
      }
      if (noAr && !slugLimpo) { showToast('Defina o endereço antes de colocar a bio no ar', 'warning'); abrir('publicar'); return }
      const atualizacao = { bio_config: limpo }
      if (slugMudou) atualizacao.landing_slug = slugLimpo || null
      const { error } = await supabase.from('usuarios').update(atualizacao).eq('id', userId)
      if (error) {
        if (error.code === '23505' || /landing_slug/.test(error.message)) {
          showToast('Esse endereço já está em uso por outra conta. Escolha outro.', 'warning')
          abrir('publicar')
          return
        }
        if (error.code === '42703' || error.code === 'PGRST204' || /bio_config/.test(error.message)) {
          showToast('A coluna bio_config ainda não existe no banco. Rode o SQL sql-criar-bio-config.sql.', 'error')
        } else {
          throw error
        }
        return
      }
      setBio(limpo)
      setSalvo(JSON.stringify(limpo))
      if (slugMudou) setLinha(prev => ({ ...prev, landing_slug: slugLimpo || null }))
      showToast(noAr ? 'Bio salva e no ar!' : 'Bio salva!', 'success')
    } catch (err) {
      showToast('Erro ao salvar: ' + err.message, 'error')
    } finally {
      setSalvando(false)
    }
  }

  const copiarLink = async () => {
    try {
      await navigator.clipboard.writeText(linkBio)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 1500)
    } catch {
      window.prompt('Copie o link:', linkBio)
    }
  }

  const acoesLink = (
    <div className="bio-link__acoes">
      <Button variant="outline" size="sm" icon={copiado ? 'mdi:check' : 'mdi:content-copy'} onClick={copiarLink}>
        {copiado ? 'Copiado' : 'Copiar'}
      </Button>
      <Button as="a" href={linkBio} target="_blank" rel="noopener noreferrer" variant="outline" size="sm" icon="mdi:open-in-new">
        Abrir
      </Button>
    </div>
  )

  const telaDoCelular = (altura) => (
    <div className="bio-celular">
      <div className="bio-celular__tela" style={{ height: altura }}>
        <BioView empresa={empresa} bio={bio} preview />
      </div>
    </div>
  )

  // ---------- resumo do topo: no ar ou quanto falta ----------
  const resumoTopo = prontas.publicar ? (
    <div className="bio-topo bio-topo--no-ar">
      <div className="bio-topo__linha">
        <Badge variant="success" icon="mdi:circle-medium">No ar</Badge>
        <span className="bio-topo__texto">Cole este link na bio do Instagram</span>
      </div>
      <div className="bio-link">
        <span className="bio-link__url">{linkBio.replace(/^https?:\/\//, '')}</span>
        {acoesLink}
      </div>
    </div>
  ) : (
    <div className="bio-topo">
      <div className="bio-topo__linha">
        <span className="bio-topo__titulo">Monte sua bio em 4 passos</span>
        <span className="bio-topo__contagem">{totalProntas} de 4</span>
      </div>
      <div className="bio-progresso" aria-hidden="true">
        <div className="bio-progresso__barra" style={{ width: `${(totalProntas / 4) * 100}%` }} />
      </div>
    </div>
  )

  // ---------- etapa 1: aparência ----------
  const etapaAparencia = (
    <>
      <Rotulo titulo="Foto de capa" dica="A faixa no topo, atrás do logo. Foto deitada, até 3MB." />
      <button type="button" className={`bio-capa${cfg.capa ? '' : ' bio-capa--vazia'}`}
        onClick={() => capaRef.current?.click()} disabled={enviandoCapa}>
        {cfg.capa
          ? <img src={cfg.capa} alt="Capa da bio" />
          : (
            <span className="bio-capa__vazia">
              <Icon icon={enviandoCapa ? 'eos-icons:loading' : 'mdi:image-plus-outline'} width="28" />
              {enviandoCapa ? 'Enviando...' : 'Adicionar foto de capa'}
            </span>
          )}
        {cfg.capa && <span className="bio-capa__trocar">{enviandoCapa ? 'Enviando...' : 'Trocar foto'}</span>}
      </button>
      <input ref={capaRef} type="file" accept="image/*" onChange={enviarCapa} disabled={enviandoCapa} hidden />
      {(cfg.capa || ('capa' in bio && empresa.foto_capa_url && bio.capa !== empresa.foto_capa_url)) && (
        <div className="bio-capa__acoes">
          {cfg.capa && <Button variant="ghost" size="sm" onClick={() => atualizar({ capa: '' })}>Remover capa</Button>}
          {'capa' in bio && empresa.foto_capa_url && bio.capa !== empresa.foto_capa_url && (
            <Button variant="ghost" size="sm" onClick={() => atualizar({ capa: empresa.foto_capa_url })}>Usar a capa do site</Button>
          )}
        </div>
      )}

      <Rotulo titulo="Cores" dica="Fundo, botão e texto já combinam entre si." />
      <div className="bio-temas">
        {temas.map(t => {
          const ativo = temaAtual.id === t.id
          return (
            <button key={t.id} type="button" onClick={() => atualizar({ tema: t.id })} aria-pressed={ativo}
              className={`bio-tema${ativo ? ' bio-tema--ativo' : ''}`}>
              <span className="bio-tema__bola" style={{ background: `linear-gradient(135deg, ${t.fundo[0]} 0%, ${t.fundo[1]} 100%)` }}>
                <span className="bio-tema__destaque" style={{ backgroundColor: t.destaque }} />
              </span>
              <span className="bio-tema__nome">{t.nome}</span>
            </button>
          )
        })}
      </div>

      <Rotulo titulo="Letra" dica="Vale para a página toda: nome, frase e botões." />
      <Chips aria-label="Letra" className="bio-fontes" value={fonteAtual.id} onChange={(v) => atualizar({ fonte: v })}
        items={FONTES_BIO.map(f => ({ value: f.id, label: <span style={{ fontFamily: f.stack, fontSize: '16px' }}>{f.label}</span> }))} />

      <Textarea label="Frase da bio" value={cfg.frase} maxLength={140} rows={3} showCounter
        onChange={(e) => atualizar({ frase: e.target.value })}
        placeholder="Ex.: Aulas de muay thai para todos os níveis" />
    </>
  )

  // ---------- etapa 2: botões ----------
  const etapaBotoes = (
    <>
      <Rotulo titulo="Botões principais" dica="Ligue os que devem aparecer na sua bio." />
      <div className="bio-botoes">
        {!premium ? (
          <LinhaBotao
            nome={<>Agendar aula <Badge variant="warning" size="sm">Premium</Badge></>}
            dica="O aluno marca a aula experimental direto da bio e já cai na sua agenda.">
            <Button variant="outline" size="sm" onClick={() => navigate('/app/configuracao?aba=assinatura')}>Ver planos</Button>
          </LinhaBotao>
        ) : empresa.agendamento_ativo && empresa.agendamento_slug ? (
          <LinhaBotao nome="Agendar aula" dica="Abre o seu agendamento online.">
            <Switch checked={cfg.mostrar.agendar} onChange={(e) => setMostrar('agendar', e.target.checked)} aria-label="Mostrar Agendar aula" />
          </LinhaBotao>
        ) : (
          <LinhaBotao nome="Agendar aula" dica="Ative o agendamento online para mostrar este botão.">
            {onIrParaAgendamento && <Button variant="outline" size="sm" onClick={onIrParaAgendamento}>Ativar</Button>}
          </LinhaBotao>
        )}
        {lojaAtiva ? (
          <LinhaBotao nome="Loja e matrícula" dica="Abre a sua loja para o aluno se matricular.">
            <Switch checked={cfg.mostrar.loja} onChange={(e) => setMostrar('loja', e.target.checked)} aria-label="Mostrar Loja e matrícula" />
          </LinhaBotao>
        ) : (
          <LinhaBotao nome="Loja e matrícula" dica="Coloque sua loja no ar para mostrar este botão.">
            <Button variant="outline" size="sm" onClick={() => navigate('/app/marketing?aba=loja')}>Abrir Loja</Button>
          </LinhaBotao>
        )}
        <LinhaBotao nome="WhatsApp" dica={empresa.telefone ? 'Abre uma conversa com você.' : 'Cadastre o telefone em Dados da Empresa.'}>
          <Switch checked={cfg.mostrar.whatsapp} onChange={(e) => setMostrar('whatsapp', e.target.checked)} aria-label="Mostrar WhatsApp" />
        </LinhaBotao>
        <LinhaBotao nome="Como chegar" dica={empresa.endereco_completo ? 'Abre o seu endereço no mapa.' : 'Cadastre o endereço em Dados da Empresa.'}>
          <Switch checked={cfg.mostrar.mapa} onChange={(e) => setMostrar('mapa', e.target.checked)} aria-label="Mostrar Como chegar" />
        </LinhaBotao>
      </div>

      <Rotulo titulo="Redes sociais" dica="Deixe em branco para esconder." />
      <div className="bio-redes">
        {REDES.map(([chave, icone, nome, ph]) => (
          <Input key={chave} icon={icone} value={cfg.redes[chave]} onChange={(e) => setRede(chave, e.target.value)}
            placeholder={ph} aria-label={nome} />
        ))}
      </div>

      <Rotulo titulo="Seus botões" dica={`Ex.: "Grupo do WhatsApp", "Tabela de preços". Até ${MAX_LINKS}, aparecem depois dos principais.`} />
      {links.map((l, i) => (
        <div key={i} className="bio-meu-botao">
          <Input value={l.titulo || ''} onChange={(e) => setLink(i, { titulo: e.target.value })} placeholder="Texto do botão" maxLength={30} aria-label="Texto do botão" />
          <Input value={l.url || ''} onChange={(e) => setLink(i, { url: e.target.value })} placeholder="https://..." aria-label="Link do botão" />
          <Button variant="ghost" icon="mdi:close" iconOnly aria-label="Remover botão"
            onClick={() => atualizar({ links: links.filter((_, k) => k !== i) })} />
        </div>
      ))}
      {links.length < MAX_LINKS && (
        <Button variant="outline" size="sm" icon="mdi:plus" onClick={() => atualizar({ links: [...links, { titulo: '', url: '' }] })}>
          Adicionar botão
        </Button>
      )}
    </>
  )

  // ---------- etapa 3: fotos e vídeos ----------
  const etapaFotos = (
    <>
      <p className="bio-texto">Aparecem num carrossel no fim da página, nesta ordem. Até {MAX_MIDIAS}. Foto até 3MB, vídeo até 30MB.</p>
      <div className="bio-midias">
        {midias.map((m, i) => {
          const yt = m.tipo === 'youtube' ? youtubeId(m.url) : null
          return (
            <div key={m.url + i} className="bio-midia">
              {m.tipo === 'foto' && <img src={m.url} alt="" />}
              {m.tipo === 'video' && <video src={m.url} preload="metadata" muted />}
              {yt && <img src={`https://img.youtube.com/vi/${yt}/hqdefault.jpg`} alt="" />}
              {m.tipo !== 'foto' && (
                <span className="bio-midia__tipo">
                  <Icon icon={m.tipo === 'youtube' ? 'mdi:youtube' : 'mdi:play'} width="12" /> {m.tipo === 'youtube' ? 'YouTube' : 'Vídeo'}
                </span>
              )}
              <button type="button" className="bio-midia__remover" onClick={() => setMidias(midias.filter((_, k) => k !== i))} aria-label="Remover">
                <Icon icon="mdi:close" width="14" />
              </button>
              <div className="bio-midia__mover">
                <button type="button" disabled={i === 0} onClick={() => mover(i, -1)} aria-label="Mover para trás"><Icon icon="mdi:chevron-left" width="22" /></button>
                <button type="button" disabled={i === midias.length - 1} onClick={() => mover(i, 1)} aria-label="Mover para frente"><Icon icon="mdi:chevron-right" width="22" /></button>
              </div>
            </div>
          )
        })}
        {midias.length < MAX_MIDIAS && (
          <button type="button" className="bio-midia bio-midia--nova" onClick={() => midiaRef.current?.click()} disabled={enviando}>
            <Icon icon={enviando ? 'eos-icons:loading' : 'mdi:plus'} width="26" />
            <span>{enviando ? 'Enviando...' : 'Foto ou vídeo'}</span>
          </button>
        )}
      </div>
      <input ref={midiaRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime" onChange={enviarArquivo} disabled={enviando} hidden />
      <div className="bio-youtube">
        <Input icon="mdi:youtube" value={youtubeCampo} onChange={(e) => setYoutubeCampo(e.target.value)}
          placeholder="Link do YouTube" aria-label="Link do YouTube"
          onKeyDown={(e) => { if (e.key === 'Enter') adicionarYoutube() }} />
        <Button variant="outline" onClick={adicionarYoutube} disabled={!youtubeCampo.trim()}>Adicionar</Button>
      </div>
    </>
  )

  // ---------- etapa 4: publicar ----------
  const sugestao = !slugCampo && !slugSalvo && slugificar(empresa.nome_empresa).length >= 3
  const etapaPublicar = (
    <>
      <Input label="Endereço da sua bio" prefix={`${window.location.host}/`} value={slugCampo} maxLength={40}
        placeholder="nome-da-sua-academia"
        onChange={(e) => setSlugCampo(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
        error={avisoSlug && !avisoSlug.ok ? avisoSlug.erro : undefined} />
      {sugestao && (
        <Button variant="ghost" size="sm" className="bio-sugerir" onClick={() => setSlugCampo(slugificar(empresa.nome_empresa))}>
          Usar "{slugificar(empresa.nome_empresa)}"
        </Button>
      )}
      {slugSalvo && slugMudou && (
        <Alert variant="warning">Trocar o endereço faz os links que você já divulgou pararem de funcionar.</Alert>
      )}

      <div className="bio-no-ar">
        <Switch checked={noAr} onChange={(e) => atualizar({ publicada: e.target.checked })} labelPosition="left"
          label="Bio no ar" description="Qualquer pessoa com o link consegue abrir." />
      </div>

      {slugSalvo && noAr && !slugMudou && !alterado && (
        <div className="bio-link bio-link--caixa">
          <span className="bio-link__url">{linkBio.replace(/^https?:\/\//, '')}</span>
          {acoesLink}
        </div>
      )}
      {alterado && (
        <Alert variant="info">Clique em <strong>Salvar bio</strong> para valer.</Alert>
      )}
      {!alterado && slugSalvo && !noAr && (
        <Alert variant="neutral">Fora do ar: o link ainda não abre. Ligue <strong>Bio no ar</strong> e salve.</Alert>
      )}
    </>
  )

  const nomeEtapas = [
    {
      id: 'aparencia', titulo: 'Aparência', etapa: etapaAparencia,
      resumo: `${temaAtual.nome} · ${fonteAtual.label}${cfg.capa ? '' : ' · sem capa'}${cfg.frase.trim() ? '' : ' · sem frase'}`
    },
    {
      id: 'botoes', titulo: 'Botões', etapa: etapaBotoes,
      resumo: qtdBotoes ? `${qtdBotoes} ${qtdBotoes === 1 ? 'botão' : 'botões'} na bio` : 'Nenhum botão ligado'
    },
    {
      id: 'fotos', titulo: 'Fotos e vídeos', etapa: etapaFotos, opcional: true,
      resumo: midias.length ? `${midias.length} de ${MAX_MIDIAS}` : 'Nenhuma ainda'
    },
    {
      id: 'publicar', titulo: 'Publicar', etapa: etapaPublicar,
      resumo: prontas.publicar ? `No ar em ${window.location.host}/${slugSalvo}` : (slugSalvo ? 'Fora do ar' : 'Escolha o endereço e coloque no ar')
    }
  ]

  const formulario = (
    <div className="bio-form">
      {resumoTopo}
      {nomeEtapas.map((e, i) => (
        <Etapa key={e.id} id={e.id} numero={i + 1} titulo={e.titulo} resumo={e.resumo} opcional={e.opcional}
          pronta={prontas[e.id]} aberta={aberta === e.id} onToggle={() => alternar(e.id)}
          proxima={nomeEtapas[i + 1]?.titulo} onContinuar={() => abrir(nomeEtapas[i + 1].id)}>
          {e.etapa}
        </Etapa>
      ))}

      <div className="bio-barra">
        {alterado && <span className="bio-barra__aviso">Alterações não salvas</span>}
        <div className="bio-barra__botoes">
          {mobile && (
            <Button variant="outline" icon="mdi:cellphone" onClick={() => setPreviewAberto(true)}>Ver prévia</Button>
          )}
          <Button variant="primary" onClick={salvar} disabled={!alterado} loading={salvando}>Salvar bio</Button>
        </div>
      </div>
    </div>
  )

  if (mobile) {
    return (
      <div className="bio-ed">
        {formulario}
        <Modal isOpen={previewAberto} onClose={() => setPreviewAberto(false)} title="Prévia da bio" size="fullscreen">
          <Modal.Body padding="tight">
            {telaDoCelular('calc(92dvh - 120px)')}
          </Modal.Body>
        </Modal>
      </div>
    )
  }

  return (
    <div className="bio-ed bio-ed--lado">
      {formulario}
      <aside className="bio-previa">
        <div className="bio-previa__titulo">Prévia</div>
        {telaDoCelular('min(640px, calc(100vh - 190px))')}
      </aside>
    </div>
  )
}
