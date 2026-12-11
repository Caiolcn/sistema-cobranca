import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from './supabaseClient'
import { Icon } from '@iconify/react'
import { showToast } from './Toast'
import ConfirmModal from './ConfirmModal'
import { useUser } from './contexts/UserContext'
import { useUserPlan } from './hooks/useUserPlan'
import useWindowSize from './hooks/useWindowSize'
import { SkeletonList } from './components/Skeleton'
import Alert from './design-system/components/Alert'
import Button from './design-system/components/Button'
import Card from './design-system/components/Card'
import EmptyState from './design-system/components/EmptyState'
import Input from './design-system/components/Input'
import Modal from './design-system/components/Modal'
import Textarea from './design-system/components/Textarea'

const VARIAVEIS_DISPONIVEIS = [
  { chave: 'dadosCliente', desc: 'Texto corrido com os dados da ficha do aluno (nome, CPF, nascimento, telefone, e-mail, endereço e responsável), separados por vírgula. Pula campos vazios.', bloco: true },
  { chave: 'dadosEmpresa', desc: 'Texto corrido com os dados da sua empresa (nome, CNPJ, endereço, telefone, e-mail e site), separados por vírgula. Pula campos vazios.', bloco: true },
  { chave: 'nomeCliente', desc: 'Nome completo do aluno' },
  { chave: 'cpfCliente', desc: 'CPF do aluno' },
  { chave: 'telefoneCliente', desc: 'Telefone do aluno' },
  { chave: 'emailCliente', desc: 'E-mail do aluno' },
  { chave: 'dataNascimento', desc: 'Data de nascimento' },
  { chave: 'nomeResponsavel', desc: 'Nome do responsável legal' },
  { chave: 'telefoneResponsavel', desc: 'Telefone do responsável' },
  { chave: 'enderecoCompletoCliente', desc: 'Endereço completo formatado (rua, número, complemento, bairro, cidade/UF, CEP)' },
  { chave: 'enderecoCliente', desc: 'Rua/logradouro do aluno' },
  { chave: 'numeroCliente', desc: 'Número do endereço' },
  { chave: 'complementoCliente', desc: 'Complemento do endereço (apto, bloco, etc.)' },
  { chave: 'bairroCliente', desc: 'Bairro do aluno' },
  { chave: 'cidadeCliente', desc: 'Cidade do aluno' },
  { chave: 'estadoCliente', desc: 'UF do aluno' },
  { chave: 'cepCliente', desc: 'CEP do aluno' },
  { chave: 'nomePlano', desc: 'Nome do plano contratado' },
  { chave: 'valorPlano', desc: 'Valor do plano' },
  { chave: 'nomeEmpresa', desc: 'Nome da sua empresa' },
  { chave: 'dataAtual', desc: 'Data do envio (ex: 22/04/2026)' }
]

