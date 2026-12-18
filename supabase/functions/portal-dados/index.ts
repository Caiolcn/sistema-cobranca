// Edge Function: Portal do Cliente - Dados
// Retorna dados do devedor e mensalidades por portal_token
// Acesso PÚBLICO (sem autenticação) - validação por token

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    // Extrair token da URL
    const url = new URL(req.url)
    const token = url.searchParams.get('token')

    if (!token || token.length < 20) {
      return new Response(
        JSON.stringify({ error: 'Token inválido' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Buscar devedor pelo portal_token (campos básicos que sempre existem)
    // Aluno na lixeira responde igual a token inválido (mesmo filtro de portal-pagar/portal-atualizar-ficha)
    const { data: devedor, error: devedorError } = await supabase
      .from('devedores')
      .select('*')
      .eq('portal_token', token)
      .or('lixo.is.null,lixo.eq.false')
      .single()

    if (devedorError || !devedor) {
      console.error('Erro busca devedor:', devedorError)
      return new Response(
        JSON.stringify({ error: 'Portal não encontrado', detail: devedorError?.message || 'not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Buscar dados da empresa (inclui plano + flags de agendamento para gating do portal)
    const { data: usuario } = await supabase
      .from('usuarios')
      .select('nome_empresa, chave_pix, asaas_api_key, modo_integracao, asaas_ambiente, asaas_formas_pagamento, cpf_cnpj, endereco, numero, bairro, cidade, estado, telefone, logo_url, plano, agendamento_ativo, agendamento_slug')
      .eq('id', devedor.user_id)
      .single()

    // Plano efetivo do professor (controla quais recursos o portal libera).
    // Mapeia nomes legados, igual ao hook useUserPlan do app.
    let planoAdmin = usuario?.plano || 'starter'
    if (planoAdmin === 'basico') planoAdmin = 'starter'
    if (planoAdmin === 'enterprise' || planoAdmin === 'business') planoAdmin = 'premium'

    // Buscar método de pagamento configurado
    const { data: configMetodo } = await supabase
      .from('config')
      .select('valor')
      .eq('chave', `${devedor.user_id}_metodo_pagamento_whatsapp`)
      .maybeSingle()

    const metodoPagamento = configMetodo?.valor || 'pix_manual'

    // Buscar mensalidades do devedor (pendentes e pagas recentes)
    // Exclui itens na lixeira (lixo / deletado_em) para nao aparecerem no portal do aluno
    const { data: mensalidades } = await supabase
      .from('mensalidades')
      .select('id, valor, data_vencimento, status, created_at, forma_pagamento, updated_at')
      .eq('devedor_id', devedor.id)
      .eq('user_id', devedor.user_id)
      .not('lixo', 'is', true)
      .is('deletado_em', null)
      .order('data_vencimento', { ascending: false })
      .limit(20)

    // Buscar boletos existentes (para link de pagamento Asaas)
    const { data: boletos } = await supabase
      .from('boletos')
      .select('mensalidade_id, invoice_url, status, asaas_id')
      .eq('devedor_id', devedor.id)
      .not('invoice_url', 'is', null)

    // Mapear boletos por mensalidade_id
    const boletosPorMensalidade: Record<string, { invoice_url: string; status: string }> = {}
    if (boletos) {
      for (const b of boletos) {
        if (b.mensalidade_id) {
          boletosPorMensalidade[b.mensalidade_id] = {
            invoice_url: b.invoice_url,
            status: b.status
          }
        }
      }
    }

    // Montar lista de mensalidades com dados de boleto
    const mensalidadesFormatadas = (mensalidades || []).map(m => ({
      id: m.id,
      valor: m.valor,
      data_vencimento: m.data_vencimento,
      status: m.status,
      forma_pagamento: m.forma_pagamento,
      updated_at: m.updated_at,
      boleto: boletosPorMensalidade[m.id] || null
    }))

    // Buscar nome do plano
    let planoNome = null
    let planoValor = null
    if (devedor.plano_id) {
      const { data: plano } = await supabase
        .from('planos')
        .select('nome, valor')
        .eq('id', devedor.plano_id)
        .single()
      if (plano) {
        planoNome = plano.nome
        planoValor = plano.valor
      }
    }

    // Buscar grade de horários do aluno (modelo legado grade_horarios) - protegido
    let gradeHorarios = null
    try {
      const { data } = await supabase
        .from('grade_horarios')
        .select('id, dia_semana, horario, descricao')
        .eq('devedor_id', devedor.id)
        .eq('user_id', devedor.user_id)
        .eq('ativo', true)
        .order('dia_semana', { ascending: true })
        .order('horario', { ascending: true })
      gradeHorarios = data
    } catch (e) { /* tabela pode não existir */ }

    // Buscar aulas fixas do aluno (modelo novo aulas + aulas_fixos) - protegido
    let aulasFixas = null
    try {
      const { data } = await supabase
        .from('aulas_fixos')
        .select('aula_id, ativo, aulas(id, dia_semana, horario, descricao, ativo)')
        .eq('devedor_id', devedor.id)
        .eq('user_id', devedor.user_id)
      aulasFixas = data
    } catch (e) { /* tabela pode não existir */ }

    // Buscar presenças dos últimos 60 dias - protegido
    let presencas = null
    try {
      const dataLimite = new Date()
      dataLimite.setDate(dataLimite.getDate() - 60)
      const dataLimiteStr = dataLimite.toISOString().split('T')[0]

      const { data } = await supabase
        .from('presencas')
        .select('id, data, presente, observacao, grade_horario_id')
        .eq('devedor_id', devedor.id)
        .gte('data', dataLimiteStr)
        .order('data', { ascending: false })
        .limit(100)
      presencas = data
    } catch (e) { /* tabela pode não existir */ }

    // Buscar avisos da escola (ativos, últimos 30 dias)
    let avisos = null
    try {
      const { data } = await supabase
        .from('avisos')
        .select('id, titulo, conteudo, tipo, fixado, imagem_url, created_at')
        .eq('user_id', devedor.user_id)
        .eq('ativo', true)
        .order('fixado', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(20)
      avisos = data
    } catch (e) { /* tabela pode não existir */ }

    // Montar endereço completo
    const enderecoPartes = [
      usuario?.endereco,
      usuario?.numero ? `nº ${usuario.numero}` : null,
      usuario?.bairro,
      usuario?.cidade,
      usuario?.estado
    ].filter(Boolean)
    const enderecoCompleto = enderecoPartes.length > 0 ? enderecoPartes.join(', ') : null

    // Retornar dados públicos (NUNCA expor user_id, api keys)
    return new Response(
      JSON.stringify({
        // Campos de nível raiz usados pela aba de agendamento do portal
        devedor_id: devedor.id,
        devedor_telefone: devedor.telefone || null,
        plano_admin: planoAdmin,
        agendamento_ativo: usuario?.agendamento_ativo ?? false,
        agendamento_slug: usuario?.agendamento_slug ?? null,
        devedor: {
          nome: devedor.nome || '',
          telefone: devedor.telefone || null,
          email: devedor.email || null,
          cpf: devedor.cpf || null,
          assinatura_ativa: devedor.assinatura_ativa ?? true,
          plano_nome: planoNome,
          plano_valor: planoValor,
          dia_vencimento: devedor.dia_vencimento || null,
          data_nascimento: devedor.data_nascimento || null,
          responsavel_nome: devedor.responsavel_nome || null,
          responsavel_telefone: devedor.responsavel_telefone || null,
          membro_desde: devedor.created_at ? devedor.created_at.split('T')[0] : null,
          aulas_restantes: devedor.aulas_restantes ?? null,
          aulas_total: devedor.aulas_total ?? null,
          // Endereço (usado pela ficha editável do aluno no portal)
          cep: devedor.cep || null,
          endereco: devedor.endereco || null,
          numero: devedor.numero || null,
          complemento: devedor.complemento || null,
          bairro: devedor.bairro || null,
          cidade: devedor.cidade || null,
          estado: devedor.estado || null
        },
        empresa: {
          nome: usuario?.nome_empresa || 'Empresa',
          chave_pix: usuario?.chave_pix || null,
          cnpj: usuario?.cpf_cnpj || null,
          endereco: enderecoCompleto,
          telefone: usuario?.telefone || null,
          logo_url: usuario?.logo_url || null
        },
        metodo_pagamento: metodoPagamento,
        asaas_configurado: !!(usuario?.asaas_api_key && usuario?.modo_integracao === 'asaas'),
        // Formas de pagamento liberadas pelo gestor (PIX sempre on; cartao/boleto a criterio dele)
        formas_pagamento: {
          pix: true,
          cartao: usuario?.asaas_formas_pagamento?.cartao === true,
          boleto: usuario?.asaas_formas_pagamento?.boleto === true
        },
        mensalidades: mensalidadesFormatadas,
        grade_horarios: (() => {
          // Une grade legada + aulas fixas do modelo novo, sem duplicar
          const lista = [
            ...(gradeHorarios || []).map(g => ({
              id: g.id, dia_semana: g.dia_semana, horario: g.horario, descricao: g.descricao
            })),
            ...(aulasFixas || [])
              .filter(f => f.ativo !== false && f.aulas && f.aulas.ativo !== false)
              .map(f => ({
                id: `fixo:${f.aulas.id}`,
                dia_semana: f.aulas.dia_semana,
                horario: f.aulas.horario,
                descricao: f.aulas.descricao
              }))
          ]
          const visto = new Set()
          return lista.filter(item => {
            const k = `${item.dia_semana}|${item.horario}|${item.descricao || ''}`
            if (visto.has(k)) return false
            visto.add(k); return true
          })
        })(),
        presencas: (presencas || []).map(p => ({
          id: p.id,
          data: p.data,
          presente: p.presente,
          observacao: p.observacao,
          grade_horario_id: p.grade_horario_id
        })),
        avisos: (avisos || []).map(a => ({
          id: a.id,
          titulo: a.titulo,
          conteudo: a.conteudo,
          tipo: a.tipo || 'geral',
          fixado: a.fixado,
          imagem_url: a.imagem_url || null,
          created_at: a.created_at
        }))
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error) {
    console.error('❌ Erro no portal-dados:', error)
    return new Response(
      JSON.stringify({ error: 'Erro interno do servidor' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
