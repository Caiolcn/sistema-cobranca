import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase, FUNCTIONS_URL, SUPABASE_ANON_KEY } from '../../supabaseClient'
import { showToast } from '../../Toast'
import { formatarBRL } from '../../planosMensalli'
import Button from '../../design-system/components/Button'
import Badge from '../../design-system/components/Badge'
import Input from '../../design-system/components/Input'
import StatCard from '../../design-system/components/StatCard'
import Chips from '../../design-system/components/Chips'
import EmptyState from '../../design-system/components/EmptyState'
import Modal, { ConfirmDialog } from '../../design-system/components/Modal'
import { STATUS_PEDIDO, STATUS_VENDIDO, METODO_LABEL, TIPOS_ITEM, formatarDataHora, formatarData, linkPedido, copiar, erroDeSchema, MSG_SQL } from './lojaUtil'

// Sub-aba Pedidos: resumo do mês, lista com filtro/busca/paginação e um
// painel lateral com os detalhes e as ações operacionais do gestor
// (marcar retirado, cancelar, reprocessar). Criação de pedido é da edge.

const POR_PAGINA = 20
const LIMITE_CARGA = 1000

export function BadgeStatus({ status }) {
  const s = STATUS_PEDIDO[status] || { label: status, variant: 'default' }
  if (s.custom) return <Badge customColor={s.custom.bg} customTextColor={s.custom.texto}>{s.label}</Badge>
  return <Badge variant={s.variant}>{s.label}</Badge>
}

function Linha({ rotulo, children }) {
  if (children == null || children === '') return null
  return (
    <div className="loja-ped__linha">
      <span className="loja-ped__rotulo">{rotulo}</span>
      <span className="loja-ped__valor">{children}</span>
    </div>
  )
}

const Secao = ({ children }) => <div className="loja-ped__secao">{children}</div>

