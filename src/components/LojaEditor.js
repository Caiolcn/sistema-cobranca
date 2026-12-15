import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import { showToast } from '../Toast'
import { useUser } from '../contexts/UserContext'
import useWindowSize from '../hooks/useWindowSize'
import { useUserPlan } from '../hooks/useUserPlan'
import { FONTES_BIO, carregarFontesBio } from '../data/bioTemas'
import Tabs from '../design-system/components/Tabs'
import Button from '../design-system/components/Button'
import Badge from '../design-system/components/Badge'
import Chips from '../design-system/components/Chips'
import Input from '../design-system/components/Input'
import Textarea from '../design-system/components/Textarea'
import Modal from '../design-system/components/Modal'
import EmptyState from '../design-system/components/EmptyState'
import { LojaView } from '../pages/loja/LojaVitrine'
import { montarEmpresaPreview, montarSecoesPreview, PASSOS_PADRAO, temasDaLoja } from '../pages/loja/lojaTema'
import LojaWizard from './loja/LojaWizard'
import LojaProdutos from './loja/LojaProdutos'
import LojaPedidos from './loja/LojaPedidos'
import LojaLink from './loja/LojaLink'
import {
  Bloco, Chave, PRECO_ADDON, copiar, linkLoja,
  normalizarCfg, produtosVisiveis, SELECT_PRODUTO, erroDeSchema, MSG_SQL
} from './loja/lojaUtil'
import './BioEditor.css'
import './LojaEditor.css'

// Editor da Loja (Marketing › Loja) — lado do gestor do Mensalli Vendas.
// Mesma estrutura do BioEditor: formulário à esquerda, preview da vitrine à
// direita na moldura de celular (no mobile vira "Ver como fica").
//
// O que salva na hora: Produtos (loja_produtos) e ações em Pedidos (loja_pedidos).
// O que salva na barra "Salvar": tudo de Configurar (usuarios.loja_config + loja_ativa).

const CAMPOS_USUARIO = 'nome_empresa, logo_url, telefone, landing_cor_primaria, landing_foto_capa_url, landing_descricao, landing_hero_subtitulo, instagram_url, bio_config, loja_config, loja_ativa, agendamento_slug, agendamento_ativo, plano, asaas_api_key, modo_integracao, endereco, numero, bairro, cidade, estado, landing_ativo, landing_galeria, landing_faq, landing_depoimentos_manuais, landing_cta_final_titulo, landing_cta_final_subtitulo'

// Menu dentro da tela: sem ícone (ícone só no menu do topo)
const SUB_ABAS = [
  { value: 'produtos', label: 'Produtos' },
  { value: 'pedidos', label: 'Pedidos' },
  { value: 'configurar', label: 'Configurar' }
]

const Carregando = () => <div className="bio-carregando">Carregando...</div>

// Uma pendência do topo: o que falta, por que importa e o botão que resolve
function Pendencia({ aviso, texto, detalhe, acao }) {
  return (
    <div className="loja-pendencia">
      <Icon icon={aviso ? 'mdi:alert-circle-outline' : 'mdi:close-circle-outline'} width="20"
        className={`loja-pendencia__icone${aviso ? ' loja-pendencia__icone--aviso' : ''}`} />
      <div className="loja-pendencia__textos">
        <div className="loja-pendencia__titulo">{texto}</div>
        {detalhe && <div className="loja-pendencia__detalhe">{detalhe}</div>}
      </div>
      {acao}
    </div>
  )
}

// WhatsApp do Mensalli (mesmo número de Ajuda e Minha Assinatura)
const WHATSAPP_MENSALLI = '5562981618862'
const linkAtivarAddon = (nomeEmpresa) =>
  `https://wa.me/${WHATSAPP_MENSALLI}?text=${encodeURIComponent(`Quero ativar o Mensalli Vendas${nomeEmpresa ? ` na conta ${nomeEmpresa}` : ''}.`)}`

