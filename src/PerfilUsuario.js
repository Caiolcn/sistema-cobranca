import { useState, useEffect } from 'react'
import { supabase } from './supabaseClient'
import { showToast } from './Toast'
import { SkeletonList } from './components/Skeleton'
import Badge from './design-system/components/Badge'
import Button from './design-system/components/Button'
import Card from './design-system/components/Card'
import Input from './design-system/components/Input'
import Modal from './design-system/components/Modal'

export default function PerfilUsuario({ onClose }) {
  const [loading, setLoading] = useState(true)
  const [salvando, setSalvando] = useState(false)

  // Dados do usuário
  const [email, setEmail] = useState('')
  const [nomeCompleto, setNomeCompleto] = useState('')
  const [erroNome, setErroNome] = useState('')
  const [telefone, setTelefone] = useState('')
  const [cpfCnpj, setCpfCnpj] = useState('')
  const [plano, setPlano] = useState('starter')
  const [statusConta, setStatusConta] = useState('ativo')
  const [limiteMe, setLimiteMensal] = useState(100)
  const [mensagensUsadas, setMensagensUsadas] = useState(0)

  useEffect(() => {
    carregarDados()
  }, [])

  const carregarDados = async () => {
    setLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()

      if (user) {
        // Buscar dados do usuário
        const { data, error } = await supabase
          .from('usuarios')
          .select('email, nome_completo, telefone, cpf_cnpj, plano, status_conta, limite_mensal')
          .eq('id', user.id)
          .single()

        if (data) {
          setEmail(data.email || '')
          setNomeCompleto(data.nome_completo || '')
          setTelefone(data.telefone || '')
          setCpfCnpj(data.cpf_cnpj || '')
          // Mapear planos antigos para novos
          let planoAtual = data.plano || 'starter'
          if (planoAtual === 'basico') planoAtual = 'starter'
          if (planoAtual === 'enterprise') planoAtual = 'premium'
          if (planoAtual === 'business') planoAtual = 'premium'
          setPlano(planoAtual)
          setStatusConta(data.status_conta || 'ativo')
          setLimiteMensal(data.limite_mensal || 100)
        } else if (error && error.code === 'PGRST116') {
          // Usuário não existe na tabela, usar dados do auth
          setEmail(user.email)
        }

        // Buscar uso de mensagens
        const { data: controleData } = await supabase
          .from('controle_planos')
          .select('usage_count')
          .eq('user_id', user.id)
          .single()

        if (controleData) {
          setMensagensUsadas(controleData.usage_count || 0)
        }
      }
    } catch (error) {
      console.error('Erro ao carregar dados:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    // O Input do design system não repassa o required nativo: valida aqui
    if (!nomeCompleto.trim()) {
      setErroNome('Informe seu nome completo')
      return
    }
    setErroNome('')
    setSalvando(true)

    try {
      const { data: { user } } = await supabase.auth.getUser()

      const { error } = await supabase
        .from('usuarios')
        .upsert({
          id: user.id,
          email: user.email,
          nome_completo: nomeCompleto,
          telefone: telefone,
          cpf_cnpj: cpfCnpj
          // plano e status_conta não vão aqui: são só leitura nesta tela
          // e regravar daqui trocava nomes antigos de plano no banco
        })

      if (error) throw error

      showToast('Dados atualizados!', 'success')
      onClose()
    } catch (error) {
      showToast('Erro ao salvar: ' + error.message, 'error')
    } finally {
      setSalvando(false)
    }
  }

  const NOMES_PLANO = { starter: 'Starter', pro: 'Pro', premium: 'Premium' }
  const restantes = limiteMe - mensagensUsadas
  const pct = limiteMe > 0 ? Math.min((mensagensUsadas / limiteMe) * 100, 100) : 100
  const corBarra = mensagensUsadas >= limiteMe
    ? 'var(--danger-500)'
    : mensagensUsadas >= limiteMe * 0.8 ? 'var(--warning-500)' : 'var(--color-brand-fill)'
  const contaAtiva = statusConta === 'ativo'

  return (
    <Modal isOpen onClose={onClose} title="Meu perfil" size="md" closeOnBackdrop={!salvando}>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
        <Modal.Body>
          {loading ? (
            <SkeletonList count={4} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Uso de mensagens no mês */}
              <Card padding="default" style={{ backgroundColor: 'var(--neutral-50)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                  <h3 className="ds-text-h4" style={{ margin: 0, color: 'var(--color-text-primary)' }}>Uso de mensagens</h3>
                  <span className="ds-text-caption" style={{ color: 'var(--color-text-muted)' }}>Mês atual</span>
                </div>
                <div className="ds-text-body-sm" style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', color: 'var(--color-text-secondary)' }}>
                  <span>Enviadas: <strong>{mensagensUsadas}</strong></span>
                  <span>Limite: <strong>{limiteMe}</strong></span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Mensagens usadas no mês"
                  aria-valuemin={0}
                  aria-valuemax={limiteMe}
                  aria-valuenow={Math.min(mensagensUsadas, limiteMe)}
                  style={{ width: '100%', height: '8px', backgroundColor: 'var(--neutral-200)', borderRadius: 'var(--radius-full)', overflow: 'hidden' }}
                >
                  <div style={{ width: `${pct}%`, height: '100%', backgroundColor: corBarra, transition: 'width var(--duration-200) var(--ease-out)' }} />
                </div>
                <div className="ds-text-body-sm" style={{ marginTop: '10px', color: 'var(--color-text-secondary)' }}>
                  {restantes > 0 ? (
                    <span>Restam <strong>{restantes} mensagens</strong> neste mês</span>
                  ) : (
                    <span style={{ color: 'var(--danger-700)', fontWeight: 600 }}>Limite mensal atingido</span>
                  )}
                </div>
              </Card>

              <Input
                label="E-mail"
                type="email"
                value={email}
                disabled
                helper="O e-mail não pode ser alterado"
              />

              <Input
                label="Nome completo"
                required
                placeholder="Seu nome completo"
                value={nomeCompleto}
                onChange={(e) => { setNomeCompleto(e.target.value); if (erroNome) setErroNome('') }}
                error={erroNome || undefined}
                autoComplete="name"
              />

              <Input
                label="Telefone / WhatsApp"
                type="tel"
                inputMode="tel"
                placeholder="62982466639"
                value={telefone}
                onChange={(e) => setTelefone(e.target.value)}
              />

              <Input
                label="CPF / CNPJ"
                inputMode="numeric"
                placeholder="000.000.000-00"
                value={cpfCnpj}
                onChange={(e) => setCpfCnpj(e.target.value)}
              />

              {/* Plano e situação: só leitura */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                <Badge variant="primary" icon="mdi:star-outline" size="md">
                  Plano {NOMES_PLANO[plano] || plano}
                </Badge>
                <Badge variant={contaAtiva ? 'success' : 'danger'} dot size="md">
                  {contaAtiva ? 'Conta ativa' : `Conta ${statusConta}`}
                </Badge>
              </div>
              <p className="ds-text-caption" style={{ margin: '-8px 0 0', color: 'var(--color-text-muted)' }}>
                Para mudar de plano, vá em Configurações › Minha Assinatura.
              </p>
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
          <Button type="submit" variant="primary" loading={salvando} disabled={salvando || loading}>
            Salvar alterações
          </Button>
        </Modal.Footer>
      </form>
    </Modal>
  )
}
