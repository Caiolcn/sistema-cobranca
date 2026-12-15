import { useState, useEffect, useCallback } from 'react'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import Button from './design-system/components/Button'
import Modal from './design-system/components/Modal'
import Select from './design-system/components/Select'
import { showToast } from './Toast'
import whatsappService from './services/whatsappService'
import { useUserPlan } from './hooks/useUserPlan'

function formatarValor(valor) {
  if (valor == null) return ''
  const n = typeof valor === 'string' ? parseFloat(valor) : valor
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n || 0)
}

function formatarData(iso) {
  if (!iso) return ''
  const [ano, mes, dia] = iso.split('T')[0].split('-')
  return `${dia}/${mes}/${ano}`
}

function formatarEnderecoCliente(devedor) {
  if (!devedor) return ''
  const partes = []
  if (devedor.endereco) {
    let rua = devedor.endereco
    if (devedor.numero) rua += `, ${devedor.numero}`
    if (devedor.complemento) rua += ` - ${devedor.complemento}`
    partes.push(rua)
  }
  if (devedor.bairro) partes.push(devedor.bairro)
  if (devedor.cidade && devedor.estado) partes.push(`${devedor.cidade}/${devedor.estado}`)
  else if (devedor.cidade) partes.push(devedor.cidade)
  if (devedor.cep) partes.push(`CEP ${devedor.cep}`)
  return partes.join(', ')
}

function formatarBlocoDadosCliente(devedor) {
  const partes = []
  if (devedor?.nome) partes.push(devedor.nome)
  if (devedor?.cpf) partes.push(devedor.cpf)
  if (devedor?.data_nascimento) partes.push(formatarData(devedor.data_nascimento))
  if (devedor?.telefone) partes.push(devedor.telefone)
  if (devedor?.email) partes.push(devedor.email)
  const endereco = formatarEnderecoCliente(devedor)
  if (endereco) partes.push(endereco)
  let texto = partes.join(', ')

  const respPartes = []
  if (devedor?.responsavel_nome) respPartes.push(devedor.responsavel_nome)
  if (devedor?.responsavel_telefone) respPartes.push(devedor.responsavel_telefone)
  if (respPartes.length > 0) {
    texto += `${texto ? ', ' : ''}representado(a) por ${respPartes.join(', ')}`
  }
  return texto
}

function formatarEnderecoEmpresa(empresa) {
  const partes = []
  if (empresa?.endereco) {
    let rua = empresa.endereco
    if (empresa?.numero) rua += `, ${empresa.numero}`
    if (empresa?.complemento) rua += ` - ${empresa.complemento}`
    partes.push(rua)
  }
  if (empresa?.bairro) partes.push(empresa.bairro)
  if (empresa?.cidade && empresa?.estado) partes.push(`${empresa.cidade}/${empresa.estado}`)
  else if (empresa?.cidade) partes.push(empresa.cidade)
  if (empresa?.cep) partes.push(`CEP ${empresa.cep}`)
  return partes.join(', ')
}

function formatarBlocoDadosEmpresa(empresa) {
  if (!empresa) return ''
  const partes = []
  if (empresa.nome_empresa) partes.push(empresa.nome_empresa)
  if (empresa.cpf_cnpj) partes.push(empresa.cpf_cnpj)
  const endereco = formatarEnderecoEmpresa(empresa)
  if (endereco) partes.push(endereco)
  if (empresa.telefone) partes.push(empresa.telefone)
  const email = empresa.email_empresa || empresa.email
  if (email) partes.push(email)
  if (empresa.site) partes.push(empresa.site)
  return partes.join(', ')
}