export default function LojaEditor({ onIrParaAssinatura, onIrParaIntegracoes }) {
  const { userId, nomeEmpresa, telefoneEmpresa, refreshExtras, isAdmin, adminViewingAs } = useUser()
  const { isLocked, hasAddon, loading: planoCarregando } = useUserPlan()
  const { width } = useWindowSize()
  const mobile = width < 980

  const [loading, setLoading] = useState(true)
  const [linha, setLinha] = useState(null)              // linha de usuarios
  const [produtos, setProdutos] = useState([])
  const [planos, setPlanos] = useState([])
  const [modalidades, setModalidades] = useState([])
  const [contratos, setContratos] = useState([])
  const [zapConectado, setZapConectado] = useState(true)
  const [cfg, setCfg] = useState(normalizarCfg(null))   // loja_config em edição
  const [noAr, setNoAr] = useState(false)               // loja_ativa em edição
  const [salvo, setSalvo] = useState('')                // JSON do que está salvo
  const [salvando, setSalvando] = useState(false)
  const [wizard, setWizard] = useState(false)
  const [subAba, setSubAba] = useState('produtos')
  const [previewAberto, setPreviewAberto] = useState(false)
  const [previewTelaCheia, setPreviewTelaCheia] = useState(false)
  const [copiado, setCopiado] = useState(false)
  const [pendenciasAbertas, setPendenciasAbertas] = useState(false)   // o que falta: fechado; o link fica sempre à vista
  const gerandoSlug = useRef(false)

  const temAddon = hasAddon('vendas')
  const visualizandoCliente = isAdmin && !!adminViewingAs
  const podeUpload = !visualizandoCliente

  useEffect(() => { carregarFontesBio(FONTES_BIO.map(f => f.id)) }, [])

  const carregar = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    const [rUsuario, rProdutos, rPlanos, rModalidades, rContratos, rZap] = await Promise.all([
      supabase.from('usuarios').select(CAMPOS_USUARIO).eq('id', userId).single(),
      supabase.from('loja_produtos').select(SELECT_PRODUTO).eq('user_id', userId).order('ordem', { ascending: true }).order('created_at', { ascending: true }),
      supabase.from('planos').select('id, nome, valor, descricao, ativo, ciclo_cobranca, tipo, numero_aulas').eq('user_id', userId).eq('ativo', true).order('nome'),
      supabase.from('modalidades').select('id, nome, cor').eq('user_id', userId).order('nome'),
      supabase.from('contratos_templates').select('id, titulo, ativo').eq('user_id', userId).eq('ativo', true).order('titulo'),
      supabase.from('mensallizap').select('id').eq('user_id', userId).eq('conectado', true).limit(1)
    ])
    if (rUsuario.error || rProdutos.error) {
      const e = rUsuario.error || rProdutos.error
      showToast(erroDeSchema(e) ? MSG_SQL : 'Erro ao carregar a loja: ' + e.message, 'error')
    }
    if (rUsuario.data) {
      setLinha(rUsuario.data)
      const inicial = normalizarCfg(rUsuario.data.loja_config)
      setCfg(inicial)
      setNoAr(!!rUsuario.data.loja_ativa)
      setSalvo(JSON.stringify({ cfg: inicial, noAr: !!rUsuario.data.loja_ativa }))
    }
    const lista = rProdutos.data || []
    setProdutos(lista)
    setWizard(!rProdutos.error && lista.length === 0)
    setPlanos(rPlanos.data || [])
    setModalidades(rModalidades.data || [])
    setContratos(rContratos.data || [])
    setZapConectado((rZap.data || []).length > 0)
    setLoading(false)
  }, [userId])

  useEffect(() => { carregar() }, [carregar])

  // Endereço público: nasce aqui se a conta ainda não tem (igual LinkPortalConta)
  useEffect(() => {
    if (!linha || linha.agendamento_slug || !temAddon || gerandoSlug.current || !userId) return
    gerandoSlug.current = true
    ;(async () => {
      try {
        const { data: gerado, error } = await supabase.rpc('gerar_agendamento_slug', { nome_empresa: linha.nome_empresa || nomeEmpresa || 'academia' })
        if (error || !gerado) throw error || new Error('slug vazio')
        const { error: erroUpd } = await supabase.from('usuarios').update({ agendamento_slug: gerado }).eq('id', userId)
        if (erroUpd) throw erroUpd
        setLinha(prev => ({ ...prev, agendamento_slug: gerado }))
      } catch (e) {
        console.error('Erro ao gerar endereço da loja:', e)
        showToast('Não foi possível gerar o endereço da loja agora.', 'error')
      } finally {
        gerandoSlug.current = false
      }
    })()
  }, [linha, temAddon, userId, nomeEmpresa])

  // ---------- derivados ----------
  const asaasOk = !!(linha && linha.asaas_api_key && linha.modo_integracao === 'asaas')
  const slug = linha?.agendamento_slug || ''
  const temItemAtivo = produtos.some(p => p.ativo)
  const alterado = JSON.stringify({ cfg, noAr }) !== salvo
  const premiumComAgendamento = !!linha && String(linha.plano || '').toLowerCase() === 'premium' && !!linha.agendamento_ativo

  const empresaPreview = useMemo(() => {
    if (!linha) return null
    try {
      return montarEmpresaPreview({ userRow: { ...linha, loja_config: cfg, loja_ativa: noAr }, bioConfig: linha.bio_config, lojaConfig: cfg })
    } catch (e) {
      console.error('Erro ao montar preview da loja:', e)
      return null
    }
  }, [linha, cfg, noAr])
  const produtosPreview = useMemo(() => produtosVisiveis(produtos), [produtos])
  const secoesPreview = useMemo(() => {
    if (!linha) return {}
    try { return montarSecoesPreview(linha, cfg) } catch { return {} }
  }, [linha, cfg])

  const setCfgCampo = (patch) => setCfg(prev => ({ ...prev, ...patch }))
  const setSecoes = (patch) => setCfg(prev => ({ ...prev, secoes: { ...prev.secoes, ...patch } }))
  const setRetirada = (patch) => setCfg(prev => ({ ...prev, retirada: { ...prev.retirada, ...patch } }))
  const setAparencia = (patch) => setCfg(prev => ({ ...prev, aparencia: { ...prev.aparencia, ...patch } }))

  const salvar = async () => {
    if (noAr && !asaasOk) { showToast('Conecte o Asaas antes de colocar a loja no ar.', 'warning'); return }
    if (noAr && !slug) { showToast('O endereço da loja ainda está sendo gerado. Tente de novo em instantes.', 'warning'); return }
    setSalvando(true)
    try {
      const limpo = {
        ...cfg,
        titulo: cfg.titulo.trim(),
        frase: cfg.frase.trim(),
        boas_vindas: '',   // campo retirado do editor: a confirmação já vai pelo WhatsApp (template Loja - Compra Confirmada)
        suporte_whatsapp: '',   // campo retirado: a loja usa sempre o WhatsApp da conta (usuarios.telefone)
        retirada: { ...cfg.retirada, endereco: (cfg.retirada.endereco || '').trim(), horario: (cfg.retirada.horario || '').trim() }
      }
      const mudouAr = noAr !== !!linha.loja_ativa
      const atualizacao = { loja_config: limpo }
      if (mudouAr) atualizacao.loja_ativa = noAr
      const { error } = await supabase.from('usuarios').update(atualizacao).eq('id', userId)
      if (error) {
        if (erroDeSchema(error)) { showToast(MSG_SQL, 'error'); return }
        throw error
      }
      setCfg(limpo)
      setLinha(prev => ({ ...prev, loja_config: limpo, loja_ativa: noAr }))
      setSalvo(JSON.stringify({ cfg: limpo, noAr }))
      if (mudouAr) refreshExtras()
      showToast(noAr ? 'Loja salva e no ar!' : 'Loja salva!', 'success')
    } catch (err) {
      showToast('Erro ao salvar: ' + err.message, 'error')
    } finally {
      setSalvando(false)
    }
  }


  const copiarLink = async () => {
    await copiar(linkLoja(slug))
    setCopiado(true)
    setTimeout(() => setCopiado(false), 1500)
  }

  // ---------- gates ----------
  if (planoCarregando) return <Carregando />

  // Loja exige Pro ou Premium (gateLoja na edge aplica a mesma regra)
  if (isLocked('pro')) {
    return (
      <div className="bio-bloqueado">
        <EmptyState
          variant="forbidden"
          icon="mdi:lock-outline"
          title="Mensalli Vendas"
          description="Sua loja online para vender planos, pacotes, produtos e eventos. Disponível a partir do plano Pro."
          action={<Button variant="primary" onClick={onIrParaAssinatura}>Ver planos</Button>}
        />
      </div>
    )
  }

  if (!temAddon) {
    return (
      <div className="loja-addon">
        <div className="loja-addon__cartao">
          <span className="loja-addon__icone" aria-hidden="true"><Icon icon="mdi:storefront-outline" width="34" /></span>
          <h2 className="loja-addon__titulo">Mensalli Vendas</h2>
          <p className="loja-addon__texto">
            Sua página para vender planos e produtos 24h por dia. O aluno escolhe, se cadastra, paga e agenda sozinho. Sem comissão sobre vendas.
          </p>
          <div className="loja-addon__preco">{PRECO_ADDON}</div>
          <div className="loja-addon__nota">Add-on do seu plano. Cancele quando quiser.</div>
          {/* A ativação é feita pela equipe do Mensalli pelo WhatsApp (cobrança por Pix e
              liberação na conta). O checkout do add-on dentro do app fica para depois. */}
          <Button variant="whatsapp" size="lg" icon="mdi:whatsapp" onClick={() => window.open(linkAtivarAddon(nomeEmpresa), '_blank', 'noopener')}>
            Ativar Mensalli Vendas
          </Button>
          <div className="loja-addon__nota">Abre uma conversa com a nossa equipe. A gente ativa na hora.</div>
        </div>
        <div className="loja-addon__inclui">
          <div className="loja-addon__inclui-titulo">O que inclui</div>
          {[
            ['Planos e pacotes', 'O aluno paga pelo Pix ou cartão, já vira cliente ativo com mensalidade e escolhe a turma na hora.'],
            ['Produtos e eventos', 'Uniforme, suplemento, campeonato, aulão. Com variações, estoque, vagas e retirada presencial.'],
            ['Um link só', 'Vitrine com a sua cara, no mesmo endereço do agendamento. Entra na bio com um clique.']
          ].map(([t, d]) => (
            <div key={t} className="bio-botao">
              <div className="bio-botao__textos">
                <div className="bio-botao__nome">{t}</div>
                <div className="bio-botao__dica">{d}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (loading || !linha) return <Carregando />

  const temas = temasDaLoja()
  // compat: config antiga guardava 'marca' + estilo 'claro' para a loja clara
  const temaAtual = (!cfg.aparencia.tema || cfg.aparencia.tema === 'claro' || (cfg.aparencia.tema === 'marca' && cfg.aparencia.estilo === 'claro' && cfg.aparencia.herdar_bio !== true)) ? 'claro' : cfg.aparencia.tema
  const fonteAtual = cfg.aparencia.fonte || 'inter'

  // ---------- topo: no ar / fora do ar + o que falta ----------
  const noArSalvo = !!linha.loja_ativa
  const bloqueios = !asaasOk || !slug || !temItemAtivo
  const pendencias = []
  if (!asaasOk) pendencias.push(
    <Pendencia key="asaas" texto="Conectar o Asaas" detalhe="É por ele que o aluno paga. Sem Asaas a loja não vai ao ar."
      acao={onIrParaIntegracoes && <Button variant="outline" size="sm" onClick={onIrParaIntegracoes}>Conectar</Button>} />
  )
  if (!slug) pendencias.push(<Pendencia key="slug" texto="Gerando o endereço da loja..." />)
  if (!temItemAtivo) pendencias.push(
    <Pendencia key="item" texto="Deixar pelo menos 1 item visível" detalhe="Adicione ou ligue um plano, produto ou evento em Produtos."
      acao={!wizard && subAba !== 'produtos' && <Button variant="outline" size="sm" onClick={() => setSubAba('produtos')}>Ver produtos</Button>} />
  )
  if (!zapConectado) pendencias.push(
    <Pendencia key="zap" aviso texto="Conectar o WhatsApp" detalhe="Sem ele a confirmação de compra e o contrato não chegam ao aluno. A venda continua funcionando." />
  )
  const textoTopo = noArSalvo
    ? 'Mande o link para os alunos'
    : (bloqueios ? 'Falta pouco para a loja funcionar' : 'Tudo pronto. Coloque no ar em Configurar › Publicação.')

  const topo = (
    <div className={`bio-topo loja-topo${noArSalvo && !bloqueios ? ' bio-topo--no-ar' : ''}`}>
      <div className="bio-topo__linha">
        <Badge variant={noArSalvo ? 'success' : 'default'} icon="mdi:circle-medium">{noArSalvo ? 'No ar' : 'Fora do ar'}</Badge>
        <span className="bio-topo__texto">{textoTopo}</span>
        {visualizandoCliente && <span className="bio-topo__texto">· vendo como cliente</span>}
      </div>
      {noArSalvo && slug && (
        <div className="bio-link">
          <span className="bio-link__url">{linkLoja(slug).replace(/^https?:\/\//, '')}</span>
          <div className="bio-link__acoes">
            <Button variant="outline" size="sm" icon={copiado ? 'mdi:check' : 'mdi:content-copy'} onClick={copiarLink}>
              {copiado ? 'Copiado' : 'Copiar'}
            </Button>
            <Button as="a" href={linkLoja(slug)} target="_blank" rel="noopener noreferrer" variant="outline" size="sm" icon="mdi:open-in-new">
              Abrir
            </Button>
          </div>
        </div>
      )}
      {pendencias.length > 0 && (
        <div className="loja-pendencias">
          <button type="button" className="loja-pendencias__resumo" onClick={() => setPendenciasAbertas(v => !v)} aria-expanded={pendenciasAbertas}>
            <Icon icon={bloqueios ? 'mdi:close-circle-outline' : 'mdi:alert-circle-outline'} width="18"
              className={`loja-pendencia__icone${bloqueios ? '' : ' loja-pendencia__icone--aviso'}`} />
            <span className="loja-pendencias__texto">
              {pendencias.length === 1 ? 'Falta 1 coisa' : `Faltam ${pendencias.length} coisas`}
            </span>
            <span className="loja-pendencias__ver">{pendenciasAbertas ? 'Esconder' : 'Ver'}</span>
            <Icon icon="mdi:chevron-down" width="20" className={`loja-pendencias__seta${pendenciasAbertas ? ' loja-pendencias__seta--aberta' : ''}`} />
          </button>
          {pendenciasAbertas && pendencias}
        </div>
      )}
    </div>
  )

  // ---------- sub-aba Configurar ----------
  const qtdSecoes = ['como_funciona', 'resultados', 'depoimentos', 'horarios', 'faq', 'sobre', 'chamada_final'].filter(k => cfg.secoes[k]).length + (premiumComAgendamento && cfg.mostrar_experimental ? 1 : 0)
  const totalSecoes = 7 + (premiumComAgendamento ? 1 : 0)

  const configurar = (
    <div className="loja-config">
      <Bloco nome="Publicação" colapsavel abertoInicial={!linha.loja_ativa} resumo={noAr ? 'No ar' : 'Fora do ar'}>
        <div className="bio-no-ar">
          <Chave ligado={noAr} disabled={!asaasOk} onChange={setNoAr} descricao="Qualquer pessoa com o link consegue comprar">
            Loja no ar
          </Chave>
        </div>
        {!asaasOk && (
          <p className="bio-texto">Conecte o Asaas em Configurações › Recebimentos para liberar esta chave: é por ele que a loja recebe os pagamentos.</p>
        )}
        {noAr !== !!linha.loja_ativa && (
          <p className="loja-aviso">Toque em <strong>Salvar loja</strong> para {noAr ? 'publicar' : 'tirar do ar'}.</p>
        )}
        <LojaLink slug={slug} nomeEmpresa={linha.nome_empresa || nomeEmpresa} noAr={!!linha.loja_ativa} />
      </Bloco>

      <Bloco nome="Aparência" colapsavel resumo={(temas.find(t => t.id === temaAtual)?.nome || 'Loja clara') + ' · ' + (FONTES_BIO.find(f => f.id === fonteAtual)?.label || 'Inter')}>
        <Rotulo titulo="Cores" dica={'"Loja clara" é o fundo branco com botões escuros. As outras pintam a página inteira, como no link na bio.'} />
        <div className="bio-temas">
          {temas.map(t => {
            const ativo = temaAtual === t.id
            return (
              <button key={t.id} type="button" aria-pressed={ativo} className={`bio-tema${ativo ? ' bio-tema--ativo' : ''}`}
                onClick={() => setAparencia({ tema: t.id, estilo: t.id === 'claro' ? 'claro' : 'tema', herdar_bio: false })}>
                <span className={`bio-tema__bola${t.claro ? ' loja-tema--claro' : ''}`} style={{ background: `linear-gradient(135deg, ${t.fundo[0]} 0%, ${t.fundo[1]} 100%)` }}>
                  <span className="bio-tema__destaque" style={{ backgroundColor: t.destaque }} />
                </span>
                <span className="bio-tema__nome">{t.nome}</span>
              </button>
            )
          })}
        </div>
        <Rotulo titulo="Letra" dica="Vale para a página toda." />
        <Chips aria-label="Letra" className="bio-fontes" value={fonteAtual} onChange={(v) => setAparencia({ fonte: v })}
          items={FONTES_BIO.map(f => ({ value: f.id, label: <span style={{ fontFamily: f.stack, fontSize: '16px' }}>{f.label}</span> }))} />
      </Bloco>

      <Bloco nome="Seções da página" colapsavel resumo={`${qtdSecoes} de ${totalSecoes} ligadas`}>
        <p className="bio-texto">Na ordem em que aparecem na página. Capa e itens à venda são fixos; as demais você liga e desliga. Seção sem conteúdo fica oculta.</p>
        <div className="bio-botoes">
          <div className="loja-secao">
            <div className="bio-botao__nome">Capa <span className="bio-etapa__opcional">sempre aparece</span></div>
            <div className="bio-botao__dica">Logo e foto de capa vêm da bio. Aqui só o título e a frase.</div>
            <div className="loja-secao__campos">
              <Input value={cfg.titulo} maxLength={60} onChange={(e) => setCfgCampo({ titulo: e.target.value })} placeholder={`Título · padrão: ${linha.nome_empresa || 'nome da academia'}`} aria-label="Título da capa" />
              <Input value={cfg.frase} maxLength={120} onChange={(e) => setCfgCampo({ frase: e.target.value })} placeholder="Frase curta. Ex.: Planos, pacotes e produtos oficiais" aria-label="Frase da capa" />
            </div>
          </div>
          <SecaoToggle ligado={cfg.secoes.como_funciona} onChange={(v) => setSecoes({ como_funciona: v })} nome="Como funciona" sub="Três passos curtos. Deixe em branco para usar o texto padrão.">
            {[0, 1, 2].map(i => (
              <Input key={i} value={cfg.secoes.passos[i] || ''} maxLength={80} placeholder={PASSOS_PADRAO[i]} aria-label={`Passo ${i + 1}`}
                onChange={(e) => setSecoes({ passos: cfg.secoes.passos.map((p, j) => (j === i ? e.target.value : p)) })} />
            ))}
          </SecaoToggle>
          <SecaoToggle ligado={cfg.secoes.resultados} onChange={(v) => setSecoes({ resultados: v })} nome="Nosso espaço" sub={`Carrossel com as fotos da sua bio${secoesPreview.galeria?.length ? ` (${secoesPreview.galeria.length} fotos)` : ' — adicione fotos em Marketing › Bio para ativar'}.`} />
          <SecaoToggle ligado={cfg.secoes.depoimentos} onChange={(v) => setSecoes({ depoimentos: v })} nome="Depoimentos" sub="Notas 9 e 10 do NPS entram sozinhas. Você pode somar até três depoimentos próprios.">
            <ListaEditavel
              itens={cfg.secoes.depoimentos_manuais} max={3} onChange={(lista) => setSecoes({ depoimentos_manuais: lista })}
              novo={() => ({ nome: '', texto: '' })} rotuloAdicionar="Adicionar depoimento"
              render={(d, atualizar) => (
                <>
                  <Input value={d.nome} maxLength={60} placeholder="Nome do aluno" aria-label="Nome do aluno" onChange={(e) => atualizar({ nome: e.target.value })} />
                  <Textarea value={d.texto} maxLength={240} rows={2} placeholder="O que ele disse" aria-label="Depoimento" onChange={(e) => atualizar({ texto: e.target.value })} />
                </>
              )} />
          </SecaoToggle>
          <SecaoToggle ligado={cfg.secoes.horarios} onChange={(v) => setSecoes({ horarios: v })} nome="Horários" sub="Grade da semana, direto da sua Agenda." />
          <SecaoToggle ligado={cfg.secoes.faq} onChange={(v) => setSecoes({ faq: v })} nome="Dúvidas frequentes" sub="Até seis perguntas. Se já tinha FAQ no site antigo, ele é usado enquanto esta lista estiver vazia.">
            <ListaEditavel
              itens={cfg.secoes.faq_itens} max={6} onChange={(lista) => setSecoes({ faq_itens: lista })}
              novo={() => ({ pergunta: '', resposta: '' })} rotuloAdicionar="Adicionar pergunta"
              render={(f, atualizar) => (
                <>
                  <Input value={f.pergunta} maxLength={120} placeholder="Pergunta (ex.: Precisa de experiência?)" aria-label="Pergunta" onChange={(e) => atualizar({ pergunta: e.target.value })} />
                  <Textarea value={f.resposta} maxLength={400} rows={2} placeholder="Resposta" aria-label="Resposta" onChange={(e) => atualizar({ resposta: e.target.value })} />
                </>
              )} />
          </SecaoToggle>
          <SecaoToggle ligado={cfg.secoes.sobre} onChange={(v) => setSecoes({ sobre: v })} nome="Sobre e como chegar" sub="Descrição, endereço e Instagram do seu cadastro." />
          <SecaoToggle ligado={cfg.secoes.chamada_final} onChange={(v) => setSecoes({ chamada_final: v })} nome="Chamada final" sub="Bloco colorido no fim da página com botão para os planos.">
            <Input value={cfg.secoes.chamada_titulo} maxLength={60} placeholder="Pronto para começar?" aria-label="Título da chamada final" onChange={(e) => setSecoes({ chamada_titulo: e.target.value })} />
            <Input value={cfg.secoes.chamada_texto} maxLength={140} placeholder="Escolha seu plano, pague em 2 minutos e garanta sua vaga." aria-label="Texto da chamada final" onChange={(e) => setSecoes({ chamada_texto: e.target.value })} />
          </SecaoToggle>
          {premiumComAgendamento && (
            <SecaoToggle ligado={cfg.mostrar_experimental} onChange={(v) => setCfgCampo({ mostrar_experimental: v })} nome="Aula experimental" sub="Botão na capa que leva ao agendamento online grátis. Fluxo próprio: cadastro e horário, sem pagamento." />
          )}
        </div>
      </Bloco>

      <Bloco nome="Retirada de produtos" colapsavel resumo={cfg.retirada.ativa ? 'Ligada' : 'Desligada'}>
        <div className="bio-no-ar">
          <Chave ligado={cfg.retirada.ativa} onChange={(v) => setRetirada({ ativa: v })} descricao="Endereço e horário mostrados ao aluno depois de comprar um produto físico">
            Retirada presencial
          </Chave>
        </div>
        {cfg.retirada.ativa && (
          <>
            <Input label="Endereço de retirada" value={cfg.retirada.endereco} maxLength={160} onChange={(e) => setRetirada({ endereco: e.target.value })} placeholder="Rua, número, bairro" />
            <Input label="Horário" value={cfg.retirada.horario} maxLength={120} onChange={(e) => setRetirada({ horario: e.target.value })} placeholder="Ex.: seg a sex, 8h às 20h" />
          </>
        )}
      </Bloco>
    </div>
  )

  // ---------- coluna da esquerda ----------
  const mostrarSalvar = subAba === 'configurar' || alterado
  const formulario = (
    <div className="bio-form loja-form">
      {topo}

      {wizard ? (
        <LojaWizard
          userId={userId}
          linha={linha}
          planos={planos}
          cfg={cfg}
          setCfg={setCfg}
          nomeEmpresa={linha.nome_empresa || nomeEmpresa}
          telefoneEmpresa={linha.telefone || telefoneEmpresa}
          asaasOk={asaasOk}
          onIrParaIntegracoes={onIrParaIntegracoes}
          onProdutosCriados={(rows) => setProdutos(prev => [...prev, ...rows].sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0)))}
          onCfgSalva={(final) => {
            setCfg(final)
            setLinha(prev => ({ ...prev, loja_config: final }))
            setSalvo(JSON.stringify({ cfg: final, noAr }))
          }}
          onLojaNoAr={async () => {
            setNoAr(true)
            setLinha(prev => ({ ...prev, loja_ativa: true }))
            setSalvo(prev => { try { const s = JSON.parse(prev); return JSON.stringify({ ...s, noAr: true }) } catch { return prev } })
            await refreshExtras()
          }}
          onBioAtualizada={(novo) => setLinha(prev => ({ ...prev, bio_config: novo }))}
          onConcluir={() => { setWizard(false); setSubAba('produtos') }}
          onPular={() => { setWizard(false); setSubAba('produtos') }}
        />
      ) : (
        <>
          <div className="loja-abas">
            <Tabs items={SUB_ABAS} value={subAba} onChange={setSubAba} variant="segmented" fullWidth={mobile} />
          </div>
          {subAba === 'produtos' && (
            <LojaProdutos
              produtos={produtos}
              setProdutos={setProdutos}
              planos={planos}
              modalidades={modalidades}
              contratos={contratos}
              userId={userId}
              podeUpload={podeUpload}
              onImportarPlanos={planos.length ? () => setWizard(true) : null}
            />
          )}
          {subAba === 'pedidos' && <LojaPedidos userId={userId} slug={slug} produtos={produtos} />}
          {subAba === 'configurar' && configurar}
        </>
      )}

      {/* Celular: "Ver prévia" sempre, inclusive no assistente (ele conta com a prévia).
          "Salvar loja" nunca aparece durante o assistente. */}
      {(mobile || (!wizard && mostrarSalvar)) && (
        <div className="bio-barra">
          {!wizard && alterado && <span className="bio-barra__aviso">Alterações não salvas</span>}
          <div className="bio-barra__botoes">
            {mobile && <Button variant="outline" icon="mdi:cellphone" onClick={() => setPreviewAberto(true)}>Ver prévia</Button>}
            {!wizard && mostrarSalvar && <Button variant="primary" onClick={salvar} disabled={!alterado} loading={salvando}>Salvar loja</Button>}
          </div>
        </div>
      )}
    </div>
  )

  const telaDoCelular = (altura) => (
    <div className="bio-celular">
      <div className="bio-celular__tela" style={{ height: altura }}>
        {empresaPreview
          ? <LojaView empresa={empresaPreview} produtos={produtosPreview} secoes={secoesPreview} preview />
          : <div className="loja-previa-vazia">Prévia indisponível</div>}
      </div>
    </div>
  )

  const botaoComputador = empresaPreview && (
    <Button variant="ghost" size="sm" icon="mdi:monitor" className="loja-previa__computador" onClick={() => setPreviewTelaCheia(true)}>
      Ver como fica no computador
    </Button>
  )

  // Prévia na largura real do navegador (layout de computador)
  const previaComputador = empresaPreview && (
    <Modal isOpen={previewTelaCheia} onClose={() => setPreviewTelaCheia(false)} size="fullscreen"
      title="Prévia no computador" subtitle="Como o aluno vê a loja no computador. Os botões não navegam aqui.">
      <Modal.Body style={{ padding: 0 }}>
        <LojaView empresa={empresaPreview} produtos={produtosPreview} secoes={secoesPreview} preview />
      </Modal.Body>
    </Modal>
  )

  if (mobile) {
    return (
      <div className="bio-ed">
        {formulario}
        <Modal isOpen={previewAberto} onClose={() => setPreviewAberto(false)} title="Prévia da loja" size="fullscreen">
          <Modal.Body padding="tight">
            {telaDoCelular('calc(100dvh - 190px)')}
            {botaoComputador}
          </Modal.Body>
        </Modal>
        {previaComputador}
      </div>
    )
  }

  return (
    <div className="bio-ed bio-ed--lado">
      {formulario}
      <aside className="bio-previa">
        <div className="bio-previa__titulo">{noAr ? 'Prévia' : 'Prévia · a loja ainda não está no ar'}</div>
        {telaDoCelular('min(640px, calc(100vh - 210px))')}
        {botaoComputador}
      </aside>
      {previaComputador}
    </div>
  )
}

// ---------- helpers ----------

function Rotulo({ titulo, dica }) {
  return (
    <div className="bio-rotulo">
      <div className="bio-rotulo__titulo">{titulo}</div>
      {dica && <div className="bio-rotulo__dica">{dica}</div>}
    </div>
  )
}

// Linha de uma seção: nome, explicação curta e a chave; o mini editor abre embaixo quando ligada.
function SecaoToggle({ ligado, onChange, nome, sub, children }) {
  return (
    <div className="loja-secao">
      <Chave ligado={ligado} onChange={onChange} descricao={sub}>{nome}</Chave>
      {ligado && children ? <div className="loja-secao__campos">{children}</div> : null}
    </div>
  )
}

// Lista curta editável (FAQ, depoimentos): adicionar, editar inline, remover. Sem arrastar.
function ListaEditavel({ itens, max, onChange, novo, render, rotuloAdicionar }) {
  const lista = Array.isArray(itens) ? itens : []
  const atualizar = (i, patch) => onChange(lista.map((it, j) => (j === i ? { ...it, ...patch } : it)))
  const remover = (i) => onChange(lista.filter((_, j) => j !== i))
  return (
    <div className="loja-lista-ed">
      {lista.map((item, i) => (
        <div key={i} className="loja-lista-ed__item">
          {render(item, (patch) => atualizar(i, patch))}
          <Button variant="ghost" size="sm" className="loja-lista-ed__remover" onClick={() => remover(i)}>Remover</Button>
        </div>
      ))}
      {lista.length < max && (
        <Button variant="outline" size="sm" icon="mdi:plus" onClick={() => onChange([...lista, novo()])}>
          {rotuloAdicionar} ({lista.length}/{max})
        </Button>
      )}
    </div>
  )
}
