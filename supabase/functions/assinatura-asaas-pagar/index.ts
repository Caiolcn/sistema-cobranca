// Edge Function: assinatura-asaas-pagar
// Pagamento da assinatura do Mensalli pelo Asaas DO MENSALLI (não é o Asaas
// dos alunos). Só usuário logado; cobra SEMPRE a conta da sessão.
//
// POST { forma: 'pix' | 'cartao', plano?: 'starter'|'pro'|'premium', cpf_cnpj?: string }
//   - valor e tabela: do banco (mensalli_cotacao), nunca do corpo;
//   - telefone/e-mail/nome do cliente Asaas: do banco;
//   - cpf_cnpj: só aceito do corpo quando a conta ainda não tem um válido;
//     é validado e gravado na conta para não pedir de novo.
//
// Pix: reaproveita o Pix pendente de hoje (mesmo plano/tabela/valor) ou cria
//      um novo; devolve o QR.
// Cartão: cria a assinatura no Asaas com a 1ª cobrança no MAIOR entre hoje e
//      o vencimento atual da conta — nunca cobra um mês já pago — e devolve o
//      link do Asaas onde a pessoa põe o cartão (o cartão não passa por aqui).
//      Conta 2025 que cadastra o cartão (inclusive em dezembro, com 1ª
//      cobrança em janeiro) paga 2025: a cotação dá a tabela DA CONTA.
//      Conta com cartão do MP ativo PODE cadastrar: é o caminho da migração.
//      Nunca cria dois: antes de criar, pergunta ao Asaas se o cliente já tem
//      assinatura ativa e adota; timeout não vira "erro" (fica para conferir).
// Pix com cartão vivo no Asaas: recusado (cancele a renovação antes), salvo
//      quando a cobrança do cartão venceu/foi recusada — aí o Pix paga ESSA
//      cobrança (uma por competência).
//      O cartão do MP é cancelado quando o do Asaas é aprovado ou antes do
//      próximo débito do MP (asaas-mensalli-webhook / asaas-mensalli-sincronizar).
//
// Só funciona para conta cujo gateway é o Asaas (mensalli_gateway: asaas_ativo
// global ou conta na lista de teste).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { cotarPlano, planoValido } from '../_shared/mensalli-planos.ts'
import {
  asaas, ambienteAsaasMensalli, garantirClienteAsaas, hojeBR, soDigitos, documentoValido, ErroAsaas,
  criarComRetorno, porRetornoNaCobranca,
} from '../_shared/asaas-mensalli.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const NOME_PLANO: Record<string, string> = { starter: 'Starter', pro: 'Pro', premium: 'Premium' }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Faça login' }, 401)
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } })
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return json({ error: 'Faça login' }, 401)

    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const ambiente = ambienteAsaasMensalli()

    let body: any = {}
    try { body = await req.json() } catch { /* vazio */ }
    const forma = body?.forma === 'cartao' ? 'cartao' : body?.forma === 'pix' ? 'pix' : null
    if (!forma) return json({ error: 'Escolha Pix ou cartão' }, 400)
    if (body?.plano != null && body.plano !== '' && !planoValido(body.plano)) return json({ error: 'Plano inválido' }, 400)

    const { data: gateway } = await admin.rpc('mensalli_gateway', { p_user_id: user.id })
    if (gateway !== 'asaas') return json({ error: 'gateway_mercadopago' }, 409)

    // CPF/CNPJ: só do corpo se a conta ainda não tem um válido. Grava na conta.
    const { data: conta } = await admin.from('usuarios')
      .select('cpf_cnpj, plano_vencimento, plano_pago').eq('id', user.id).maybeSingle()
    if (!conta) return json({ error: 'Conta não encontrada' }, 404)
    if (!documentoValido(soDigitos(conta.cpf_cnpj))) {
      const doc = soDigitos(body?.cpf_cnpj)
      if (!documentoValido(doc)) return json({ error: 'cpf_obrigatorio' }, 422)
      const { error: errDoc } = await admin.from('usuarios').update({ cpf_cnpj: doc }).eq('id', user.id)
      if (errDoc) return json({ error: 'Não consegui salvar o CPF/CNPJ' }, 500)
    }

    const cotacao = await cotarPlano(admin, user.id, planoValido(body?.plano))
    const descricao = `Mensalli - Plano ${NOME_PLANO[cotacao.plano] || cotacao.plano}`
    const referencia = JSON.stringify({ user_id: user.id, plano: cotacao.plano, tabela: cotacao.tabela, tipo: forma })

    let customerId: string
    try {
      customerId = await garantirClienteAsaas(admin, user.id)
    } catch (e) {
      if ((e as Error).message === 'cpf_obrigatorio') return json({ error: 'cpf_obrigatorio' }, 422)
      throw e
    }

    // Assinatura de cartão viva desta conta (no nosso banco)
    const { data: viva } = await admin.from('mensalli_asaas_assinaturas')
      .select('id, status, asaas_subscription_id, plano, tabela_preco, created_at')
      .eq('user_id', user.id).in('status', ['criando', 'aguardando_cartao', 'ativa'])
      .order('created_at', { ascending: false }).limit(1).maybeSingle()

    // ------------------------------------------------------------ Pix avulso
    if (forma === 'pix') {
      // Com cartão vivo no Asaas, Pix avulso pagaria a mesma mensalidade duas
      // vezes (o cartão cobra a mesma competência depois). Regra:
      //   - cartão ATIVO com a cobrança em dia → recusa; para pagar por Pix,
      //     cancele antes a renovação automática;
      //   - cartão ainda não posto ('aguardando_cartao') → o Pix paga a MESMA
      //     1ª cobrança (troca a forma dela para Pix);
      //   - cobrança do cartão VENCIDA ou RECUSADA → o Pix paga ESSA MESMA
      //     cobrança: trocamos a forma dela para Pix no Asaas. Uma cobrança só
      //     por competência — o cartão não tem o que cobrar de novo, e a baixa
      //     segue a regra do cartão (vencimento da cobrança + 1 mês).
      //     É o caminho mais seguro: apagar a cobrança do cartão depois do Pix
      //     deixaria uma janela em que o Asaas ainda tenta o cartão.
      if (viva) {
        if (viva.status === 'criando') {
          return json({ error: 'Seu cartão está sendo cadastrado. Aguarde alguns minutos antes de pagar.' }, 409)
        }
        let { data: cobCartao } = await admin.from('pagamentos_saas')
          .select('asaas_payment_id, status, valor, vencimento, metadata')
          .eq('ambiente', ambiente).eq('asaas_subscription_id', viva.asaas_subscription_id)
          .in('status', ['PENDING', 'OVERDUE'])
          .order('vencimento', { ascending: true }).limit(1).maybeSingle()
        if (!cobCartao && viva.asaas_subscription_id) {
          // Ainda não registrada aqui (aviso atrasado): busca a cobrança aberta no Asaas
          const lista = await asaas(`/subscriptions/${encodeURIComponent(viva.asaas_subscription_id)}/payments`)
          const aberta = (lista?.data || [])
            .filter((x: any) => ['PENDING', 'OVERDUE'].includes(x.status))
            .sort((x: any, y: any) => String(x.dueDate).localeCompare(String(y.dueDate)))[0]
          if (aberta?.id) {
            await admin.from('pagamentos_saas').upsert({
              user_id: user.id, ambiente, asaas_payment_id: aberta.id, asaas_subscription_id: viva.asaas_subscription_id,
              forma: 'cartao', plano: viva.plano, tabela_preco: viva.tabela_preco, valor: Number(aberta.value),
              status: aberta.status, vencimento: aberta.dueDate || null, invoice_url: aberta.invoiceUrl || null,
            }, { onConflict: 'ambiente,asaas_payment_id' })
            cobCartao = { asaas_payment_id: aberta.id, status: aberta.status, valor: Number(aberta.value),
                          vencimento: aberta.dueDate || null, metadata: {} }
          }
        }
        // 'aguardando_cartao' (a pessoa ainda não pôs o cartão no link, ou o
        // cartão do MP já foi cancelado pela migração): o Pix paga a MESMA 1ª
        // cobrança, mesmo pendente — é a mesma cobrança, não há como pagar duas
        // vezes. É o caminho do lembrete de Pix que essa conta recebe.
        const podePix = !!cobCartao && (
          viva.status === 'aguardando_cartao'
          || cobCartao.status === 'OVERDUE'
          || cobCartao.metadata?.cartao_recusado === true)
        if (!podePix) {
          return json({
            error: 'Seu cartão está cadastrado: a mensalidade é cobrada sozinha no cartão no vencimento. ' +
              'Se preferir pagar por Pix, cancele antes a renovação automática.',
            codigo: 'cartao_ativo',
          }, 409)
        }
        await asaas(`/payments/${encodeURIComponent(cobCartao.asaas_payment_id)}`, {
          method: 'PUT', body: { billingType: 'PIX' },
        })
        await admin.from('pagamentos_saas').update({
          metadata: { ...(cobCartao.metadata || {}), convertida_para_pix_em: new Date().toISOString() },
          updated_at: new Date().toISOString(),
        }).eq('ambiente', ambiente).eq('asaas_payment_id', cobCartao.asaas_payment_id)
        await admin.rpc('mensalli_registrar_evento', {
          p_user_id: user.id, p_gateway: 'asaas', p_tipo: 'cobranca_convertida_para_pix',
          p_detalhe: { asaas_payment_id: cobCartao.asaas_payment_id, vencimento: cobCartao.vencimento, status: cobCartao.status },
        })
        const qrCartao = await asaas(`/payments/${encodeURIComponent(cobCartao.asaas_payment_id)}/pixQrCode`)
        return json({
          forma: 'pix', payment_id: cobCartao.asaas_payment_id, valor: Number(cobCartao.valor),
          plano: viva.plano, tabela: viva.tabela_preco, cobranca_do_cartao: true,
          pix: { qr_code: qrCartao?.payload, qr_code_base64: qrCartao?.encodedImage },
          invoice_url: null, expiration: qrCartao?.expirationDate || null,
        })
      }

      const hoje = hojeBR()
      const { data: pendente } = await admin.from('pagamentos_saas')
        .select('asaas_payment_id, valor, invoice_url')
        .eq('user_id', user.id).eq('ambiente', ambiente).eq('forma', 'pix').eq('status', 'PENDING')
        .eq('plano', cotacao.plano).eq('tabela_preco', cotacao.tabela).eq('valor', cotacao.valor)
        .gte('vencimento', hoje)
        .order('created_at', { ascending: false }).limit(1).maybeSingle()

      let paymentId = pendente?.asaas_payment_id as string | undefined
      let invoiceUrl = pendente?.invoice_url as string | undefined
      if (!paymentId) {
        // Com o retorno automático para o Mensalli (se a pessoa pagar pelo link)
        const pag = await criarComRetorno('/payments', {
          customer: customerId,
          billingType: 'PIX',
          value: cotacao.valor,
          dueDate: hoje,
          description: `${descricao} (30 dias)`,
          externalReference: referencia,
        })
        paymentId = pag.id
        invoiceUrl = pag.invoiceUrl
        const { error: errIns } = await admin.from('pagamentos_saas').insert({
          user_id: user.id, ambiente, asaas_payment_id: pag.id, forma: 'pix',
          plano: cotacao.plano, tabela_preco: cotacao.tabela, valor: cotacao.valor,
          status: pag.status || 'PENDING', vencimento: pag.dueDate || hoje, invoice_url: pag.invoiceUrl || null,
        })
        if (errIns) console.error('❌ Pix criado no Asaas mas NÃO gravado:', pag.id, errIns.message)
      }

      const qr = await asaas(`/payments/${encodeURIComponent(paymentId!)}/pixQrCode`)
      return json({
        forma: 'pix', payment_id: paymentId, valor: cotacao.valor, plano: cotacao.plano, tabela: cotacao.tabela,
        pix: { qr_code: qr?.payload, qr_code_base64: qr?.encodedImage },
        invoice_url: invoiceUrl || null, expiration: qr?.expirationDate || null,
      })
    }

    // ------------------------------------------------------------ Cartão recorrente
    // Adota uma assinatura que JÁ existe no Asaas (ex.: a resposta da criação
    // não chegou — timeout — mas o Asaas criou). Grava no nosso banco e devolve
    // o link da cobrança aberta. Nunca cria uma segunda.
    const adotar = async (subAsaas: any, linhaId: string | null) => {
      const dados = {
        asaas_subscription_id: subAsaas.id, status: 'aguardando_cartao', erro: null,
        proxima_cobranca: subAsaas.nextDueDate || null, updated_at: new Date().toISOString(),
      }
      if (linhaId) {
        await admin.from('mensalli_asaas_assinaturas').update(dados).eq('id', linhaId)
      } else {
        await admin.from('mensalli_asaas_assinaturas').insert({
          ...dados, user_id: user.id, ambiente, plano: cotacao.plano, tabela_preco: cotacao.tabela,
          valor: Number(subAsaas.value ?? cotacao.valor),
        })
      }
      const lista = await asaas(`/subscriptions/${encodeURIComponent(subAsaas.id)}/payments`)
      const aberta = (lista?.data || [])
        .filter((p: any) => ['PENDING', 'OVERDUE'].includes(p.status))
        .sort((a: any, b: any) => String(a.dueDate).localeCompare(String(b.dueDate)))[0]
      if (aberta?.id) {
        await admin.from('pagamentos_saas').upsert({
          user_id: user.id, ambiente, asaas_payment_id: aberta.id, asaas_subscription_id: subAsaas.id, forma: 'cartao',
          plano: cotacao.plano, tabela_preco: cotacao.tabela, valor: Number(aberta.value ?? cotacao.valor),
          status: aberta.status || 'PENDING', vencimento: aberta.dueDate || null, invoice_url: aberta.invoiceUrl || null,
        }, { onConflict: 'ambiente,asaas_payment_id' })
      }
      return aberta
    }

    // Assinatura de cartão ativa deste cliente já no Asaas (fora do nosso banco)
    const assinaturaNoAsaas = async () => {
      const r = await asaas(`/subscriptions?customer=${encodeURIComponent(customerId)}&status=ACTIVE&limit=10`)
      return (r?.data || []).find((sub: any) => !sub.deleted && sub.billingType === 'CREDIT_CARD') || null
    }

    if (viva?.status === 'ativa') {
      return json({ error: 'Você já tem o cartão cadastrado. Para mudar de plano, use "Mudar de plano".' }, 409)
    }
    if (viva?.status === 'aguardando_cartao') {
      // Não cria outra: devolve o link da cobrança que já existe.
      const { data: cob } = await admin.from('pagamentos_saas')
        .select('asaas_payment_id, invoice_url, vencimento, valor').eq('asaas_subscription_id', viva.asaas_subscription_id)
        .eq('ambiente', ambiente).in('status', ['PENDING', 'OVERDUE']).order('vencimento', { ascending: true }).limit(1).maybeSingle()
      if (cob?.invoice_url) {
        await porRetornoNaCobranca(cob.asaas_payment_id)
        return json({ forma: 'cartao', invoice_url: cob.invoice_url, primeira_cobranca: cob.vencimento, valor: cob.valor, reaproveitada: true })
      }
      const aberta = await adotar({ id: viva.asaas_subscription_id }, viva.id)
      if (aberta?.invoiceUrl) {
        await porRetornoNaCobranca(aberta.id)
        return json({ forma: 'cartao', invoice_url: aberta.invoiceUrl, primeira_cobranca: aberta.dueDate, valor: aberta.value, reaproveitada: true })
      }
      return json({ error: 'Seu cartão já está cadastrado e aguardando a primeira cobrança. Fale com o suporte se precisar do link.' }, 409)
    }
    if (viva?.status === 'criando') {
      const idadeMin = (Date.now() - new Date(viva.created_at).getTime()) / 60000
      if (idadeMin < 10) return json({ error: 'Já estamos cadastrando o seu cartão. Tente de novo em alguns minutos.' }, 409)
      // Criação sem resposta: antes de desistir, pergunta ao Asaas se ela existe.
      const existente = await assinaturaNoAsaas()
      if (existente) {
        const aberta = await adotar(existente, viva.id)
        if (aberta?.id) await porRetornoNaCobranca(aberta.id)
        return json({ forma: 'cartao', invoice_url: aberta?.invoiceUrl || null, primeira_cobranca: aberta?.dueDate || null,
                      valor: Number(existente.value), reaproveitada: true })
      }
      await admin.from('mensalli_asaas_assinaturas')
        .update({ status: 'erro', erro: 'criação sem resposta; não existe no Asaas', updated_at: new Date().toISOString() })
        .eq('id', viva.id)
    }

    // Antes de criar: o Asaas já tem uma assinatura ativa deste cliente? Adota.
    const jaNoAsaas = await assinaturaNoAsaas()
    if (jaNoAsaas) {
      const aberta = await adotar(jaNoAsaas, null)
      if (aberta?.id) await porRetornoNaCobranca(aberta.id)
      return json({ forma: 'cartao', invoice_url: aberta?.invoiceUrl || null, primeira_cobranca: aberta?.dueDate || null,
                    valor: Number(jaNoAsaas.value), reaproveitada: true })
    }

    // 1ª cobrança: maior entre hoje e o vencimento atual (não cobra mês pago)
    const hoje = hojeBR()
    const vencConta = conta.plano_pago && conta.plano_vencimento
      ? new Date(conta.plano_vencimento).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
      : null
    const primeira = vencConta && vencConta > hoje ? vencConta : hoje

    // Reserva a vaga ANTES de falar com o Asaas: o índice "uma viva por conta"
    // barra a segunda assinatura (cobrança dobrada).
    const { data: linha, error: errReserva } = await admin.from('mensalli_asaas_assinaturas').insert({
      user_id: user.id, ambiente, plano: cotacao.plano, tabela_preco: cotacao.tabela, valor: cotacao.valor,
      status: 'criando', proxima_cobranca: primeira,
    }).select('id').single()
    if (errReserva) return json({ error: 'Já existe um cartão sendo cadastrado nesta conta.' }, 409)

    let sub: any
    try {
      // Com o retorno automático para o Mensalli depois de pôr o cartão
      sub = await criarComRetorno('/subscriptions', {
        customer: customerId,
        billingType: 'CREDIT_CARD',
        value: cotacao.valor,
        nextDueDate: primeira,
        cycle: 'MONTHLY',
        description: descricao,
        externalReference: referencia,
      })
    } catch (e) {
      if (e instanceof ErroAsaas && e.temporario) {
        // Timeout/Asaas fora: talvez tenha criado. NÃO marca erro: a linha fica
        // 'criando' (segura a vaga) e a próxima tentativa, depois de 10 min,
        // confere no Asaas e adota a que existir.
        await admin.from('mensalli_asaas_assinaturas')
          .update({ erro: 'sem resposta do Asaas — conferir', updated_at: new Date().toISOString() })
          .eq('id', linha.id)
        return json({ error: 'O Asaas não respondeu. Aguarde uns minutos e tente de novo: não vamos criar um segundo cartão.' }, 502)
      }
      await admin.from('mensalli_asaas_assinaturas')
        .update({ status: 'erro', erro: (e as Error).message.slice(0, 300), updated_at: new Date().toISOString() })
        .eq('id', linha.id)
      throw e
    }

    await admin.from('mensalli_asaas_assinaturas').update({
      asaas_subscription_id: sub.id, status: 'aguardando_cartao',
      proxima_cobranca: sub.nextDueDate || primeira, updated_at: new Date().toISOString(),
    }).eq('id', linha.id)

    // 1ª cobrança gerada pela assinatura → link para pôr o cartão
    const lista = await asaas(`/subscriptions/${encodeURIComponent(sub.id)}/payments`)
    const primeiraCob = (lista?.data || []).sort((a: any, b: any) => String(a.dueDate).localeCompare(String(b.dueDate)))[0]
    if (primeiraCob?.id) {
      // A documentação do Asaas aceita o retorno na criação da assinatura, mas
      // não diz se ele passa para as cobranças que ela gera: pomos também na
      // 1ª cobrança (melhor esforço; recusado = segue sem).
      await porRetornoNaCobranca(primeiraCob.id)
      await admin.from('pagamentos_saas').upsert({
        user_id: user.id, ambiente, asaas_payment_id: primeiraCob.id, asaas_subscription_id: sub.id, forma: 'cartao',
        plano: cotacao.plano, tabela_preco: cotacao.tabela, valor: Number(primeiraCob.value ?? cotacao.valor),
        status: primeiraCob.status || 'PENDING', vencimento: primeiraCob.dueDate || primeira,
        invoice_url: primeiraCob.invoiceUrl || null,
      }, { onConflict: 'ambiente,asaas_payment_id' })
    }

    const { data: mp } = await admin.from('assinaturas_mercadopago')
      .select('subscription_id').eq('user_id', user.id).eq('status', 'authorized')
    await admin.rpc('mensalli_registrar_evento', {
      p_user_id: user.id, p_gateway: 'asaas', p_tipo: 'cartao_asaas_criado',
      p_detalhe: {
        subscription_id: sub.id, plano: cotacao.plano, tabela: cotacao.tabela, valor: cotacao.valor,
        primeira_cobranca: primeira, cartao_mp_ativo: (mp || []).map((m: any) => m.subscription_id),
      },
    })

    return json({
      forma: 'cartao', invoice_url: primeiraCob?.invoiceUrl || null, primeira_cobranca: primeiraCob?.dueDate || primeira,
      valor: cotacao.valor, plano: cotacao.plano, tabela: cotacao.tabela,
    })
  } catch (error) {
    const e = error as Error
    console.error('❌ assinatura-asaas-pagar:', e.message)
    if (e instanceof ErroAsaas) {
      return json({ error: e.temporario ? 'O Asaas não respondeu. Tente de novo em instantes.' : e.message }, e.temporario ? 502 : 400)
    }
    return json({ error: e.message || 'Erro ao gerar o pagamento' }, 400)
  }
})
