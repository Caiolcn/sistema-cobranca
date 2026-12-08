// Edge Function: Asaas Webhook
// Recebe notificações de pagamento do Asaas

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
// Pedidos da Loja (Mensalli Vendas): boletos.pedido_id presente -> ramo próprio
import { processarPedidoLoja, estornarPedidoLoja, vinculosDoPedidoDoMesmoDono } from '../_shared/loja-pedido.ts'
import { calcularProximoVencimento, ASAAS_URLS } from '../_shared/loja.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!

// billingType do Asaas -> texto gravado em mensalidades.forma_pagamento
// (antes cartão virava "Boleto" e sumia dos filtros do Financeiro)
const FORMA_PAGAMENTO: Record<string, string> = {
  PIX: 'PIX', CREDIT_CARD: 'Cartão de crédito', DEBIT_CARD: 'Cartão de débito', BOLETO: 'Boleto', UNDEFINED: 'Boleto',
}
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, asaas-access-token',
}

// ---------------------------------------------------------------------------
// Do corpo do aviso só se usam `event` e `payment.id`. Status, valor, forma e
// data vêm de GET /payments/{id}, feito com a chave do dono do boleto. A
// mensalidade, o aluno e o pedido do boleto precisam ser do mesmo dono
// (vinculosDoMesmoDono).
// ---------------------------------------------------------------------------

const EVENTOS_TRATADOS = new Set([
  'PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_OVERDUE',
  'PAYMENT_DELETED', 'PAYMENT_REFUNDED', 'PAYMENT_UPDATED',
])
const EVENTOS_DE_PAGAMENTO = new Set(['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'])
const STATUS_PAGOS = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'])

// "Este boleto foi o que pagou": status pago OU data de pagamento gravada na
// baixa. Só o status não basta — um PAYMENT_UPDATED com REFUND_IN_PROGRESS ou
// chargeback sobrescreve o status antes do REFUNDED chegar.
// Boleto já REFUNDED: o estorno já foi aplicado uma vez. Repetir desfaria a
// baixa manual que o gestor fez DEPOIS do estorno.
function boletoFoiOPagamento(boleto: any): boolean {
  const status = String(boleto?.status || '').toUpperCase()
  if (status === 'REFUNDED') return false
  return STATUS_PAGOS.has(status) || !!boleto?.data_pagamento
}

// Mensalidade, aluno e pedido ligados ao boleto têm de ser do dono do boleto
// (e a mensalidade, do mesmo aluno). Mesma regra do trigger em boletos.
async function vinculosDoMesmoDono(supabase: any, boleto: any): Promise<boolean> {
  const dono = boleto.user_id
  if (!dono) return false
  if (boleto.mensalidade_id) {
    const m = boleto.mensalidade
    if (!m || m.user_id !== dono) return false
    if (boleto.devedor_id && m.devedor_id !== boleto.devedor_id) return false
  }
  if (boleto.devedor_id) {
    const { data: d } = await supabase.from('devedores').select('user_id').eq('id', boleto.devedor_id).maybeSingle()
    if (!d || d.user_id !== dono) return false
  }
  if (boleto.pedido_id) {
    // O pedido também guarda ids (aluno, mensalidade, turmas...) que o ramo da
    // loja usa para escrever: todos têm de ser do mesmo dono.
    const { data: p } = await supabase.from('loja_pedidos').select('*').eq('id', boleto.pedido_id).maybeSingle()
    if (!p || p.user_id !== dono) return false
    if (!(await vinculosDoPedidoDoMesmoDono(supabase, p))) return false
  }
  return true
}

type Consulta =
  | { ok: true; payment: any }
  | { ok: false; repetir: boolean; erro: string }

