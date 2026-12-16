import React, { useState, useEffect, lazy, Suspense } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { supabase } from './supabaseClient'
import { UserProvider } from './contexts/UserContext'
import { capturarAtribuicao } from './utils/metaAttribution'
import Toast from './Toast'
import './App.css'
import './design-system/tokens.css'

// Componentes carregados imediatamente (rotas públicas)
import LandingPage from './LandingPage'
import Login, { destinoPosLogin } from './Login'
import Signup from './Signup'
import ResetPassword from './ResetPassword'
import Privacidade from './pages/Privacidade'
import BarraModoEspelho from './components/BarraModoEspelho'
import { destinoAdminLegado } from './admin/navegacao'
import InstalarAppPrompt from './components/InstalarAppPrompt'

// Lazy loading para componentes do app (carregados sob demanda)
// Economia estimada: ~339 KiB no carregamento inicial
const Dashboard = lazy(() => import('./Dashboard'))
const Home = lazy(() => import('./Home'))
const Financeiro = lazy(() => import('./Financeiro'))
const Clientes = lazy(() => import('./Clientes'))
const WhatsAppConexao = lazy(() => import('./WhatsAppConexao'))
const Configuracao = lazy(() => import('./Configuracao'))
const MinhaAssinatura = lazy(() => import('./assinatura/MinhaAssinatura'))
const UpgradeSuccessPage = lazy(() => import('./UpgradeSuccessPage'))
const PaginaPagamento = lazy(() => import('./pages/PaginaPagamento'))
const PortalCliente = lazy(() => import('./pages/PortalCliente'))
const PortalAcesso = lazy(() => import('./pages/PortalAcesso'))
const PaginaContrato = lazy(() => import('./pages/PaginaContrato'))
const AgendaNova = lazy(() => import('./AgendaNova'))
const Relatorios = lazy(() => import('./Relatorios'))
const Ajuda = lazy(() => import('./Ajuda'))
const CRM = lazy(() => import('./CRM'))
const AdminLayout = lazy(() => import('./admin/AdminLayout'))
// As telas do CRM moram num módulo só (dividem carga e modais) — cada rota
// pega o seu export nomeado.
const telaCRM = (nome) => lazy(() => import('./admin/AdminShell').then(m => ({ default: m[nome] })))
const SecaoCRM = telaCRM('SecaoCRM')
const PaginaVisaoGeral = telaCRM('PaginaVisaoGeral')
const PaginaContas = telaCRM('PaginaContas')
const PaginaFinanceiroAdmin = telaCRM('PaginaFinanceiro')
const PaginaRetencao = telaCRM('PaginaRetencao')
const PaginaMensagens = telaCRM('PaginaMensagens')
const PaginaAtualizacoes = telaCRM('PaginaAtualizacoes')
const PaginaProspeccao = telaCRM('PaginaProspeccao')
const PaginaMetaAttribution = telaCRM('PaginaMetaAttribution')
const PaginaGoogleMetrics = telaCRM('PaginaGoogleMetrics')
const PaginaOutbound = telaCRM('PaginaOutbound')
const AdminCron = lazy(() => import('./AdminCron'))
const AdminWhatsAppSaude = lazy(() => import('./AdminWhatsAppSaude'))
const AdminWhatsAppMaster = lazy(() => import('./AdminWhatsAppMaster'))
const AdminCobrancaSaas = lazy(() => import('./AdminCobrancaSaas'))
const AdminAssinaturas = lazy(() => import('./AdminAssinaturas'))
const AdminLeads = lazy(() => import('./AdminLeads'))
const PaginaPlanejamento = lazy(() => import('./admin/planejamento/PaginaPlanejamento'))
const AdminFinancas = lazy(() => import('./admin/AdminFinancas'))
const OnboardingJogo = lazy(() => import('./onboarding/OnboardingJogo'))
const Avisos = lazy(() => import('./Avisos'))
const Agendamento = lazy(() => import('./pages/Agendamento'))
const Autocadastro = lazy(() => import('./pages/Autocadastro'))
// Loja pública da academia (Mensalli Vendas): vitrine, item/checkout e pedido
const LojaVitrine = lazy(() => import('./pages/loja/LojaVitrine'))
const LojaItem = lazy(() => import('./pages/loja/LojaItem'))
const LojaPedido = lazy(() => import('./pages/loja/LojaPedido'))
const LandingEscolinha = lazy(() => import('./pages/LandingEscolinha'))
const LandingPilates = lazy(() => import('./pages/LandingPilates'))
const LandingLuta = lazy(() => import('./pages/LandingLuta'))
const LandingNatacao = lazy(() => import('./pages/LandingNatacao'))
const VslComece = lazy(() => import('./pages/VslComece'))
const LinkInBio = lazy(() => import('./pages/LinkInBio'))
const BioAcademia = lazy(() => import('./pages/BioAcademia'))
const PreviewRecibo = lazy(() => import('./pages/PreviewRecibo'))
const VerComo = lazy(() => import('./pages/VerComo'))

