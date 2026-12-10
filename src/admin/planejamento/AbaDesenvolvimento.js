import { useState, useEffect, useCallback, useMemo } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../../supabaseClient'
import Modal from '../../design-system/components/Modal'
import Button from '../../design-system/components/Button'
import Input from '../../design-system/components/Input'
import Textarea from '../../design-system/components/Textarea'
import Select from '../../design-system/components/Select'
import { showSuccess, showError } from '../../Toast'

/* ============================================================
   Planejamento › Desenvolvimento

   O que está sendo feito no código, do "a fazer" até "no ar". Cada cartão
   diz em qual computador está sendo feito (PC ou notebook), para os dois
   não mexerem na mesma coisa. Pode ser ligado a uma meta de Metas e
   projetos. Tabela planejamento_dev (sql-planejamento-dev.sql), só admin.
   ============================================================ */

const STATUS = [
  { value: 'a_fazer', label: 'A fazer', dica: 'Nada na fila' },
  { value: 'fazendo', label: 'Fazendo', dica: 'Ninguém mexendo agora' },
  { value: 'pronto', label: 'Pronto para subir', dica: 'Nada esperando subir' },
  { value: 'no_ar', label: 'No ar', dica: 'Nada subiu ainda' },
]
const TIPOS = [
  { value: 'funcionalidade', label: 'Funcionalidade' },
  { value: 'layout', label: 'Layout' },
  { value: 'bug', label: 'Bug' },
  { value: 'seguranca', label: 'Segurança' },
  { value: 'estrutura', label: 'Estrutura' },
]
const PRIORIDADES = [
  { value: 'alta', label: 'Alta' },
  { value: 'media', label: 'Média' },
  { value: 'baixa', label: 'Baixa' },
]
const COMPUTADORES = [
  { value: '', label: 'Ninguém ainda' },
  { value: 'pc', label: 'PC' },
  { value: 'notebook', label: 'Notebook' },
]
const FILTROS = [
  { value: 'todos', label: 'Todos' },
  { value: 'pc', label: 'No PC' },
  { value: 'notebook', label: 'No notebook' },
]
const ORDEM_PRIORIDADE = { alta: 0, media: 1, baixa: 2 }
const rotulo = (lista, v) => lista.find(x => x.value === v)?.label || v

const VAZIO = { titulo: '', descricao: '', tipo: 'funcionalidade', status: 'a_fazer', prioridade: 'media', computador: '', item_id: '' }

