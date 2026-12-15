import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import PublicPage from '../design-system/components/PublicPage'
import Card from '../design-system/components/Card'
import Button from '../design-system/components/Button'
import { QRCodeSVG } from 'qrcode.react'
import { gerarPixCopiaCola, gerarTxId } from '../services/pixService'

export default function PaginaPagamento() {
  const { token } = useParams()
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState(null)
  const [dados, setDados] = useState(null)
  const [pixCopied, setPixCopied] = useState(false)
  const [pixCode, setPixCode] = useState('')

  useEffect(() => {
    carregarDados()
  }, [token])

  const carregarDados = async () => {
    try {
      // A função do banco devolve só este link, confere a validade de 24h no
      // servidor e registra a visualização.
      const { data: link, error: linkError } = await supabase
        .rpc('link_pagamento_por_token', { p_token: token })

      if (link?.erro === 'expirado') {
        setErro('Este link de pagamento expirou. Solicite um novo link.')
        setLoading(false)
        return
      }

      if (linkError || !link || link.erro) {
        console.error('Erro ao buscar link:', linkError || link?.erro)
        setErro('Link de pagamento não encontrado ou expirado.')
        setLoading(false)
        return
      }

      // Verificar se tem chave PIX
      if (!link.chave_pix) {
        setErro('Chave PIX não configurada. Entre em contato com o estabelecimento.')
        setLoading(false)
        return
      }

      // Gerar código PIX usando dados armazenados no link
      const codigoPix = gerarPixCopiaCola({
        chavePix: link.chave_pix,
        valor: parseFloat(link.valor),
        nomeRecebedor: link.nome_empresa || 'Empresa',
        cidadeRecebedor: 'SAO PAULO', // Cidade padrão para PIX
        txid: gerarTxId(link.mensalidade_id)
      })

      setPixCode(codigoPix)
      setDados(link)
      setLoading(false)

    } catch (error) {
      console.error('Erro ao carregar dados:', error)
      setErro('Erro ao carregar dados do pagamento.')
      setLoading(false)
    }
  }

  const copiarPix = async () => {
    try {
      await navigator.clipboard.writeText(pixCode)
      setPixCopied(true)
      setTimeout(() => setPixCopied(false), 3000)
    } catch (error) {
      // Fallback para navegadores que não suportam clipboard API
      const textArea = document.createElement('textarea')
      textArea.value = pixCode
      document.body.appendChild(textArea)
      textArea.select()
      document.execCommand('copy')
      document.body.removeChild(textArea)
      setPixCopied(true)
      setTimeout(() => setPixCopied(false), 3000)
    }
  }

  const formatarValor = (valor) => {
    return parseFloat(valor).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    })
  }

  const rotulo = { margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }

  const formatarData = (data) => {
    return new Date(data + 'T00:00:00').toLocaleDateString('pt-BR')
  }

  if (loading) return <PublicPage.Carregando texto="Carregando dados do pagamento…" />

  if (erro) return <PublicPage.Erro titulo="Não deu para abrir o pagamento" descricao={erro} />

  return (
    <PublicPage>
      <PublicPage.Cabecalho nome={dados?.nome_empresa || 'Pagamento'} icone="mdi:store-outline" subtitulo="Pagamento via Pix" />

      <Card elevation="elevated" padding="none">
        {/* Quem paga, quanto e quando */}
        <div style={{ padding: 'var(--space-5)', borderBottom: '1px solid var(--color-border-subtle)' }}>
          <p style={rotulo}>Aluno</p>
          <p style={{ margin: '4px 0 var(--space-4)', fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>
            {dados?.cliente_nome}
          </p>
          <div style={{ display: 'flex', gap: 'var(--space-6)', alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <p style={rotulo}>Valor</p>
              <p style={{ margin: '4px 0 0', fontSize: 26, fontWeight: 700, color: 'var(--color-text-primary)' }}>
                {formatarValor(dados?.valor)}
              </p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <p style={rotulo}>Vencimento</p>
              <p style={{ margin: '4px 0 0', fontSize: 16, fontWeight: 500, color: 'var(--color-text-primary)' }}>
                {formatarData(dados?.data_vencimento)}
              </p>
            </div>
          </div>
        </div>

        {/* QR Code + copia e cola */}
        <div style={{ padding: 'var(--space-5)', textAlign: 'center' }}>
          <p style={{ margin: '0 0 var(--space-4)', fontSize: 14, color: 'var(--color-text-secondary)' }}>
            Escaneie o QR Code no app do seu banco
          </p>
          <div style={{
            display: 'inline-block', padding: 'var(--space-4)', background: '#fff',
            borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-border-subtle)'
          }}>
            {/* fundo branco fixo de propósito: QR precisa de contraste pra leitura */}
            <QRCodeSVG value={pixCode} size={200} level="M" includeMargin={false} />
          </div>
          <p style={{ margin: 'var(--space-4) 0 var(--space-3)', fontSize: 13, color: 'var(--color-text-muted)' }}>
            Ou copie o código Pix
          </p>

          <Button
            variant="primary"
            size="lg"
            fullWidth
            icon={pixCopied ? 'mdi:check' : 'mdi:content-copy'}
            onClick={copiarPix}
          >
            {pixCopied ? 'Código copiado!' : 'Copiar Pix copia e cola'}
          </Button>
          <span role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {pixCopied ? 'Código Pix copiado' : ''}
          </span>

          <div style={{
            marginTop: 'var(--space-3)', padding: 'var(--space-3)', background: 'var(--neutral-50)',
            border: '1px solid var(--color-border-subtle)', borderRadius: 'var(--radius-md)',
            wordBreak: 'break-all', fontSize: 11, color: 'var(--color-text-secondary)', fontFamily: 'var(--font-mono, monospace)',
            maxHeight: 80, overflow: 'auto', textAlign: 'left'
          }}>
            {pixCode}
          </div>
        </div>
      </Card>

      {/* Como pagar */}
      <Card padding="default" style={{ marginTop: 'var(--space-4)' }}>
        <h3 style={{ margin: '0 0 var(--space-2)', fontSize: 14, fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Como pagar
        </h3>
        <ol style={{ margin: 0, padding: '0 0 0 20px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.8 }}>
          <li>Abra o app do seu banco</li>
          <li>Escolha pagar com Pix</li>
          <li>Escaneie o QR Code ou cole o código</li>
          <li>Confirme o pagamento</li>
        </ol>
      </Card>

      <PublicPage.Rodape>Link válido por 24 horas</PublicPage.Rodape>
    </PublicPage>
  )
}