// Design System (rota interna /app/design-system/*)
const DSLayout = lazy(() => import('./design-system/DSLayout'))
const PaginaCores = lazy(() => import('./design-system/PaginaCores'))
const PaginaTipografia = lazy(() => import('./design-system/PaginaTipografia'))
const PaginaEspacoSombra = lazy(() => import('./design-system/PaginaEspacoSombra'))
const PaginaMotion = lazy(() => import('./design-system/PaginaMotion'))
const PaginaButton = lazy(() => import('./design-system/PaginaButton'))
const PaginaInput = lazy(() => import('./design-system/PaginaInput'))
const PaginaSelect = lazy(() => import('./design-system/PaginaSelect'))
const PaginaCheckboxRadio = lazy(() => import('./design-system/PaginaCheckboxRadio'))
const PaginaSwitch = lazy(() => import('./design-system/PaginaSwitch'))
const PaginaBadge = lazy(() => import('./design-system/PaginaBadge'))
const PaginaAvatar = lazy(() => import('./design-system/PaginaAvatar'))
const PaginaCard = lazy(() => import('./design-system/PaginaCard'))
const PaginaStatCard = lazy(() => import('./design-system/PaginaStatCard'))
const PaginaModal = lazy(() => import('./design-system/PaginaModal'))
const PaginaToast = lazy(() => import('./design-system/PaginaToast'))
const PaginaTable = lazy(() => import('./design-system/PaginaTable'))
const PaginaTabs = lazy(() => import('./design-system/PaginaTabs'))
const PaginaDropdown = lazy(() => import('./design-system/PaginaDropdown'))
const PaginaEmptyState = lazy(() => import('./design-system/PaginaEmptyState'))
const PaginaClienteIdentity = lazy(() => import('./design-system/PaginaClienteIdentity'))
const PaginaCobrancaStatus = lazy(() => import('./design-system/PaginaCobrancaStatus'))
const PaginaPlanoCard = lazy(() => import('./design-system/PaginaPlanoCard'))
const PaginaWizardStepper = lazy(() => import('./design-system/PaginaWizardStepper'))
const PaginaPlaceholder = lazy(() => import('./design-system/PaginaPlaceholder'))

// Componente de loading para Suspense
const LoadingFallback = () => (
  <div style={{
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: '100vh',
    color: '#344848'
  }}>
    Carregando...
  </div>
)

// Deslogado tentando abrir uma rota do app. Antes ia direto pro /login e a
// intenção morria ali: quem clicava no link de renovação do WhatsApp caía na
// Home depois de entrar e tinha que caçar a tela de pagamento de novo.
// Guarda o destino em ?next= e o Login devolve a pessoa pra lá.
function RedirecionarParaLogin() {
  const { pathname, search } = useLocation()
  const destino = `${pathname}${search}`
  return <Navigate to={`/login?next=${encodeURIComponent(destino)}`} replace />
}

