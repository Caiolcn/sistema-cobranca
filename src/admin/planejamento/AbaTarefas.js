import { useState, useEffect, useCallback } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../../supabaseClient'
import Modal from '../../design-system/components/Modal'
import Button from '../../design-system/components/Button'
import Input from '../../design-system/components/Input'
import Textarea from '../../design-system/components/Textarea'
import Select from '../../design-system/components/Select'
import { showSuccess, showError } from '../../Toast'

/* ============================================================
   Planejamento › Tarefas

   O dia a dia do dono: o que precisa fazer e até quando. Três colunas.
   Todo dia às 7:30 a função tarefas-lembrete manda no WhatsApp o que está
   atrasado, o que vence hoje, amanhã e daqui a 3 dias (pelo WhatsApp master).
   Tabelas planejamento_tarefas e planejamento_config (sql-planejamento-tarefas.sql).
   ============================================================ */

const STATUS = [
  { value: 'a_fazer', label: 'A fazer', dica: 'Nada pendente' },
  { value: 'fazendo', label: 'Fazendo', dica: 'Nada em andamento' },
  { value: 'feito', label: 'Feito', dica: 'Nada concluído nos últimos 30 dias' },
]
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

const isoDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const hojeISO = () => isoDe(new Date())
const somarDias = (dias) => { const d = new Date(); d.setDate(d.getDate() + dias); return isoDe(d) }

// prazo é DATE ('2026-12-05'): lido como texto para o fuso não mudar o dia.
const rotuloPrazo = (prazo, hoje) => {
  if (prazo === hoje) return 'Hoje'
  if (prazo === somarDias(1)) return 'Amanhã'
  const [, m, d] = prazo.split('-')
  return `${d} ${MESES[Number(m) - 1]}`
}

const VAZIO = { titulo: '', descricao: '', status: 'a_fazer', prazo: '' }

