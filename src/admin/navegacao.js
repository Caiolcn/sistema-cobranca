/* ============================================================
   Mapa do /admin — fonte única da sidebar, dos títulos e dos redirects

   Antes o admin vivia dentro do layout do cliente (/app/admin) e tinha três
   navegações empilhadas: a sidebar do app, sete abas no topo (?aba=) e seis
   cards de "Outros painéis" no rodapé. Agora cada destino é uma rota em
   /admin/<slug>, agrupada por assunto numa sidebar só.
   ============================================================ */

export const GRUPOS_ADMIN = [
  {
    grupo: 'Planejamento',
    itens: [
      { slug: 'planejamento', label: 'Planejamento', descricao: 'Meta do ano, projetos e conteúdo', icon: 'mdi:flag-checkered' },
    ],
  },
  {
    grupo: 'Negócio',
    itens: [
      { slug: 'visao-geral', label: 'Visão Geral', descricao: 'Como está o Mensalli hoje', icon: 'mdi:view-dashboard-outline' },
      { slug: 'contas', label: 'Contas', descricao: 'Todas as contas e o ciclo de vida de cada uma', icon: 'mdi:account-group-outline' },
      { slug: 'financeiro', label: 'Financeiro', descricao: 'MRR real × estimado e receita por plano', icon: 'mdi:hand-coin-outline' },
      { slug: 'assinaturas', label: 'Assinaturas', descricao: 'Quem pagou no Mercado Pago', icon: 'mdi:credit-card-check-outline' },
      { slug: 'retencao', label: 'Retenção', descricao: 'Quem lembrar, quem recuperar', icon: 'mdi:account-heart-outline' },
      { slug: 'cobranca-saas', label: 'Cobrança SaaS', icon: 'mdi:cash-clock' },
    ],
  },
  {
    grupo: 'Aquisição',
    itens: [
      { slug: 'leads', label: 'Leads', icon: 'mdi:account-multiple-plus-outline' },
    ],
  },
  {
    grupo: 'Operação',
    itens: [
      { slug: 'mensagens', label: 'Central de mensagens', icon: 'mdi:message-alert-outline' },
      { slug: 'whatsapp-master', label: 'WhatsApp Master', icon: 'mdi:whatsapp' },
      { slug: 'atualizacoes', label: 'Atualizações', icon: 'mdi:bullhorn-outline' },
    ],
  },
  {
    grupo: 'Pessoal',
    itens: [
      { slug: 'financas', label: 'Finanças pessoais', descricao: 'Gastos mandados pro bot do Telegram', icon: 'mdi:wallet-outline' },
    ],
  },
]

// Telas que saíram do menu em 30/11/26 (sem uso ou sem funcionar). As rotas
// continuam de pé — o endereço direto abre, e a Central de mensagens ainda
// aponta para a Saúde do WhatsApp. Para apagar de vez: tirar daqui, a rota no
// App.js e o arquivo da tela.
export const ITENS_FORA_DO_MENU = [
  { slug: 'meta-attribution', label: 'Meta Ads Attribution', descricao: 'Lead → Conta → WhatsApp → Pagante', icon: 'mdi:facebook' },
  { slug: 'google-metrics', label: 'Google Ads Performance', descricao: 'Conversões por landing page', icon: 'mdi:google' },
  { slug: 'outbound', label: 'Outbound Prospecting', descricao: 'Gestão de leads e acompanhamento', icon: 'mdi:phone-outgoing' },
  { slug: 'prospeccao', label: 'Prospecção', icon: 'mdi:map-search-outline' },
  { slug: 'whatsapp-saude', label: 'Saúde do WhatsApp', icon: 'mdi:heart-pulse' },
  { slug: 'cron', label: 'Cron', icon: 'mdi:clock-outline' },
]

export const ITENS_ADMIN = [...GRUPOS_ADMIN.flatMap(g => g.itens), ...ITENS_FORA_DO_MENU]

// Slug da primeira parte do caminho (/admin/contas?x=1 -> 'contas')
export function slugDoCaminho(pathname) {
  return (pathname.split('/')[2] || '').toLowerCase()
}

export function grupoDoCaminho(pathname) {
  const slug = slugDoCaminho(pathname)
  const g = GRUPOS_ADMIN.find(gr => gr.itens.some(i => i.slug === slug))
  return g ? g.grupo : null
}

export function itemDoCaminho(pathname) {
  const slug = slugDoCaminho(pathname)
  return ITENS_ADMIN.find(i => i.slug === slug) || null
}

// Valores antigos de ?aba= no /app/admin. Os links velhos estão em favorito,
// em comentário de SQL e em mensagem de WhatsApp — precisam continuar abrindo.
const ABA_LEGADA = {
  visao: 'visao-geral',
  contas: 'contas',
  financeiro: 'financeiro',
  retencao: 'retencao',
  mensagens: 'mensagens',
  novidades: 'atualizacoes',
  prospeccao: 'prospeccao',
}

// /app/admin[/sub][?aba=x&...] -> /admin/<slug>[?...]
export function destinoAdminLegado(pathname, search) {
  const params = new URLSearchParams(search)
  const sub = pathname.replace(/^\/app\/admin\/?/, '').replace(/\/$/, '')
  let slug = sub
  if (!slug) {
    slug = ABA_LEGADA[params.get('aba')] || 'visao-geral'
    params.delete('aba')
  }
  const resto = params.toString()
  return `/admin/${slug}${resto ? `?${resto}` : ''}`
}
