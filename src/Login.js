import { useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { supabase } from './supabaseClient'
import Card from './design-system/components/Card'
import Input from './design-system/components/Input'
import Button from './design-system/components/Button'

// `?next=` guarda a rota que a pessoa tentou abrir deslogada (o link de
// renovação do WhatsApp, por exemplo). Só aceitamos caminho interno: um next
// com host próprio viraria redirect aberto.
//
// Exportado porque a ROTA /login em App.js precisa usar exatamente o mesmo
// destino. Enquanto ela redirecionava fixo pra /app/home, o `next` era
// engolido: assim que onLogin marca a sessão, a rota re-renderiza e o
// <Navigate> dela ganha a corrida contra o navigate() daqui de baixo.
export function destinoPosLogin(search) {
  const next = new URLSearchParams(search || '').get('next')
  const interno = next && (next.startsWith('/app/') || next.startsWith('/admin'))
  return interno && !next.startsWith('//') ? next : '/app/home'
}

export default function Login({ onLogin }) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  // Chega aqui vindo de botoes no meio/fim da landing: o app e de pagina unica e
  // o navegador mantem a rolagem da pagina anterior, entao volta pro topo.
  useEffect(() => { window.scrollTo(0, 0) }, [])
  const [loading, setLoading] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [enviandoReset, setEnviandoReset] = useState(false)
  const [mensagem, setMensagem] = useState({ texto: '', tipo: '' }) // tipo: 'erro', 'sucesso'


  // Validar se o formulário está completo
  const isFormValid = email.trim() !== '' && password.trim() !== ''

  // Traduzir mensagens de erro do Supabase
  const traduzirErro = (mensagem) => {
    if (mensagem.includes('Invalid login credentials')) {
      return 'E-mail ou senha incorretos'
    }
    if (mensagem.includes('Email not confirmed')) {
      return 'E-mail não confirmado. Verifique sua caixa de entrada.'
    }
    if (mensagem.includes('Too many requests')) {
      return 'Muitas tentativas. Aguarde alguns minutos.'
    }
    if (mensagem.includes('User not found')) {
      return 'Usuário não encontrado'
    }
    if (mensagem.includes('Database error')) {
      return 'Erro no servidor. Tente novamente em alguns instantes.'
    }
    return mensagem
  }

  const handleAuth = async (e) => {
    e.preventDefault()
    setLoading(true)
    setMensagem({ texto: '', tipo: '' })

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password
      })

      if (error) throw error

      // Chamar callback e redirecionar
      if (onLogin) onLogin()
      navigate(destinoPosLogin(`?${searchParams.toString()}`))
    } catch (error) {
      setMensagem({ texto: traduzirErro(error.message), tipo: 'erro' })
    } finally {
      setLoading(false)
    }
  }

  const handleForgotPassword = async () => {
    if (enviandoReset) return
    if (!email) {
      setMensagem({ texto: 'Por favor, digite seu e-mail primeiro', tipo: 'erro' })
      return
    }

    setEnviandoReset(true)
    try {
      // origin em vez de URL fixa: antes o link de recuperação sempre apontava
      // pra produção, quebrando o fluxo em preview e em desenvolvimento.
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`
      })

      if (error) throw error
      setMensagem({ texto: 'Email de recuperação enviado! Verifique sua caixa de entrada.', tipo: 'sucesso' })
    } catch (error) {
      const muitasTentativas = /rate|too many|seconds/i.test(error.message || '')
      setMensagem({
        texto: muitasTentativas
          ? 'Você já pediu a recuperação há pouco. Aguarde um minuto e tente de novo.'
          : 'Erro ao enviar email: ' + error.message,
        tipo: 'erro'
      })
    } finally {
      setEnviandoReset(false)
    }
  }

  return (
    <div style={{
      // dvh em vez de vh: no Safari do iOS o 100vh conta a barra de endereço
      minHeight: '100dvh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'var(--neutral-50)',
      padding: '20px'
    }}>
      {/* Logo acima do card */}
      <img
        src="/Logo-Full.png"
        alt="Mensalli"
        style={{ height: '48px', width: 'auto', marginBottom: '24px' }}
      />
      <Card padding="none" style={{
        // clamp encolhe o respiro no celular sem precisar de media query
        padding: 'clamp(24px, 7vw, 40px)',
        width: '100%',
        maxWidth: '400px',
        boxSizing: 'border-box'
      }}>
        <h1 style={{
          textAlign: 'center',
          margin: '0 0 28px',
          fontSize: '24px',
          fontWeight: 700,
          color: 'var(--color-text-primary)'
        }}>
          Boas vindas!
        </h1>

        <form onSubmit={handleAuth}>
          <Input
            label="E-mail"
            type="email"
            placeholder="seu@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect="off"
            size="lg"
            fullWidth
          />

          <div style={{ marginTop: '16px' }}>
            <Input
              label="Senha"
              type={showPassword ? 'text' : 'password'}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
              size="lg"
              fullWidth
              iconRight={
                <button
                  type="button"
                  className="ds-input-clear"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Esconder senha' : 'Mostrar senha'}
                  aria-pressed={showPassword}
                >
                  <Icon icon={showPassword ? 'mdi:eye-off-outline' : 'mdi:eye-outline'} width="20" />
                </button>
              }
            />
          </div>

          {/* Link Esqueci minha senha */}
          <div style={{ margin: '8px 0 20px' }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              iconRight="mdi:arrow-right"
              onClick={handleForgotPassword}
              loading={enviandoReset}
              style={{ paddingLeft: 0, paddingRight: 0 }}
            >
              Esqueci minha senha
            </Button>
          </div>

          {/* Mensagem de erro/sucesso */}
          {mensagem.texto && (
            <div role={mensagem.tipo === 'erro' ? 'alert' : 'status'} style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-lg)',
              marginBottom: '16px',
              backgroundColor: mensagem.tipo === 'erro' ? 'var(--danger-50)' : 'var(--mensalli-green-50)',
              border: `1px solid ${mensagem.tipo === 'erro' ? 'var(--danger-100)' : 'var(--mensalli-green-100)'}`,
              color: mensagem.tipo === 'erro' ? 'var(--danger-700)' : 'var(--color-brand-dark)',
              fontSize: '14px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}>
              <Icon icon={mensagem.tipo === 'erro' ? 'mdi:close-circle' : 'mdi:check-circle'} width="18" style={{ flexShrink: 0 }} />
              {mensagem.texto}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={loading}
            disabled={!isFormValid}
          >
            Continuar
          </Button>
        </form>

        {/* Link para Criar Conta */}
        <p style={{ textAlign: 'center', margin: '20px 0 0', fontSize: '14px', color: 'var(--color-text-secondary)' }}>
          Não tem uma conta?
          <a
            href="/signup"
            style={{
              color: 'var(--color-brand-fill)',
              marginLeft: '5px',
              textDecoration: 'none',
              fontWeight: 600
            }}
          >
            Criar conta grátis
          </a>
        </p>
      </Card>
    </div>
  )
}
