-- ============================================================
-- PREÇOS: DUAS TABELAS CONVIVENDO (reajuste jan/2027 — Fase 1)
--
-- Por quê: o preço da assinatura do Mensalli estava escrito em 18+ lugares
-- (view do lembrete, create-pix-payment, create-subscription, telas...) e o
-- plano era deduzido pelo valor pago. A partir de 01/01/2027 passam a existir
-- DUAS tabelas ao mesmo tempo:
--   - tabela 2025 (49,90 / 99,90 / 149,90): cliente antigo em dia;
--   - tabela 2027 (69,90 / 129,90 / 199,90): cliente novo (a partir de 01/01),
--     upgrade, ex-cliente que volta (JÁ, inclusive em dezembro) e quem ficar
--     inadimplente (D+4 sem pagamento, sem volta).
-- O preço passa a sair de UM lugar no banco (mensalli_cotacao / preco_mensalli)
-- e muda SOZINHO no dia da virada (config.virada_inicio), sem deploy no dia 01.
--
-- Este arquivo cria (tudo idempotente, pode rodar de novo sem desfazer nada):
--   1. planos_precos              tabela de preços versionada (2025 / 2027)
--   2. config                     virada_inicio, tabela_antiga, tabela_nova,
--                                 asaas_ativo, lembrete_cartao_ativo
--   3. mensalli_assinatura        tabela de preço de cada conta + cortesia
--   4. mensalli_tabela_historico  toda troca de tabela (quando, por quê, quem)
--   5. assinaturas_mercadopago.tabela_preco  tabela cobrada no cartão do MP
--   6. funções (cotação, virada, pagamento manual, reversão, admin)
--   7. vw_mensalli_cobranca_saas  VERSÃO FINAL, num lugar só (ver nota 7)
--   8. planos_sistema             Pro com 600 mensagens (limite e texto)
--   9. cron "virada-tabela-precos"  criado DESLIGADO
--
-- NÃO grava a lista de quem fica na tabela antiga: isso é o
-- sql-precos-tabela-antiga-backfill.sql (roda DEPOIS deste, com conferência).
--
-- ORDEM FINAL:
--   1) este arquivo
--   2) sql-precos-tabela-antiga-backfill.sql  (antes de 01/01/2027)
--   3) sql-controle-planos-corrigir.sql
--   4) deploy das edge functions, depois o front
--   5) (mais tarde, só depois de publicar conciliar-cartao-mp)
--      sql-cobranca-saas-cartao-recorrente.sql — agora ele só LIGA a parte do
--      cartão da view (lembrete_cartao_ativo = true); não recria a view.
-- Este arquivo sozinho não muda o preço de quem paga hoje: antes de
-- virada_inicio todo mundo com plano pago fica na tabela 2025. A única
-- diferença imediata: ex-cliente (já pagou, hoje sem plano pago) que volta
-- passa a cotar 2027.
-- ============================================================


-- ------------------------------------------------------------
-- 1) Tabela de preços versionada
--    Próximo reajuste = novas linhas "2028" + trocar tabela_nova na config.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.planos_precos (
  tabela        text          NOT NULL CHECK (tabela ~ '^[0-9]{4}$'),
  plano         text          NOT NULL CHECK (plano IN ('starter', 'pro', 'premium')),
  preco         numeric(10,2) NOT NULL CHECK (preco > 0),
  vigente_desde date,
  created_at    timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (tabela, plano)
);

ALTER TABLE public.planos_precos ENABLE ROW LEVEL SECURITY;

-- Preço de tabela é público (está no site). Escrita só admin.
DROP POLICY IF EXISTS "Precos visiveis para todos" ON public.planos_precos;
CREATE POLICY "Precos visiveis para todos" ON public.planos_precos
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admin gerencia precos" ON public.planos_precos;
CREATE POLICY "Admin gerencia precos" ON public.planos_precos
  FOR ALL USING (is_admin()) WITH CHECK (is_admin());

-- DO NOTHING: rodar de novo não desfaz um ajuste feito à mão.
INSERT INTO public.planos_precos (tabela, plano, preco, vigente_desde) VALUES
  ('2025', 'starter',  49.90, NULL),
  ('2025', 'pro',      99.90, NULL),
  ('2025', 'premium', 149.90, NULL),
  ('2027', 'starter',  69.90, DATE '2027-01-01'),
  ('2027', 'pro',     129.90, DATE '2027-01-01'),
  ('2027', 'premium', 199.90, DATE '2027-01-01')
ON CONFLICT (tabela, plano) DO NOTHING;


-- ------------------------------------------------------------
-- 2) Configuração (mesma linha única da cobrança SaaS)
--    virada_inicio: antes dessa data quem não é ex-cliente paga a tabela
--    antiga (cliente novo inclusive); a partir dela valem as regras novas.
--    lembrete_cartao_ativo: liga a parte do cartão recorrente na view do
--    lembrete. Fica false até sql-cobranca-saas-cartao-recorrente.sql rodar.
-- ------------------------------------------------------------
ALTER TABLE public.mensalli_cobranca_saas_config
  ADD COLUMN IF NOT EXISTS virada_inicio         date    NOT NULL DEFAULT DATE '2027-01-01',
  ADD COLUMN IF NOT EXISTS tabela_antiga         text    NOT NULL DEFAULT '2025',
  ADD COLUMN IF NOT EXISTS tabela_nova           text    NOT NULL DEFAULT '2027',
  ADD COLUMN IF NOT EXISTS asaas_ativo           boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lembrete_cartao_ativo boolean NOT NULL DEFAULT false;


