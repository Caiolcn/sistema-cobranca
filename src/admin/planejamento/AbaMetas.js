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
   Planejamento › Metas e projetos

   O que a empresa quer fazer no ano: funcionalidade, ação de vendas, ajuste
   de estrutura. Quatro colunas por status; cada cartão avança com um clique
   e abre para editar. Tabela planejamento_itens (sql-planejamento-itens.sql),
   só admin lê e escreve.
   ============================================================ */

const STATUS = [
  { value: 'ideia', label: 'Ideias', dica: 'Ainda sem data' },
  { value: 'planejado', label: 'Planejado', dica: 'Tem prazo, não começou' },
  { value: 'fazendo', label: 'Fazendo', dica: 'Em andamento' },
  { value: 'feito', label: 'Feito', dica: 'Entregue' },
]
const CATEGORIAS = [
  { value: 'produto', label: 'Produto' },
  { value: 'vendas', label: 'Vendas' },
  { value: 'retencao', label: 'Retenção' },
  { value: 'estrutura', label: 'Estrutura' },
]
const rotuloCategoria = (v) => CATEGORIAS.find(c => c.value === v)?.label || v
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

// prazo é DATE ('2027-03-31'): lido como texto para o fuso não mudar o dia.
const prazoCurto = (prazo) => {
  if (!prazo) return null
  const [a, m, d] = String(prazo).split('-')
  return `${d} ${MESES[Number(m) - 1]} ${a}`
}
const hojeISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const VAZIO = { titulo: '', descricao: '', categoria: 'produto', status: 'ideia', prazo: '' }

