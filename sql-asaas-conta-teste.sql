-- ============================================================
-- ASAAS DO MENSALLI — CONTA DE TESTE
--
-- Por quê: o banco é um só (produção). Para testar o Asaas sem ligar para
-- todo mundo, a conta "Teste Mensalli" entra em asaas_contas_teste: só ela
-- usa o Asaas (ambiente do segredo ASAAS_MENSALLI_AMBIENTE = sandbox durante
-- o teste), com asaas_ativo global ainda false.
--
-- SÓ CONTA CORTESIA pode entrar na lista (o SQL recusa as outras, e a função
-- mensalli_gateway também ignora conta de teste que não seja cortesia).
-- A Teste Mensalli é CORTESIA: fora do lembrete, da virada e do MRR
-- (admin_precos_contas devolve 0 para cortesia). Os pagamentos de teste dela
-- ficam em pagamentos_saas com ambiente = 'sandbox' e não entram no
-- faturamento do /admin (só 'production' entra).
--
-- Rodar DEPOIS de sql-asaas-mensalli.sql.
--   PASSO 1: selecione só o bloco do PASSO 1 e rode. Confira.
--   PASSO 2: troque v_confirmado para true e rode o arquivo inteiro.
-- Para TIRAR a conta do teste depois:
--   UPDATE mensalli_cobranca_saas_config
--      SET asaas_contas_teste = array_remove(asaas_contas_teste, '063e3d41-26ce-48c0-a596-a174a9ecc059')
--    WHERE id = true;
-- ============================================================


-- ============================ PASSO 1 — conferir (só leitura) ============================
SELECT u.id,
       coalesce(nullif(trim(u.nome_empresa), ''), u.nome_completo, u.email) AS conta,
       a.cortesia,
       c.asaas_ativo,
       u.id = ANY (c.asaas_contas_teste) AS ja_esta_no_teste
FROM usuarios u
CROSS JOIN mensalli_cobranca_saas_config c
LEFT JOIN mensalli_assinatura a ON a.user_id = u.id
WHERE u.id = '063e3d41-26ce-48c0-a596-a174a9ecc059'
  AND c.id = true;


-- ============================ PASSO 2 — gravar ============================
DO $$
DECLARE
  v_confirmado boolean := true;   -- << troque para true DEPOIS de conferir o PASSO 1
BEGIN
  IF NOT v_confirmado THEN
    RAISE NOTICE 'PASSO 2 não rodou: confira o PASSO 1 e troque v_confirmado para true.';
    RETURN;
  END IF;
  -- Só conta CORTESIA pode testar: pagamento de sandbox renova a conta de verdade.
  IF NOT EXISTS (SELECT 1 FROM public.mensalli_assinatura
                 WHERE user_id = '063e3d41-26ce-48c0-a596-a174a9ecc059' AND cortesia) THEN
    RAISE EXCEPTION 'Esta conta não é cortesia: não pode entrar na lista de teste do Asaas.';
  END IF;
  UPDATE public.mensalli_cobranca_saas_config
     SET asaas_contas_teste = array_append(asaas_contas_teste, '063e3d41-26ce-48c0-a596-a174a9ecc059'::uuid),
         updated_at = now()
   WHERE id = true
     AND NOT ('063e3d41-26ce-48c0-a596-a174a9ecc059'::uuid = ANY (asaas_contas_teste));
END $$;


SELECT asaas_ativo, asaas_contas_teste FROM mensalli_cobranca_saas_config WHERE id = true;
