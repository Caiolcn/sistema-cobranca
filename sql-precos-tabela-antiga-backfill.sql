-- ============================================================
-- QUEM FICA NA TABELA ANTIGA (49,90 / 99,90 / 149,90) — reajuste jan/2027
--
-- Por quê: a partir de 01/01/2027 cliente antigo em dia continua na tabela
-- antiga e o resto paga a nova. "Cliente antigo" = conta ATIVA (plano_pago)
-- que pagou pelo menos uma vez em 2026. Só que 4 contas pagam pela chave Pix
-- pessoal do dono e NÃO aparecem em pagamentos_mercadopago — por isso a
-- lista junta as duas coisas:
--   a) pagamento aprovado em 2026 em pagamentos_mercadopago;
--   b) estas 3 contas (pagam por fora), pelos ids:
--        8de70984-e006-4f1e-9268-805bc47b0435  Escolinha Piratasfc
--        58db2721-b137-49fe-b6c4-c30d9793755e  Academia xtremeprofight
--        0a1a7496-52ff-4484-8ea2-7a7e7fad7dec  Escola de Natação Torpedo
--   (Renata Gehlen saiu da lista em 01/12: só volta em janeiro, no valor novo.)
-- E 4 contas viram CORTESIA (fora da cobrança, do lembrete e da virada):
--        063e3d41-26ce-48c0-a596-a174a9ecc059  Teste Mensalli (conta de teste do dono)
--        ed778a61-c391-40b9-811e-784b3a964aed  Carol Ribeiro - Studio de Pilates
--        c93b3e8d-78d5-4248-98a1-612149ffefe9  Academia Ponto Fit (teste interno do dono)
--        7fcb38b4-acb6-47f4-bc1e-eac13c50f85e  Minha Empresa (teste de layout, Starter)
-- "Minha Empresa" Premium (3d465b3d…) é a cliente Bruna Sampaio: tabela antiga normal.
--
-- Rodar DEPOIS de sql-precos-duas-tabelas.sql e ANTES de 01/01/2027.
--
-- COMO RODAR (2 passos):
--   PASSO 1: selecione só o bloco "PASSO 1" e rode (Ctrl+Enter roda a seleção).
--            Confira a lista nome a nome. Em 01/12/2026 eram 45 contas na
--            tabela antiga + 4 cortesias.
--   PASSO 2: troque  v_confirmado boolean := false  por  true  e rode o
--            arquivo inteiro. Sem a troca, o PASSO 2 não grava nada.
-- Pode rodar de novo: quem já tem linha não é mexido (ON CONFLICT DO NOTHING),
-- então ninguém que já virou de tabela volta por engano.
-- ============================================================