-- ------------------------------------------------------------
-- 3) Tabela de preço de cada conta
--    Conta SEM linha = ainda não pagou com a regra nova: a cotação decide
--    (ver mensalli_cotacao). Cliente só LÊ a própria linha. Escrita só pelas
--    funções abaixo (SECURITY DEFINER) e pela service_role.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mensalli_assinatura (
  user_id                      uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  tabela_preco                 text NOT NULL CHECK (tabela_preco ~ '^[0-9]{4}$'),
  -- Cortesia: fora da cobrança, do lembrete de WhatsApp e da virada.
  cortesia                     boolean NOT NULL DEFAULT false,
  cortesia_motivo              text,
  -- Como a linha nasceu: 'backfill' (lista de dez/2026), 'primeiro_pagamento',
  -- 'retorno' (ex-cliente que voltou) ou 'manual' (admin).
  origem                       text NOT NULL DEFAULT 'manual',
  -- Última troca de tabela (o histórico completo fica em mensalli_tabela_historico)
  tabela_mudou_em              timestamptz,
  tabela_mudou_motivo          text,
  -- Vencimento que gerou a virada por inadimplência (o ciclo que não foi pago)
  tabela_mudou_ref_vencimento  date,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mensalli_assinatura DROP CONSTRAINT IF EXISTS mensalli_assinatura_origem_check;
ALTER TABLE public.mensalli_assinatura ADD CONSTRAINT mensalli_assinatura_origem_check
  CHECK (origem IN ('backfill', 'primeiro_pagamento', 'retorno', 'manual'));
ALTER TABLE public.mensalli_assinatura DROP CONSTRAINT IF EXISTS mensalli_assinatura_tabela_mudou_motivo_check;
ALTER TABLE public.mensalli_assinatura ADD CONSTRAINT mensalli_assinatura_tabela_mudou_motivo_check
  CHECK (tabela_mudou_motivo IN ('inadimplencia_d4', 'upgrade', 'retorno', 'manual'));

ALTER TABLE public.mensalli_assinatura ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Usuario ve a propria tabela de preco" ON public.mensalli_assinatura;
CREATE POLICY "Usuario ve a propria tabela de preco" ON public.mensalli_assinatura
  FOR SELECT USING (auth.uid() = user_id OR is_admin());
-- Sem policy de INSERT/UPDATE/DELETE de propósito.

CREATE INDEX IF NOT EXISTS mensalli_assinatura_tabela_idx
  ON public.mensalli_assinatura (tabela_preco) WHERE NOT cortesia;


-- ------------------------------------------------------------
-- 4) Histórico de trocas de tabela (auditoria: quando, por quê, quem)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mensalli_tabela_historico (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tabela_de       text,
  tabela_para     text NOT NULL,
  motivo          text NOT NULL,
  ref_vencimento  date,
  feito_por       uuid,            -- admin que fez; NULL = sistema (cron/webhook)
  observacao      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mensalli_tabela_historico ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Usuario ve o proprio historico de tabela" ON public.mensalli_tabela_historico;
CREATE POLICY "Usuario ve o proprio historico de tabela" ON public.mensalli_tabela_historico
  FOR SELECT USING (auth.uid() = user_id OR is_admin());

CREATE INDEX IF NOT EXISTS mensalli_tabela_historico_user_idx
  ON public.mensalli_tabela_historico (user_id, created_at DESC);


-- ------------------------------------------------------------
-- 5) Tabela cobrada no cartão do Mercado Pago
--    O valor da preapproval fica FIXO no MP. create-subscription grava aqui a
--    tabela que cobrou; a ativação passa essa tabela ao banco, em vez de o
--    banco decidir pela data. Vazio = assinatura antiga (de antes disso).
-- ------------------------------------------------------------
ALTER TABLE public.assinaturas_mercadopago
  ADD COLUMN IF NOT EXISTS tabela_preco text;
ALTER TABLE public.assinaturas_mercadopago DROP CONSTRAINT IF EXISTS assinaturas_mercadopago_tabela_preco_check;
ALTER TABLE public.assinaturas_mercadopago ADD CONSTRAINT assinaturas_mercadopago_tabela_preco_check
  CHECK (tabela_preco IS NULL OR tabela_preco ~ '^[0-9]{4}$');


-- ------------------------------------------------------------
-- 6) Funções
-- ------------------------------------------------------------

-- Hoje no fuso do Brasil (o "dia" do vencimento é o dia de Brasília).
CREATE OR REPLACE FUNCTION public.mensalli_hoje()
RETURNS date
LANGUAGE sql STABLE
SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date $$;