// Link antigo (/app/upgrade) -> rota nova, com a query intacta.
function RedirecionarParaAssinatura() {
  const { search } = useLocation()
  return <Navigate to={`/app/assinatura${search}`} replace />
}

// /app/admin[/sub][?aba=] -> /admin/<tela>, preservando o resto da query.
function RedirecionarAdminLegado() {
  const { pathname, search } = useLocation()
  return <Navigate to={destinoAdminLegado(pathname, search)} replace />
}

// Já logado batendo em /login: respeita o ?next=. Sem isso, quem entrava pelo
// link do WhatsApp caía na Home — esta rota re-renderiza no instante em que a
// sessão aparece e o <Navigate> dela ganhava a corrida contra o redirect do
// próprio formulário.
function RedirecionarPosLogin() {
  const { search } = useLocation()
  return <Navigate to={destinoPosLogin(search)} replace />
}

function App() {
  const [session, setSession] = useState(null)
  const [loading, setLoading] = useState(true)
  // O signUp autentica na hora, então a sessão existe antes do cadastro terminar.
  // Sem esse flag o guard da rota /signup jogaria a pessoa no /app/home no meio
  // do processo, antes do popup de conta criada aparecer.
  const [cadastroEmCurso, setCadastroEmCurso] = useState(false)

  useEffect(() => {
    // Guarda fbclid/UTMs do primeiro toque antes que a navegação limpe a URL.
    // Só é lido lá no cadastro, que pode acontecer dias depois.
    capturarAtribuicao()

    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session)
      setLoading(false)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session)
    })

    return () => subscription.unsubscribe()
  }, [])

  if (loading) {
    return <div style={{ textAlign: 'center', marginTop: '100px' }}>Carregando...</div>
  }

  return (
    <Router>
      <UserProvider>
        <div className="App">
          <BarraModoEspelho />
          <Suspense fallback={<LoadingFallback />}>
            <Routes>
              {/* Rotas públicas */}
              <Route path="/" element={session ? <Navigate to="/app/home" replace /> : <LandingPage />} />
              <Route path="/signup" element={session && !cadastroEmCurso ? <Navigate to="/app/home" replace /> : <Signup onCadastroIniciado={() => setCadastroEmCurso(true)} />} />
              <Route path="/login" element={session ? <RedirecionarPosLogin /> : <Login onLogin={() => setSession(true)} />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/pagar/:token" element={<PaginaPagamento />} />
              <Route path="/portal/c/:slug" element={<PortalAcesso />} />
              <Route path="/portal/:token" element={<PortalCliente />} />
              <Route path="/contrato/:token" element={<PaginaContrato />} />
              <Route path="/agendar/:slug" element={<Agendamento />} />
              <Route path="/cadastro/:slug" element={<Autocadastro />} />
              {/* Loja pública (fica ANTES do catch-all /:slug; 'loja' é slug reservado) */}
              <Route path="/loja/:slug" element={<LojaVitrine />} />
              <Route path="/loja/:slug/p/:produtoId" element={<LojaItem />} />
              <Route path="/loja/:slug/pedido/:token" element={<LojaPedido />} />
              <Route path="/preview-recibo" element={<PreviewRecibo />} />
              {/* Ver como cliente: resgata o token e abre a sessão dele (modo espelho) */}
              <Route path="/ver-como/:token" element={<VerComo />} />
              {/* Landing de nicho (trafego pago). Fica ANTES do catch-all /:slug */}
              <Route path="/sistema-para-escolinhas" element={session ? <Navigate to="/app/home" replace /> : <LandingEscolinha />} />
              <Route path="/sistema-para-estudio-pilates" element={session ? <Navigate to="/app/home" replace /> : <LandingPilates />} />
              <Route path="/sistema-para-academia-de-luta" element={session ? <Navigate to="/app/home" replace /> : <LandingLuta />} />
              <Route path="/sistema-para-escola-natacao" element={session ? <Navigate to="/app/home" replace /> : <LandingNatacao />} />
              {/* VSL antes do cadastro (trafego pago). ?modo=delay testa a versao que abre aos 80% */}
              <Route path="/comece" element={session ? <Navigate to="/app/home" replace /> : <VslComece />} />
              <Route path="/links" element={<LinkInBio />} />
              <Route path="/privacidade" element={<Privacidade />} />

              {/* Rotas protegidas (sistema) - carregadas sob demanda */}
              {session ? (
                <>
                  {/* Onboarding estilo jogo (src/onboarding/OnboardingJogo.js).
                      Fica FORA do Dashboard de propósito: conta com teste vencido
                      vai precisar chegar aqui (passe-livre da etapa 4). Ninguém é
                      mandado pra cá ainda — a entrada automática das contas novas
                      só liga na virada. Onboarding.js (wizard antigo) segue no
                      repo, desligado. */}
                  <Route path="/app/onboarding" element={<OnboardingJogo />} />
                  {/* /app/upgrade saiu, mas nao pode morrer: e o link que foi no
                      WhatsApp dos lembretes de vencimento, e essas mensagens estao
                      em conversas que ninguem reescreve. Redireciona PRESERVANDO a
                      query — sem isso o ?renovar=1 se perde e a pessoa cai na tela
                      sem o modal de pagamento aberto.
                      A rota de destino, /app/assinatura, vive DENTRO do Dashboard
                      (com o menu lateral) — ver o passe-livre no bloqueio de conta
                      vencida em Dashboard.js. */}
                  <Route path="/app/upgrade" element={<RedirecionarParaAssinatura />} />
                  {/* Fica em /app/upgrade/success de proposito: e a URL de retorno
                      do cartao, montada dentro da edge function create-subscription
                      (`${origin}/app/upgrade/success`). Mexer aqui exigiria deploy
                      da function pra ganhar nada que o cliente veja. */}
                  <Route path="/app/upgrade/success" element={<UpgradeSuccessPage />} />
                  <Route path="/app/design-system" element={<DSLayout />}>
                    <Route index element={<Navigate to="cores" replace />} />
                    <Route path="cores" element={<PaginaCores />} />
                    <Route path="tipografia" element={<PaginaTipografia />} />
                    <Route path="espaco-sombra" element={<PaginaEspacoSombra />} />
                    <Route path="motion" element={<PaginaMotion />} />
                    <Route path="button" element={<PaginaButton />} />
                    <Route path="input" element={<PaginaInput />} />
                    <Route path="select" element={<PaginaSelect />} />
                    <Route path="checkbox-radio" element={<PaginaCheckboxRadio />} />
                    <Route path="switch" element={<PaginaSwitch />} />
                    <Route path="badge" element={<PaginaBadge />} />
                    <Route path="avatar" element={<PaginaAvatar />} />
                    <Route path="card" element={<PaginaCard />} />
                    <Route path="statcard" element={<PaginaStatCard />} />
                    <Route path="modal" element={<PaginaModal />} />
                    <Route path="toast" element={<PaginaToast />} />
                    <Route path="table" element={<PaginaTable />} />
                    <Route path="tabs" element={<PaginaTabs />} />
                    <Route path="dropdown" element={<PaginaDropdown />} />
                    <Route path="empty-state" element={<PaginaEmptyState />} />
                    <Route path="cliente-identity" element={<PaginaClienteIdentity />} />
                    <Route path="cobranca-status" element={<PaginaCobrancaStatus />} />
                    <Route path="plano-card" element={<PaginaPlanoCard />} />
                    <Route path="wizard-stepper" element={<PaginaWizardStepper />} />
                    <Route path=":slug" element={<PaginaPlaceholder />} />
                  </Route>
                  <Route path="/app" element={<Dashboard />}>
                    <Route index element={<Navigate to="/app/home" replace />} />
                    <Route path="home" element={<Home />} />
                    <Route path="financeiro" element={<Financeiro />} />
                    <Route path="clientes" element={<Clientes />} />
                    <Route path="horarios" element={<AgendaNova />} />
                    <Route path="relatorios" element={<Relatorios />} />
                    <Route path="whatsapp" element={<WhatsAppConexao />} />
                    <Route path="assinatura" element={<MinhaAssinatura comoPagina />} />
                    <Route path="configuracao" element={<Configuracao secao="config" />} />
                    <Route path="marketing" element={<Configuracao secao="marketing" />} />
                    <Route path="ajuda" element={<Ajuda />} />
                    <Route path="avisos" element={<Avisos />} />
                    <Route path="crm" element={<CRM />} />
                  </Route>
                  {/* /app/admin virou /admin, com layout próprio. Os links velhos
                      (favoritos, ?aba=...) seguem abrindo a tela certa. */}
                  <Route path="/app/admin/*" element={<RedirecionarAdminLegado />} />
                  <Route path="/admin" element={<AdminLayout />}>
                    <Route index element={<Navigate to="visao-geral" replace />} />
                    <Route element={<SecaoCRM />}>
                      <Route path="planejamento" element={<PaginaPlanejamento />} />
                      <Route path="visao-geral" element={<PaginaVisaoGeral />} />
                      <Route path="contas" element={<PaginaContas />} />
                      <Route path="financeiro" element={<PaginaFinanceiroAdmin />} />
                      <Route path="retencao" element={<PaginaRetencao />} />
                    </Route>
                    <Route path="mensagens" element={<PaginaMensagens />} />
                    <Route path="atualizacoes" element={<PaginaAtualizacoes />} />
                    <Route path="prospeccao" element={<PaginaProspeccao />} />
                    <Route path="meta-attribution" element={<PaginaMetaAttribution />} />
                    <Route path="google-metrics" element={<PaginaGoogleMetrics />} />
                    <Route path="outbound" element={<PaginaOutbound />} />
                    <Route path="leads" element={<AdminLeads />} />
                    {/* O Orgânico agora é a aba "Conteúdo" do Planejamento. */}
                    <Route path="organico" element={<Navigate to="/admin/planejamento?aba=conteudo" replace />} />
                    <Route path="assinaturas" element={<AdminAssinaturas />} />
                    <Route path="cobranca-saas" element={<AdminCobrancaSaas />} />
                    <Route path="whatsapp-saude" element={<AdminWhatsAppSaude />} />
                    <Route path="whatsapp-master" element={<AdminWhatsAppMaster />} />
                    {/* "Erros de envio" saiu: a Central de mensagens já mostra as falhas. */}
                    <Route path="erros-mensagens" element={<Navigate to="/admin/mensagens" replace />} />
                    <Route path="cron" element={<AdminCron />} />
                    <Route path="financas" element={<AdminFinancas />} />
                    <Route path="*" element={<Navigate to="/admin/visao-geral" replace />} />
                  </Route>
                </>
              ) : (
                <>
                  <Route path="/app/*" element={<RedirecionarParaLogin />} />
                  <Route path="/admin/*" element={<RedirecionarParaLogin />} />
                </>
              )}

              {/* Landing page publica da academia por slug raiz.
                  Deve ser a ULTIMA rota — React Router prioriza as rotas
                  nomeadas acima (/login, /app/*, etc) sobre esta dinamica. */}
              <Route path="/:slug/bio" element={<BioAcademia />} />
              <Route path="/:slug" element={<BioAcademia />} />
            </Routes>
          </Suspense>
          {/* Fica fora do Suspense de proposito: o convite de instalacao nao
              depende de nenhuma rota carregar, e ele mesmo filtra onde aparece
              (so /app e /portal — na landing a pessoa nem sabe o que e isso) */}
          <InstalarAppPrompt />
          <Toast />
        </div>
      </UserProvider>
    </Router>
  )
}

export default App