// repetir = true só para Asaas fora do ar/lento (5xx, rede, tempo limite): a
// resposta 500 faz o Asaas reenviar. Erro de chave ou 404 responde 200 — muita
// falha seguida pausa a fila de webhooks da conta no Asaas.
async function consultarPagamentoAsaas(apiKey: string, ambiente: string | null, paymentId: string): Promise<Consulta> {
  const baseUrl = ASAAS_URLS[ambiente || 'sandbox'] || ASAAS_URLS.sandbox
  try {
    const r = await fetch(`${baseUrl}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { 'access_token': apiKey },
      signal: AbortSignal.timeout(10000),
    })
    if (r.ok) {
      const p = await r.json()
      if (!p || p.id !== paymentId) return { ok: false, repetir: false, erro: 'api_id_divergente' }
      return { ok: true, payment: p }
    }
    await r.text().catch(() => '')
    if (r.status >= 500) return { ok: false, repetir: true, erro: `asaas_http_${r.status}` }
    if (r.status === 401 || r.status === 403) return { ok: false, repetir: false, erro: 'chave_asaas_recusada' }
    if (r.status === 404) return { ok: false, repetir: false, erro: 'pagamento_nao_encontrado_no_asaas' }
    return { ok: false, repetir: false, erro: `asaas_http_${r.status}` }
  } catch (e) {
    return { ok: false, repetir: true, erro: `asaas_indisponivel: ${(e as Error).name}` }
  }
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const responder = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

  try {
    // Parse webhook payload
    const payload = await req.json()
    const event = String(payload?.event || '')
    const paymentId = String(payload?.payment?.id || payload?.id || '')

    // Loga só o evento e o id (o corpo tem dado do aluno)
    console.log('🔔 Webhook Asaas recebido:', event, paymentId)

    // Salvar log do webhook
    await supabase
      .from('asaas_webhook_logs')
      .insert({
        event_type: event,
        asaas_id: paymentId || null,
        payload: payload,
        processado: false
      })

    const marcarLog = async (sucesso: boolean, erro: string | null = null) => {
      await supabase
        .from('asaas_webhook_logs')
        .update({ processado: true, sucesso, erro, processado_at: new Date().toISOString() })
        .eq('asaas_id', paymentId)
        .order('created_at', { ascending: false })
        .limit(1)
    }

    // Só ids no formato do Asaas seguem (e vão para a URL da consulta).
    // O Asaas usa "_" dentro do id (pay_0_c61y6sl1d1waqj): sem o "_" aqui,
    // todo pagamento novo era ignorado (Paineiras, 27–28/11/2026).
    if (!/^pay_[A-Za-z0-9_]+$/.test(paymentId)) {
      console.log('⚠️ Webhook sem ID de pagamento válido, ignorando')
      return responder({ received: true })
    }

    if (!EVENTOS_TRATADOS.has(event)) {
      console.log('ℹ️ Evento não processado:', event)
      await marcarLog(true)
      return responder({ received: true })
    }

    // Buscar boleto no banco de dados
    const { data: boleto, error: boletoError } = await supabase
      .from('boletos')
      .select('*, mensalidade:mensalidades(*)')
      .eq('asaas_id', paymentId)
      .single()

    if (boletoError || !boleto) {
      console.log('⚠️ Boleto não encontrado para asaas_id:', paymentId)
      await marcarLog(false, 'Boleto não encontrado')
      return responder({ received: true, message: 'Boleto não encontrado' })
    }

    console.log('📄 Boleto encontrado:', boleto.id)

    // Mensalidade, aluno e pedido do boleto têm de ser do mesmo dono do boleto.
    if (!(await vinculosDoMesmoDono(supabase, boleto))) {
      console.log('🚫 Boleto aponta para mensalidade/aluno/pedido de outra conta — nada alterado')
      await marcarLog(false, 'dono_divergente')
      return responder({ received: true, processed: false })
    }

    // ---------------------------------------------------------------
    // Fonte da verdade: o Asaas, consultado com a chave do dono do boleto.
    // ---------------------------------------------------------------
    const { data: dono } = await supabase
      .from('usuarios')
      .select('asaas_api_key, asaas_ambiente')
      .eq('id', boleto.user_id)
      .maybeSingle()

    if (!dono?.asaas_api_key) {
      console.log('⚠️ Dono do boleto sem chave do Asaas — nada alterado')
      await marcarLog(false, 'sem_chave_asaas')
      return responder({ received: true, processed: false })
    }

    const consulta = await consultarPagamentoAsaas(dono.asaas_api_key, dono.asaas_ambiente, paymentId)
    if (!consulta.ok) {
      console.log('⚠️ Consulta ao Asaas falhou — nada alterado:', consulta.erro)
      await marcarLog(false, consulta.erro)
      return consulta.repetir
        ? responder({ error: 'asaas indisponivel, tente de novo' }, 500)
        : responder({ received: true, processed: false })
    }

    const payment = consulta.payment
    const statusApi = String(payment.status || '').toUpperCase()

    // A ação sai do que o Asaas diz, não do nome do evento. "Apagado" só com
    // `deleted: true` vindo do Asaas — 404 já saiu acima sem mexer em nada.
    let acao: 'pago' | 'estorno' | 'apagado' | 'vencido' | 'atualizar'
    if (payment.deleted === true) acao = 'apagado'
    else if (STATUS_PAGOS.has(statusApi)) acao = 'pago'
    else if (statusApi === 'REFUNDED') acao = 'estorno'
    else if (statusApi === 'OVERDUE') acao = 'vencido'
    else acao = 'atualizar'

    // Evento diz "pago" e o Asaas diz que não: não dá baixa nem mexe em nada.
    if (EVENTOS_DE_PAGAMENTO.has(event) && acao !== 'pago') {
      console.log(`⚠️ Divergência: evento ${event}, Asaas diz ${statusApi}${payment.deleted ? ' (apagado)' : ''}`)
      await marcarLog(false, 'divergencia_evento_api')
      return responder({ received: true, processed: false })
    }

    console.log(`🔎 Asaas: status ${statusApi}${payment.deleted ? ' (apagado)' : ''} -> ação ${acao}`)

    // ---------------------------------------------------------------
    // Ramo da LOJA: a cobrança veio de um pedido (loja-comprar/loja-pagar).
    // Materialização (aluno, mensalidades, cobrança avulsa, contrato, WhatsApp)
    // fica em _shared/loja-pedido.ts e é idempotente por status do pedido.
    // ---------------------------------------------------------------
    if (boleto.pedido_id) {
      const agoraIso = new Date().toISOString()
      let recusaLoja: string | null = null
      if (acao === 'pago') {
        await supabase.from('boletos').update({
          status: statusApi,
          data_pagamento: payment.paymentDate || payment.confirmedDate || agoraIso,
          valor_pago: payment.value ?? boleto.valor,
          forma_pagamento: payment.billingType || boleto.forma_pagamento,
          updated_at: agoraIso,
        }).eq('id', boleto.id)
        const r = await processarPedidoLoja(supabase, boleto.pedido_id, payment, 'webhook')
        console.log('🛒 Pedido da loja:', JSON.stringify(r))
        if (r?.motivo === 'dono_divergente') recusaLoja = 'dono_divergente'
      } else if (acao === 'apagado' || acao === 'estorno') {
        await supabase.from('boletos').update({ status: acao === 'estorno' ? 'REFUNDED' : 'CANCELED', updated_at: agoraIso }).eq('id', boleto.id)
        // loja-pagar cria uma cobrança por método: o Pix abandonado que o Asaas
        // apaga de madrugada não pode cancelar o pedido pago no cartão. Apagado
        // só cancela pedido ainda aguardando; estorno só se ESTE boleto pagou.
        const { data: pedido } = await supabase.from('loja_pedidos').select('status').eq('id', boleto.pedido_id).maybeSingle()
        const podeMexer = acao === 'apagado'
          ? pedido?.status === 'aguardando_pagamento'
          : boletoFoiOPagamento(boleto)
        if (podeMexer) {
          const r = await estornarPedidoLoja(supabase, boleto.pedido_id, acao === 'estorno' ? 'estornado' : 'cancelado')
          if (r === 'dono_divergente') recusaLoja = 'dono_divergente'
        } else {
          console.log(`⏩ ${acao}: pedido mantido (status ${pedido?.status}; boleto não era o pagamento dele)`)
        }
      } else if (acao === 'vencido') {
        await supabase.from('boletos').update({ status: 'OVERDUE', updated_at: agoraIso }).eq('id', boleto.id)
        // Boleto venceu sem pagar: pedido expira (Pix já expira pelo cron em 24h)
        await supabase.from('loja_pedidos').update({ status: 'expirado' }).eq('id', boleto.pedido_id).eq('status', 'aguardando_pagamento')
      } else {
        await supabase.from('boletos').update({ status: statusApi, valor: payment.value ?? boleto.valor, updated_at: agoraIso }).eq('id', boleto.id)
      }

      // Recusa da loja vai como falha no log, para aparecer na conferência
      await marcarLog(!recusaLoja, recusaLoja)
      return responder({ received: true, processed: !recusaLoja, loja: true })
    }

    // Processar baseado no que o Asaas respondeu
    switch (acao) {
      case 'pago':
        console.log('✅ Pagamento confirmado!')

        // Cartão dispara RECEIVED e depois CONFIRMED: a mensalidade já paga não
        // pode reprocessar (duplicaria a confirmação no WhatsApp e a próxima parcela).
        // Mas o BOLETO tem de registrar o pagamento: antes ele ficava "aberto" aqui
        // com o dinheiro já entrando no Asaas, e um pagamento em dobro (baixa
        // manual + aluno pagando o link) não aparecia em lugar nenhum.
        if (boleto.mensalidade?.status === 'pago' && boleto.mensalidade?.data_pagamento) {
          const agoraIso = new Date().toISOString()
          if (boletoFoiOPagamento(boleto)) {
            // Evento repetido do mesmo boleto (ex.: RECEIVED e depois CONFIRMED)
            await supabase.from('boletos')
              .update({ status: statusApi, updated_at: agoraIso })
              .eq('id', boleto.id)
            console.log('⏩ Mensalidade já estava paga por este boleto, evento repetido')
            break
          }

          // Este boleto ainda não tinha pago: a mensalidade foi quitada por fora
          // (baixa manual ou outra cobrança) e o aluno pagou também aqui.
          // Não mexe na mensalidade nem manda WhatsApp; só registra e sinaliza.
          const nota = `[${agoraIso.slice(0, 10)}] Pago no Asaas com a mensalidade já baixada — possível pagamento em dobro, conferir com o aluno.`
          await supabase.from('boletos')
            .update({
              status: statusApi,
              data_pagamento: payment.paymentDate || payment.confirmedDate || agoraIso,
              valor_pago: payment.value ?? boleto.valor,
              forma_pagamento: payment.billingType || boleto.forma_pagamento,
              observacoes: [boleto.observacoes, nota].filter(Boolean).join(' '),
              updated_at: agoraIso,
            })
            .eq('id', boleto.id)
          console.log('⚠️ Possível pagamento em dobro: mensalidade já paga e boleto pago no Asaas', boleto.id)
          // sucesso=false no log para aparecer na conferência; 200 para o Asaas não reenviar
          await marcarLog(false, 'possivel_pagamento_em_dobro')
          return responder({ received: true, processed: true, alerta: 'possivel_pagamento_em_dobro' })
        }

        // Atualizar boleto
        await supabase
          .from('boletos')
          .update({
            status: statusApi,
            data_pagamento: payment.paymentDate || new Date().toISOString(),
            valor_pago: payment.value || boleto.valor,
            forma_pagamento: payment.billingType || 'BOLETO',
            updated_at: new Date().toISOString()
          })
          .eq('id', boleto.id)

        // Atualizar mensalidade como paga
        if (boleto.mensalidade_id) {
          await supabase
            .from('mensalidades')
            .update({
              status: 'pago',
              data_pagamento: payment.paymentDate || new Date().toISOString(),
              forma_pagamento: FORMA_PAGAMENTO[payment.billingType] || payment.billingType || 'Boleto',
              // O portal cobra base + multa/juros (portal-pagar). Sem gravar o que entrou,
              // o Financeiro e o recibo mostrariam so o valor da mensalidade.
              valor_pago: payment.value || boleto.valor
            })
            .eq('id', boleto.mensalidade_id)

          console.log('✅ Mensalidade marcada como paga:', boleto.mensalidade_id)

          // --- Enviar WhatsApp de confirmacao ao cliente ---
          // Espelha src/services/whatsappService.js -> enviarConfirmacaoPagamento
          // (o caminho da baixa manual, que sempre funcionou). Runtime Deno nao
          // compartilha codigo com o front: mudou template/trava la, reflita aqui.
          await enviarConfirmacaoPagamento(supabase, {
            userId: boleto.user_id,
            devedorId: boleto.devedor_id,
            mensalidadeId: boleto.mensalidade_id,
            mensalidade: boleto.mensalidade,
            valorPago: payment.value ?? boleto.valor,
            dataPagamento: (payment.paymentDate || new Date().toISOString()).split('T')[0]
          })

          // Criar próxima mensalidade se for recorrente.
          // Respeita o ciclo do plano (mensal/trimestral/semestral/anual) e só
          // gera se a assinatura segue ativa — mesma regra de Financeiro.js.
          // Antes era sempre +1 mês e um `.single()` que, com 2+ linhas futuras,
          // dava erro silencioso e criava parcela duplicada.
          if (boleto.mensalidade?.is_mensalidade) {
            const { data: devedorPlano } = await supabase
              .from('devedores')
              .select('assinatura_ativa, plano:planos(valor, ciclo_cobranca)')
              .eq('id', boleto.devedor_id)
              .maybeSingle()

            if (devedorPlano && devedorPlano.assinatura_ativa === false) {
              console.log('⏩ Assinatura inativa, próxima mensalidade não gerada')
            } else {
              const proximoISO = calcularProximoVencimento(
                String(boleto.mensalidade.data_vencimento),
                devedorPlano?.plano?.ciclo_cobranca
              )

              const { data: existente } = await supabase
                .from('mensalidades')
                .select('id')
                .eq('devedor_id', boleto.devedor_id)
                .eq('user_id', boleto.user_id)
                .gte('data_vencimento', proximoISO)
                .or('lixo.is.null,lixo.eq.false')
                .limit(1)
                .maybeSingle()

              if (!existente) {
                await supabase
                  .from('mensalidades')
                  .insert({
                    user_id: boleto.user_id,
                    devedor_id: boleto.devedor_id,
                    valor: devedorPlano?.plano?.valor || boleto.mensalidade.valor,
                    data_vencimento: proximoISO,
                    status: 'pendente',
                    is_mensalidade: true,
                    numero_mensalidade: (boleto.mensalidade.numero_mensalidade || 0) + 1
                  })

                console.log('📅 Próxima mensalidade criada para:', proximoISO)
              }
            }
          }
        }
        break

      case 'vencido':
        console.log('⚠️ Pagamento vencido')

        await supabase
          .from('boletos')
          .update({
            status: 'OVERDUE',
            updated_at: new Date().toISOString()
          })
          .eq('id', boleto.id)
        break

      case 'apagado':
      case 'estorno':
        console.log('🔄 Pagamento cancelado/estornado')

        await supabase
          .from('boletos')
          .update({
            status: acao === 'estorno' ? 'REFUNDED' : 'CANCELED',
            updated_at: new Date().toISOString()
          })
          .eq('id', boleto.id)

        // Só desfaz a baixa quando ESTE boleto foi o que pagou a mensalidade e o
        // Asaas confirma o estorno (status REFUNDED na consulta). Apagado nunca desfaz: o Asaas apaga
        // de madrugada o Pix gerado no portal que venceu sem pagamento, e se o
        // aluno pagou por fora (baixa manual) a mensalidade continua paga.
        // Incidente 06/11/2026: 4 baixas manuais desfeitas assim (GR Esperança e
        // Paineiras) — ficavam "em atraso" com forma_pagamento preenchida.
        {
          const boletoPagou = boletoFoiOPagamento(boleto)
          if (acao === 'estorno' && boletoPagou && boleto.mensalidade_id) {
            // Zera o registro de dinheiro junto, igual ao "Desfazer" do Financeiro.
            await supabase
              .from('mensalidades')
              .update({
                status: 'pendente',
                data_pagamento: null,
                forma_pagamento: null,
              })
              .eq('id', boleto.mensalidade_id)
          } else if (boleto.mensalidade_id) {
            console.log(`⏩ ${acao}: mensalidade mantida (boleto não era o pagamento dela; status anterior ${boleto.status})`)
          }
        }
        break

      case 'atualizar':
        console.log('🔄 Pagamento atualizado')

        // Status, valor e vencimento da consulta ao Asaas, nunca do corpo
        await supabase
          .from('boletos')
          .update({
            status: statusApi,
            valor: payment.value || boleto.valor,
            data_vencimento: payment.dueDate || boleto.data_vencimento,
            updated_at: new Date().toISOString()
          })
          .eq('id', boleto.id)
        break
    }

    // Atualizar log como processado com sucesso
    await marcarLog(true)
    return responder({ received: true, processed: true })

  } catch (error) {
    console.error('❌ Erro no webhook:', error)

    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})

// ============================================================================
// Confirmacao de pagamento no WhatsApp
// ============================================================================
// Porte Deno de src/services/whatsappService.js -> enviarConfirmacaoPagamento.
// O front cuida da baixa manual; aqui cuidamos da baixa que vem do Asaas. Os
// dois precisam mandar a MESMA mensagem, com as MESMAS travas — antes daqui a
// confirmacao pelo Asaas nunca saiu (lia `config` por colunas que nao existem)
// e o gestor so descobria pelo aluno reclamando.

const EVOLUTION_URL_FALLBACK = 'https://service-evolution-api.tnvro1.easypanel.host'

// Credenciais da Evolution moram em linhas GLOBAIS de `config` (chave/valor),
// sem dono — mesmo padrao de cobranca-saas e whatsapp-health-check. Filtrar por
// user_id aqui devolvia zero linhas para todo mundo.
async function carregarCredenciaisEvolution(supabase: any) {
  const { data, error } = await supabase
    .from('config')
    .select('chave, valor')
    .in('chave', ['evolution_api_key', 'evolution_api_url'])

  if (error) console.error('⚠️ Erro ao ler credenciais Evolution:', error.message)

  const mapa: Record<string, string> = {}
  for (const linha of data || []) mapa[linha.chave] = linha.valor

  return {
    apiKey: mapa.evolution_api_key || '',
    apiUrl: mapa.evolution_api_url || EVOLUTION_URL_FALLBACK
  }
}

function formatarTelefoneBase(telefone: string) {
  let numero = String(telefone || '').replace(/\D/g, '')
  if (numero && !numero.startsWith('55')) numero = '55' + numero
  return numero
}

// Conta BR pre-2014 pode ter JID canonico SEM o 9 mesmo depois da Anatel: por
// isso testamos as duas variantes na Evolution antes de mandar.
function gerarVariantesNumero(telefone: string) {
  const numero = formatarTelefoneBase(telefone)
  const variantes = [numero]

  if (numero.startsWith('55') && numero.length >= 12) {
    const ddd = numero.substring(2, 4)
    const restante = numero.substring(4)

    if (restante.length === 9 && restante.startsWith('9')) {
      variantes.push('55' + ddd + restante.substring(1))
    } else if (restante.length === 8) {
      variantes.push('55' + ddd + '9' + restante)
    }
  }

  return variantes
}

async function resolverNumeroWhatsApp(apiUrl: string, apiKey: string, instanceName: string, telefone: string) {
  const variantes = gerarVariantesNumero(telefone)
  if (variantes.length === 1) return variantes[0] + '@s.whatsapp.net'

  try {
    const response = await fetch(
      `${apiUrl}/chat/whatsappNumbers/${instanceName}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
        body: JSON.stringify({ numbers: variantes.map((n) => n + '@s.whatsapp.net') }),
        signal: AbortSignal.timeout(10000)
      }
    )

    if (response.ok) {
      const resultado = await response.json()
      const encontrados = Array.isArray(resultado) ? resultado : (resultado?.response || [])
      const valido = encontrados.find((r: any) => r.exists === true)
      if (valido) {
        const numeroValido = valido.jid || valido.number
        return String(numeroValido).includes('@') ? numeroValido : numeroValido + '@s.whatsapp.net'
      }
    }
  } catch (error) {
    console.warn('⚠️ Falha ao verificar variantes do numero:', (error as Error).message)
  }

  return variantes[0] + '@s.whatsapp.net'
}