const MODELO_MENSALIDADE_ADULTO = `CONTRATO DE PRESTAÇÃO DE SERVIÇOS

Pelo presente instrumento particular, de um lado {{nomeEmpresa}}, doravante denominada CONTRATADA, e de outro {{nomeCliente}}, CPF {{cpfCliente}}, telefone {{telefoneCliente}}, doravante denominado(a) CONTRATANTE, têm entre si justo e contratado o seguinte:

CLÁUSULA 1ª — DO OBJETO
A CONTRATADA prestará ao CONTRATANTE os serviços conforme plano "{{nomePlano}}", nas dependências da CONTRATADA, dentro dos horários e condições por ela estabelecidos.

CLÁUSULA 2ª — DA VIGÊNCIA
O presente contrato tem prazo indeterminado, com início na data de assinatura, podendo ser rescindido por qualquer das partes mediante comunicação prévia de 30 (trinta) dias.

CLÁUSULA 3ª — DO VALOR E PAGAMENTO
O CONTRATANTE pagará mensalmente o valor de {{valorPlano}}, com vencimento conforme acordado no ato da matrícula. O atraso superior a 10 (dez) dias implica suspensão do acesso até regularização do débito.

CLÁUSULA 4ª — DAS OBRIGAÇÕES DO CONTRATANTE
a) Efetuar os pagamentos pontualmente, na forma e prazo ajustados;
b) Respeitar as normas internas, horários e demais regulamentos da CONTRATADA;
c) Comunicar quaisquer alterações de dados cadastrais;
d) Apresentar atestado médico quando solicitado pela CONTRATADA;
e) Informar restrições médicas, lesões ou condições especiais que impactem a prática.

CLÁUSULA 5ª — DA AUTORIZAÇÃO DE USO DE IMAGEM
O CONTRATANTE autoriza, em caráter gratuito, o uso de sua imagem captada durante as atividades em materiais institucionais e redes sociais da CONTRATADA, podendo, a qualquer tempo, revogar tal autorização mediante comunicação por escrito.

CLÁUSULA 6ª — DAS DISPOSIÇÕES GERAIS
As partes declaram, sob as penas da lei, estarem de pleno acordo com as cláusulas aqui estabelecidas. Fica eleito o foro da comarca da sede da CONTRATADA para dirimir eventuais controvérsias oriundas deste contrato.

E por estarem justas e contratadas, as partes assinam o presente instrumento.

Data: {{dataAtual}}


_________________________________
{{nomeCliente}}
CPF: {{cpfCliente}}
CONTRATANTE


_________________________________
{{nomeEmpresa}}
CONTRATADA`

const MODELO_MENSALIDADE_MENOR = `CONTRATO DE PRESTAÇÃO DE SERVIÇOS — ALUNO MENOR DE IDADE

Pelo presente instrumento particular, de um lado {{nomeEmpresa}}, doravante denominada CONTRATADA, e de outro {{nomeResponsavel}}, telefone {{telefoneResponsavel}}, na qualidade de responsável legal pelo(a) menor {{nomeCliente}}, nascido(a) em {{dataNascimento}}, doravante denominado(a) ALUNO(A), têm entre si justo e contratado o seguinte:

CLÁUSULA 1ª — DO OBJETO
A CONTRATADA prestará ao(à) ALUNO(A) os serviços conforme plano "{{nomePlano}}", nas dependências da CONTRATADA, dentro dos horários e condições por ela estabelecidos.

CLÁUSULA 2ª — DA AUTORIZAÇÃO E RESPONSABILIDADE PARENTAL
O(A) RESPONSÁVEL declara expressamente:
a) Autorizar a participação do(a) ALUNO(A) em todas as atividades oferecidas pela CONTRATADA dentro do plano contratado;
b) Estar ciente da natureza das atividades praticadas e dos eventuais riscos inerentes;
c) Que o(a) ALUNO(A) se encontra em condições físicas e de saúde compatíveis com a prática, comprometendo-se a comunicar qualquer alteração.

CLÁUSULA 3ª — DA VIGÊNCIA
O presente contrato tem prazo indeterminado, com início na data de assinatura, podendo ser rescindido por qualquer das partes mediante comunicação prévia de 30 (trinta) dias.

CLÁUSULA 4ª — DO VALOR E PAGAMENTO
O(A) RESPONSÁVEL pagará mensalmente o valor de {{valorPlano}}, com vencimento conforme acordado no ato da matrícula. O atraso superior a 10 (dez) dias implica suspensão do acesso até regularização do débito.

CLÁUSULA 5ª — DA ENTRADA, SAÍDA E EMERGÊNCIAS
a) O(A) ALUNO(A) somente poderá ser entregue ou retirado pelo(a) RESPONSÁVEL ou por pessoas previamente autorizadas por escrito;
b) Em caso de emergência médica, a CONTRATADA está autorizada a prestar os primeiros socorros e acionar atendimento médico, contatando imediatamente o(a) RESPONSÁVEL no telefone {{telefoneResponsavel}};
c) O(A) RESPONSÁVEL se compromete a manter os contatos de emergência sempre atualizados.

CLÁUSULA 6ª — DA AUTORIZAÇÃO DE USO DE IMAGEM
O(A) RESPONSÁVEL autoriza, em caráter gratuito, o uso da imagem do(a) ALUNO(A) captada durante as atividades em materiais institucionais e redes sociais da CONTRATADA, podendo, a qualquer tempo, revogar tal autorização mediante comunicação por escrito.

CLÁUSULA 7ª — DAS OBRIGAÇÕES DO(A) RESPONSÁVEL
a) Efetuar os pagamentos pontualmente;
b) Manter os dados cadastrais e contatos de emergência atualizados;
c) Comunicar restrições médicas, alergias ou quaisquer condições especiais do(a) ALUNO(A);
d) Respeitar e fazer respeitar as normas internas e horários da CONTRATADA.

CLÁUSULA 8ª — DAS DISPOSIÇÕES GERAIS
As partes declaram estar de pleno acordo com as cláusulas aqui estabelecidas. Fica eleito o foro da comarca da sede da CONTRATADA para dirimir eventuais controvérsias oriundas deste contrato.

E por estarem justas e contratadas, as partes assinam o presente instrumento.

Data: {{dataAtual}}


_________________________________
{{nomeResponsavel}}
RESPONSÁVEL LEGAL POR {{nomeCliente}}


_________________________________
{{nomeEmpresa}}
CONTRATADA`