export default function AbaMetas({ ano }) {
  const [itens, setItens] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [filtro, setFiltro] = useState('todas')
  const [editando, setEditando] = useState(null) // item | { novo: true }
  const [form, setForm] = useState(VAZIO)
  const [salvando, setSalvando] = useState(false)
  const [confirmandoExcluir, setConfirmandoExcluir] = useState(false)

  const carregar = useCallback(async () => {
    setCarregando(true)
    setErro(null)
    await supabase.auth.getSession()
    const { data, error } = await supabase
      .from('planejamento_itens').select('*').eq('ano', ano)
      .order('prazo', { ascending: true, nullsFirst: false }).order('criado_em')
    if (error) setErro(error.message)
    setItens(data || [])
    setCarregando(false)
  }, [ano])

  useEffect(() => { carregar() }, [carregar])

  const abrir = (item) => {
    setConfirmandoExcluir(false)
    setEditando(item)
    setForm(item.novo ? { ...VAZIO, status: item.status || 'ideia' } : {
      titulo: item.titulo || '', descricao: item.descricao || '',
      categoria: item.categoria, status: item.status, prazo: item.prazo || '',
    })
  }
  const fechar = () => { if (!salvando) setEditando(null) }

  const salvar = async () => {
    const titulo = form.titulo.trim()
    if (!titulo) return
    setSalvando(true)
    const campos = {
      titulo, descricao: form.descricao.trim() || null,
      categoria: form.categoria, status: form.status, prazo: form.prazo || null,
      atualizado_em: new Date().toISOString(),
    }
    // concluido_em acompanha o status: marca ao virar "feito", limpa ao sair.
    if (form.status === 'feito') campos.concluido_em = editando.concluido_em || new Date().toISOString()
    else campos.concluido_em = null

    const { error } = editando.novo
      ? await supabase.from('planejamento_itens').insert({ ...campos, ano })
      : await supabase.from('planejamento_itens').update(campos).eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para salvar. Tente de novo.'); return }
    showSuccess(editando.novo ? 'Meta adicionada' : 'Meta atualizada')
    setEditando(null)
    carregar()
  }

  const excluir = async () => {
    setSalvando(true)
    const { error } = await supabase.from('planejamento_itens').delete().eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para excluir. Tente de novo.'); return }
    showSuccess('Meta excluída')
    setEditando(null)
    carregar()
  }

  // Um clique leva o cartão para a próxima coluna.
  const avancar = async (item) => {
    const i = STATUS.findIndex(s => s.value === item.status)
    const proximo = STATUS[i + 1]?.value
    if (!proximo) return
    const campos = { status: proximo, atualizado_em: new Date().toISOString(), concluido_em: proximo === 'feito' ? new Date().toISOString() : null }
    setItens(lista => lista.map(x => (x.id === item.id ? { ...x, ...campos } : x)))
    const { error } = await supabase.from('planejamento_itens').update(campos).eq('id', item.id)
    if (error) { showError('Não deu para mover. Tente de novo.'); carregar() }
  }

  const visiveis = useMemo(
    () => (filtro === 'todas' ? itens : itens.filter(i => i.categoria === filtro)),
    [itens, filtro]
  )
  const feitos = itens.filter(i => i.status === 'feito').length
  const comPrazo = itens.filter(i => i.status !== 'ideia').length
  const atrasados = itens.filter(i => i.prazo && i.prazo < hojeISO() && i.status !== 'feito' && i.status !== 'ideia').length
  const hoje = hojeISO()

  return (
    <div className="plj">
      <div className="plj-metas-topo">
        <div className="plj-metas-resumo">
          <strong>{feitos} de {comPrazo}</strong> metas com prazo entregues
          {atrasados > 0 && <span className="plj-abaixo"> · {atrasados} atrasada{atrasados > 1 ? 's' : ''}</span>}
          {itens.length - comPrazo > 0 && <span> · {itens.length - comPrazo} ideia{itens.length - comPrazo > 1 ? 's' : ''} guardada{itens.length - comPrazo > 1 ? 's' : ''}</span>}
        </div>
        <Button variant="primary" icon="mdi:plus" onClick={() => abrir({ novo: true })}>Nova meta</Button>
      </div>

      <div className="plj-filtros" role="tablist" aria-label="Filtrar por área">
        {[{ value: 'todas', label: 'Todas' }, ...CATEGORIAS].map(c => (
          <button
            key={c.value} type="button" role="tab" aria-selected={filtro === c.value}
            className={`plj-filtro${filtro === c.value ? ' ativo' : ''}`}
            onClick={() => setFiltro(c.value)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {erro && <div className="plj-aviso">Não consegui carregar as metas ({erro}).</div>}

      <div className="plj-quadro">
        {STATUS.map(col => {
          const cartoes = visiveis.filter(i => i.status === col.value)
          return (
            <section key={col.value} className={`plj-coluna plj-coluna--${col.value}`}>
              <header className="plj-coluna-topo">
                <div>
                  <strong>{col.label}</strong>
                  <span>{cartoes.length}</span>
                </div>
                <button type="button" className="plj-coluna-mais" onClick={() => abrir({ novo: true, status: col.value })} aria-label={`Adicionar em ${col.label}`}>
                  <Icon icon="mdi:plus" width={18} height={18} />
                </button>
              </header>

              {carregando && <p className="plj-vazio">Carregando…</p>}
              {!carregando && cartoes.length === 0 && <p className="plj-vazio">{col.dica}</p>}

              {cartoes.map(item => {
                const atrasado = item.prazo && item.prazo < hoje && item.status !== 'feito' && item.status !== 'ideia'
                return (
                  <article key={item.id} className="plj-cartao">
                    <button type="button" className="plj-cartao-corpo" onClick={() => abrir(item)}>
                      <span className={`plj-etiqueta plj-etiqueta--${item.categoria}`}>{rotuloCategoria(item.categoria)}</span>
                      <span className="plj-cartao-titulo">{item.titulo}</span>
                      {item.descricao && <span className="plj-cartao-descricao">{item.descricao}</span>}
                      {item.prazo && (
                        <span className={`plj-cartao-prazo${atrasado ? ' atrasado' : ''}`}>
                          <Icon icon="mdi:calendar-blank-outline" width={14} height={14} />
                          {atrasado ? 'Atrasada · ' : ''}{prazoCurto(item.prazo)}
                        </span>
                      )}
                    </button>
                    {col.value !== 'feito' && (
                      <button type="button" className="plj-cartao-avancar" onClick={() => avancar(item)} title="Mover para a próxima coluna" aria-label="Mover para a próxima coluna">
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
        title={editando?.novo ? 'Nova meta' : 'Editar meta'}
        subtitle={`Planejamento de ${ano}`}
      >
        <Modal.Body>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Input
              label="O que você quer fazer" required maxLength={160}
              placeholder="Ex.: Trocar a cobrança da assinatura para o Asaas"
              value={form.titulo} onChange={e => setForm(s => ({ ...s, titulo: e.target.value }))}
            />
            <Textarea
              label="Detalhes" rows={3} placeholder="Por que importa, o que precisa estar pronto"
              value={form.descricao} onChange={e => setForm(s => ({ ...s, descricao: e.target.value }))}
            />
            <div className="plj-form-linha">
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Área</div>
                <Select portal options={CATEGORIAS} value={form.categoria} onChange={v => setForm(s => ({ ...s, categoria: v }))} />
              </div>
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Situação</div>
                <Select portal options={STATUS.map(s => ({ value: s.value, label: s.label }))} value={form.status} onChange={v => setForm(s => ({ ...s, status: v }))} />
              </div>
            </div>
            <Input
              type="date" label="Prazo" helper="Deixe vazio para guardar como ideia sem data."
              value={form.prazo} onChange={e => setForm(s => ({ ...s, prazo: e.target.value }))}
            />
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