// Responsavel cadastrado recebe no lugar do aluno (e vira o {{nomeCliente}}).
function resolverDestinatario(devedor: any) {
  const nomeAluno = devedor?.nome || ''
  const primeiroNomeAluno = nomeAluno.split(' ')[0] || ''

  const respNome = (devedor?.responsavel_nome || '').trim()
  const respTelefone = (devedor?.responsavel_telefone || '').trim()
  const ehResponsavel = Boolean(respNome)

  return {
    primeiroNome: ehResponsavel ? (respNome.split(' ')[0] || '') : primeiroNomeAluno,
    primeiroNomeAluno,
    telefone: respTelefone || devedor?.telefone || '',
    ehResponsavel
  }
}

// Copia da formula de src/utils/multaJuros.js (e de portal-pagar). Mudou la,
// muda aqui — senao o recibo diverge do que o portal cobrou.
function calcularMultaJuros(valorBase: any, dataVencimento: any, config: any, hoje: any) {
  const base = parseFloat(String(valorBase)) || 0
  const mj = config || {}

  const hojeMs = hoje ? Date.parse(hoje) : Date.parse(new Date().toISOString().split('T')[0])
  const vencMs = Date.parse(dataVencimento)
  const diasAtraso = Number.isNaN(vencMs)
    ? 0
    : Math.max(0, Math.floor((hojeMs - vencMs) / 86400000))

  let multa = 0
  let juros = 0
  if (mj.ativo && diasAtraso > 0) {
    multa = base * (Number(mj.multa_percent || 0) / 100)
    juros = base * (Number(mj.juros_mes_percent || 0) / 100) * (diasAtraso / 30)
  }

  multa = Math.round(multa * 100) / 100
  juros = Math.round(juros * 100) / 100

  return { diasAtraso, multa, juros, total: Math.round((base + multa + juros) * 100) / 100 }
}