const MODELO_FIDELIDADE = `CONTRATO DE PRESTAÇÃO DE SERVIÇOS — PLANO COM FIDELIDADE

Pelo presente instrumento particular, de um lado {{nomeEmpresa}}, doravante denominada CONTRATADA, e de outro {{nomeCliente}}, CPF {{cpfCliente}}, telefone {{telefoneCliente}}, doravante denominado(a) CONTRATANTE, têm entre si justo e contratado o seguinte:

CLÁUSULA 1ª — DO OBJETO
A CONTRATADA prestará ao CONTRATANTE os serviços conforme plano "{{nomePlano}}", em regime de fidelização, nos termos das cláusulas a seguir.

CLÁUSULA 2ª — DA VIGÊNCIA E DA FIDELIDADE
O presente contrato vigorará pelo período de [_____] meses, contados a partir da data de assinatura. Em razão deste prazo, o CONTRATANTE recebe condição comercial diferenciada, com desconto sobre o valor da mensalidade avulsa.

CLÁUSULA 3ª — DO VALOR E PAGAMENTO
O CONTRATANTE pagará mensalmente o valor de {{valorPlano}}, com vencimento conforme acordado no ato da matrícula. O atraso superior a 10 (dez) dias implica suspensão do acesso até regularização do débito.

CLÁUSULA 4ª — DA RESCISÃO ANTECIPADA
O CONTRATANTE poderá rescindir o presente contrato antes do término do período de fidelidade, ficando obrigado, neste caso, ao pagamento de multa correspondente a 30% (trinta por cento) do valor proporcional ao saldo restante do contrato, nos termos do art. 413 do Código Civil.

A multa não será aplicada nas seguintes hipóteses, devidamente comprovadas:
a) Incapacidade médica para a prática (mediante atestado médico);
b) Mudança de domicílio para localidade superior a 50 km da sede da CONTRATADA;
c) Desemprego involuntário comprovado por documento idôneo.

CLÁUSULA 5ª — DA RENOVAÇÃO
Ao término do período de fidelidade, o contrato será automaticamente convertido em prazo indeterminado, podendo qualquer das partes rescindi-lo mediante aviso prévio de 30 (trinta) dias, sem incidência de multa.

CLÁUSULA 6ª — DAS OBRIGAÇÕES DO CONTRATANTE
a) Efetuar os pagamentos pontualmente;
b) Respeitar as normas internas, horários e demais regulamentos da CONTRATADA;
c) Comunicar quaisquer alterações de dados cadastrais;
d) Apresentar atestado médico quando solicitado;
e) Informar restrições médicas, lesões ou condições especiais que impactem a prática.

CLÁUSULA 7ª — DA AUTORIZAÇÃO DE USO DE IMAGEM
O CONTRATANTE autoriza, em caráter gratuito, o uso de sua imagem captada durante as atividades em materiais institucionais e redes sociais da CONTRATADA, podendo, a qualquer tempo, revogar tal autorização mediante comunicação por escrito.

CLÁUSULA 8ª — DAS DISPOSIÇÕES GERAIS
As partes declaram estar de pleno acordo com as cláusulas aqui estabelecidas. Fica eleito o foro da comarca da sede da CONTRATADA para dirimir eventuais controvérsias oriundas deste contrato.

E por estarem justas e contratadas, as partes assinam o presente instrumento.

Data: {{dataAtual}}


_________________________________
{{nomeCliente}}
CPF: {{cpfCliente}}
CONTRATANTE


_________________________________
{{nomeEmpresa}}
CONTRATADA`

