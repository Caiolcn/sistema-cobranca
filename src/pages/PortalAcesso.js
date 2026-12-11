import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { Icon } from '@iconify/react'
import Input from '../design-system/components/Input'
import Button from '../design-system/components/Button'
import Card from '../design-system/components/Card'
import PublicPage from '../design-system/components/PublicPage'
import { FUNCTIONS_URL, SUPABASE_ANON_KEY as ANON_KEY } from '../supabaseClient'

// Link único do portal da escola (/portal/c/:slug). O aluno digita o WhatsApp e
// recebe o link individual dele no número cadastrado — ver portal-solicitar-acesso.
// Quem já abriu o portal neste aparelho (token salvo pelo PortalCliente) e é
// desta escola cai direto no portal, sem passar por aqui de novo.

const HEADERS = { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }

function tokenSalvo() {
  try {
    const local = localStorage.getItem('portal_token')
    if (local) return local
  } catch { /* storage bloqueado */ }
  const m = document.cookie.match(/(?:^|;\s*)portal_token=([^;]+)/)
  return m ? m[1] : ''
}

function mascaraTelefone(v) {
  v = v.replace(/\D/g, '').slice(0, 11)
  if (!v) return ''
  if (v.length <= 2) return `(${v}`
  if (v.length <= 7) return `(${v.slice(0, 2)}) ${v.slice(2)}`
  return `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7)}`
}

export default function PortalAcesso() {
  const { slug } = useParams()
  const navigate = useNavigate()
  const [empresa, setEmpresa] = useState(null)
  const [erro, setErro] = useState(null)
  const [telefone, setTelefone] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [erroCampo, setErroCampo] = useState(null)
  const [resultado, setResultado] = useState(null) // 'enviado' | 'offline'

  useEffect(() => {
    const token = tokenSalvo()
    fetch(`${FUNCTIONS_URL}/portal-solicitar-acesso?slug=${encodeURIComponent(slug)}&token=${encodeURIComponent(token)}`, { headers: HEADERS })
      .then(r => r.json())
      .then(json => {
        if (json.error) { setErro(json.error); return }
        if (json.token_ok && token) { navigate(`/portal/${token}`, { replace: true }); return }
        setEmpresa(json)
      })
      .catch(() => setErro('Não foi possível carregar. Tente novamente.'))
  }, [slug]) // eslint-disable-line

  const digitos = telefone.replace(/\D/g, '')

  async function pedirLink() {
    if (digitos.length < 10) { setErroCampo('Digite o WhatsApp com DDD'); return }
    setErroCampo(null)
    setEnviando(true)
    try {
      const res = await fetch(`${FUNCTIONS_URL}/portal-solicitar-acesso`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, telefone: digitos })
      })
      const json = await res.json()
      if (json.offline) setResultado('offline')
      else if (json.ok) setResultado('enviado')
      else setErroCampo(json.error || 'Não foi possível enviar. Tente novamente.')
    } catch {
      setErroCampo('Sem conexão. Tente novamente.')
    } finally {
      setEnviando(false)
    }
  }

  if (erro) return <PublicPage.Erro descricao={erro} icone="mdi:link-off" />

  if (!empresa) return <PublicPage.Carregando />

  const nome = empresa.nome_empresa || 'Portal do aluno'

  // Ícone redondo no topo dos avisos
  const iconeRedondo = (icone, cor, fundo) => (
    <div style={{
      width: 56, height: 56, borderRadius: '50%', background: fundo,
      display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px'
    }}>
      <Icon icon={icone} width="30" style={{ color: cor }} />
    </div>
  )
  const titulo = { margin: '0 0 8px', fontSize: 18, fontWeight: 700, color: 'var(--color-text-primary)' }
  const texto = { fontSize: 14, color: 'var(--color-text-secondary)', lineHeight: 1.5 }

  return (
    <PublicPage maxWidth={400}>
      <PublicPage.Cabecalho nome={nome} logoUrl={empresa.logo_url} icone="mdi:account-circle-outline" subtitulo="Portal do aluno" />
      <Card padding="spacious">
        {resultado === 'enviado' ? (
          <div style={{ textAlign: 'center' }} role="status">
            {iconeRedondo('mdi:whatsapp', 'var(--color-brand-fill)', 'var(--mensalli-green-50)')}
            <h2 style={titulo}>Confira seu WhatsApp</h2>
            <p style={{ ...texto, margin: '0 0 16px' }}>
              Se o número {telefone} estiver cadastrado na {nome}, você vai receber o link do seu portal em instantes.
              É só tocar nele pra entrar.
            </p>
            <p style={{ margin: '0 0 20px', fontSize: 13, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
              Não chegou em alguns minutos? Fale com a recepção pra conferir o número do seu cadastro.
            </p>
            <Button variant="outline" fullWidth onClick={() => { setResultado(null); setTelefone('') }}>
              Usar outro número
            </Button>
          </div>
        ) : resultado === 'offline' ? (
          <div style={{ textAlign: 'center' }} role="status">
            {iconeRedondo('mdi:store-clock-outline', 'var(--warning-700)', 'var(--warning-50)')}
            <h2 style={titulo}>Não deu pra enviar agora</h2>
            <p style={{ ...texto, margin: 0 }}>
              Fale com a recepção da {nome} pra receber o link do seu portal.
            </p>
          </div>
        ) : (
          <form onSubmit={e => { e.preventDefault(); if (!enviando) pedirLink() }}>
            <p style={{ ...texto, margin: '0 0 16px' }}>
              Digite o WhatsApp do seu cadastro (ou do responsável). Vamos te mandar o link de acesso por lá.
            </p>
            <Input
              label="Seu WhatsApp"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              size="lg"
              fullWidth
              icon="mdi:whatsapp"
              placeholder="(00) 00000-0000"
              value={telefone}
              onChange={e => { setTelefone(mascaraTelefone(e.target.value)); setErroCampo(null) }}
              error={erroCampo}
              autoFocus
            />
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={enviando}
              icon="mdi:send"
              style={{ marginTop: 16 }}
            >
              Receber link no WhatsApp
            </Button>
          </form>
        )}
      </Card>
    </PublicPage>
  )
}