function valorEfetivoMensalidade(mensalidade: any, config: any, hoje: any) {
  const base = parseFloat(String(mensalidade?.valor)) || 0

  const paga = mensalidade?.status === 'pago'
  const semRegistro = paga && mensalidade?.valor_pago == null
  const referencia = semRegistro ? (mensalidade?.data_pagamento || hoje) : hoje

  if (paga && !semRegistro) {
    const multa = parseFloat(String(mensalidade.valor_multa)) || 0
    const juros = parseFloat(String(mensalidade.valor_juros)) || 0
    const pago = parseFloat(String(mensalidade.valor_pago))
    const total = Number.isFinite(pago) && pago > 0
      ? Math.round(pago * 100) / 100
      : Math.round((base + multa + juros) * 100) / 100
    const acrescimo = Math.round((total - base) * 100) / 100
    return { base, multa, juros, acrescimo, total, temAcrescimo: acrescimo > 0.005 }
  }

  const mj = calcularMultaJuros(base, mensalidade?.data_vencimento, config, referencia)
  const acrescimo = Math.round((mj.multa + mj.juros) * 100) / 100
  return { base, multa: mj.multa, juros: mj.juros, acrescimo, total: mj.total, temAcrescimo: acrescimo > 0.005 }
}

// Mesmo mapa de erro_codigo do front: a trigger `classificar_falha` do banco le
// esse codigo para decidir falha_classe (e a Central, o que pode ser reenviado).
async function enviarTexto(apiUrl: string, apiKey: string, instanceName: string, numeroJid: string, texto: string) {
  try {
    const response = await fetch(
      `${apiUrl}/message/sendText/${instanceName}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': apiKey },
        body: JSON.stringify({ number: numeroJid, text: texto }),
        signal: AbortSignal.timeout(30000)
      }
    )

    if (response.ok) {
      const dados = await response.json()
      return { sucesso: true, httpStatus: response.status, responseApi: dados }
    }

    const errorText = await response.text()
    let errorData: any = {}
    try { errorData = JSON.parse(errorText) } catch { /* nao e JSON */ }
    const responseApi = Object.keys(errorData).length ? errorData : { raw: errorText }
    const httpStatus = response.status

    if (errorData.response?.message === 'Connection Closed' || errorText.includes('Connection Closed')) {
      return { sucesso: false, erro: 'WhatsApp desconectado (Connection Closed)', erroCodigo: 'connection_closed', httpStatus, responseApi }
    }

    // 500 por pool do Prisma esgotado: a Evolution JA entregou e so falhou ao
    // gravar. Marcar como desconexao aqui faria a varredura de zumbi destruir
    // instancia saudavel.
    const corpo500 = `${errorText || ''} ${JSON.stringify(responseApi || {})}`
    if (httpStatus === 500 && /connection pool|PrismaClient|pris\.ly/i.test(corpo500)) {
      return { sucesso: false, erro: 'Evolution sem conexao de banco (pool esgotado) — mensagem provavelmente ENTREGUE', erroCodigo: 'evolution_db_pool', httpStatus, responseApi }
    }

    if (httpStatus === 500) {
      return { sucesso: false, erro: 'Instancia retornou 500 (provavel desconexao)', erroCodigo: 'instance_500', httpStatus, responseApi }
    }

    if (Array.isArray(errorData.response?.message)) {
      const naoExiste = errorData.response.message.some((m: any) => m.exists === false)
      if (naoExiste) {
        return { sucesso: false, erro: 'Numero nao existe no WhatsApp', erroCodigo: 'numero_inexistente', httpStatus, responseApi }
      }
    }

    if (httpStatus === 404) {
      return { sucesso: false, erro: 'Instancia nao encontrada na Evolution API', erroCodigo: 'instance_not_found', httpStatus, responseApi }
    }

    if (httpStatus === 401 || httpStatus === 403) {
      return { sucesso: false, erro: 'Credencial Evolution API invalida', erroCodigo: 'auth_failed', httpStatus, responseApi }
    }

    if (httpStatus === 400) {
      const msg = errorData?.response?.message || errorData?.message || errorText
      return { sucesso: false, erro: `Requisicao invalida (400): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, erroCodigo: 'bad_request', httpStatus, responseApi }
    }

    return { sucesso: false, erro: errorData.message || errorText || `Erro HTTP ${httpStatus}`, erroCodigo: `http_${httpStatus}`, httpStatus, responseApi }
  } catch (error) {
    const err = error as Error
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return { sucesso: false, erro: 'Tempo limite excedido — Evolution API nao respondeu em 30s', erroCodigo: 'timeout', responseApi: { name: err.name, message: err.message } }
    }
    return { sucesso: false, erro: err.message, erroCodigo: 'exception', responseApi: { name: err.name, message: err.message } }
  }
}