const MODELO_PACOTE_AULAS = `CONTRATO DE PRESTAÇÃO DE SERVIÇOS — PACOTE DE AULAS

Pelo presente instrumento particular, de um lado {{nomeEmpresa}}, doravante denominada CONTRATADA, e de outro {{nomeCliente}}, CPF {{cpfCliente}}, telefone {{telefoneCliente}}, doravante denominado(a) CONTRATANTE, têm entre si justo e contratado o seguinte:

CLÁUSULA 1ª — DO OBJETO
A CONTRATADA prestará ao CONTRATANTE pacote de aulas conforme plano "{{nomePlano}}", composto por [_____] aulas, a serem utilizadas conforme as cláusulas a seguir.

CLÁUSULA 2ª — DA VALIDADE
O CONTRATANTE deverá utilizar todas as aulas contratadas dentro do prazo de [_____] dias, contados da data de assinatura. As aulas não utilizadas dentro do prazo serão consideradas perdidas, sem direito a reembolso ou prorrogação, salvo em caso de afastamento por motivo médico devidamente comprovado.

CLÁUSULA 3ª — DO VALOR E PAGAMENTO
Pelo pacote contratado, o CONTRATANTE pagará o valor total de {{valorPlano}}, no ato da contratação ou conforme parcelamento previamente acordado entre as partes.

CLÁUSULA 4ª — DOS AGENDAMENTOS, CANCELAMENTOS E FALTAS
a) As aulas devem ser previamente agendadas, conforme disponibilidade da CONTRATADA;
b) Cancelamentos com antecedência inferior a [_____] horas serão debitados do pacote;
c) Faltas sem aviso prévio serão integralmente debitadas do pacote;
d) Reagendamentos respeitarão a disponibilidade da grade e o prazo de validade do pacote.

CLÁUSULA 5ª — DA NÃO RENOVAÇÃO AUTOMÁTICA
O presente pacote NÃO se renova automaticamente. Ao término ou esgotamento das aulas, novo pacote deverá ser contratado mediante novo instrumento.

CLÁUSULA 6ª — DAS OBRIGAÇÕES DO CONTRATANTE
a) Respeitar os horários previamente agendados;
b) Apresentar-se em condições físicas e de saúde adequadas para a prática;
c) Comunicar restrições médicas, lesões ou condições especiais que impactem a prática;
d) Cumprir as normas internas e regulamentos da CONTRATADA.

CLÁUSULA 7ª — DA AUTORIZAÇÃO DE USO DE IMAGEM
O CONTRATANTE autoriza, em caráter gratuito, o uso de sua imagem captada durante as atividades em materiais institucionais e redes sociais da CONTRATADA, podendo, a qualquer tempo, revogar tal autorização mediante comunicação por escrito.

CLÁUSULA 8ª — DAS DISPOSIÇÕES GERAIS
As partes declaram estar de pleno acordo com as cláusulas aqui estabelecidas. Fica eleito o foro da comarca da sede da CONTRATADA para dirimir eventuais controvérsias oriundas deste contrato.

E por estarem justas e contratadas, as partes assinam o presente instrumento.

Data: {{dataAtual}}


_________________________________
{{nomeCliente}}
CPF: {{cpfCliente}}
CONTRATANTE


_________________________________
{{nomeEmpresa}}
CONTRATADA`

