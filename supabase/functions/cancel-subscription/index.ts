// Edge Function: Cancel Subscription
// Cancela assinatura recorrente no Mercado Pago

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
// assinaturas_mercadopago/pagamentos_mercadopago são gravadas só pelo servidor:
// a gravação é feita aqui com service_role, depois de autenticar o usuário.
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const MP_ACCESS_TOKEN = Deno.env.get('MERCADOPAGO_ACCESS_TOKEN')!

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // Autenticar usuário via Supabase
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      throw new Error('Authorization header missing')
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: {
        headers: { Authorization: authHeader },
      },
    })

    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) {
      throw new Error('Unauthorized')
    }

    console.log('👤 Usuário autenticado:', user.id)

    // TODOS os cartões vivos do MP da conta (authorized/paused). Já houve conta
    // com dois cartões cobrando no mesmo mês (PERSONAL FIGHT TRAINER, Alto
    // Santo): cancelar só um deixava o outro debitando.
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const { data: cartoes, error: assinaturaError } = await admin
      .from('assinaturas_mercadopago')
      .select('subscription_id, status')
      .eq('user_id', user.id)
      .in('status', ['authorized', 'paused'])

    const ids = [...new Set<string>((cartoes || []).map((c: any) => String(c.subscription_id)).filter(Boolean))]
    if (assinaturaError || ids.length === 0) {
      throw new Error('Nenhuma assinatura ativa encontrada')
    }

    const cancelados: string[] = []
    const falhas: string[] = []
    for (const id of ids) {
      if (!/^[A-Za-z0-9]{1,64}$/.test(id)) continue
      console.log('📋 Cancelando assinatura:', id)
      const mpResponse = await fetch(`https://api.mercadopago.com/preapproval/${id}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${MP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'cancelled' }),
      })
      if (!mpResponse.ok) {
        console.error('❌ Erro MP ao cancelar', id, mpResponse.status, await mpResponse.text())
        falhas.push(id)
        continue
      }
      cancelados.push(id)
      // service_role: o gestor não grava mais nessa tabela
      const { error: erroStatus } = await admin
        .from('assinaturas_mercadopago')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('subscription_id', id)
        .eq('user_id', user.id)
      if (erroStatus) console.error('❌ Cancelada no MP mas status NÃO gravado:', id, erroStatus.message)
    }

    if (cancelados.length === 0) {
      throw new Error('Não consegui cancelar a assinatura no Mercado Pago. Tente de novo ou chame o suporte.')
    }
    console.log(`✅ ${cancelados.length} assinatura(s) cancelada(s) no MP${falhas.length ? ` · ${falhas.length} falha(s)` : ''}`)

    // Cancelar a cobrança automática NÃO tira o acesso (correção de dez/2026,
    // caso PERSONAL FIGHT TRAINER): a conta segue paga até plano_vencimento e
    // só deixa de ser paga pelo caminho normal de inadimplência. A tabela de
    // preço também não muda. desativar_assinatura_usuario agora só registra
    // o cancelamento no diário (ver sql-asaas-mensalli.sql).
    const { error: erroRegistro } = await admin.rpc('desativar_assinatura_usuario', {
      p_user_id: user.id,
    })
    if (erroRegistro) console.error('⚠️ Cancelada no MP mas o cancelamento não foi registrado:', user.id, erroRegistro.message)

    console.log('🔕 Renovação automática cancelada — acesso mantido até o vencimento')

    return new Response(
      JSON.stringify({
        success: falhas.length === 0,
        message: falhas.length
          ? 'Cancelamos parte das assinaturas; uma não respondeu. Chame o suporte.'
          : 'Assinatura cancelada com sucesso',
        cancelados,
        falhas,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )

  } catch (error) {
    console.error('❌ Erro ao cancelar assinatura:', error)
    return new Response(
      JSON.stringify({ error: error.message }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})