export default function AbaTarefas() {
  const [tarefas, setTarefas] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState(null)
  const [rapida, setRapida] = useState({ titulo: '', prazo: '' })
  const [editando, setEditando] = useState(null)
  const [form, setForm] = useState(VAZIO)
  const [salvando, setSalvando] = useState(false)
  const [confirmandoExcluir, setConfirmandoExcluir] = useState(false)
  // Lembrete no WhatsApp
  const [numero, setNumero] = useState('')
  const [numeroSalvo, setNumeroSalvo] = useState('')
  const [lembreteAtivo, setLembreteAtivo] = useState(true)
  const [ocupadoLembrete, setOcupadoLembrete] = useState(false)

  const carregar = useCallback(async () => {
    setErro(null)
    await supabase.auth.getSession()
    const [t, c] = await Promise.all([
      supabase.from('planejamento_tarefas').select('*')
        .order('prazo', { ascending: true, nullsFirst: false }).order('criado_em'),
      supabase.from('planejamento_config').select('chave, valor'),
    ])
    if (t.error) setErro(t.error.message)
    setTarefas(t.data || [])
    const cfg = Object.fromEntries((c.data || []).map(x => [x.chave, x.valor]))
    setNumero(cfg.lembrete_whatsapp || '')
    setNumeroSalvo(cfg.lembrete_whatsapp || '')
    setLembreteAtivo(cfg.lembrete_ativo !== 'false')
    setCarregando(false)
  }, [])

  useEffect(() => { carregar() }, [carregar])

  const adicionarRapida = async (e) => {
    e.preventDefault()
    const titulo = rapida.titulo.trim()
    if (!titulo) return
    setSalvando(true)
    const { error } = await supabase.from('planejamento_tarefas').insert({ titulo, prazo: rapida.prazo || null })
    setSalvando(false)
    if (error) { showError('Não deu para adicionar. Tente de novo.'); return }
    setRapida({ titulo: '', prazo: '' })
    carregar()
  }

  const abrir = (item) => {
    setConfirmandoExcluir(false)
    setEditando(item)
    setForm({ titulo: item.titulo || '', descricao: item.descricao || '', status: item.status, prazo: item.prazo || '' })
  }
  const fechar = () => { if (!salvando) setEditando(null) }

  const salvar = async () => {
    const titulo = form.titulo.trim()
    if (!titulo) return
    setSalvando(true)
    const { error } = await supabase.from('planejamento_tarefas').update({
      titulo, descricao: form.descricao.trim() || null, status: form.status, prazo: form.prazo || null,
      concluido_em: form.status === 'feito' ? (editando.concluido_em || new Date().toISOString()) : null,
      atualizado_em: new Date().toISOString(),
    }).eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para salvar. Tente de novo.'); return }
    showSuccess('Tarefa atualizada')
    setEditando(null)
    carregar()
  }

  const excluir = async () => {
    setSalvando(true)
    const { error } = await supabase.from('planejamento_tarefas').delete().eq('id', editando.id)
    setSalvando(false)
    if (error) { showError('Não deu para excluir. Tente de novo.'); return }
    showSuccess('Tarefa excluída')
    setEditando(null)
    carregar()
  }

  const mover = async (item, status) => {
    const campos = { status, atualizado_em: new Date().toISOString(), concluido_em: status === 'feito' ? new Date().toISOString() : null }
    setTarefas(lista => lista.map(x => (x.id === item.id ? { ...x, ...campos } : x)))
    const { error } = await supabase.from('planejamento_tarefas').update(campos).eq('id', item.id)
    if (error) { showError('Não deu para mover. Tente de novo.'); carregar() }
  }

  const gravarConfig = (chave, valor) =>
    supabase.from('planejamento_config').upsert({ chave, valor, atualizado_em: new Date().toISOString() })

  const salvarNumero = async () => {
    const limpo = numero.replace(/\D/g, '')
    if (limpo && limpo.length < 10) { showError('Número incompleto. Use DDD + número.'); return }
    setOcupadoLembrete(true)
    const { error } = await gravarConfig('lembrete_whatsapp', limpo)
    setOcupadoLembrete(false)
    if (error) { showError('Não deu para salvar o número.'); return }
    setNumero(limpo)
    setNumeroSalvo(limpo)
    showSuccess(limpo ? 'Número salvo' : 'Número removido')
  }

  const alternarLembrete = async () => {
    const novo = !lembreteAtivo
    setLembreteAtivo(novo)
    const { error } = await gravarConfig('lembrete_ativo', String(novo))
    if (error) { setLembreteAtivo(!novo); showError('Não deu para mudar o lembrete.') }
  }

  const enviarTeste = async () => {
    setOcupadoLembrete(true)
    const { data, error } = await supabase.functions.invoke('tarefas-lembrete', { body: { teste: true } })
    setOcupadoLembrete(false)
    if (error || !data?.enviado) { showError(data?.motivo || 'Não deu para enviar o teste.'); return }
    showSuccess('Enviado. Confira seu WhatsApp.')
  }

  const hoje = hojeISO()
  const limiteFeito = somarDias(-30)
  const abertas = tarefas.filter(t => t.status !== 'feito')
  const atrasadas = abertas.filter(t => t.prazo && t.prazo < hoje).length
  const paraHoje = abertas.filter(t => t.prazo === hoje).length
  const numeroMudou = numero.replace(/\D/g, '') !== numeroSalvo

  return (
    <div className="plj">
      <form className="plj-rapida" onSubmit={adicionarRapida}>
        <input
          type="text" className="plj-rapida-titulo" maxLength={160} aria-label="Nova tarefa"
          placeholder="O que você precisa fazer?"
          value={rapida.titulo} onChange={e => setRapida(s => ({ ...s, titulo: e.target.value }))}
        />
        <input
          type="date" className="plj-rapida-prazo" aria-label="Prazo"
          value={rapida.prazo} onChange={e => setRapida(s => ({ ...s, prazo: e.target.value }))}
        />
        <Button type="submit" variant="primary" icon="mdi:plus" loading={salvando && !editando} disabled={!rapida.titulo.trim()}>Adicionar</Button>
      </form>

      <div className="plj-metas-resumo">
        <strong>{abertas.length}</strong> tarefa{abertas.length === 1 ? '' : 's'} em aberto
        {paraHoje > 0 && <span> · {paraHoje} para hoje</span>}
        {atrasadas > 0 && <span className="plj-abaixo"> · {atrasadas} atrasada{atrasadas > 1 ? 's' : ''}</span>}
      </div>

      {erro && <div className="plj-aviso">Não consegui carregar as tarefas ({erro}).</div>}

      <div className="plj-quadro plj-quadro--tres">
        {STATUS.map((col, indice) => {
          const cartoes = tarefas.filter(t => t.status === col.value
            && (col.value !== 'feito' || !t.concluido_em || t.concluido_em.slice(0, 10) >= limiteFeito))
          return (
            <section key={col.value} className={`plj-coluna plj-coluna--${col.value}`}>
              <header className="plj-coluna-topo">
                <div><strong>{col.label}</strong><span>{cartoes.length}</span></div>
              </header>
              {carregando && <p className="plj-vazio">Carregando…</p>}
              {!carregando && cartoes.length === 0 && <p className="plj-vazio">{col.dica}</p>}
              {cartoes.map(item => {
                const atrasada = item.prazo && item.prazo < hoje && item.status !== 'feito'
                const proximo = STATUS[indice + 1]
                return (
                  <article key={item.id} className="plj-cartao">
                    <button type="button" className="plj-cartao-corpo" onClick={() => abrir(item)}>
                      <span className="plj-cartao-titulo">{item.titulo}</span>
                      {item.descricao && <span className="plj-cartao-descricao">{item.descricao}</span>}
                      {item.prazo && item.status !== 'feito' && (
                        <span className={`plj-cartao-prazo${atrasada ? ' atrasado' : ''}`}>
                          <Icon icon="mdi:calendar-blank-outline" width={14} height={14} />
                          {atrasada ? 'Atrasada · ' : ''}{rotuloPrazo(item.prazo, hoje)}
                        </span>
                      )}
                    </button>
                    {proximo ? (
                      <button
                        type="button" className="plj-cartao-avancar" onClick={() => mover(item, proximo.value)}
                        title={`Mover para ${proximo.label}`} aria-label={`Mover para ${proximo.label}`}
                      >
                        <Icon icon={proximo.value === 'feito' ? 'mdi:check' : 'mdi:arrow-right'} width={16} height={16} />
                      </button>
                    ) : (
                      <button
                        type="button" className="plj-cartao-avancar" onClick={() => mover(item, 'a_fazer')}
                        title="Reabrir tarefa" aria-label="Reabrir tarefa"
                      >
                        <Icon icon="mdi:undo" width={16} height={16} />
                      </button>
                    )}
                  </article>
                )
              })}
            </section>
          )
        })}
      </div>

      <section className="plj-bloco plj-lembrete">
        <div className="plj-lembrete-texto">
          <strong>Lembrete no WhatsApp</strong>
          <p>
            Todo dia às 7:30 você recebe, pelo WhatsApp master, o que está atrasado e o que vence hoje, amanhã e daqui a 3 dias.
            Em dia sem nada disso, não chega mensagem.
          </p>
        </div>
        <div className="plj-lembrete-acoes">
          <Input
            label="Seu WhatsApp" type="tel" inputMode="numeric" placeholder="62 99999-9999"
            value={numero} onChange={e => setNumero(e.target.value)}
          />
          <Button variant="primary" onClick={salvarNumero} loading={ocupadoLembrete && numeroMudou} disabled={!numeroMudou}>Salvar número</Button>
          <Button variant="outline" icon="mdi:send-outline" onClick={enviarTeste} disabled={!numeroSalvo || numeroMudou || ocupadoLembrete}>Enviar teste</Button>
          <Button variant="outline" onClick={alternarLembrete} disabled={!numeroSalvo}>
            {lembreteAtivo ? 'Pausar lembrete' : 'Ligar lembrete'}
          </Button>
        </div>
        {!numeroSalvo && <p className="plj-vazio">Cadastre o número para começar a receber.</p>}
        {numeroSalvo && !lembreteAtivo && <p className="plj-vazio">Lembrete pausado.</p>}
      </section>

      <Modal isOpen={!!editando} onClose={fechar} size="md" title="Editar tarefa">
        <Modal.Body>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Input
              label="Tarefa" required maxLength={160}
              value={form.titulo} onChange={e => setForm(s => ({ ...s, titulo: e.target.value }))}
            />
            <Textarea
              label="Detalhes"
              // Cresce com o texto (≈60 caracteres por linha), de 4 até 12 linhas; acima disso, rola.
              rows={Math.min(12, Math.max(4, form.descricao.split('\n').reduce((n, l) => n + Math.ceil((l.length || 1) / 60), 0)))}
              value={form.descricao} onChange={e => setForm(s => ({ ...s, descricao: e.target.value }))}
            />
            <div className="plj-form-linha">
              <div>
                <div className="ds-text-eyebrow" style={{ color: 'var(--color-text-muted)', marginBottom: 6 }}>Situação</div>
                <Select portal options={STATUS.map(s => ({ value: s.value, label: s.label }))} value={form.status} onChange={v => setForm(s => ({ ...s, status: v }))} />
              </div>
              <Input
                type="date" label="Prazo"
                value={form.prazo} onChange={e => setForm(s => ({ ...s, prazo: e.target.value }))}
              />
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer align="between">
          {confirmandoExcluir ? (
            <Button variant="danger" icon="mdi:delete-outline" onClick={excluir} loading={salvando}>Excluir de vez</Button>
          ) : (
            <Button variant="danger-outline" icon="mdi:delete-outline" onClick={() => setConfirmandoExcluir(true)} disabled={salvando}>Excluir</Button>
          )}
          <Button variant="primary" icon="mdi:content-save" onClick={salvar} loading={salvando} disabled={!form.titulo.trim()}>Salvar</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
