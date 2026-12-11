import { Icon } from '@iconify/react'
import Card from './Card'
import EmptyState from './EmptyState'

/* ============================================================
   PublicPage — DS Mensalli
   Molde das páginas que o ALUNO abre por link (pagamento, contrato,
   portal, agendamento, autocadastro, bio). Saiu do Autocadastro, que
   foi a primeira página pública feita no DS.

   - Fundo cinza da página, coluna central (440px por padrão), conteúdo
     centralizado na altura quando é curto.
   - Cores da marca Mensalli, não da landing da escola.

   Peças:
     <PublicPage maxWidth={440}>…</PublicPage>
     <PublicPage.Cabecalho nome logoUrl icone subtitulo />  — escola no topo
     <PublicPage.Carregando />                               — ícone girando
     <PublicPage.Erro titulo descricao icone />              — link indisponível
     <PublicPage.Rodape>texto</PublicPage.Rodape>            — letra miúda embaixo

   IMPORTANTE: declarado fora das páginas de propósito. Um wrapper
   declarado dentro do componente vira um tipo novo a cada render e o
   React remonta os inputs — o campo perde o foco a cada letra.
   ============================================================ */

export default function PublicPage({ children, maxWidth = 440 }) {
  return (
    <div style={{
      minHeight: '100vh', background: 'var(--color-bg-page)', fontFamily: 'var(--font-sans)',
      display: 'flex', justifyContent: 'center', padding: 'var(--space-6) var(--space-4)', boxSizing: 'border-box'
    }}>
      <div style={{ width: '100%', maxWidth, margin: 'auto 0' }}>{children}</div>
    </div>
  )
}

PublicPage.Cabecalho = function PublicPageCabecalho({ nome, logoUrl, icone = 'mdi:store-outline', subtitulo }) {
  return (
    <div style={{ textAlign: 'center', marginBottom: 'var(--space-6)' }}>
      {logoUrl ? (
        <img
          src={logoUrl} alt=""
          style={{
            width: 72, height: 72, borderRadius: 'var(--radius-full)', objectFit: 'cover',
            margin: '0 auto var(--space-3)', display: 'block',
            background: 'var(--color-bg-surface)', boxShadow: 'var(--shadow-sm)'
          }}
        />
      ) : (
        <div style={{
          width: 64, height: 64, borderRadius: 'var(--radius-full)', background: 'var(--mensalli-green-50)',
          color: 'var(--color-brand-fill)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          margin: '0 auto var(--space-3)'
        }}>
          <Icon icon={icone} width="32" />
        </div>
      )}
      {nome && <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--color-text-primary)' }}>{nome}</h1>}
      {subtitulo && (
        <p style={{ margin: 'var(--space-1) 0 0', fontSize: 14, color: 'var(--color-text-secondary)' }}>{subtitulo}</p>
      )}
    </div>
  )
}

PublicPage.Carregando = function PublicPageCarregando({ texto }) {
  return (
    <PublicPage>
      <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--color-brand)' }}>
        <Icon icon="eos-icons:loading" width="40" aria-hidden="true" />
        <span style={{ fontSize: 14, color: 'var(--color-text-secondary)' }}>{texto || 'Carregando…'}</span>
      </div>
    </PublicPage>
  )
}

PublicPage.Erro = function PublicPageErro({ titulo = 'Link indisponível', descricao, icone = 'mdi:link-variant-off' }) {
  return (
    <PublicPage>
      <Card elevation="elevated">
        <EmptyState variant="error" icon={icone} title={titulo} description={descricao} />
      </Card>
    </PublicPage>
  )
}

PublicPage.Rodape = function PublicPageRodape({ children }) {
  return (
    <p style={{ textAlign: 'center', margin: 'var(--space-4) 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}>
      {children}
    </p>
  )
}
