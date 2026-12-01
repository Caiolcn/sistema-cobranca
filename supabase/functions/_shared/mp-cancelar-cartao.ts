// Cancela o cartão recorrente do Mercado Pago de uma conta que passou para o
// Asaas — para NUNCA haver dupla cobrança (caso PERSONAL FIGHT TRAINER).
//
// Regra (decisão do dono, 01/12/2026):
//   - cancelar o cartão do MP NÃO tira o acesso: a conta segue paga até
//     plano_vencimento (desativar_assinatura_usuario já não desliga ninguém);
//   - trocar o MP pelo Asaas NÃO muda a tabela de preço (2025 continua 2025).
// Esta função só fala com o MP; não mexe em usuarios nem em mensalli_assinatura.
// Tudo fica no diário (mensalli_eventos_assinatura) e aparece no /admin.

export async function cancelarCartoesMP(
  admin: any,
  userId: string,
  motivo: 'asaas_ativo' | 'antes_do_debito_mp',
  dryRun = false,
): Promise<{ cancelados: string[]; falhas: string[] }> {
  const token = Deno.env.get('MERCADOPAGO_ACCESS_TOKEN')
  const cancelados: string[] = []
  const falhas: string[] = []

  const { data: cartoes } = await admin
    .from('assinaturas_mercadopago')
    .select('subscription_id, status, proxima_cobranca')
    .eq('user_id', userId)
    .in('status', ['authorized', 'paused'])
  const ids: string[] = [...new Set<string>((cartoes || []).map((c: any) => String(c.subscription_id)).filter(Boolean))]

  for (const id of ids) {
    if (!/^[A-Za-z0-9]{1,64}$/.test(id)) continue
    if (dryRun) { cancelados.push(id); continue }
    let ok = false
    let erro = ''
    try {
      const r = await fetch(`https://api.mercadopago.com/preapproval/${id}`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'cancelled' }),
        signal: AbortSignal.timeout(20000),
      })
      ok = r.ok
      if (!r.ok) erro = `HTTP ${r.status}`
    } catch (e) {
      erro = (e as Error).name
    }

    if (ok) {
      cancelados.push(id)
      await admin.from('assinaturas_mercadopago')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('subscription_id', id)
      await admin.rpc('mensalli_registrar_evento', {
        p_user_id: userId, p_gateway: 'mercadopago', p_tipo: 'cartao_mp_cancelado_migracao',
        p_detalhe: { preapproval_id: id, motivo, obs: 'acesso e tabela mantidos' },
      })
      console.log(`🔁 Cartão MP ${id} de ${userId} cancelado (${motivo})`)
    } else {
      falhas.push(id)
      await admin.rpc('mensalli_registrar_evento', {
        p_user_id: userId, p_gateway: 'mercadopago', p_tipo: 'falha_cancelar_cartao_mp',
        p_detalhe: { preapproval_id: id, motivo, erro },
      })
      console.error(`❌ Não cancelei o cartão MP ${id} de ${userId}: ${erro}`)
    }
  }

  if (cancelados.length && !dryRun) {
    await admin.from('mensalli_asaas_assinaturas')
      .update({ mp_cancelado_em: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .in('status', ['aguardando_cartao', 'ativa'])
      .is('mp_cancelado_em', null)
  }
  return { cancelados, falhas }
}