const MODELOS_PADRAO = [
  {
    id: 'mensalidade_adulto',
    titulo: 'Prestação de Serviços — Aluno Adulto',
    descricao: 'Plano mensal recorrente, prazo indeterminado, rescisão com aviso de 30 dias.',
    icone: 'mdi:account-cash-outline',
    conteudo: MODELO_MENSALIDADE_ADULTO
  },
  {
    id: 'mensalidade_menor',
    titulo: 'Prestação de Serviços — Menor de Idade',
    descricao: 'Assinado pelo responsável legal, com autorização parental e contato de emergência.',
    icone: 'mdi:account-child-outline',
    conteudo: MODELO_MENSALIDADE_MENOR
  },
  {
    id: 'fidelidade',
    titulo: 'Plano com Fidelidade',
    descricao: 'Trimestral, semestral ou anual com desconto e multa rescisória de 30% sobre saldo.',
    icone: 'mdi:calendar-check-outline',
    conteudo: MODELO_FIDELIDADE
  },
  {
    id: 'pacote_aulas',
    titulo: 'Pacote de Aulas (Créditos)',
    descricao: 'Quantidade fechada de aulas com prazo de validade, sem renovação automática.',
    icone: 'mdi:ticket-confirmation-outline',
    conteudo: MODELO_PACOTE_AULAS
  }
]

