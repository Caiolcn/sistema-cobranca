-- ============================================================
-- CORRIGIR controle_planos (e usuarios.limite_mensal) DAS CONTAS DIVERGENTES
--
-- Por quê: mudar plano exige mexer em DUAS tabelas — usuarios (plano,
-- limite_mensal) e controle_planos (plano, limite_mensal) — e o Pix
-- aprovado só atualizava usuarios. Em 30/11/2026 eram 21 contas pagantes
-- divergentes (fora as 2 cortesias). Exemplos: Starter com limite de 600 no
-- controle_planos, Premium com 600 em vez de 3.000, "xtremeprofight" com
-- limite 0 em usuarios.
--
-- Regra: vale o plano de usuarios.plano (é o que o pagamento grava e o que a
-- tela mostra). Limite = 200 Starter / 600 Pro / 3.000 Premium, nas duas
-- tabelas.
--   - AG Natação: continua Pro (decisão do dono) → limite 600 nas duas.
--   - Cortesias (Teste Mensalli, Carol Ribeiro) ficam de fora: o limite delas
--     foi dado à mão.
--   - Segurança: conta cujo uso do mês já passou do limite novo fica de fora
--     (baixar o limite travaria o envio na hora). Ela aparece no PASSO 1.
--
-- O mercadopago-webhook novo passa a atualizar as duas tabelas no Pix, então
-- a divergência não volta.
--
-- Rodar DEPOIS de sql-precos-duas-tabelas.sql e do backfill (usa a marca de
-- cortesia de mensalli_assinatura).
--
-- COMO RODAR (2 passos):
--   PASSO 1: selecione só o bloco "PASSO 1" e rode. Confira.
--   PASSO 2: troque  v_confirmado boolean := false  por  true  e rode o
--            arquivo inteiro.
-- Idempotente: rodar de novo só mexe em quem ainda estiver divergente.
-- ============================================================


-- ============================ PASSO 1 — conferir (só leitura) ============================
SELECT
  u.id,
  coalesce(nullif(trim(u.nome_empresa), ''), u.nome_completo, u.email) AS conta,
  u.plano                         AS plano_usuarios,
  u.limite_mensal                 AS limite_usuarios,
  cp.plano                        AS plano_controle,
  cp.limite_mensal                AS limite_controle,
  CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END AS limite_certo,
  cp.usage_count                  AS uso_atual,
  CASE
    WHEN coalesce(a.cortesia, false) THEN 'FICA DE FORA (cortesia)'
    WHEN cp.user_id IS NULL THEN 'FICA DE FORA (sem linha em controle_planos)'
    WHEN coalesce(cp.usage_count, 0) > CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END
      THEN 'FICA DE FORA (uso já passou do limite novo)'
    ELSE 'corrige'
  END AS acao
FROM usuarios u
LEFT JOIN controle_planos cp      ON cp.user_id = u.id
LEFT JOIN mensalli_assinatura a   ON a.user_id = u.id
WHERE u.plano_pago = true
  AND u.role IS DISTINCT FROM 'admin'
  AND u.plano IN ('starter', 'pro', 'premium')
  AND (
       cp.user_id IS NULL
    OR cp.plano IS DISTINCT FROM u.plano
    OR cp.limite_mensal IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END)
    OR u.limite_mensal  IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END)
  )
ORDER BY acao, conta;


-- ============================ PASSO 2 — gravar ============================
DO $$
DECLARE
  v_confirmado boolean := true;   -- << troque para true DEPOIS de conferir o PASSO 1
  v_cp   int;
  v_us   int;
BEGIN
  IF NOT v_confirmado THEN
    RAISE NOTICE 'PASSO 2 não rodou: confira o PASSO 1 e troque v_confirmado para true.';
    RETURN;
  END IF;

  CREATE TEMP TABLE _corrigir ON COMMIT DROP AS
  SELECT u.id AS user_id, u.plano,
         CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END AS limite
  FROM public.usuarios u
  JOIN public.controle_planos cp      ON cp.user_id = u.id
  LEFT JOIN public.mensalli_assinatura a ON a.user_id = u.id
  WHERE u.plano_pago = true
    AND u.role IS DISTINCT FROM 'admin'
    AND u.plano IN ('starter', 'pro', 'premium')
    AND NOT coalesce(a.cortesia, false)
    AND coalesce(cp.usage_count, 0) <= CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END
    AND (
         cp.plano IS DISTINCT FROM u.plano
      OR cp.limite_mensal IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END)
      OR u.limite_mensal  IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END)
    );

  UPDATE public.controle_planos cp
     SET plano = c.plano, limite_mensal = c.limite, updated_at = now()
    FROM _corrigir c
   WHERE cp.user_id = c.user_id
     AND (cp.plano IS DISTINCT FROM c.plano OR cp.limite_mensal IS DISTINCT FROM c.limite);
  GET DIAGNOSTICS v_cp = ROW_COUNT;

  UPDATE public.usuarios u
     SET limite_mensal = c.limite, updated_at = now()
    FROM _corrigir c
   WHERE u.id = c.user_id
     AND u.limite_mensal IS DISTINCT FROM c.limite;
  GET DIAGNOSTICS v_us = ROW_COUNT;

  RAISE NOTICE 'Corrigido: % linha(s) em controle_planos e % em usuarios.', v_cp, v_us;
END $$;


-- Conferência final: deve sobrar só cortesia / uso acima do limite
SELECT coalesce(nullif(trim(u.nome_empresa), ''), u.nome_completo, u.email) AS conta,
       u.plano, u.limite_mensal AS limite_usuarios, cp.plano AS plano_controle, cp.limite_mensal AS limite_controle,
       coalesce(a.cortesia, false) AS cortesia
FROM usuarios u
LEFT JOIN controle_planos cp    ON cp.user_id = u.id
LEFT JOIN mensalli_assinatura a ON a.user_id = u.id
WHERE u.plano_pago = true AND u.role IS DISTINCT FROM 'admin'
  AND (cp.plano IS DISTINCT FROM u.plano
    OR cp.limite_mensal IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END)
    OR u.limite_mensal  IS DISTINCT FROM (CASE u.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END))
ORDER BY 1;