-- Nomes legados de plano (mesma tradução de src/planosMensalli.js).
CREATE OR REPLACE FUNCTION public.mensalli_plano_normalizado(p_plano text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE lower(trim(coalesce(p_plano, '')))
    WHEN ''           THEN NULL
    WHEN 'basico'     THEN 'starter'
    WHEN 'enterprise' THEN 'premium'
    WHEN 'business'   THEN 'premium'
    ELSE lower(trim(p_plano))
  END
$$;

-- starter (1) < pro (2) < premium (3); 0 = desconhecido.
CREATE OR REPLACE FUNCTION public.mensalli_nivel_plano(p_plano text)
RETURNS int
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE public.mensalli_plano_normalizado(p_plano)
    WHEN 'starter' THEN 1 WHEN 'pro' THEN 2 WHEN 'premium' THEN 3 ELSE 0
  END
$$;

-- Config numa linha só (com padrão se a linha sumir).
CREATE OR REPLACE FUNCTION public.mensalli_config_virada(
  OUT virada_inicio date, OUT tabela_antiga text, OUT tabela_nova text, OUT lembrete_cartao_ativo boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(max(c.virada_inicio), DATE '2027-01-01'),
         coalesce(max(c.tabela_antiga), '2025'),
         coalesce(max(c.tabela_nova),   '2027'),
         coalesce(bool_or(c.lembrete_cartao_ativo), false)
  FROM public.mensalli_cobranca_saas_config c
  WHERE c.id = true
$$;

-- Já pagou alguma vez ANTES deste pagamento? (pagamento aprovado registrado
-- OU marcada como pagante). p_ignorar_payment_id = o pagamento que está
-- sendo processado agora: o webhook grava o pagamento como aprovado ANTES de
-- aplicar a tabela, e sem ignorá-lo todo cliente novo pareceria ex-cliente.
CREATE OR REPLACE FUNCTION public.mensalli_ja_pagou(p_user_id uuid, p_ignorar_payment_id text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.pagamentos_mercadopago p
                 WHERE p.user_id = p_user_id AND p.status = 'approved'
                   AND p.payment_id IS DISTINCT FROM p_ignorar_payment_id)
      OR EXISTS (SELECT 1 FROM public.usuarios u
                 WHERE u.id = p_user_id AND u.virou_pagante_em IS NOT NULL)
$$;

-- ---------------------------------------------------------------------
-- mensalli_cotacao(conta, plano) → quanto ESSA conta paga por ESSE plano.
-- p_plano vazio = plano atual da conta (renovação). Regras, nesta ordem:
--   1. ex-cliente = conta SEM linha em mensalli_assinatura que já pagou e
--      hoje está sem plano pago: tabela nova — JÁ, inclusive antes da virada.
--      Quem TEM linha na antiga nunca cai aqui: plano_pago=false de cartão
--      cancelado (desativar_assinatura_usuario) não tira ninguém da antiga;
--      da antiga só se sai pelo D+4 ou por upgrade;
--   2. conta com linha fora da antiga (ex.: ex-cliente que voltou em
--      dezembro na nova): a tabela dela — vale também antes da virada;
--   3. antes de virada_inicio: tabela antiga (cliente novo de dezembro inclusive);
--   4. conta sem linha: tabela nova (cliente novo);
--   5. conta na antiga + plano MAIOR que o atual: tabela nova (upgrade);
--   6. senão: a tabela da conta (renovação e downgrade mantêm).
-- mensalli_cotacao_interna aceita o pagamento a ignorar na regra 1 (uso do
-- servidor); mensalli_cotacao é a pública, com a checagem de conta.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mensalli_cotacao_interna(
  p_user_id uuid, p_plano text DEFAULT NULL, p_ignorar_payment_id text DEFAULT NULL)
RETURNS TABLE (plano text, tabela text, valor numeric, motivo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg          record;
  v_plano_atual  text;
  v_plano_pago   boolean;
  v_plano        text;
  v_tem_linha    boolean;
  v_tab_conta    text;
  v_tabela       text;
  v_motivo       text;
  v_preco        numeric;
BEGIN
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();

  SELECT public.mensalli_plano_normalizado(u.plano), coalesce(u.plano_pago, false)
    INTO v_plano_atual, v_plano_pago
  FROM public.usuarios u WHERE u.id = p_user_id;

  v_plano := coalesce(public.mensalli_plano_normalizado(p_plano), v_plano_atual, 'starter');
  IF v_plano NOT IN ('starter', 'pro', 'premium') THEN
    RAISE EXCEPTION 'Plano inválido: %', p_plano;
  END IF;

  SELECT a.tabela_preco INTO v_tab_conta
  FROM public.mensalli_assinatura a WHERE a.user_id = p_user_id;
  v_tem_linha := FOUND;

  IF NOT v_tem_linha
     AND NOT coalesce(v_plano_pago, false)
     AND public.mensalli_ja_pagou(p_user_id, p_ignorar_payment_id) THEN
    v_tabela := v_cfg.tabela_nova;    v_motivo := 'ex_cliente';
  ELSIF v_tem_linha AND v_tab_conta <> v_cfg.tabela_antiga THEN
    v_tabela := v_tab_conta;          v_motivo := 'tabela_da_conta';
  ELSIF public.mensalli_hoje() < v_cfg.virada_inicio THEN
    v_tabela := v_cfg.tabela_antiga;  v_motivo := 'antes_da_virada';
  ELSIF v_tab_conta IS NULL THEN
    v_tabela := v_cfg.tabela_nova;    v_motivo := 'conta_nova';
  ELSIF v_tab_conta = v_cfg.tabela_antiga
        AND public.mensalli_nivel_plano(v_plano) > public.mensalli_nivel_plano(v_plano_atual) THEN
    v_tabela := v_cfg.tabela_nova;    v_motivo := 'upgrade';
  ELSE
    v_tabela := v_tab_conta;          v_motivo := 'tabela_da_conta';
  END IF;

  SELECT pp.preco INTO v_preco
  FROM public.planos_precos pp WHERE pp.tabela = v_tabela AND pp.plano = v_plano;
  IF v_preco IS NULL THEN
    RAISE EXCEPTION 'Preço não cadastrado em planos_precos para tabela % / plano %', v_tabela, v_plano;
  END IF;

  RETURN QUERY SELECT v_plano, v_tabela, v_preco, v_motivo;
END;
$$;

-- Pública: cliente logado só cota a própria conta; admin cota qualquer uma.
CREATE OR REPLACE FUNCTION public.mensalli_cotacao(p_user_id uuid, p_plano text DEFAULT NULL)
RETURNS TABLE (plano text, tabela text, valor numeric, motivo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Sem permissão para cotar outra conta';
  END IF;
  RETURN QUERY SELECT c.plano, c.tabela, c.valor, c.motivo
               FROM public.mensalli_cotacao_interna(p_user_id, p_plano, NULL) c;
END;
$$;

-- Versão que NUNCA derruba quem chama: a view do lembrete e o /admin usam
-- esta. Um plano estranho numa conta não pode parar o lembrete de todo mundo.
CREATE OR REPLACE FUNCTION public.mensalli_cotacao_ou_nulo(p_user_id uuid)
RETURNS TABLE (plano text, tabela text, valor numeric, motivo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY SELECT c.plano, c.tabela, c.valor, c.motivo FROM public.mensalli_cotacao(p_user_id, NULL) c;
EXCEPTION WHEN OTHERS THEN
  RETURN;
END;
$$;

-- Atalho: só o valor.
CREATE OR REPLACE FUNCTION public.preco_mensalli(p_user_id uuid, p_plano text DEFAULT NULL)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$ SELECT c.valor FROM public.mensalli_cotacao(p_user_id, p_plano) c $$;

-- Cotação dos 3 planos de uma conta, em JSON (uso interno das duas abaixo).
CREATE OR REPLACE FUNCTION public.mensalli_cotacao_json(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg          record;
  v_planos       jsonb := '{}'::jsonb;
  v_c            record;
  v_p            text;
  v_tabela_conta text;
  v_cortesia     boolean;
BEGIN
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();
  FOREACH v_p IN ARRAY ARRAY['starter', 'pro', 'premium'] LOOP
    SELECT * INTO v_c FROM public.mensalli_cotacao(p_user_id, v_p);
    v_planos := v_planos || jsonb_build_object(v_p, jsonb_build_object(
      'valor', v_c.valor, 'tabela', v_c.tabela, 'motivo', v_c.motivo));
  END LOOP;
  SELECT a.tabela_preco, a.cortesia INTO v_tabela_conta, v_cortesia
  FROM public.mensalli_assinatura a WHERE a.user_id = p_user_id;
  RETURN jsonb_build_object(
    'virada_inicio', v_cfg.virada_inicio,
    'tabela_conta',  v_tabela_conta,
    'cortesia',      coalesce(v_cortesia, false),
    'planos',        v_planos
  );
END;
$$;

-- Tela /app/assinatura: a conta LOGADA.
CREATE OR REPLACE FUNCTION public.minha_cotacao_mensalli()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Faça login';
  END IF;
  RETURN public.mensalli_cotacao_json(auth.uid());
END;
$$;

-- Admin "vendo como" cliente: a cotação da conta vista. Só admin.
CREATE OR REPLACE FUNCTION public.admin_cotacao_mensalli(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin';
  END IF;
  RETURN public.mensalli_cotacao_json(p_user_id);
END;
$$;

-- /admin: o preço que cada conta paga hoje (MRR pelo preço de cada conta).
CREATE OR REPLACE FUNCTION public.admin_precos_contas()
RETURNS TABLE (user_id uuid, plano text, tabela text, valor numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin';
  END IF;
  RETURN QUERY
  SELECT u.id, c.plano, c.tabela, c.valor
  FROM public.usuarios u
  CROSS JOIN LATERAL public.mensalli_cotacao_ou_nulo(u.id) c
  WHERE u.role IS DISTINCT FROM 'admin';
END;
$$;

-- ---------------------------------------------------------------------
-- virar_tabela_nova: ÚNICA porta de saída da tabela antiga. Sem volta
-- automática (só admin_reverter_tabela). Grava motivo e histórico.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.virar_tabela_nova(
  p_user_id uuid, p_motivo text, p_ref_vencimento date DEFAULT NULL, p_observacao text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg  record;
  v_row  public.mensalli_assinatura%ROWTYPE;
BEGIN
  IF p_motivo NOT IN ('inadimplencia_d4', 'upgrade', 'retorno') THEN
    RAISE EXCEPTION 'Motivo inválido para virar de tabela: %', p_motivo;
  END IF;
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();

  SELECT * INTO v_row FROM public.mensalli_assinatura WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_row.tabela_preco <> v_cfg.tabela_antiga OR v_row.cortesia THEN
    RETURN false;
  END IF;

  UPDATE public.mensalli_assinatura
     SET tabela_preco = v_cfg.tabela_nova,
         tabela_mudou_em = now(),
         tabela_mudou_motivo = p_motivo,
         tabela_mudou_ref_vencimento = p_ref_vencimento,
         updated_at = now()
   WHERE user_id = p_user_id;

  INSERT INTO public.mensalli_tabela_historico
    (user_id, tabela_de, tabela_para, motivo, ref_vencimento, feito_por, observacao)
  VALUES (p_user_id, v_cfg.tabela_antiga, v_cfg.tabela_nova, p_motivo, p_ref_vencimento, NULL, p_observacao);

  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------
-- mensalli_aplicar_tabela_paga: chamada pelo servidor ANTES de gravar o
-- plano novo, quando um pagamento é aprovado.
--   p_tabela_paga = tabela que foi COBRADA (referência do Pix, ou
--                   assinaturas_mercadopago.tabela_preco no cartão).
--                   NULL = não se sabe (Pix gerado antes do deploy, link
--                   avulso, cartão antigo) → vale a cotação de agora.
--   p_payment_id  = o pagamento sendo processado. Ele JÁ está gravado como
--                   aprovado quando o webhook chama esta função; é ignorado
--                   na pergunta "já pagou antes?" (senão todo cliente novo
--                   viraria ex-cliente/'retorno' e cairia na tabela nova).
-- Efeitos:
--   - conta sem linha: cria a linha com a tabela paga;
--   - conta na antiga que pagou a tabela nova (upgrade): vira.
-- Devolve: 'criada_<tabela>' | 'virou_upgrade' | 'sem_mudanca'.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mensalli_aplicar_tabela_paga(
  p_user_id uuid, p_plano_novo text, p_tabela_paga text DEFAULT NULL, p_payment_id text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg     record;
  v_row     public.mensalli_assinatura%ROWTYPE;
  v_pago    boolean;
  v_tab     text;
  v_motivo  text;
BEGIN
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();

  v_tab := CASE WHEN p_tabela_paga IN (v_cfg.tabela_antiga, v_cfg.tabela_nova) THEN p_tabela_paga END;
  IF v_tab IS NULL THEN
    SELECT c.tabela INTO v_tab FROM public.mensalli_cotacao_interna(p_user_id, p_plano_novo, p_payment_id) c;
  END IF;

  SELECT coalesce(u.plano_pago, false) INTO v_pago FROM public.usuarios u WHERE u.id = p_user_id;

  SELECT * INTO v_row FROM public.mensalli_assinatura WHERE user_id = p_user_id FOR UPDATE;

  IF NOT FOUND THEN
    v_motivo := CASE WHEN NOT coalesce(v_pago, false) AND public.mensalli_ja_pagou(p_user_id, p_payment_id)
                     THEN 'retorno' ELSE 'primeiro_pagamento' END;
    INSERT INTO public.mensalli_assinatura (user_id, tabela_preco, origem)
    VALUES (p_user_id, v_tab, v_motivo)
    ON CONFLICT (user_id) DO NOTHING;
    INSERT INTO public.mensalli_tabela_historico (user_id, tabela_de, tabela_para, motivo, observacao)
    VALUES (p_user_id, NULL, v_tab, v_motivo, 'plano ' || coalesce(p_plano_novo, '?'));
    RETURN 'criada_' || v_tab;
  END IF;

  IF v_row.cortesia OR v_row.tabela_preco <> v_cfg.tabela_antiga OR v_tab <> v_cfg.tabela_nova THEN
    RETURN 'sem_mudanca';
  END IF;

  -- Linha na antiga só sai daqui por upgrade (o D+4 é do cron). Cartão
  -- cancelado (plano_pago=false) não é "retorno": a linha continua valendo.
  PERFORM public.virar_tabela_nova(p_user_id, 'upgrade', NULL,
    'pagou o plano ' || coalesce(p_plano_novo, '?') || ' na tabela ' || v_tab);
  RETURN 'virou_upgrade';
END;
$$;

-- ---------------------------------------------------------------------
-- mensalli_virada_tabela_rodar: o cron diário (8h de Brasília, antes do
-- lembrete das 9h). Passa para a tabela nova quem está na antiga e chegou ao
-- D+4 sem pagamento. Não faz nada antes de virada_inicio.
--   - Conta vencida ANTES da virada: a contagem começa em virada_inicio.
--   - Conta com cartão ATIVO no Mercado Pago: NÃO vira (o MP cobra o valor
--     fixo da preapproval). Sai como 'precisa_acao_cartao_mp' para o admin:
--     esses cartões migram à mão para o Asaas em janeiro.
--   - Pagamento aprovado recente que não renovou a conta (webhook falhou):
--     NÃO vira; sai como 'precisa_acao_pagamento_sem_renovar'.
--   - p_simular = true: só devolve o que faria.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mensalli_virada_tabela_rodar(p_simular boolean DEFAULT false)
RETURNS TABLE (user_id uuid, nome text, vencimento date, acao text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg   record;
  v_hoje  date := public.mensalli_hoje();
  r       record;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin ou cron';
  END IF;
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();
  IF v_hoje < v_cfg.virada_inicio THEN
    RETURN;
  END IF;

  FOR r IN
    SELECT a.user_id AS uid,
           coalesce(nullif(trim(u.nome_empresa), ''), nullif(trim(u.nome_completo), ''), u.email) AS nome_conta,
           (u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo')::date AS venc,
           u.plano_vencimento AS venc_ts
    FROM public.mensalli_assinatura a
    JOIN public.usuarios u ON u.id = a.user_id
    WHERE a.tabela_preco = v_cfg.tabela_antiga
      AND NOT a.cortesia
      AND u.role IS DISTINCT FROM 'admin'
      AND u.plano_vencimento IS NOT NULL
      AND greatest((u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo')::date, v_cfg.virada_inicio) + 4 <= v_hoje
  LOOP
    user_id := r.uid; nome := r.nome_conta; vencimento := r.venc;

    IF EXISTS (SELECT 1 FROM public.assinaturas_mercadopago s
               WHERE s.user_id = r.uid AND s.status = 'authorized') THEN
      acao := 'precisa_acao_cartao_mp';
    ELSIF EXISTS (
      SELECT 1 FROM public.pagamentos_mercadopago p
      WHERE p.user_id = r.uid AND p.status = 'approved'
        AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) >= r.venc_ts - interval '5 days'
    ) THEN
      acao := 'precisa_acao_pagamento_sem_renovar';
    ELSIF p_simular THEN
      acao := 'viraria';
    ELSIF public.virar_tabela_nova(r.uid, 'inadimplencia_d4', r.venc, 'sem pagamento até o D+3') THEN
      acao := 'virou';
    ELSE
      acao := 'sem_mudanca';
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- admin_registrar_pagamento_manual: pagamento que caiu POR FORA do sistema
-- (chave Pix pessoal do dono). Dá baixa no ciclo:
--   novo vencimento = maior(vencimento atual, data do pagamento) + 30 dias
-- (mesma regra do "Lançar" em /admin/assinaturas). Com o vencimento
-- empurrado, o cron da virada não pega mais esse ciclo.
-- Se a conta JÁ tinha virado por inadimplência e o pagamento foi feito até o
-- D+3 daquele vencimento, volta para a tabela antiga (motivo 'manual').
-- O plano da conta não muda.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_registrar_pagamento_manual(
  p_user_id uuid, p_valor numeric, p_pago_em date, p_observacao text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin      uuid := auth.uid();
  v_cfg        record;
  v_conta      record;
  v_row        public.mensalli_assinatura%ROWTYPE;
  v_cot        record;
  v_tab        text;
  v_pago_ts    timestamptz;
  v_base       timestamptz;
  v_novo_venc  timestamptz;
  v_revertida  boolean := false;
  v_plano      text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin';
  END IF;
  IF p_valor IS NULL OR p_valor <= 0 OR p_valor > 5000 THEN
    RAISE EXCEPTION 'Valor inválido';
  END IF;
  IF p_pago_em IS NULL OR p_pago_em > public.mensalli_hoje() OR p_pago_em < public.mensalli_hoje() - 90 THEN
    RAISE EXCEPTION 'Data do pagamento inválida (até 90 dias atrás, nunca no futuro)';
  END IF;

  SELECT * INTO v_cfg FROM public.mensalli_config_virada();

  SELECT u.id, u.plano, u.plano_vencimento INTO v_conta
  FROM public.usuarios u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conta não encontrada';
  END IF;
  v_plano := coalesce(public.mensalli_plano_normalizado(v_conta.plano), 'starter');

  -- Meio-dia de Brasília do dia informado
  v_pago_ts := (p_pago_em::timestamp + time '12:00') AT TIME ZONE 'America/Sao_Paulo';
  v_base := greatest(coalesce(v_conta.plano_vencimento, v_pago_ts), v_pago_ts);
  v_novo_venc := v_base + interval '30 days';

  SELECT * INTO v_row FROM public.mensalli_assinatura WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Conta sem linha: a regra da cotação (ex-cliente = nova), mas pagamento
    -- feito antes da virada por quem não é ex-cliente fica na antiga.
    SELECT * INTO v_cot FROM public.mensalli_cotacao(p_user_id, v_plano);
    v_tab := CASE WHEN v_cot.motivo <> 'ex_cliente' AND p_pago_em < v_cfg.virada_inicio
                  THEN v_cfg.tabela_antiga ELSE v_cot.tabela END;
    PERFORM public.mensalli_aplicar_tabela_paga(p_user_id, v_plano, v_tab);
  ELSIF v_row.tabela_preco = v_cfg.tabela_nova
        AND v_row.tabela_mudou_motivo = 'inadimplencia_d4'
        AND v_row.tabela_mudou_ref_vencimento IS NOT NULL
        AND p_pago_em <= v_row.tabela_mudou_ref_vencimento + 3 THEN
    UPDATE public.mensalli_assinatura
       SET tabela_preco = v_cfg.tabela_antiga, tabela_mudou_em = now(),
           tabela_mudou_motivo = 'manual', tabela_mudou_ref_vencimento = NULL, updated_at = now()
     WHERE user_id = p_user_id;
    INSERT INTO public.mensalli_tabela_historico
      (user_id, tabela_de, tabela_para, motivo, ref_vencimento, feito_por, observacao)
    VALUES (p_user_id, v_cfg.tabela_nova, v_cfg.tabela_antiga, 'manual', v_row.tabela_mudou_ref_vencimento, v_admin,
            'pagamento por fora feito em ' || to_char(p_pago_em, 'DD/MM/YYYY') || ', dentro do prazo');
    v_revertida := true;
  END IF;

  INSERT INTO public.pagamentos_mercadopago
    (user_id, payment_id, valor, status, status_detail, payment_type_id, payment_method_id,
     data_pagamento, data_aprovacao, metadata)
  VALUES
    (p_user_id, 'manual-' || gen_random_uuid()::text, round(p_valor, 2), 'approved', 'registro_manual',
     'manual', 'manual', v_pago_ts, v_pago_ts,
     jsonb_build_object('lancado_manual', true, 'por_fora', true, 'registrado_por', v_admin,
                        'observacao', p_observacao, 'plano', v_plano,
                        'vencimento_anterior', v_conta.plano_vencimento));

  UPDATE public.usuarios
     SET plano_pago = true,
         plano_vencimento = v_novo_venc,
         virou_pagante_em = coalesce(virou_pagante_em, v_pago_ts),
         cancelado_em = NULL,
         cancelado_motivo = NULL,
         updated_at = now()
   WHERE id = p_user_id;

  RETURN jsonb_build_object('plano_vencimento', v_novo_venc, 'tabela_revertida', v_revertida);
END;
$$;

-- ---------------------------------------------------------------------
-- admin_reverter_tabela: desfaz uma troca para a tabela nova feita por
-- engano. Só para conta que JÁ esteve na tabela antiga (não promove cliente
-- novo). Fica registrado como 'manual', com o admin e a observação.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reverter_tabela(p_user_id uuid, p_observacao text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg  record;
  v_row  public.mensalli_assinatura%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin';
  END IF;
  IF coalesce(trim(p_observacao), '') = '' THEN
    RAISE EXCEPTION 'Explique o motivo da reversão';
  END IF;
  SELECT * INTO v_cfg FROM public.mensalli_config_virada();

  SELECT * INTO v_row FROM public.mensalli_assinatura WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_row.tabela_preco <> v_cfg.tabela_nova THEN
    RAISE EXCEPTION 'Esta conta não está na tabela nova';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.mensalli_tabela_historico h
    WHERE h.user_id = p_user_id AND h.tabela_de = v_cfg.tabela_antiga AND h.tabela_para = v_cfg.tabela_nova
  ) THEN
    RAISE EXCEPTION 'Esta conta nunca esteve na tabela antiga';
  END IF;

  UPDATE public.mensalli_assinatura
     SET tabela_preco = v_cfg.tabela_antiga, tabela_mudou_em = now(),
         tabela_mudou_motivo = 'manual', tabela_mudou_ref_vencimento = NULL, updated_at = now()
   WHERE user_id = p_user_id;

  INSERT INTO public.mensalli_tabela_historico
    (user_id, tabela_de, tabela_para, motivo, feito_por, observacao)
  VALUES (p_user_id, v_cfg.tabela_nova, v_cfg.tabela_antiga, 'manual', auth.uid(), p_observacao);
  RETURN true;
END;
$$;

-- Permissões: nada de anon. Cliente logado só cota a própria conta (a função
-- confere); funções que gravam tabela só pelo servidor ou checam is_admin().
REVOKE ALL ON FUNCTION public.mensalli_config_virada()                          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mensalli_ja_pagou(uuid, text)                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mensalli_cotacao_interna(uuid, text, text)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mensalli_cotacao(uuid, text)                       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mensalli_cotacao_ou_nulo(uuid)                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.preco_mensalli(uuid, text)                         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mensalli_cotacao_json(uuid)                        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.minha_cotacao_mensalli()                           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_cotacao_mensalli(uuid)                       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_precos_contas()                              FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.virar_tabela_nova(uuid, text, date, text)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mensalli_aplicar_tabela_paga(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mensalli_virada_tabela_rodar(boolean)              FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_registrar_pagamento_manual(uuid, numeric, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_reverter_tabela(uuid, text)                  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.mensalli_config_virada()                        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_ja_pagou(uuid, text)                   TO service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_cotacao_interna(uuid, text, text)       TO service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_cotacao(uuid, text)                    TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_cotacao_ou_nulo(uuid)                  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preco_mensalli(uuid, text)                      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_cotacao_json(uuid)                     TO service_role;
GRANT EXECUTE ON FUNCTION public.minha_cotacao_mensalli()                        TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_cotacao_mensalli(uuid)                    TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_precos_contas()                           TO authenticated;
GRANT EXECUTE ON FUNCTION public.virar_tabela_nova(uuid, text, date, text)       TO service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_aplicar_tabela_paga(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_virada_tabela_rodar(boolean)           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_registrar_pagamento_manual(uuid, numeric, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reverter_tabela(uuid, text)               TO authenticated;


-- ------------------------------------------------------------
-- 7) View do lembrete de WhatsApp (cron cobranca-saas) — VERSÃO FINAL
--
--    Mora SÓ aqui. A parte do cartão recorrente (cartao_d3 / cartao_falhou,
--    sem venc_d3/venc_hoje para quem tem cartão ativo no MP) está dentro dela,
--    mas só vale com config.lembrete_cartao_ativo = true — quem liga é o
--    sql-cobranca-saas-cartao-recorrente.sql, depois de publicar
--    conciliar-cartao-mp. Assim rodar este arquivo de novo NÃO desliga o
--    cartão, e aquele arquivo não precisa recriar a view.
--
--    - valor = cotação da conta (muda sozinho na virada);
--    - contas cortesia ficam fora do lembrete;
--    - colunas antigas na mesma ordem; novas no fim: cartao, data_cobranca,
--      tabela_preco, valor_novo ({{valor_novo}} do aviso do D+3);
--    - mantém a trava pode_ver_painel_admin() (view definer).
--    Data do débito do cartão = vencimento − 3 (mesma TOLERANCIA_DIAS de
--    conciliar-cartao-mp).
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public.vw_mensalli_cobranca_saas AS
SELECT bucket, usuario_id, nome_cliente, telefone, plano, valor, data_vencimento,
       dias_para_vencer, dias, dias_atraso, cartao, data_cobranca, tabela_preco, valor_novo
FROM (
  WITH cfg AS (
    SELECT * FROM public.mensalli_config_virada()
  ),
  cartao_mp AS (
    SELECT DISTINCT s.user_id
    FROM public.assinaturas_mercadopago s, cfg
    WHERE s.status = 'authorized' AND cfg.lembrete_cartao_ativo
  ),
  base AS (
    SELECT
      u.id AS usuario_id,
      -- {{nome}} é a PESSOA, não a empresa
      COALESCE(NULLIF(TRIM(BOTH FROM u.nome_completo), ''), NULLIF(TRIM(BOTH FROM u.nome_empresa), ''), u.email) AS nome_cliente,
      u.telefone,
      u.plano,
      ((u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo'))::date AS data_vencimento,
      (((u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo'))::date
         - ((now() AT TIME ZONE 'America/Sao_Paulo'))::date) AS dias_para_vencer,
      (c.user_id IS NOT NULL) AS cartao
    FROM public.usuarios u
    LEFT JOIN cartao_mp c ON c.user_id = u.id
    LEFT JOIN public.mensalli_assinatura a ON a.user_id = u.id
    WHERE u.plano_pago = true
      AND u.plano_vencimento IS NOT NULL
      AND u.telefone IS NOT NULL
      AND u.telefone <> ''
      AND u.role IS DISTINCT FROM 'admin'
      AND NOT coalesce(a.cortesia, false)
  ),
  marcos AS (
    SELECT b.*,
      CASE
        WHEN b.cartao AND b.dias_para_vencer = 6 THEN 'cartao_d3'       -- débito em 3 dias
        WHEN b.cartao AND b.dias_para_vencer = 2 THEN 'cartao_falhou'   -- débito foi ontem e não renovou
        WHEN b.cartao AND b.dias_para_vencer IN (3, 0) THEN NULL
        WHEN b.dias_para_vencer = 3  THEN 'venc_d3'
        WHEN b.dias_para_vencer = 0  THEN 'venc_hoje'
        WHEN b.dias_para_vencer = -3 THEN 'venc_vencido'
      END AS bucket
    FROM base b
  )
  SELECT
    m.bucket,
    m.usuario_id,
    m.nome_cliente,
    m.telefone,
    m.plano,
    coalesce(c.valor, 0)             AS valor,
    m.data_vencimento,
    m.dias_para_vencer,
    GREATEST(m.dias_para_vencer, 0)  AS dias,
    GREATEST(-m.dias_para_vencer, 0) AS dias_atraso,
    m.cartao,
    CASE WHEN m.cartao THEN m.data_vencimento - 3 END AS data_cobranca,
    c.tabela                         AS tabela_preco,
    (SELECT pp.preco FROM public.planos_precos pp, cfg
      WHERE pp.tabela = cfg.tabela_nova AND pp.plano = c.plano) AS valor_novo
  FROM marcos m
  LEFT JOIN LATERAL public.mensalli_cotacao_ou_nulo(m.usuario_id) c ON true
  WHERE m.bucket IS NOT NULL
) alvos
-- Trava das views definer (ver sql-seguranca-view-*): sem ela qualquer
-- usuário logado leria nome/telefone/vencimento de todos os clientes.
WHERE (SELECT pode_ver_painel_admin());


-- ------------------------------------------------------------
-- 8) Pro = 600 mensagens (limite e texto das vantagens)
-- ------------------------------------------------------------
UPDATE public.planos_sistema
   SET limite_mensal = 600, updated_at = now()
 WHERE id = 'pro' AND limite_mensal IS DISTINCT FROM 600;

UPDATE public.planos_sistema
   SET features = (
         SELECT jsonb_agg(CASE WHEN f = '500 mensagens/mês' THEN '600 mensagens/mês' ELSE f END ORDER BY ord)
         FROM jsonb_array_elements_text(features) WITH ORDINALITY AS t(f, ord)
       ),
       updated_at = now()
 WHERE id = 'pro'
   AND jsonb_typeof(features) = 'array'
   AND features ? '500 mensagens/mês';


-- ------------------------------------------------------------
-- 9) Cron da virada: 8h de Brasília (11h UTC), antes do lembrete das 9h.
--    Criado DESLIGADO. Só cria se não existir (rodar de novo não desliga um
--    cron que o dono já ligou). E mesmo ligado, não faz nada antes de
--    virada_inicio. Para ligar em 01/01:
--      SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'virada-tabela-precos'), active := true);
--    Simular antes (não grava):
--      SELECT * FROM mensalli_virada_tabela_rodar(true);
-- ------------------------------------------------------------
DO $$
DECLARE
  v_job bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'virada-tabela-precos') THEN
    v_job := cron.schedule(
      'virada-tabela-precos',
      '0 11 * * *',
      'SELECT count(*) FROM public.mensalli_virada_tabela_rodar(false)'
    );
    PERFORM cron.alter_job(v_job, active := false);
  END IF;
END $$;


-- ------------------------------------------------------------
-- Conferência (último SELECT = o que o SQL Editor mostra)
-- ------------------------------------------------------------
SELECT 'precos' AS item, tabela || ' ' || plano AS detalhe, preco::text AS valor FROM public.planos_precos
UNION ALL
SELECT 'config', 'virada_inicio / antiga / nova / asaas_ativo / lembrete_cartao_ativo',
       virada_inicio::text || ' / ' || tabela_antiga || ' / ' || tabela_nova || ' / '
       || asaas_ativo::text || ' / ' || lembrete_cartao_ativo::text
FROM public.mensalli_cobranca_saas_config
UNION ALL
SELECT 'cron', jobname || ' ' || schedule, CASE WHEN active THEN 'LIGADO' ELSE 'desligado' END
FROM cron.job WHERE jobname = 'virada-tabela-precos'
UNION ALL
SELECT 'planos_sistema', id, limite_mensal::text || ' · ' || coalesce(features::text, '') FROM public.planos_sistema
UNION ALL
SELECT 'contas com tabela', coalesce(tabela_preco, '-'), count(*)::text FROM public.mensalli_assinatura GROUP BY tabela_preco
UNION ALL
SELECT 'lembretes de hoje (view)', bucket || ' · ' || nome_cliente, valor::text || ' (tabela ' || coalesce(tabela_preco, '?') || ')'
FROM public.vw_mensalli_cobranca_saas
ORDER BY 1, 2;