async function enviarConfirmacaoPagamento(supabase: any, ctx: any) {
  const { userId, devedorId, mensalidadeId, mensalidade, valorPago, dataPagamento } = ctx

  // Toda saida por infra (sem telefone, conta caida, credencial faltando) grava
  // log de falha. Foi a AUSENCIA disso que escondeu o bug: o insert vivia dentro
  // do if, entao pular o envio nao deixava rastro nenhum.
  const logar = async (status: string, mensagemTexto: string, telefone: string, extra: any = {}) => {
    const { error } = await supabase.from('logs_mensagens').insert({
      user_id: userId,
      devedor_id: devedorId,
      mensalidade_id: mensalidadeId,
      tipo: 'payment_confirmed',
      mensagem: mensagemTexto,
      status,
      telefone,
      erro: extra.erro || null,
      erro_codigo: extra.erroCodigo || (status === 'falha' ? 'unknown' : null),
      http_status: extra.httpStatus || null,
      response_api: extra.responseApi || null
    })
    if (error) console.error('⚠️ Erro ao gravar logs_mensagens:', error.message)
  }

  try {
    const { data: devedor } = await supabase
      .from('devedores')
      .select('id, nome, telefone, responsavel_nome, responsavel_telefone, comunicacoes_ativas')
      .eq('id', devedorId)
      .single()

    // Master switch do aluno: silencio pedido pelo gestor nao e falha, nao loga.
    if (devedor?.comunicacoes_ativas === false) {
      console.log('⏩ Confirmacao: comunicacoes desativadas para este aluno')
      return
    }

    const { data: configCobranca } = await supabase
      .from('configuracoes_cobranca')
      .select('enviar_confirmacao_pagamento')
      .eq('user_id', userId)
      .maybeSingle()

    if (configCobranca?.enviar_confirmacao_pagamento === false) {
      console.log('⏩ Confirmacao: automacao desligada pelo gestor')
      return
    }

    const destinatario = resolverDestinatario(devedor)
    if (!destinatario.telefone) {
      console.log('⏩ Confirmacao: aluno sem telefone')
      await logar('falha', '(confirmacao nao enviada: aluno sem telefone cadastrado)', '', { erro: 'Aluno sem telefone cadastrado', erroCodigo: 'sem_telefone' })
      return
    }

    const [{ data: usuario }, { data: template }, { data: whatsapp }, credenciais] = await Promise.all([
      supabase.from('usuarios').select('nome_empresa, asaas_multa_juros').eq('id', userId).single(),
      supabase.from('templates').select('mensagem').eq('user_id', userId).eq('tipo', 'payment_confirmed').eq('ativo', true).maybeSingle(),
      supabase.from('mensallizap').select('instance_name, conectado').eq('user_id', userId).maybeSingle(),
      carregarCredenciaisEvolution(supabase)
    ])

    const fmtBRL = (v: any) => (parseFloat(String(v)) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

    // O que o aluno pagou de fato — o Asaas ja nos diz, entao o recibo nao
    // precisa estimar multa/juros pela config.
    const mensalidadePaga = { ...(mensalidade || {}), status: 'pago', valor_pago: valorPago, data_pagamento: dataPagamento }
    const mj = valorEfetivoMensalidade(mensalidadePaga, usuario?.asaas_multa_juros, dataPagamento)

    const valorFormatado = fmtBRL(mj.base)
    const valorTotalFormatado = fmtBRL(mj.total)
    const valorPrincipalFormatado = mj.temAcrescimo ? valorTotalFormatado : valorFormatado

    const dataVenc = mensalidade?.data_vencimento
    const vencimentoFormatado = dataVenc
      ? new Date(dataVenc + 'T12:00:00').toLocaleDateString('pt-BR')
      : ''

    const empresa = usuario?.nome_empresa || ''
    const nomeAluno = destinatario.primeiroNome || 'Cliente'
    const nomeCliente = nomeAluno
    const nomeAlunoReal = destinatario.primeiroNomeAluno || ''
    const nomeResponsavel = destinatario.ehResponsavel ? destinatario.primeiroNome : ''

    let mensagemTexto: string
    if (template?.mensagem) {
      mensagemTexto = template.mensagem
        .replace(/\{\{nomeCliente\}\}/g, nomeCliente)
        .replace(/\{\{nomeAlunoReal\}\}/g, nomeAlunoReal)
        .replace(/\{\{nomeAluno\}\}/g, nomeAluno)
        .replace(/\{\{nomeResponsavel\}\}/g, nomeResponsavel)
        .replace(/\{\{valorMensalidade\}\}/g, valorPrincipalFormatado)
        .replace(/\{\{valorBase\}\}/g, valorFormatado)
        .replace(/\{\{valorMulta\}\}/g, fmtBRL(mj.multa))
        .replace(/\{\{valorJuros\}\}/g, fmtBRL(mj.juros))
        .replace(/\{\{valorTotal\}\}/g, valorTotalFormatado)
        .replace(/\{\{dataVencimento\}\}/g, vencimentoFormatado)
        .replace(/\{\{nomeEmpresa\}\}/g, empresa)

      const detalhaAcrescimo = /\{\{(valorMulta|valorJuros|valorTotal|valorBase)\}\}/.test(template.mensagem)
      if (mj.temAcrescimo && !detalhaAcrescimo) {
        mensagemTexto += `\n\n_(mensalidade ${valorFormatado} + ${fmtBRL(mj.acrescimo)} de multa/juros por atraso)_`
      }
    } else {
      const linhaValor = mj.temAcrescimo
        ? `💰 Valor pago: ${valorTotalFormatado}\n   (mensalidade ${valorFormatado} + multa/juros ${fmtBRL(mj.acrescimo)})`
        : `💰 Valor: ${valorFormatado}`
      mensagemTexto = `Olá, ${nomeCliente}! ✅\n\nConfirmamos o recebimento do seu pagamento.\n\n${linhaValor}\n📅 Vencimento: ${vencimentoFormatado}\n\nObrigado pela pontualidade! - ${empresa}`
    }

    if (!whatsapp?.instance_name || whatsapp.conectado !== true) {
      console.log('⏩ Confirmacao: WhatsApp da conta desconectado')
      await logar('falha', mensagemTexto, destinatario.telefone, {
        erro: 'WhatsApp da conta desconectado na hora do pagamento',
        erroCodigo: 'conta_desconectada'
      })
      return
    }

    if (!credenciais.apiKey) {
      console.error('❌ Confirmacao: credencial da Evolution ausente em `config`')
      await logar('falha', mensagemTexto, destinatario.telefone, {
        erro: 'Credencial da Evolution ausente na tabela config',
        erroCodigo: 'auth_failed'
      })
      return
    }

    const numeroJid = await resolverNumeroWhatsApp(
      credenciais.apiUrl,
      credenciais.apiKey,
      whatsapp.instance_name,
      destinatario.telefone
    )

    const resultado = await enviarTexto(
      credenciais.apiUrl,
      credenciais.apiKey,
      whatsapp.instance_name,
      numeroJid,
      mensagemTexto
    )

    console.log('📱 Confirmacao de pagamento:', resultado.sucesso ? 'enviada' : `falha (${resultado.erroCodigo})`)

    await logar(resultado.sucesso ? 'enviado' : 'falha', mensagemTexto, destinatario.telefone, resultado)
  } catch (error) {
    // Confirmacao nunca derruba o webhook: a baixa do pagamento e o que importa.
    console.error('⚠️ Erro na confirmacao de pagamento (nao afeta a baixa):', error)
    try {
      await logar('falha', '(confirmacao falhou antes de montar a mensagem)', '', { erro: (error as Error).message, erroCodigo: 'exception' })
    } catch { /* log e best-effort */ }
  }
}