function csvEscape(v) {
  const s = v == null ? '' : String(v)
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export default function LojaPedidos({ userId, slug, produtos }) {
  const navigate = useNavigate()
  const [pedidos, setPedidos] = useState([])
  const [loading, setLoading] = useState(true)
  const [filtro, setFiltro] = useState('todos')
  const [busca, setBusca] = useState('')
  const [pagina, setPagina] = useState(1)
  const [sel, setSel] = useState(null)
  const [acao, setAcao] = useState('')           // 'retirado' | 'cancelar' | 'reprocessar'
  const [confirmarCancelar, setConfirmarCancelar] = useState(false)

  const carregar = useCallback(async () => {
    if (!userId) return
    setLoading(true)
    const { data, error } = await supabase
      .from('loja_pedidos')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(LIMITE_CARGA)
    if (error) {
      showToast(erroDeSchema(error) ? MSG_SQL : 'Erro ao carregar pedidos: ' + error.message, 'error')
    } else {
      setPedidos(data || [])
    }
    setLoading(false)
  }, [userId])

  useEffect(() => { carregar() }, [carregar])

  // Rótulos dos campos extras por produto (para mostrar as respostas com nome bonito)
  const rotulosExtras = useMemo(() => {
    const mapa = {}
    for (const p of produtos || []) {
      if (!Array.isArray(p.campos_extras)) continue
      mapa[p.id] = Object.fromEntries(p.campos_extras.map(c => [c.chave, c.rotulo]))
    }
    return mapa
  }, [produtos])

  const resumo = useMemo(() => {
    const agora = new Date()
    const mes = agora.getMonth(), ano = agora.getFullYear()
    let vendido = 0, aguardandoPag = 0, aguardandoRet = 0, turmaPend = 0
    for (const p of pedidos) {
      if (STATUS_VENDIDO.includes(p.status) && p.pago_em) {
        const d = new Date(p.pago_em)
        if (d.getMonth() === mes && d.getFullYear() === ano) vendido += Number(p.valor) || 0
      }
      if (p.status === 'aguardando_pagamento') aguardandoPag++
      if (p.status === 'aguardando_retirada') aguardandoRet++
      if (p.status === 'turma_pendente') turmaPend++
    }
    return { vendido, aguardandoPag, aguardandoRet, turmaPend }
  }, [pedidos])

  // Chips de status: "Todos" + só os status que têm pedido (e o escolhido, mesmo zerado)
  const chipsStatus = useMemo(() => {
    const cont = {}
    for (const p of pedidos) cont[p.status] = (cont[p.status] || 0) + 1
    return [
      { value: 'todos', label: 'Todos', count: pedidos.length },
      ...Object.entries(STATUS_PEDIDO)
        .filter(([v]) => cont[v] || v === filtro)
        .map(([v, st]) => ({ value: v, label: st.label, count: cont[v] || 0 }))
    ]
  }, [pedidos, filtro])

  const filtrados = useMemo(() => {
    const q = busca.trim().toLowerCase()
    const qDigitos = q.replace(/\D/g, '')
    return pedidos.filter(p => {
      if (filtro !== 'todos' && p.status !== filtro) return false
      if (!q) return true
      const nome = (p.nome || '').toLowerCase()
      const tel = (p.telefone || '').replace(/\D/g, '')
      const telResp = (p.responsavel_telefone || '').replace(/\D/g, '')
      return nome.includes(q) || (qDigitos && (tel.includes(qDigitos) || telResp.includes(qDigitos))) || (p.item_nome || '').toLowerCase().includes(q)
    })
  }, [pedidos, filtro, busca])

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA))
  const paginaAtual = Math.min(pagina, totalPaginas)
  const visiveis = filtrados.slice((paginaAtual - 1) * POR_PAGINA, paginaAtual * POR_PAGINA)

  useEffect(() => { setPagina(1) }, [filtro, busca])

  const atualizarLocal = (row) => {
    setPedidos(prev => prev.map(p => (p.id === row.id ? { ...p, ...row } : p)))
    setSel(prev => (prev && prev.id === row.id ? { ...prev, ...row } : prev))
  }

  const marcarRetirado = async () => {
    if (!sel) return
    setAcao('retirado')
    const patch = { status: 'retirado', retirado_em: new Date().toISOString() }
    const { error } = await supabase.from('loja_pedidos').update(patch).eq('id', sel.id)
    setAcao('')
    if (error) { showToast('Erro ao marcar retirado: ' + error.message, 'error'); return }
    atualizarLocal({ id: sel.id, ...patch })
    showToast('Pedido marcado como retirado', 'success')
  }

  const cancelarPedido = async () => {
    if (!sel) return
    setAcao('cancelar')
    try {
      const patch = { status: 'cancelado', cancelado_em: new Date().toISOString() }
      if (sel.reservou_estoque && sel.produto_id) {
        const { error: erroEstoque } = await supabase.rpc('loja_devolver_estoque', { p_produto_id: sel.produto_id, p_variacao: sel.variacao || null })
        if (erroEstoque) throw erroEstoque
        patch.reservou_estoque = false
      }
      const { error } = await supabase.from('loja_pedidos').update(patch).eq('id', sel.id)
      if (error) throw error
      atualizarLocal({ id: sel.id, ...patch })
      setConfirmarCancelar(false)
      showToast('Pedido cancelado', 'success')
    } catch (error) {
      showToast('Erro ao cancelar: ' + error.message, 'error')
    } finally {
      setAcao('')
    }
  }

  const reprocessar = async () => {
    if (!sel) return
    setAcao('reprocessar')
    try {
      const r = await fetch(`${FUNCTIONS_URL}/loja-pedido-status?token=${encodeURIComponent(sel.token)}&force=1`, {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` }
      })
      if (!r.ok) {
        const corpo = await r.json().catch(() => ({}))
        throw new Error(corpo.error || `HTTP ${r.status}`)
      }
      const { data } = await supabase.from('loja_pedidos').select('*').eq('id', sel.id).single()
      if (data) atualizarLocal(data)
      showToast('Pedido reprocessado', 'success')
    } catch (error) {
      showToast('Erro ao reprocessar: ' + error.message, 'error')
    } finally {
      setAcao('')
    }
  }

  const exportarCsv = () => {
    const colunas = ['Data', 'Status', 'Tipo', 'Item', 'Variação', 'Nome', 'Telefone', 'CPF', 'E-mail', 'Responsável', 'Valor', 'Método', 'Pago em', 'Retirado em', 'Link do pedido']
    const linhas = filtrados.map(p => [
      formatarDataHora(p.created_at), STATUS_PEDIDO[p.status]?.label || p.status, TIPOS_ITEM[p.tipo]?.label || p.tipo,
      p.item_nome, p.variacao, p.nome, p.telefone, p.cpf, p.email, p.responsavel_nome,
      String(Number(p.valor) || 0).replace('.', ','), METODO_LABEL[p.metodo] || p.metodo,
      formatarDataHora(p.pago_em), formatarDataHora(p.retirado_em), linkPedido(slug, p.token)
    ])
    const csv = '﻿' + [colunas, ...linhas].map(l => l.map(csvEscape).join(';')).join('\r\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `pedidos-loja-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const respostas = sel && sel.respostas && typeof sel.respostas === 'object' ? Object.entries(sel.respostas) : []
  const rotulos = sel ? (rotulosExtras[sel.produto_id] || {}) : {}

  return (
    <div className="loja-ped">
      <div className="loja-ped__resumo">
        <StatCard size="sm" label="Vendido no mês" value={formatarBRL(resumo.vendido)} accent="success" loading={loading} />
        <StatCard size="sm" label="Aguardando pagamento" value={resumo.aguardandoPag} accent="warning" loading={loading} />
        <StatCard size="sm" label="Aguardando retirada" value={resumo.aguardandoRet} accent="primary" loading={loading} />
        <StatCard size="sm" label="Turma pendente" value={resumo.turmaPend} accent="info" loading={loading} />
      </div>

      <div className="loja-ped__ferramentas">
        <Input placeholder="Buscar por nome, telefone ou item" icon="mdi:magnify" value={busca} onChange={(e) => setBusca(e.target.value)} clearable onClear={() => setBusca('')} aria-label="Buscar pedidos" />
        <Button variant="outline" icon="mdi:download" onClick={exportarCsv} disabled={!filtrados.length}>CSV</Button>
        <Button variant="outline" icon="mdi:refresh" iconOnly aria-label="Recarregar" onClick={carregar} />
      </div>

      {pedidos.length > 0 && (
        <Chips className="loja-ped__chips" aria-label="Status do pedido" items={chipsStatus} value={filtro} onChange={setFiltro} />
      )}

      {loading ? (
        <div className="loja-itens loja-ped__carregando">Carregando pedidos...</div>
      ) : !visiveis.length ? (
        <div className="loja-itens">
          <EmptyState
            icon="mdi:cart-outline"
            title={pedidos.length ? 'Nenhum pedido com esse filtro' : 'Nenhum pedido ainda'}
            description={pedidos.length ? 'Tente outro status ou limpe a busca.' : 'Quando alguém comprar na sua loja, o pedido aparece aqui.'}
          />
        </div>
      ) : (
        <div className="loja-itens">
          {visiveis.map(p => (
            <button key={p.id} type="button" className="loja-item loja-ped__item" onClick={() => setSel(p)}>
              <span className="loja-item__textos">
                <span className="loja-item__nome"><span className="loja-item__nome-texto">{p.nome}</span></span>
                <span className="loja-item__linha">{[p.item_nome, p.variacao].filter(Boolean).join(' · ')}</span>
                <span className="loja-item__linha">{[formatarDataHora(p.created_at), METODO_LABEL[p.metodo] || p.metodo].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="loja-ped__direita">
                <span className="loja-ped__preco">{formatarBRL(p.valor)}</span>
                <BadgeStatus status={p.status} />
              </span>
            </button>
          ))}
        </div>
      )}

      {totalPaginas > 1 && (
        <div className="loja-ped__paginas">
          <Button variant="outline" size="sm" icon="mdi:chevron-left" iconOnly aria-label="Página anterior" disabled={paginaAtual <= 1} onClick={() => setPagina(p => p - 1)} />
          <span>Página {paginaAtual} de {totalPaginas} · {filtrados.length} pedidos</span>
          <Button variant="outline" size="sm" icon="mdi:chevron-right" iconOnly aria-label="Próxima página" disabled={paginaAtual >= totalPaginas} onClick={() => setPagina(p => p + 1)} />
        </div>
      )}

      <Modal isOpen={!!sel} onClose={() => !acao && setSel(null)} position="aside" size="md"
        title={sel ? sel.item_nome : ''} subtitle={sel ? `${TIPOS_ITEM[sel.tipo]?.label || sel.tipo} · ${formatarDataHora(sel.created_at)}` : ''}>
        {sel && (
          <>
            <Modal.Body>
              <div className="loja-ped__cabeca">
                <BadgeStatus status={sel.status} />
                <span className="loja-ped__total">{formatarBRL(sel.valor)}</span>
              </div>

              <Secao>Comprador</Secao>
              <Linha rotulo="Nome">{sel.nome}</Linha>
              <Linha rotulo="Telefone">{sel.telefone}</Linha>
              <Linha rotulo="CPF">{sel.cpf}</Linha>
              <Linha rotulo="E-mail">{sel.email}</Linha>
              <Linha rotulo="Nascimento">{formatarData(sel.data_nascimento)}</Linha>
              {sel.responsavel_nome && (
                <>
                  <Linha rotulo="Responsável">{sel.responsavel_nome}</Linha>
                  <Linha rotulo="Tel. responsável">{sel.responsavel_telefone}</Linha>
                  <Linha rotulo="CPF responsável">{sel.responsavel_cpf}</Linha>
                </>
              )}

              <Secao>Pedido</Secao>
              <Linha rotulo="Variação">{sel.variacao}</Linha>
              <Linha rotulo="Método">{METODO_LABEL[sel.metodo] || sel.metodo}</Linha>
              <Linha rotulo="Pago em">{formatarDataHora(sel.pago_em)}</Linha>
              <Linha rotulo="Retirado em">{formatarDataHora(sel.retirado_em)}</Linha>
              <Linha rotulo="Cancelado em">{formatarDataHora(sel.cancelado_em)}</Linha>
              <Linha rotulo="Origem">{sel.origem_link}</Linha>
              <Linha rotulo="Turmas escolhidas">{Array.isArray(sel.aula_ids) && sel.aula_ids.length ? `${sel.aula_ids.length}` : null}</Linha>
              <Linha rotulo="Reservou estoque">{sel.reservou_estoque ? 'Sim' : null}</Linha>
              <Linha rotulo="Asaas">{sel.asaas_payment_id}</Linha>
              {sel.invoice_url && (
                <Linha rotulo="Fatura">
                  <Button as="a" href={sel.invoice_url} target="_blank" rel="noopener noreferrer" variant="ghost" size="sm" iconRight="mdi:open-in-new">Abrir fatura</Button>
                </Linha>
              )}

              {respostas.length > 0 && (
                <>
                  <Secao>Respostas do cadastro</Secao>
                  {respostas.map(([chave, valor]) => (
                    <Linha key={chave} rotulo={rotulos[chave] || chave}>{Array.isArray(valor) ? valor.join(', ') : String(valor ?? '')}</Linha>
                  ))}
                </>
              )}

              <Secao>Link do pedido</Secao>
              <div className="bio-link bio-link--caixa loja-ped__link">
                <span className="bio-link__url">{linkPedido(slug, sel.token).replace(/^https?:\/\//, '')}</span>
                <div className="bio-link__acoes">
                  <Button variant="outline" size="sm" icon="mdi:content-copy" onClick={async () => { await copiar(linkPedido(slug, sel.token)); showToast('Link copiado', 'success') }}>Copiar</Button>
                  <Button as="a" href={linkPedido(slug, sel.token)} target="_blank" rel="noopener noreferrer" variant="outline" size="sm" icon="mdi:open-in-new">Abrir</Button>
                </div>
              </div>

              {sel.devedor_id && (
                <div className="loja-ped__ficha">
                  <Button variant="secondary" icon="mdi:account-outline" fullWidth
                    onClick={() => navigate(`/app/clientes?cliente=${sel.devedor_id}&busca=${encodeURIComponent(sel.nome || '')}`)}>
                    Abrir ficha do aluno
                  </Button>
                </div>
              )}
            </Modal.Body>
            <Modal.Footer align="between">
              <div className="loja-ped__acoes">
                {sel.status === 'aguardando_retirada' && (
                  <Button variant="primary" icon="mdi:package-variant-closed-check" loading={acao === 'retirado'} disabled={!!acao} onClick={marcarRetirado}>Marcar retirado</Button>
                )}
                {sel.status === 'aguardando_pagamento' && (
                  <Button variant="danger-outline" icon="mdi:close-circle-outline" disabled={!!acao} onClick={() => setConfirmarCancelar(true)}>Cancelar pedido</Button>
                )}
              </div>
              <Button variant="ghost" icon="mdi:sync" loading={acao === 'reprocessar'} disabled={!!acao} onClick={reprocessar} title="Consulta o Asaas de novo e refaz o que faltou (aluno, mensalidade, contrato).">Reprocessar</Button>
            </Modal.Footer>
          </>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmarCancelar}
        onClose={() => !acao && setConfirmarCancelar(false)}
        onConfirm={cancelarPedido}
        loading={acao === 'cancelar'}
        title="Cancelar este pedido?"
        description="O aluno não vai mais conseguir pagar por esse link. Se havia estoque reservado, ele volta para o item."
        confirmLabel="Cancelar pedido"
        cancelLabel="Voltar"
      />
    </div>
  )
}