export default function AbaDesenvolvimento() {
  const [cartoes, setCartoes] = useState([])
  const [metas, setMetas] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [filtro, setFiltro] = useState('todos')
  const [editando, setEditando] = useState(null) // cartão | { novo: true }
  const [form, setForm] = useState(VAZIO)
  const [salvando, setSalvando] = useState(false)
  const [confirmandoExcluir, setConfirmandoExcluir] = useState(false)

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro(null)
    await supabase.auth.getSession()
    const [dev, itens] = await Promise.all([
      supabase.from('planejamento_dev').select('*').order('criado_em'),
      supabase.from('planejamento_itens').select('id, titulo, ano, status').order('ano').order('titulo'),
    ])
    if (dev.error) setErro(dev.error.message)
    setCartoes(dev.data || [])
    setMetas(itens.data || [])
    setCarregando(false)
  }, [])

  useEffect(() => { carregar() }, [carregar])

  const metaPorId = useMemo(() => Object.fromEntries(metas.map(m => [m.id, m])), [metas])
  // No formulário aparecem as metas em aberto e a que já está ligada ao cartão.
  const opcoesMeta = useMemo(() => [
    { value: '', label: 'Nenhuma' },
    ...metas
      .filter(m => m.status !== 'feito' || m.id === form.item_id)
      .map(m => ({ value: m.id, label: `${m.titulo} (${m.ano})` })),
  ], [metas, form.item_id])

  const abrir = (cartao) => {
    setConfirmandoExcluir(false)
    setEditando(cartao)
    setForm(cartao.novo ? { ...VAZIO, status: cartao.status || 'a_fazer' } : {
      titulo: cartao.titulo || '', descricao: cartao.descricao || '',
      tipo: cartao.tipo, status: cartao.status, prioridade: cartao.prioridade,
      computador: cartao.computador || '', item_id: cartao.item_id || '',
    })
  }
  const fechar = () => { if (!salvando) setEditando(null) }

  const salvar = async () => {
    const titulo = form.titulo.trim()
    if (!titulo) return
    setSalvando(true)
    const campos = {
      titulo, descricao: form.descricao.trim() || null,
      tipo: form.tipo, status: form.status, prioridade: form.prioridade,
      computador: form.computador || null, item_id: form.item_id || null,
      atualizado_em: new Date().toISOString(),
    }
    // concluido_em acompanha o status: marca ao ir para "no ar", limpa ao sair.
    campos.concluido_em = form.status === 'no_ar' ? (editando.concluido_em || new Date().toISOString()) : null

    const { error } = editando.novo
      ? await supabase.from('planejamento_dev').insert(campos)
      : await supabase.from('planejamento_dev').update(campos).eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para salvar. Tente de novo.'); return }
    showSuccess(editando.novo ? 'Demanda adicionada' : 'Demanda atualizada')
    setEditando(null)
    carregar()
  }

  const excluir = async () => {
    setSalvando(true)
    const { error } = await supabase.from('planejamento_dev').delete().eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para excluir. Tente de novo.'); return }
    showSuccess('Demanda excluída')
    setEditando(null)
    carregar()
  }

  // Um clique leva o cartão para a próxima coluna.
  const avancar = async (cartao) => {
    const i = STATUS.findIndex(s => s.value === cartao.status)
    const proximo = STATUS[i + 1]?.value
    if (!proximo) return
    const campos = { status: proximo, atualizado_em: new Date().toISOString(), concluido_em: proximo === 'no_ar' ? new Date().toISOString() : null }
    setCartoes(lista => lista.map(x => (x.id === cartao.id ? { ...x, ...campos } : x)))
    const { error } = await supabase.from('planejamento_dev').update(campos).eq('id', cartao.id)
    if (error) { showError('Não deu para mover. Tente de novo.'); carregar() }
  }

  const visiveis = useMemo(() => {
    const lista = filtro === 'todos' ? cartoes : cartoes.filter(c => c.computador === filtro)
    return [...lista].sort((a, b) => ORDEM_PRIORIDADE[a.prioridade] - ORDEM_PRIORIDADE[b.prioridade])
  }, [cartoes, filtro])

  const fazendo = cartoes.filter(c => c.status === 'fazendo')
  const noPc = fazendo.filter(c => c.computador === 'pc').length
  const noNotebook = fazendo.filter(c => c.computador === 'notebook').length
  const prontos = cartoes.filter(c => c.status === 'pronto').length

  return (
    <div className="plj">
      <div className="plj-metas-topo">
        <div className="plj-metas-resumo">
          <strong>{fazendo.length} em andamento</strong>
          {fazendo.length > 0 && <span> · {noPc} no PC, {noNotebook} no notebook</span>}
          {prontos > 0 && <span> · {prontos} pronta{prontos > 1 ? 's' : ''} para subir</span>}
        </div>
        <Button variant="primary" icon="mdi:plus" onClick={() => abrir({ novo: true })}>Nova demanda</Button>
      </div>

      <div className="plj-filtros" role="tablist" aria-label="Filtrar por computador">
        {FILTROS.map(f => (
          <button
            key={f.value} type="button" role="tab" aria-selected={filtro === f.value}
            className={`plj-filtro${filtro === f.value ? ' ativo' : ''}`}
            onClick={() => setFiltro(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {erro && <div className="plj-aviso">Não consegui carregar as demandas ({erro}).</div>}

      <div className="plj-quadro">
        {STATUS.map(col => {
          const daColuna = visiveis.filter(c => c.status === col.value)
          return (
            <section key={col.value} className={`plj-coluna plj-coluna--${col.value}`}>
              <header className="plj-coluna-topo">
                <div>
                  <strong>{col.label}</strong>
                  <span>{daColuna.length}</span>
                </div>
                <button type="button" className="plj-coluna-mais" onClick={() => abrir({ novo: true, status: col.value })} aria-label={`Adicionar em ${col.label}`}>
                  <Icon icon="mdi:plus" width={18} height={18} />
                </button>
              </header>

              {carregando && <p className="plj-vazio">Carregando…</p>}
              {!carregando && daColuna.length === 0 && <p className="plj-vazio">{col.dica}</p>}

              {daColuna.map(c => {
                const meta = c.item_id ? metaPorId[c.item_id] : null
                return (
                  <article key={c.id} className="plj-cartao">
                    <button type="button" className="plj-cartao-corpo" onClick={() => abrir(c)}>
                      <span className="plj-cartao-etiquetas">
                        <span className={`plj-etiqueta plj-etiqueta--${c.tipo}`}>{rotulo(TIPOS, c.tipo)}</span>
                        {c.prioridade === 'alta' && c.status !== 'no_ar' && <span className="plj-etiqueta plj-etiqueta--alta">Prioridade alta</span>}
                      </span>
                      <span className="plj-cartao-titulo">{c.titulo}</span>
                      {c.descricao && <span className="plj-cartao-descricao">{c.descricao}</span>}
                      {c.computador && c.status !== 'no_ar' && (
                        <span className="plj-cartao-prazo">
                          <Icon icon={c.computador === 'pc' ? 'mdi:monitor' : 'mdi:laptop'} width={14} height={14} />
                          {c.status === 'fazendo' ? 'Fazendo no ' : ''}{rotulo(COMPUTADORES, c.computador)}
                        </span>
                      )}
                      {meta && <span className="plj-cartao-meta">Meta: {meta.titulo}</span>}
                    </button>
                    {col.value !== 'no_ar' && (
                      <button type="button" className="plj-cartao-avancar" onClick={() => avancar(c)} title="Mover para a próxima coluna" aria-label="Mover para a próxima coluna">
                        <Icon icon="mdi:arrow-right" width={16} height={16} />
                      </button>
                    )}
                  </article>
                )
              })}
            </section>
          )
        })}
      </div>

      <Modal
        isOpen={!!editando} onClose={fechar} size="md"
        title={editando?.novo ? 'Nova demanda' : 'Editar demanda'}
        subtitle="Desenvolvimento"
      >
        <Modal.Body>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Input
              label="O que precisa ser feito" required maxLength={160}
              placeholder="Ex.: Botão de reativar aluno na Home"
              value={form.titulo} onChange={e => setForm(s => ({ ...s, titulo: e.target.value }))}
            />
            <Textarea
              label="Detalhes" rows={3} placeholder="O que muda, telas e arquivos envolvidos"
              value={form.descricao} onChange={e => setForm(s => ({ ...s, descricao: e.target.value }))}
            />
            <div className="plj-form-linha">
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Tipo</div>
                <Select portal options={TIPOS} value={form.tipo} onChange={v => setForm(s => ({ ...s, tipo: v }))} />
              </div>
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Situação</div>
                <Select portal options={STATUS.map(s => ({ value: s.value, label: s.label }))} value={form.status} onChange={v => setForm(s => ({ ...s, status: v }))} />
              </div>
            </div>
            <div className="plj-form-linha">
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Em qual computador</div>
                <Select portal options={COMPUTADORES} value={form.computador} onChange={v => setForm(s => ({ ...s, computador: v }))} />
              </div>
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Prioridade</div>
                <Select portal options={PRIORIDADES} value={form.prioridade} onChange={v => setForm(s => ({ ...s, prioridade: v }))} />
              </div>
            </div>
            <div>
              <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Meta ligada</div>
              <Select portal options={opcoesMeta} value={form.item_id} onChange={v => setForm(s => ({ ...s, item_id: v }))} />
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer align="between">
          {editando?.novo ? (
            <Button variant="outline" onClick={fechar} disabled={salvando}>Cancelar</Button>
          ) : confirmandoExcluir ? (
            <Button variant="danger" icon="mdi:delete-outline" onClick={excluir} loading={salvando}>Excluir de vez</Button>
          ) : (
            <Button variant="danger-outline" icon="mdi:delete-outline" onClick={() => setConfirmandoExcluir(true)} disabled={salvando}>Excluir</Button>
          )}
          <Button variant="primary" icon="mdi:content-save" onClick={salvar} loading={salvando} disabled={!form.titulo.trim()}>
            Salvar
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