function substituirVariaveis(conteudo, devedor, empresa) {
  const nomeEmpresa = typeof empresa === 'string' ? empresa : (empresa?.nome_empresa || '')
  const empresaObj = typeof empresa === 'string' ? null : empresa
  return conteudo
    .replaceAll('{{dadosCliente}}', formatarBlocoDadosCliente(devedor))
    .replaceAll('{{dadosEmpresa}}', formatarBlocoDadosEmpresa(empresaObj))
    .replaceAll('{{nomeCliente}}', devedor?.nome || '')
    .replaceAll('{{cpfCliente}}', devedor?.cpf || '')
    .replaceAll('{{telefoneCliente}}', devedor?.telefone || '')
    .replaceAll('{{emailCliente}}', devedor?.email || '')
    .replaceAll('{{dataNascimento}}', formatarData(devedor?.data_nascimento))
    .replaceAll('{{nomeResponsavel}}', devedor?.responsavel_nome || '')
    .replaceAll('{{telefoneResponsavel}}', devedor?.responsavel_telefone || '')
    .replaceAll('{{enderecoCompletoCliente}}', formatarEnderecoCliente(devedor))
    .replaceAll('{{enderecoCliente}}', devedor?.endereco || '')
    .replaceAll('{{numeroCliente}}', devedor?.numero || '')
    .replaceAll('{{complementoCliente}}', devedor?.complemento || '')
    .replaceAll('{{bairroCliente}}', devedor?.bairro || '')
    .replaceAll('{{cidadeCliente}}', devedor?.cidade || '')
    .replaceAll('{{estadoCliente}}', devedor?.estado || '')
    .replaceAll('{{cepCliente}}', devedor?.cep || '')
    .replaceAll('{{nomePlano}}', devedor?.planos?.nome || devedor?.plano_nome || '')
    .replaceAll('{{valorPlano}}', formatarValor(devedor?.planos?.valor || devedor?.plano_valor))
    .replaceAll('{{nomeEmpresa}}', nomeEmpresa)
    .replaceAll('{{dataAtual}}', new Date().toLocaleDateString('pt-BR'))
}

