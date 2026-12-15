import { useState } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../../supabaseClient'
import { showToast } from '../../Toast'
import { formatarBRL } from '../../planosMensalli'
import Button from '../../design-system/components/Button'
import Badge from '../../design-system/components/Badge'
import EmptyState from '../../design-system/components/EmptyState'
import Chips from '../../design-system/components/Chips'
import Dropdown from '../../design-system/components/Dropdown'
import { ConfirmDialog } from '../../design-system/components/Modal'
import LojaProdutoModal from './LojaProdutoModal'
import { TIPOS_ITEM, Chave, formatarDataHora, erroDeSchema, MSG_SQL } from './lojaUtil'

// Sub-aba Produtos: Chips por tipo (Todos · Planos · Pacotes...) e a lista já
// aberta, agrupada por tipo e na ordem de `ordem`. Cada item mostra só a chave
// de visível e um menu ⋯ (Editar, Destaque, Subir, Descer, Excluir); tocar no
// item abre a edição. Tudo salva na hora (não passa pela barra Salvar).

const ORDEM_GRUPOS = ['plano', 'pacote', 'evento', 'produto']

function resumoEstoque(p) {
  if (p.tipo === 'produto') {
    const vars = Array.isArray(p.variacoes) ? p.variacoes.filter(v => v && v.nome) : []
    if (vars.length) {
      const finitas = vars.filter(v => v.estoque != null)
      if (!finitas.length) return `${vars.length} variações`
      const total = finitas.reduce((s, v) => s + Number(v.estoque || 0), 0)
      return `${vars.length} variações · ${total} em estoque`
    }
    if (p.estoque != null) return Number(p.estoque) <= 0 ? 'Esgotado' : `${p.estoque} em estoque`
    return null
  }
  if (p.tipo === 'evento') {
    const partes = []
    if (p.data_evento) partes.push(formatarDataHora(p.data_evento))
    if (p.vagas != null) partes.push(`${p.vagas} vagas`)
    return partes.join(' · ') || null
  }
  if (p.tipo === 'plano') {
    if (p.exigir_turma) return p.qtd_turmas === 0 ? 'Escolhe turmas livremente' : `Escolhe ${p.qtd_turmas || 1} turma${(p.qtd_turmas || 1) > 1 ? 's' : ''}`
    return 'Sem escolha de turma'
  }
  if (p.tipo === 'pacote') {
    const partes = []
    if (p.planos?.numero_aulas) partes.push(`${p.planos.numero_aulas} aulas`)
    if (p.validade_dias) partes.push(`vale ${p.validade_dias} dias`)
    return partes.join(' · ') || null
  }
  return null
}