export default function ContratosTemplates() {
  const { userId, loading: loadingUser } = useUser()
  const { isLocked, loading: loadingPlan } = useUserPlan()
  const { isMobile } = useWindowSize()
  const navigate = useNavigate()

  const [templates, setTemplates] = useState([])
  const [loading, setLoading] = useState(true)

  const [mostrarModal, setMostrarModal] = useState(false)
  const [etapaModal, setEtapaModal] = useState('editar') // 'escolher' | 'editar'
  const [templateEditando, setTemplateEditando] = useState(null)
  const [formTitulo, setFormTitulo] = useState('')
  const [formConteudo, setFormConteudo] = useState('')
  const [salvando, setSalvando] = useState(false)

  const [confirmDelete, setConfirmDelete] = useState({ show: false, template: null })

  const plano = isLocked('pro')
  const locked = plano

  const carregarTemplates = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    const { data, error } = await supabase
      .from('contratos_templates')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })

    if (error) {
      showToast('Erro ao carregar contratos: ' + error.message, 'error')
    } else {
      setTemplates(data || [])
    }
    setLoading(false)
  }, [userId])

  useEffect(() => { carregarTemplates() }, [carregarTemplates])

  const abrirNovoTemplate = () => {
    setTemplateEditando(null)
    setFormTitulo('')
    setFormConteudo('')
    setEtapaModal('escolher')
    setMostrarModal(true)
  }

  const abrirEditarTemplate = (t) => {
    setTemplateEditando(t)
    setFormTitulo(t.titulo)
    setFormConteudo(t.conteudo)
    setEtapaModal('editar')
    setMostrarModal(true)
  }

  const selecionarModelo = (modelo) => {
    if (modelo) {
      setFormTitulo(modelo.titulo)
      setFormConteudo(modelo.conteudo)
    } else {
      setFormTitulo('')
      setFormConteudo('')
    }
    setEtapaModal('editar')
  }

  const salvarTemplate = async () => {
    if (!formTitulo.trim() || !formConteudo.trim()) {
      showToast('Preencha título e conteúdo', 'warning')
      return
    }
    setSalvando(true)
    const payload = {
      user_id: userId,
      titulo: formTitulo.trim(),
      conteudo: formConteudo
    }
    const { error } = templateEditando
      ? await supabase.from('contratos_templates').update(payload).eq('id', templateEditando.id)
      : await supabase.from('contratos_templates').insert(payload)

    setSalvando(false)
    if (error) {
      showToast('Erro ao salvar: ' + error.message, 'error')
      return
    }
    showToast(templateEditando ? 'Contrato atualizado!' : 'Contrato criado!', 'success')
    setMostrarModal(false)
    carregarTemplates()
  }

  const deletarTemplate = async () => {
    const t = confirmDelete.template
    setConfirmDelete({ show: false, template: null })
    const { error } = await supabase.from('contratos_templates').delete().eq('id', t.id)
    if (error) {
      showToast('Erro ao deletar: ' + error.message, 'error')
      return
    }
    showToast('Contrato excluído', 'success')
    carregarTemplates()
  }

  const inserirVariavel = (chave) => {
    const textarea = document.getElementById('contrato-conteudo-textarea')
    if (!textarea) {
      setFormConteudo(prev => prev + ` {{${chave}}}`)
      return
    }
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const novo = formConteudo.slice(0, start) + `{{${chave}}}` + formConteudo.slice(end)
    setFormConteudo(novo)
    setTimeout(() => {
      textarea.focus()
      textarea.setSelectionRange(start + chave.length + 4, start + chave.length + 4)
    }, 0)
  }

  if (loadingUser || loadingPlan) {
    return (
      <Card padding={isMobile ? 'default' : 'spacious'}>
        <SkeletonList count={3} />
      </Card>
    )
  }

  if (locked) {
    return (
      <Card padding={isMobile ? 'default' : 'spacious'} style={{ maxWidth: '560px', margin: '0 auto' }}>
        <EmptyState
          variant="forbidden"
          icon="mdi:lock-outline"
          title="Contratos"
          description="Crie modelos de contrato e envie aos alunos com assinatura digital simples. Disponível a partir do plano Pro."
          action={<Button variant="primary" onClick={() => navigate('/app/configuracao?aba=assinatura')}>Ver planos</Button>}
        />
      </Card>
    )
  }

  const iconeQuadrado = (icone) => (
    <span style={{
      width: 40, height: 40, borderRadius: 'var(--radius-lg)', flexShrink: 0,
      backgroundColor: 'var(--mensalli-green-50)', color: 'var(--color-brand-fill)',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center'
    }} aria-hidden="true">
      <Icon icon={icone} width="22" height="22" />
    </span>
  )

  const tituloModal = templateEditando
    ? 'Editar contrato'
    : etapaModal === 'escolher' ? 'Escolha um modelo' : 'Novo contrato'

  return (
    <div>
      <Card padding={isMobile ? 'default' : 'spacious'}>
        {/* O nome da aba já aparece no menu de seções; aqui vai só o resumo e a ação principal */}
        <div style={{
          display: 'flex',
          flexDirection: isMobile ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: isMobile ? 'stretch' : 'center',
          gap: '12px',
          marginBottom: '20px'
        }}>
          <p className="ds-text-body" style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
            Crie modelos de contrato pra enviar aos alunos com assinatura digital simples.
          </p>
          <Button variant="primary" icon="mdi:plus" onClick={abrirNovoTemplate} fullWidth={isMobile}>
            Novo contrato
          </Button>
        </div>

        {loading ? (
          <SkeletonList count={3} />
        ) : templates.length === 0 ? (
          <EmptyState
            variant="first-use"
            icon="mdi:file-document-outline"
            title="Nenhum contrato ainda"
            description={'Toque em "Novo contrato" pra criar o primeiro a partir de um modelo pronto.'}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {templates.map(t => (
              <Card
                key={t.id}
                padding="tight"
                onClick={() => abrirEditarTemplate(t)}
                role="button"
                tabIndex={0}
                aria-label={`Editar contrato ${t.titulo}`}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrirEditarTemplate(t) }
                }}
                style={{ cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  {iconeQuadrado('mdi:file-document-outline')}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                      {t.titulo}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                      Criado em {new Date(t.created_at).toLocaleDateString('pt-BR')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="mdi:pencil-outline"
                      iconOnly
                      aria-label={`Editar contrato ${t.titulo}`}
                      title="Editar"
                      onClick={(e) => { e.stopPropagation(); abrirEditarTemplate(t) }}
                    />
                    <Button
                      variant="danger-soft"
                      size="sm"
                      icon="mdi:trash-can-outline"
                      iconOnly
                      aria-label={`Excluir contrato ${t.titulo}`}
                      title="Excluir"
                      onClick={(e) => { e.stopPropagation(); setConfirmDelete({ show: true, template: t }) }}
                    />
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
      </Card>

      {/* Modal criar/editar contrato */}
      <Modal
        isOpen={mostrarModal}
        onClose={() => setMostrarModal(false)}
        title={tituloModal}
        size="lg"
        closeOnBackdrop={false}
        closeOnEsc={false}
      >
        {etapaModal === 'escolher' ? (
          <Modal.Body>
            <p className="ds-text-body-sm" style={{ margin: '0 0 16px', color: 'var(--color-text-muted)' }}>
              Comece com um modelo pronto e adapte ao seu negócio. Você pode editar tudo depois.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))', gap: '10px' }}>
              {[...MODELOS_PADRAO, null].map(modelo => (
                <Card
                  key={modelo ? modelo.id : 'branco'}
                  clickable
                  padding="tight"
                  onClick={() => selecionarModelo(modelo)}
                  style={{ textAlign: 'left', height: '100%', ...(modelo ? {} : { borderStyle: 'dashed' }) }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {iconeQuadrado(modelo ? modelo.icone : 'mdi:file-outline')}
                    <div style={{ fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                      {modelo ? modelo.titulo : 'Em branco'}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
                      {modelo ? modelo.descricao : 'Comece do zero e escreva seu próprio contrato.'}
                    </div>
                  </div>
                </Card>
              ))}
            </div>
            <Alert variant="warning" style={{ marginTop: '16px' }}>
              Os modelos são uma base genérica. Recomendamos revisar com seu advogado antes de usar com alunos.
            </Alert>
          </Modal.Body>
        ) : (
          <>
            <Modal.Body>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <Input
                  label="Título do contrato"
                  required
                  value={formTitulo}
                  onChange={(e) => setFormTitulo(e.target.value)}
                  placeholder="Ex: Contrato de Prestação de Serviços"
                />

                <div>
                  <div className="ds-input-label">Variáveis disponíveis (toque pra inserir)</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {VARIAVEIS_DISPONIVEIS.map(v => (
                      <Button
                        key={v.chave}
                        variant="gray"
                        size="xs"
                        icon={v.bloco ? 'mdi:view-list-outline' : undefined}
                        title={v.desc}
                        onClick={() => inserirVariavel(v.chave)}
                        style={{ fontFamily: 'var(--font-mono, monospace)', fontWeight: v.bloco ? 600 : 400 }}
                      >
                        {'{{'}{v.chave}{'}}'}
                      </Button>
                    ))}
                  </div>
                </div>

                <Textarea
                  id="contrato-conteudo-textarea"
                  label="Conteúdo do contrato"
                  required
                  value={formConteudo}
                  onChange={(e) => setFormConteudo(e.target.value)}
                  rows={16}
                />
              </div>
            </Modal.Body>
            <Modal.Footer align={!templateEditando ? 'between' : 'end'}>
              {!templateEditando && (
                <Button variant="ghost" icon="mdi:arrow-left" onClick={() => setEtapaModal('escolher')}>
                  Modelos
                </Button>
              )}
              <div style={{ display: 'flex', gap: '8px' }}>
                <Button variant="outline" onClick={() => setMostrarModal(false)}>Cancelar</Button>
                <Button variant="primary" onClick={salvarTemplate} loading={salvando} disabled={salvando}>
                  Salvar
                </Button>
              </div>
            </Modal.Footer>
          </>
        )}
      </Modal>

      <ConfirmModal
        isOpen={confirmDelete.show}
        onClose={() => setConfirmDelete({ show: false, template: null })}
        onConfirm={deletarTemplate}
        title="Excluir contrato"
        message={`Tem certeza que deseja excluir "${confirmDelete.template?.titulo}"? Os contratos já enviados permanecem intactos.`}
        confirmText="Excluir"
        danger
      />
    </div>
  )
}
