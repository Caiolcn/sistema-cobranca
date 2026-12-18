import React, { useState, useEffect } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from './supabaseClient'
import Card from './design-system/components/Card'
import Input from './design-system/components/Input'
import Button from './design-system/components/Button'
import { useNavigate } from 'react-router-dom'

function ResetPassword() {
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [sessionReady, setSessionReady] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    // Verificar se há uma sessão de recovery ativa
    const checkSession = async () => {
      const { data: { session } } = await supabase.auth.getSession()

      if (session) {
        setSessionReady(true)
      } else {
        // Aguardar o evento de auth state change (quando o token é processado)
        const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
          if (event === 'PASSWORD_RECOVERY') {
            setSessionReady(true)
          } else if (event === 'SIGNED_IN' && session) {
            setSessionReady(true)
          }
        })

        return () => subscription.unsubscribe()
      }
    }

    checkSession()
  }, [])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setMessage('')

    if (password !== confirmPassword) {
      setError('As senhas não coincidem')
      return
    }

    if (password.length < 6) {
      setError('A senha deve ter pelo menos 6 caracteres')
      return
    }

    setLoading(true)

    try {
      const { error } = await supabase.auth.updateUser({
        password: password
      })

      if (error) throw error

      setMessage('Senha alterada com sucesso! Redirecionando...')

      setTimeout(() => {
        navigate('/login')
      }, 2000)

    } catch (err) {
      // Proteção contra senha vazada (Supabase Auth): mensagem vem em inglês
      const vazada = (err?.code === 'weak_password' && (err.reasons || []).includes('pwned')) ||
        /known to be weak/i.test(err?.message || '')
      setError(vazada
        ? 'Essa senha é muito comum e já apareceu em vazamentos de outros sites. Escolha outra.'
        : 'Erro ao alterar senha: ' + err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{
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
      <Card padding="none" style={{ padding: 'clamp(24px, 7vw, 40px)', maxWidth: '400px', width: '100%', boxSizing: 'border-box' }}>
        <h1 style={{ fontSize: '24px', fontWeight: 700, color: 'var(--color-text-primary)', margin: '0 0 6px', textAlign: 'center' }}>
          Redefinir senha
        </h1>
        <p style={{ color: 'var(--color-text-secondary)', fontSize: '14px', margin: '0 0 24px', textAlign: 'center' }}>
          Digite sua nova senha abaixo
        </p>

        {!sessionReady ? (
          <div role="status" style={{ textAlign: 'center', padding: '12px 0', color: 'var(--color-text-secondary)', fontSize: '14px' }}>
            <p style={{ margin: 0 }}>Processando link de recuperação...</p>
            <p style={{ fontSize: '12px', color: 'var(--color-text-muted)', margin: '10px 0 0' }}>
              Se demorar muito, solicite um novo link de recuperação.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <Input
              label="Nova senha"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mínimo de 6 caracteres"
              required
              minLength={6}
              size="lg"
              fullWidth
            />
            <Input
              label="Confirmar senha"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repita a nova senha"
              required
              minLength={6}
              size="lg"
              fullWidth
            />

            {(error || message) && (
              <div role={error ? 'alert' : 'status'} style={{
                padding: '12px 14px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: error ? 'var(--danger-50)' : 'var(--mensalli-green-50)',
                border: `1px solid ${error ? 'var(--danger-100)' : 'var(--mensalli-green-100)'}`,
                color: error ? 'var(--danger-700)' : 'var(--color-brand-dark)',
                fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px'
              }}>
                <Icon icon={error ? 'mdi:close-circle' : 'mdi:check-circle'} width="18" style={{ flexShrink: 0 }} />
                {error || message}
              </div>
            )}

            <Button type="submit" variant="primary" size="lg" fullWidth loading={loading} style={{ marginTop: '4px' }}>
              Alterar senha
            </Button>
          </form>
        )}

        <p style={{ textAlign: 'center', margin: '20px 0 0', fontSize: '14px' }}>
          <a href="/login" style={{ color: 'var(--color-brand-fill)', textDecoration: 'none', fontWeight: 600 }}>
            Voltar para o login
          </a>
        </p>
      </Card>
    </div>
  )
}

export default ResetPassword