export default function LojaProdutos({ produtos, setProdutos, planos, modalidades, contratos, userId, podeUpload, onImportarPlanos }) {
  const [modal, setModal] = useState({ aberto: false, produto: null })
  const [excluindo, setExcluindo] = useState(null)      // produto em confirmação
  const [ocupado, setOcupado] = useState(false)
  const [filtro, setFiltro] = useState('todos')          // 'todos' ou um tipo

  const atualizarLocal = (row) => setProdutos(prev => {
    const existe = prev.some(p => p.id === row.id)
    const lista = existe ? prev.map(p => (p.id === row.id ? { ...p, ...row } : p)) : [...prev, row]
    return lista.sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0))
  })

  const tratarErro = (error, prefixo) => {
    if (erroDeSchema(error)) showToast(MSG_SQL, 'error')
    else showToast(`${prefixo}: ${error.message}`, 'error')
  }

  const alternarAtivo = async (p, ativo) => {
    atualizarLocal({ id: p.id, ativo })
    const { error } = await supabase.from('loja_produtos').update({ ativo }).eq('id', p.id)
    if (error) { atualizarLocal({ id: p.id, ativo: !ativo }); tratarErro(error, 'Erro ao atualizar') }
  }

  // Estrela: entra na seção "Destaques" da vitrine (até 6, na ordem da lista)
  const alternarDestaque = async (p) => {
    const destaque = !p.destaque
    if (destaque && produtos.filter(x => x.destaque).length >= 6) { showToast('Você já tem 6 destaques. Tire a estrela de um para marcar outro.', 'warning'); return }
    atualizarLocal({ id: p.id, destaque })
    const { error } = await supabase.from('loja_produtos').update({ destaque }).eq('id', p.id)
    if (error) { atualizarLocal({ id: p.id, destaque: !destaque }); tratarErro(error, 'Erro ao atualizar destaque') }
  }

  const mover = async (i, d) => {
    // vizinho do mesmo tipo: a lista é agrupada, então subir/descer é dentro do grupo
    let j = i + d
    while (j >= 0 && j < produtos.length && produtos[j].tipo !== produtos[i].tipo) j += d
    if (j < 0 || j >= produtos.length || ocupado) return
    const novo = [...produtos]
    ;[novo[i], novo[j]] = [novo[j], novo[i]]
    // Renumera tudo: linhas antigas podem ter `ordem` repetida
    const renumerado = novo.map((p, k) => ({ ...p, ordem: k }))
    const mudaram = renumerado.filter(p => p.ordem !== (produtos.find(x => x.id === p.id)?.ordem))
    setProdutos(renumerado)
    setOcupado(true)
    const resultados = await Promise.all(mudaram.map(p => supabase.from('loja_produtos').update({ ordem: p.ordem }).eq('id', p.id)))
    setOcupado(false)
    const falha = resultados.find(r => r.error)
    if (falha) { setProdutos(produtos); tratarErro(falha.error, 'Erro ao reordenar') }
  }

  const confirmarExclusao = async () => {
    const p = excluindo
    if (!p) return
    setOcupado(true)
    try {
      const { count, error: erroCount } = await supabase.from('loja_pedidos').select('id', { count: 'exact', head: true }).eq('produto_id', p.id)
      if (erroCount) throw erroCount
      if ((count || 0) > 0) {
        const { error } = await supabase.from('loja_produtos').update({ ativo: false }).eq('id', p.id)
        if (error) throw error
        atualizarLocal({ id: p.id, ativo: false })
        showToast(`"${p.nome}" tem ${count} pedido${count > 1 ? 's' : ''} ligado${count > 1 ? 's' : ''}, então foi desativado em vez de excluído.`, 'warning')
      } else {
        const { error } = await supabase.from('loja_produtos').delete().eq('id', p.id)
        if (error) throw error
        setProdutos(prev => prev.filter(x => x.id !== p.id))
        showToast('Item excluído', 'success')
      }
      setExcluindo(null)
    } catch (error) {
      tratarErro(error, 'Erro ao excluir')
    } finally {
      setOcupado(false)
    }
  }

  const proximaOrdem = produtos.reduce((m, p) => Math.max(m, p.ordem ?? 0), -1) + 1

  const tiposComItens = ORDEM_GRUPOS.filter(tipo => produtos.some(p => p.tipo === tipo))
  // Se o tipo escolhido ficou sem itens (excluiu o último), volta para Todos
  const filtroAtual = filtro === 'todos' || tiposComItens.includes(filtro) ? filtro : 'todos'
  const gruposVisiveis = filtroAtual === 'todos' ? tiposComItens : [filtroAtual]

  const linhaItem = ({ p, i }, k, total, t) => {
    const extra = resumoEstoque(p)
    const precoPlano = p.planos && p.planos.valor != null ? Number(p.planos.valor) : null
    const precoDesatualizado = precoPlano != null && Math.abs(precoPlano - Number(p.valor)) >= 0.01
    const primeiro = k === 0
    const ultimo = k === total - 1
    const editar = () => setModal({ aberto: true, produto: p })
    return (
      <div key={p.id} className={`loja-item${p.ativo ? '' : ' loja-item--oculto'}`}>
        <button type="button" className="loja-item__abrir" onClick={editar} aria-label={`Editar ${p.nome}`}>
          <span className="loja-item__foto" style={{ backgroundColor: t.fundo, color: t.cor }}>
            {p.imagem_url ? <img src={p.imagem_url} alt="" /> : <Icon icon={t.icon} width="22" />}
          </span>
          <span className="loja-item__textos">
            <span className="loja-item__nome">
              <span className="loja-item__nome-texto">{p.nome}</span>
              {p.destaque && <Icon icon="mdi:star" width="16" className="loja-item__estrela" aria-label="Em destaque" />}
              {!p.ativo && <Badge variant="default" size="xs">Oculto</Badge>}
            </span>
            <span className="loja-item__linha" style={{ display: 'block' }}>
              <span className="loja-item__preco">{formatarBRL(p.valor)}</span>
              {extra && <> · {extra}</>}
            </span>
            {precoDesatualizado && (
              <span className="loja-item__alerta" style={{ display: 'block' }}>O plano agora custa {formatarBRL(precoPlano)}. Abra e salve para atualizar.</span>
            )}
          </span>
        </button>
        <div className="loja-item__controles">
          <Chave ligado={!!p.ativo} onChange={(v) => alternarAtivo(p, v)} rotulo={`Mostrar ${p.nome} na loja`} />
          <Dropdown align="end" trigger={<Button variant="ghost" size="sm" icon="mdi:dots-vertical" iconOnly aria-label={`Mais ações de ${p.nome}`} />}>
            <Dropdown.Item onClick={editar}>Editar</Dropdown.Item>
            <Dropdown.Item onClick={() => alternarDestaque(p)} disabled={ocupado}>
              {p.destaque ? 'Tirar dos destaques' : 'Marcar como destaque'}
            </Dropdown.Item>
            <Dropdown.Item onClick={() => mover(i, -1)} disabled={primeiro || ocupado}>Subir</Dropdown.Item>
            <Dropdown.Item onClick={() => mover(i, 1)} disabled={ultimo || ocupado}>Descer</Dropdown.Item>
            <Dropdown.Divider />
            <Dropdown.Item danger onClick={() => setExcluindo(p)}>Excluir</Dropdown.Item>
          </Dropdown>
        </div>
      </div>
    )
  }

  return (
    <div className="bio-form" style={{ maxWidth: 'none' }}>
      <div className="loja-produtos__topo">
        <div className="loja-produtos__contagem">
          {produtos.length === 0 ? 'Nenhum item ainda.' : `${produtos.filter(p => p.ativo).length} de ${produtos.length} ${produtos.length === 1 ? 'item visível' : 'itens visíveis'} na loja`}
        </div>
        <Button variant="primary" icon="mdi:plus" onClick={() => setModal({ aberto: true, produto: null })}>Novo item</Button>
      </div>

      {produtos.length === 0 ? (
        <div className="loja-itens">
          <EmptyState variant="first-use" icon="mdi:storefront-outline" title="Sua loja está vazia"
            description="Adicione um plano, pacote, produto ou evento. Você também pode importar seus planos de uma vez."
            action={<Button variant="primary" icon="mdi:plus" onClick={() => setModal({ aberto: true, produto: null })}>Novo item</Button>}
            secondary={onImportarPlanos && <Button variant="ghost" icon="mdi:import" onClick={onImportarPlanos}>Importar planos</Button>} />
        </div>
      ) : (
        <>
          {tiposComItens.length > 1 && (
            <Chips aria-label="Tipo de item" className="loja-produtos__chips" value={filtroAtual} onChange={setFiltro}
              items={[
                { value: 'todos', label: 'Todos', count: produtos.length },
                ...tiposComItens.map(tipo => ({ value: tipo, label: TIPOS_ITEM[tipo].plural, count: produtos.filter(p => p.tipo === tipo).length }))
              ]} />
          )}
          {gruposVisiveis.map(tipo => {
            const t = TIPOS_ITEM[tipo]
            const itens = produtos.map((p, i) => ({ p, i })).filter(({ p }) => p.tipo === tipo)
            return (
              <section key={tipo} className="loja-grupo">
                {gruposVisiveis.length > 1 && (
                  <div className="bio-rotulo"><div className="bio-rotulo__titulo">{t.plural} · {itens.length}</div></div>
                )}
                <div className="loja-itens" style={{ marginTop: gruposVisiveis.length > 1 ? '8px' : 0 }}>
                  {itens.map((it, k) => linhaItem(it, k, itens.length, t))}
                </div>
              </section>
            )
          })}
        </>
      )}

      <LojaProdutoModal
        isOpen={modal.aberto}
        onClose={() => setModal({ aberto: false, produto: null })}
        produto={modal.produto}
        planos={planos}
        modalidades={modalidades}
        contratos={contratos}
        userId={userId}
        proximaOrdem={proximaOrdem}
        podeUpload={podeUpload}
        onSalvo={atualizarLocal}
      />

      <ConfirmDialog
        isOpen={!!excluindo}
        onClose={() => !ocupado && setExcluindo(null)}
        onConfirm={confirmarExclusao}
        loading={ocupado}
        title={`Excluir "${excluindo?.nome || ''}"?`}
        description="Se já houver pedidos deste item, ele será apenas desativado para manter o histórico."
        confirmLabel="Excluir"
      />
    </div>
  )
}
