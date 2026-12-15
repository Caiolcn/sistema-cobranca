import { useState, useEffect, useCallback } from 'react'
import { supabase } from './supabaseClient'
import { showToast } from './Toast'
import ConfirmModal from './ConfirmModal'
import { SkeletonList } from './components/Skeleton'
import useWindowSize from './hooks/useWindowSize'
import { useUser } from './contexts/UserContext'
import Input from './design-system/components/Input'
import Select from './design-system/components/Select'
import DateField from './components/DateField'
import Button from './design-system/components/Button'
import Card from './design-system/components/Card'
import Table from './design-system/components/Table'
import Modal from './design-system/components/Modal'
import Badge from './design-system/components/Badge'
import Avatar from './design-system/components/Avatar'
import Switch from './design-system/components/Switch'
import EmptyState from './design-system/components/EmptyState'

// ==========================================
// Configuração > Colaboradores
// CRUD da tabela `colaboradores` (professores, coordenadores, recepcionistas).
// Usado pelo dropdown "Professor" das aulas na Agenda.
// + Ficha cadastral (dados pessoais + endereço), todos opcionais.
// ==========================================

const CARGOS_PADRAO = ['Professor', 'Coordenador', 'Recepcionista']

export default function ColaboradoresConfig() {
  const { isMobile } = useWindowSize()
  const { userId } = useUser()

  const [colaboradores, setColaboradores] = useState([])
  const [loading, setLoading] = useState(true)

  const [modal, setModal] = useState(null) // null | { editando: colaborador | null }
  const [nome, setNome] = useState('')
  const [telefone, setTelefone] = useState('')
  const [cargo, setCargo] = useState('Professor')
  // Ficha cadastral (dados pessoais + endereço) — todos opcionais
  const [email, setEmail] = useState('')
  const [cpf, setCpf] = useState('')
  const [dataNascimento, setDataNascimento] = useState('')
  const [cep, setCep] = useState('')
  const [endereco, setEndereco] = useState('')
  const [numero, setNumero] = useState('')
  const [complemento, setComplemento] = useState('')
  const [bairro, setBairro] = useState('')
  const [cidade, setCidade] = useState('')
  const [estado, setEstado] = useState('')
  const [buscandoCep, setBuscandoCep] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)

  // Máscaras — mesma lógica do cadastro de aluno (Clientes.js)
  const formatarTelefone = (value) => {
    const numbers = value.replace(/\D/g, '')
    if (numbers.length <= 11) {
      return numbers
        .replace(/^(\d{2})(\d)/, '($1) $2')
        .replace(/(\d{5})(\d)/, '$1-$2')
    }
    return value
  }

  const formatarCpf = (value) => {
    const numeros = value.replace(/\D/g, '').slice(0, 11)
    if (numeros.length <= 3) return numeros
    if (numeros.length <= 6) return numeros.replace(/(\d{3})(\d+)/, '$1.$2')
    if (numeros.length <= 9) return numeros.replace(/(\d{3})(\d{3})(\d+)/, '$1.$2.$3')
    return numeros.replace(/(\d{3})(\d{3})(\d{3})(\d+)/, '$1.$2.$3-$4')
  }

  const formatarCep = (value) => {
    const numeros = value.replace(/\D/g, '').slice(0, 8)
    if (numeros.length <= 5) return numeros
    return numeros.replace(/(\d{5})(\d+)/, '$1-$2')
  }

  const buscarCep = async (valor) => {
    const apenasNumeros = valor.replace(/\D/g, '')
    if (apenasNumeros.length !== 8) return
    setBuscandoCep(true)
    try {
      const resp = await fetch(`https://viacep.com.br/ws/${apenasNumeros}/json/`)
      const data = await resp.json()
      if (data.erro) { showToast('CEP não encontrado', 'warning'); return }
      setEndereco(data.logradouro || '')
      setBairro(data.bairro || '')
      setCidade(data.localidade || '')
      setEstado(data.uf || '')
    } catch {
      showToast('Erro ao buscar CEP', 'error')
    } finally {
      setBuscandoCep(false)
    }
  }

  const carregar = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    const { data } = await supabase.from('colaboradores')
      .select('*').eq('user_id', userId)
      .order('ativo', { ascending: false }).order('nome')
    setColaboradores(data || [])
    setLoading(false)
  }, [userId])

  useEffect(() => { carregar() }, [carregar])

  const limparFicha = () => {
    setEmail(''); setCpf(''); setDataNascimento('')
    setCep(''); setEndereco(''); setNumero(''); setComplemento('')
    setBairro(''); setCidade(''); setEstado('')
  }

  const abrirNovo = () => {
    setNome(''); setTelefone(''); setCargo('Professor')
    limparFicha()
    setModal({ editando: null })
  }

  const abrirEditar = (c) => {
    setNome(c.nome || '')
    setTelefone(c.telefone || '')
    setCargo(c.cargo || 'Professor')
    setEmail(c.email || '')
    setCpf(c.cpf || '')
    setDataNascimento(c.data_nascimento || '')
    setCep(c.cep || '')
    setEndereco(c.endereco || '')
    setNumero(c.numero || '')
    setComplemento(c.complemento || '')
    setBairro(c.bairro || '')
    setCidade(c.cidade || '')
    setEstado(c.estado || '')
    setModal({ editando: c })
  }

  const salvar = async () => {
    if (!nome.trim()) { showToast('Informe o nome', 'warning'); return }
    const cargoFinal = (cargo || '').trim()
    if (!cargoFinal) { showToast('Informe o cargo', 'warning'); return }

    setSalvando(true)
    const payload = {
      nome: nome.trim(),
      telefone: telefone.trim() || null,
      cargo: cargoFinal,
      email: email.trim() || null,
      cpf: cpf.trim() || null,
      data_nascimento: dataNascimento || null,
      cep: cep.trim() || null,
      endereco: endereco.trim() || null,
      numero: numero.trim() || null,
      complemento: complemento.trim() || null,
      bairro: bairro.trim() || null,
      cidade: cidade.trim() || null,
      estado: estado.trim() || null,
      updated_at: new Date().toISOString()
    }

    if (modal.editando) {
      const { data, error } = await supabase.from('colaboradores')
        .update(payload).eq('id', modal.editando.id).select()
      setSalvando(false)
      if (error) { showToast('Erro ao salvar: ' + error.message, 'error'); return }
      setColaboradores(prev => prev.map(c => c.id === modal.editando.id ? { ...c, ...data[0] } : c))
      showToast('Colaborador atualizado!', 'success')
    } else {
      const { data, error } = await supabase.from('colaboradores')
        .insert({ ...payload, user_id: userId }).select()
      setSalvando(false)
      if (error) { showToast('Erro ao criar: ' + error.message, 'error'); return }
      setColaboradores(prev => [...(data || []), ...prev])
      showToast('Colaborador adicionado!', 'success')
    }
    setModal(null)
  }

  const toggleAtivo = async (c, valor) => {
    const novo = valor !== undefined ? valor : !c.ativo
    // update otimista
    setColaboradores(prev => prev.map(x => x.id === c.id ? { ...x, ativo: novo } : x))
    const { error } = await supabase.from('colaboradores')
      .update({ ativo: novo, updated_at: new Date().toISOString() }).eq('id', c.id)
    if (error) {
      showToast('Erro: ' + error.message, 'error')
      setColaboradores(prev => prev.map(x => x.id === c.id ? { ...x, ativo: !novo } : x))
    }
  }

  const excluir = async (c) => {
    const { error } = await supabase.from('colaboradores').delete().eq('id', c.id)
    if (error) { showToast('Erro ao excluir: ' + error.message, 'error'); return }
    setColaboradores(prev => prev.filter(x => x.id !== c.id))
    showToast('Colaborador removido!', 'success')
    setConfirmDelete(null)
    setModal(null)
  }

  // Inclui o cargo atual nas opções (cargos personalizados aparecem selecionados ao editar)
  const cargoOptions = [...new Set([...CARGOS_PADRAO, cargo].filter(Boolean))]
    .map(c => ({ value: c, label: c }))

  const localidade = (c) => {
    if (!c.cidade) return null
    return c.estado ? `${c.cidade}/${c.estado}` : c.cidade
  }

  // No celular os campos lado a lado viram uma coluna só
  const linha = (colunas) => ({
    display: 'grid',
    gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : colunas,
    gap: '12px'
  })

  const vazio = <span style={{ color: 'var(--color-text-muted)' }}>—</span>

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
            Cadastre professores e demais colaboradores pra vincular às turmas da agenda.
          </p>
          <Button variant="primary" icon="mdi:plus" onClick={abrirNovo} fullWidth={isMobile}>
            Novo colaborador
          </Button>
        </div>

        {loading ? (
          <SkeletonList count={4} />
        ) : colaboradores.length === 0 ? (
          <EmptyState
            variant="first-use"
            icon="mdi:account-tie-outline"
            title="Nenhum colaborador cadastrado"
            description={'Toque em "Novo colaborador" para começar.'}
          />
        ) : isMobile ? (
          /* ===== CELULAR: CARTÕES ===== */
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {colaboradores.map(c => (
              <Card
                key={c.id}
                padding="tight"
                onClick={() => abrirEditar(c)}
                role="button"
                tabIndex={0}
                aria-label={`Editar colaborador ${c.nome}`}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrirEditar(c) }
                }}
                style={{ cursor: 'pointer', opacity: c.ativo ? 1 : 0.7 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <Avatar name={c.nome || 'C'} size="md" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--color-text-primary)', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      {c.nome}
                      {!c.ativo && <Badge variant="default" size="xs">Inativo</Badge>}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', display: 'flex', flexWrap: 'wrap', gap: '4px 8px', marginTop: '2px' }}>
                      <span style={{ color: 'var(--color-text-secondary)', fontWeight: 600 }}>{c.cargo}</span>
                      {c.telefone && <span>· {c.telefone}</span>}
                      {c.email && <span>· {c.email}</span>}
                      {localidade(c) && <span>· {localidade(c)}</span>}
                    </div>
                  </div>
                  <AtivoToggle ativo={c.ativo} nome={c.nome} onToggle={(v) => toggleAtivo(c, v)} />
                </div>
              </Card>
            ))}
          </div>
        ) : (
          /* ===== COMPUTADOR: TABELA ===== */
          <Table
            data={colaboradores}
            rowKey="id"
            onRowClick={(c) => abrirEditar(c)}
            columns={[
              {
                key: 'nome',
                label: 'Colaborador',
                render: (c) => (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', opacity: c.ativo ? 1 : 0.6 }}>
                    <Avatar name={c.nome || 'C'} size="sm" />
                    <span style={{ fontWeight: 600, color: 'var(--color-text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      {c.nome}
                      {!c.ativo && <Badge variant="default" size="xs">Inativo</Badge>}
                    </span>
                  </div>
                )
              },
              { key: 'cargo', label: 'Cargo', render: (c) => c.cargo },
              { key: 'telefone', label: 'Telefone', render: (c) => c.telefone || vazio },
              { key: 'email', label: 'E-mail', render: (c) => c.email || vazio },
              { key: 'cidade', label: 'Cidade', render: (c) => localidade(c) || vazio },
              {
                key: 'ativo',
                label: 'Ativo',
                align: 'center',
                width: 90,
                render: (c) => <AtivoToggle ativo={c.ativo} nome={c.nome} onToggle={(v) => toggleAtivo(c, v)} />
              }
            ]}
          />
        )}
      </Card>

      {/* Modal novo/editar */}
      <Modal
        isOpen={!!modal}
        onClose={() => setModal(null)}
        title={modal?.editando ? 'Editar colaborador' : 'Novo colaborador'}
        size="md"
        closeOnBackdrop={!salvando}
      >
        <Modal.Body>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <Input label="Nome" required value={nome}
              onChange={e => setNome(e.target.value)}
              placeholder="Ex: João da Silva" />

            <div style={linha('repeat(2, minmax(0, 1fr))')}>
              <Input label="Telefone" type="tel" inputMode="tel" maxLength={15}
                value={telefone}
                onChange={e => setTelefone(formatarTelefone(e.target.value))}
                placeholder="(11) 99999-9999" />
              <Select label="Cargo" required portal searchable
                options={cargoOptions} value={cargo} onChange={setCargo}
                onCreate={(txt) => { if (txt.trim()) setCargo(txt.trim()) }}
                createLabel="Usar cargo" searchPlaceholder="Buscar ou criar…" />
            </div>

            {/* ===== Dados pessoais (ficha — todos opcionais) ===== */}
            <div style={secaoTitulo}>Dados pessoais</div>

            <Input label="E-mail" type="email" inputMode="email" value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="email@exemplo.com" />

            <div style={linha('repeat(2, minmax(0, 1fr))')}>
              <Input label="CPF" inputMode="numeric" maxLength={14} value={cpf}
                onChange={e => setCpf(formatarCpf(e.target.value))}
                placeholder="000.000.000-00" />
              <DateField label="Nascimento" value={dataNascimento}
                onChange={setDataNascimento} />
            </div>

            {/* ===== Endereço (ficha — todos opcionais) ===== */}
            <div style={secaoTitulo}>Endereço</div>

            <div style={linha('minmax(0, 1fr) minmax(0, 2fr)')}>
              <Input label="CEP" inputMode="numeric" maxLength={9} value={cep} loading={buscandoCep}
                onChange={e => setCep(formatarCep(e.target.value))}
                onBlur={e => buscarCep(e.target.value)}
                placeholder="00000-000" />
              <Input label="Endereço" value={endereco}
                onChange={e => setEndereco(e.target.value)}
                placeholder="Rua / Avenida" />
            </div>

            <div style={linha('minmax(0, 1fr) minmax(0, 2fr)')}>
              <Input label="Número" value={numero}
                onChange={e => setNumero(e.target.value)}
                placeholder="123" />
              <Input label="Complemento" value={complemento}
                onChange={e => setComplemento(e.target.value)}
                placeholder="Apto, bloco..." />
            </div>

            <div style={linha('minmax(0, 2fr) minmax(0, 2fr) minmax(0, 1fr)')}>
              <Input label="Bairro" value={bairro}
                onChange={e => setBairro(e.target.value)} />
              <Input label="Cidade" value={cidade}
                onChange={e => setCidade(e.target.value)} />
              <Input label="UF" maxLength={2} value={estado}
                onChange={e => setEstado(e.target.value.toUpperCase())}
                placeholder="SP" />
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer align={modal?.editando ? 'between' : 'end'}>
          {modal?.editando && (
            <Button variant="danger-outline" icon="mdi:delete-outline" onClick={() => setConfirmDelete(modal.editando)}>
              Excluir
            </Button>
          )}
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button variant="outline" onClick={() => setModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={salvar} loading={salvando} disabled={salvando}>
              {modal?.editando ? 'Salvar' : 'Adicionar'}
            </Button>
          </div>
        </Modal.Footer>
      </Modal>

      <ConfirmModal
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => excluir(confirmDelete)}
        title="Excluir colaborador"
        message={`Tem certeza que deseja excluir ${confirmDelete?.nome || 'este colaborador'}? Turmas vinculadas a ele ficarão sem professor.`}
        confirmText="Excluir"
        confirmColor="#ef4444"
      />
    </div>
  )
}

// Liga/desliga o colaborador direto na lista, sem abrir a ficha
function AtivoToggle({ ativo, nome, onToggle }) {
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
      <Switch
        checked={!!ativo}
        onChange={(e) => onToggle(e.target.checked)}
        aria-label={ativo ? `Desativar ${nome || 'colaborador'}` : `Ativar ${nome || 'colaborador'}`}
        title={ativo ? 'Desativar colaborador' : 'Ativar colaborador'}
      />
    </div>
  )
}

const secaoTitulo = {
  fontSize: 'var(--text-xs)', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase',
  letterSpacing: '0.4px', paddingTop: '16px', borderTop: '1px solid var(--color-border-subtle)'
}