export default function ContratosSection({ clienteId, devedor, userId, nomeEmpresa }) {
  const { isLocked } = useUserPlan()
  const locked = isLocked('pro')

  const [contratos, setContratos] = useState([])
  const [templates, setTemplates] = useState([])
  const [loading, setLoading] = useState(true)

  const [mostrarModal, setMostrarModal] = useState(false)
  const [templateSelecionado, setTemplateSelecionado] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [mostrarContratos, setMostrarContratos] = useState(true)

  const carregar = useCallback(async () => {
    if (!clienteId || !userId) return
    setLoading(true)
    const [contratosRes, templatesRes] = await Promise.all([
      supabase
        .from('contratos_enviados')
        .select('*')
        .eq('devedor_id', clienteId)
        .order('created_at', { ascending: false }),
      supabase
        .from('contratos_templates')
        .select('id, titulo, conteudo')
        .eq('user_id', userId)
        .eq('ativo', true)
        .order('titulo')
    ])
    setContratos(contratosRes.data || [])
    setTemplates(templatesRes.data || [])
    setLoading(false)
  }, [clienteId, userId])

  useEffect(() => { carregar() }, [carregar])

  const enviarContrato = async () => {
    if (!templateSelecionado) {
      showToast('Selecione um template', 'warning')
      return
    }
    const template = templates.find(t => t.id === templateSelecionado)
    if (!template) return

    setEnviando(true)
    try {
      const { data: tokenData, error: errToken } = await supabase.rpc('gerar_token_contrato')
      if (errToken) throw new Error('Erro ao gerar token: ' + errToken.message)

      const { data: empresa } = await supabase
        .from('usuarios')
        .select('nome_empresa, cpf_cnpj, endereco, numero, complemento, bairro, cidade, estado, cep, telefone, email_empresa, email, site')
        .eq('id', userId)
        .maybeSingle()

      const token = tokenData
      const conteudoInterpolado = substituirVariaveis(template.conteudo, devedor, empresa || nomeEmpresa)

      const { error: errInsert } = await supabase.from('contratos_enviados').insert({
        user_id: userId,
        devedor_id: clienteId,
        template_id: template.id,
        titulo: template.titulo,
        conteudo: conteudoInterpolado,
        link_token: token,
        status: 'enviado'
      })
      if (errInsert) throw new Error('Erro ao registrar contrato: ' + errInsert.message)

      const link = `${window.location.origin}/contrato/${token}`
      const telefone = devedor?.responsavel_telefone || devedor?.telefone
      const primeiroNome = (devedor?.nome || '').split(' ')[0] || 'Aluno'
      const mensagem = `Olá, ${primeiroNome}! 👋\n\n*${nomeEmpresa}* te enviou um contrato pra assinatura.\n\n📄 ${template.titulo}\n\nAbra o link abaixo, leia com atenção e assine:\n${link}\n\nQualquer dúvida, estamos à disposição.`

      const resultado = await whatsappService.enviarMensagem(telefone, mensagem)
      if (resultado.sucesso) {
        showToast('Contrato enviado pelo WhatsApp!', 'success')
      } else {
        showToast('Contrato registrado, mas WhatsApp falhou: ' + (resultado.erro || 'desconhecido'), 'warning')
      }

      setMostrarModal(false)
      setTemplateSelecionado('')
      await carregar()
    } catch (err) {
      showToast(err.message || 'Erro ao enviar contrato', 'error')
    } finally {
      setEnviando(false)
    }
  }

  const copiarLink = (token) => {
    const link = `${window.location.origin}/contrato/${token}`
    navigator.clipboard.writeText(link)
    showToast('Link copiado!', 'success')
  }

  const reenviarWhatsApp = async (contrato) => {
    const link = `${window.location.origin}/contrato/${contrato.link_token}`
    const telefone = devedor?.responsavel_telefone || devedor?.telefone
    const primeiroNome = (devedor?.nome || '').split(' ')[0] || 'Aluno'
    const mensagem = `Olá, ${primeiroNome}! 👋\n\nLembrete do contrato pendente de assinatura:\n\n📄 ${contrato.titulo}\n\n${link}`
    const resultado = await whatsappService.enviarMensagem(telefone, mensagem)
    if (resultado.sucesso) showToast('Lembrete enviado!', 'success')
    else showToast('Erro: ' + (resultado.erro || 'falha no envio'), 'warning')
  }

  if (locked) return null

  return (
    <div style={{
      backgroundColor: '#f8f9fa',
      borderRadius: '10px',
      padding: '16px',
      border: '1px solid #e9ecef',
      marginBottom: '16px'
    }}>
      <div
        onClick={() => setMostrarContratos(!mostrarContratos)}
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: 'pointer',
          gap: '8px',
          flexWrap: 'wrap'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Icon icon="mdi:file-document-outline" width="20" style={{ color: '#344848' }} />
          <span style={{ fontSize: '15px', fontWeight: '600', color: '#344848' }}>
            Contratos
          </span>
          {contratos.length > 0 && (
            <span style={{
              fontSize: '12px',
              fontWeight: '600',
              backgroundColor: 'var(--mensalli-green-50)',
              color: 'var(--color-brand-fill)',
              padding: '2px 8px',
              borderRadius: '10px'
            }}>
              {contratos.length} {contratos.length === 1 ? 'contrato' : 'contratos'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Button variant="primary" size="sm" icon="mdi:plus"
            onClick={(e) => {
              e.stopPropagation()
              if (templates.length === 0) {
                showToast('Crie um template em Configuração → Contratos primeiro', 'warning')
                return
              }
              setMostrarModal(true)
            }}
          >
            Enviar contrato
          </Button>
          <Icon icon={mostrarContratos ? 'mdi:chevron-up' : 'mdi:chevron-down'} width="20" color="#888" />
        </div>
      </div>

      {mostrarContratos && (
        <div style={{ marginTop: '16px' }}>
          {loading ? (
            <p style={{ textAlign: 'center', color: '#999', padding: '12px', fontSize: '13px' }}>Carregando...</p>
          ) : contratos.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '24px 16px', color: '#9ca3af' }}>
              <Icon icon="mdi:file-document-outline" width="32" style={{ opacity: 0.5 }} />
              <p style={{ margin: '8px 0 0', fontSize: '13px' }}>Nenhum contrato enviado ainda</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {contratos.map(c => (
            <div key={c.id} style={{
              display: 'flex', alignItems: 'center', gap: '10px',
              padding: '10px 12px', backgroundColor: '#f9fafb',
              border: '1px solid #e5e7eb', borderRadius: '8px'
            }}>
              <div style={{
                width: '32px', height: '32px', borderRadius: '6px',
                backgroundColor: c.status === 'assinado' ? '#dcfce7' : '#fef3c7',
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
              }}>
                <Icon
                  icon={c.status === 'assinado' ? 'mdi:file-check' : 'mdi:file-clock-outline'}
                  width="18"
                  style={{ color: c.status === 'assinado' ? '#16a34a' : '#b45309' }}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '13px', fontWeight: '600', color: '#1a1a1a', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  {c.titulo}
                  <span style={{
                    fontSize: '10px', fontWeight: '600', padding: '2px 6px', borderRadius: '4px',
                    color: c.status === 'assinado' ? '#166534' : '#92400e',
                    backgroundColor: c.status === 'assinado' ? '#bbf7d0' : '#fde68a'
                  }}>
                    {c.status === 'assinado' ? 'ASSINADO' : 'PENDENTE'}
                  </span>
                </div>
                <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px' }}>
                  Enviado em {formatarData(c.created_at)}
                  {c.status === 'assinado' && ` · Assinado por ${c.assinatura_nome} em ${formatarData(c.assinado_em)}`}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                <button
                  onClick={() => window.open(`/contrato/${c.link_token}`, '_blank')}
                  title="Ver contrato"
                  style={{ padding: '6px', backgroundColor: 'white', border: '1px solid #e5e7eb', borderRadius: '6px', cursor: 'pointer' }}
                >
                  <Icon icon="mdi:eye-outline" width="14" style={{ color: '#4b5563' }} />
                </button>
                <button
                  onClick={() => copiarLink(c.link_token)}
                  title="Copiar link"
                  style={{ padding: '6px', backgroundColor: 'white', border: '1px solid #e5e7eb', borderRadius: '6px', cursor: 'pointer' }}
                >
                  <Icon icon="mdi:link-variant" width="14" style={{ color: '#4b5563' }} />
                </button>
                {c.status === 'enviado' && (
                  <button
                    onClick={() => reenviarWhatsApp(c)}
                    title="Reenviar por WhatsApp"
                    style={{ padding: '6px', backgroundColor: '#dcfce7', border: '1px solid #bbf7d0', borderRadius: '6px', cursor: 'pointer' }}
                  >
                    <Icon icon="mdi:whatsapp" width="14" style={{ color: '#16a34a' }} />
                  </button>
                )}
              </div>
            </div>
          ))}
            </div>
          )}
        </div>
      )}

      <Modal
        isOpen={mostrarModal}
        onClose={() => { if (!enviando) setMostrarModal(false) }}
        size="sm"
        title="Enviar contrato"
        subtitle={`Será enviado ao WhatsApp de ${devedor?.nome?.split(' ')[0] || 'aluno'} com o link pra assinar.`}
      >
        <Modal.Body>
          <Select
            label="Template"
            portal
            placeholder="Selecione um template..."
            value={templateSelecionado}
            onChange={(v) => setTemplateSelecionado(v || '')}
            options={templates.map(t => ({ value: t.id, label: t.titulo }))}
          />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" onClick={() => setMostrarModal(false)} disabled={enviando}>Cancelar</Button>
          <Button variant="whatsapp" icon="mdi:whatsapp" onClick={enviarContrato} loading={enviando} disabled={!templateSelecionado}>
            Enviar
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