-- ============================ PASSO 1 — conferir (só leitura) ============================
WITH manuais(user_id) AS (VALUES
  ('8de70984-e006-4f1e-9268-805bc47b0435'::uuid),
  ('58db2721-b137-49fe-b6c4-c30d9793755e'::uuid),
  ('0a1a7496-52ff-4484-8ea2-7a7e7fad7dec'::uuid)
),
cortesias(user_id) AS (VALUES
  ('063e3d41-26ce-48c0-a596-a174a9ecc059'::uuid),
  ('ed778a61-c391-40b9-811e-784b3a964aed'::uuid),
  ('c93b3e8d-78d5-4248-98a1-612149ffefe9'::uuid),
  ('7fcb38b4-acb6-47f4-bc1e-eac13c50f85e'::uuid)
),
pagou_2026 AS (
  SELECT p.user_id, count(*) AS pagamentos, max(coalesce(p.data_aprovacao, p.data_pagamento, p.created_at)) AS ultimo
  FROM pagamentos_mercadopago p
  WHERE p.status = 'approved'
    AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) >= TIMESTAMPTZ '2026-01-01 00:00:00-03'
    AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) <  TIMESTAMPTZ '2027-01-01 00:00:00-03'
  GROUP BY p.user_id
)
SELECT
  CASE WHEN c.user_id IS NOT NULL THEN 'CORTESIA'
       ELSE 'tabela antiga' END                                     AS vai_para,
  CASE WHEN c.user_id IS NOT NULL THEN 'lista de cortesia'
       WHEN m.user_id IS NOT NULL THEN 'paga pela chave do dono (lista)'
       ELSE 'pagou em 2026 (' || pg.pagamentos || 'x, último ' || to_char(pg.ultimo AT TIME ZONE 'America/Sao_Paulo', 'DD/MM') || ')' END AS por_que,
  u.id,
  coalesce(nullif(trim(u.nome_empresa), ''), u.nome_completo, u.email) AS conta,
  u.plano,
  (u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo')::date AS vencimento,
  CASE WHEN u.plano_vencimento >= now() THEN 'em dia'
       ELSE 'vencida há ' || ((now() AT TIME ZONE 'America/Sao_Paulo')::date - (u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo')::date) || ' dia(s)' END AS situacao,
  a.tabela_preco AS ja_tem_linha
FROM usuarios u
LEFT JOIN pagou_2026 pg ON pg.user_id = u.id
LEFT JOIN manuais m     ON m.user_id = u.id
LEFT JOIN cortesias c   ON c.user_id = u.id
LEFT JOIN mensalli_assinatura a ON a.user_id = u.id
WHERE c.user_id IS NOT NULL   -- cortesia aparece mesmo se for conta admin (Ponto Fit)
   OR (u.role IS DISTINCT FROM 'admin'
       AND u.plano_pago = true AND (pg.user_id IS NOT NULL OR m.user_id IS NOT NULL))
ORDER BY 1, 4;
-- (Também confira quem é pagante e ficou DE FORA — deve vir vazio:)
-- SELECT id, nome_empresa, plano, plano_vencimento FROM usuarios u
--  WHERE plano_pago AND role IS DISTINCT FROM 'admin'
--    AND id NOT IN (SELECT user_id FROM pagamentos_mercadopago WHERE status = 'approved'
--                   AND coalesce(data_aprovacao, data_pagamento, created_at) >= '2026-01-01')
--    AND id NOT IN ('8de70984-e006-4f1e-9268-805bc47b0435',
--                   '58db2721-b137-49fe-b6c4-c30d9793755e','0a1a7496-52ff-4484-8ea2-7a7e7fad7dec',
--                   '063e3d41-26ce-48c0-a596-a174a9ecc059','ed778a61-c391-40b9-811e-784b3a964aed',
--                   'c93b3e8d-78d5-4248-98a1-612149ffefe9');
--  (Renata Gehlen aparece aqui de propósito: volta só em janeiro, no valor novo.)


-- ============================ PASSO 2 — gravar ============================
DO $$
DECLARE
  v_confirmado boolean := true;   -- << troque para true DEPOIS de conferir o PASSO 1
  v_cfg        record;
  v_antiga     int;
  v_cortesia   int;
BEGIN
  IF NOT v_confirmado THEN
    RAISE NOTICE 'PASSO 2 não rodou: confira o PASSO 1 e troque v_confirmado para true.';
    RETURN;
  END IF;

  SELECT * INTO v_cfg FROM public.mensalli_config_virada();
  IF public.mensalli_hoje() >= v_cfg.virada_inicio THEN
    RAISE EXCEPTION 'A virada (%) já começou: a lista da tabela antiga não pode mais ser montada por regra. Fale com o dev.', v_cfg.virada_inicio;
  END IF;

  -- Cortesias primeiro (ficam na tabela antiga, mas fora de tudo)
  INSERT INTO public.mensalli_assinatura (user_id, tabela_preco, cortesia, cortesia_motivo, origem)
  SELECT x.user_id, v_cfg.tabela_antiga, true, x.motivo, 'backfill'
  FROM (VALUES
    ('063e3d41-26ce-48c0-a596-a174a9ecc059'::uuid, 'conta de teste do dono'),
    ('ed778a61-c391-40b9-811e-784b3a964aed'::uuid, 'cortesia do dono'),
    ('c93b3e8d-78d5-4248-98a1-612149ffefe9'::uuid, 'conta de teste interno do dono (Academia Ponto Fit)'),
    ('7fcb38b4-acb6-47f4-bc1e-eac13c50f85e'::uuid, 'conta de teste de layout (Minha Empresa)')
  ) AS x(user_id, motivo)
  WHERE EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = x.user_id)
  ON CONFLICT (user_id) DO UPDATE
    SET cortesia = true, cortesia_motivo = EXCLUDED.cortesia_motivo, updated_at = now();
  GET DIAGNOSTICS v_cortesia = ROW_COUNT;

  INSERT INTO public.mensalli_assinatura (user_id, tabela_preco, origem)
  SELECT u.id, v_cfg.tabela_antiga, 'backfill'
  FROM public.usuarios u
  WHERE u.role IS DISTINCT FROM 'admin'
    AND u.plano_pago = true
    AND (
      u.id IN ('8de70984-e006-4f1e-9268-805bc47b0435'::uuid,
               '58db2721-b137-49fe-b6c4-c30d9793755e'::uuid, '0a1a7496-52ff-4484-8ea2-7a7e7fad7dec'::uuid)
      OR EXISTS (
        SELECT 1 FROM public.pagamentos_mercadopago p
        WHERE p.user_id = u.id AND p.status = 'approved'
          AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) >= TIMESTAMPTZ '2026-01-01 00:00:00-03'
          AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) <  TIMESTAMPTZ '2027-01-01 00:00:00-03'
      )
    )
  ON CONFLICT (user_id) DO NOTHING;
  GET DIAGNOSTICS v_antiga = ROW_COUNT;

  -- Histórico: registra a origem de quem acabou de entrar
  INSERT INTO public.mensalli_tabela_historico (user_id, tabela_de, tabela_para, motivo, observacao)
  SELECT a.user_id, NULL, a.tabela_preco, 'backfill',
         CASE WHEN a.cortesia THEN 'cortesia' ELSE 'cliente antigo (pagou em 2026)' END
  FROM public.mensalli_assinatura a
  WHERE a.origem = 'backfill'
    AND NOT EXISTS (SELECT 1 FROM public.mensalli_tabela_historico h
                    WHERE h.user_id = a.user_id AND h.motivo = 'backfill');

  RAISE NOTICE 'Gravado: % cortesia(s) e % conta(s) novas na tabela antiga.', v_cortesia, v_antiga;
END $$;


-- Conferência final (o que ficou gravado)
SELECT a.tabela_preco, a.cortesia, a.origem,
       coalesce(nullif(trim(u.nome_empresa), ''), u.nome_completo, u.email) AS conta,
       u.plano, (u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo')::date AS vencimento
FROM public.mensalli_assinatura a
JOIN public.usuarios u ON u.id = a.user_id
ORDER BY a.cortesia DESC, a.tabela_preco, 4;
