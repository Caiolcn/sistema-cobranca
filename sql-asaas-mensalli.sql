-- ============================================================
-- ASAAS DO MENSALLI — assinatura do próprio Mensalli (reajuste — Fase 2)
--
-- Por quê: todo mundo sai do Mercado Pago e vai para o Asaas (Pix avulso +
-- cartão recorrente). Esta é a conta Asaas DO MENSALLI — separada das contas
-- Asaas dos clientes (usuarios.asaas_api_key / asaas-webhook dos alunos).
-- Nada aqui lê ou grava as tabelas do Asaas dos alunos (boletos etc.).
--
-- Este arquivo cria (idempotente):
--   1. config.asaas_contas_teste    contas que já usam o Asaas com o
--                                   asaas_ativo global ainda false (teste)
--   2. mensalli_asaas_clientes      cliente Asaas de cada conta
--   3. mensalli_asaas_assinaturas   assinatura de cartão no Asaas (1 ativa por conta)
--   4. pagamentos_saas              cobranças do Asaas (Pix e cartão)
--   5. mensalli_eventos_assinatura  diário: cancelamentos, troca MP→Asaas,
--                                   cobrança dupla, assinatura desconhecida
--   6. funções: mensalli_gateway, meu_gateway_mensalli,
--               mensalli_confirmar_pagamento_saas, mensalli_registrar_evento
--   7. CORREÇÃO: desativar_assinatura_usuario NÃO desliga mais a conta
--   8. cron "asaas-mensalli-sincronizar" (de hora em hora)
--   9. vw_mensalli_cobranca_saas — VERSÃO FINAL (mora SÓ aqui): reconhece
--      cartão do MP E cartão do Asaas (quem tem cartão não recebe "vence em
--      3 dias / vence hoje" com valor de Pix)
--  10. cobrança dupla: mensalli_checar_cobranca_dupla (MP + Asaas)
--  11. churn por data: conta paga vencida há N (15) dias sem pagamento →
--      cancelado (cron diário, nasce desligado; pagamento depois desfaz;
--      nenhuma regra ligada a cartão)
--
-- REGRA DE TABELA (decisão do dono, 01/12/2026) — nada aqui muda isso:
--   - conta 2025 que cadastra cartão no Asaas continua 2025, no cadastro e em
--     todas as cobranças seguintes;
--   - cancelar cartão (Asaas ou MP) ou trocar o MP pelo Asaas NÃO muda tabela;
--   - só vira para 2027: inadimplência (D+4, pelo cron) e upgrade de plano.
--
-- ORDEM:
--   1) este arquivo
--   2) rodar DE NOVO sql-precos-duas-tabelas.sql (versão atualizada: conta
--      pagamentos do Asaas em "já pagou" e no cron da virada; cortesia fora
--      do MRR). Os dois podem rodar em qualquer ordem.
--   3) sql-asaas-conta-teste.sql (põe a Teste Mensalli no Asaas)
--   4) deploy das funções; o FRONT (AdminAssinaturas, Minha Assinatura) só
--      sobe DEPOIS deste arquivo
-- ============================================================


-- ------------------------------------------------------------
-- 1) Contas de teste: usam o Asaas mesmo com asaas_ativo = false.
--    O ambiente (sandbox/production) vem do segredo ASAAS_MENSALLI_AMBIENTE.
-- ------------------------------------------------------------
ALTER TABLE public.mensalli_cobranca_saas_config
  ADD COLUMN IF NOT EXISTS asaas_contas_teste uuid[] NOT NULL DEFAULT '{}',
  -- churn por data (seção 11): dias depois do vencimento sem pagamento
  ADD COLUMN IF NOT EXISTS churn_dias_apos_vencimento int NOT NULL DEFAULT 15;


-- ------------------------------------------------------------
-- 2) Cliente Asaas de cada conta (separado de mensalli_assinatura de
--    propósito: ter linha lá muda a tabela de preço; ter cliente no Asaas não).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mensalli_asaas_clientes (
  user_id            uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  asaas_customer_id  text NOT NULL,
  ambiente           text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mensalli_asaas_clientes_customer_uq
  ON public.mensalli_asaas_clientes (ambiente, asaas_customer_id);
ALTER TABLE public.mensalli_asaas_clientes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Ve o proprio cliente Asaas" ON public.mensalli_asaas_clientes;
CREATE POLICY "Ve o proprio cliente Asaas" ON public.mensalli_asaas_clientes
  FOR SELECT USING (auth.uid() = user_id OR is_admin());


-- ------------------------------------------------------------
-- 3) Assinatura de cartão no Asaas.
--    status: criando → aguardando_cartao (criada, 1ª cobrança não paga)
--            → ativa (cartão aprovado) → cancelada | erro
--    Índice: UMA assinatura viva por conta (o caso do PERSONAL FIGHT TRAINER).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mensalli_asaas_assinaturas (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ambiente                   text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  asaas_subscription_id      text,
  plano                      text NOT NULL CHECK (plano IN ('starter', 'pro', 'premium')),
  tabela_preco               text NOT NULL CHECK (tabela_preco ~ '^[0-9]{4}$'),
  valor                      numeric(10,2) NOT NULL CHECK (valor > 0),
  status                     text NOT NULL DEFAULT 'criando'
                             CHECK (status IN ('criando', 'aguardando_cartao', 'ativa', 'cancelada', 'erro')),
  proxima_cobranca           date,
  primeira_cobranca_paga_em  timestamptz,
  mp_cancelado_em            timestamptz,     -- cartão do MP desta conta cancelado por causa desta assinatura
  erro                       text,
  cancelada_em               timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mensalli_asaas_assinaturas_sub_uq
  ON public.mensalli_asaas_assinaturas (ambiente, asaas_subscription_id) WHERE asaas_subscription_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS mensalli_asaas_assinaturas_uma_viva_uq
  ON public.mensalli_asaas_assinaturas (user_id) WHERE status IN ('criando', 'aguardando_cartao', 'ativa');
ALTER TABLE public.mensalli_asaas_assinaturas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Ve a propria assinatura Asaas" ON public.mensalli_asaas_assinaturas;
CREATE POLICY "Ve a propria assinatura Asaas" ON public.mensalli_asaas_assinaturas
  FOR SELECT USING (auth.uid() = user_id OR is_admin());


-- ------------------------------------------------------------
-- 4) Cobranças do Asaas do Mensalli (Pix avulso e cartão).
--    status = o do Asaas (PENDING, RECEIVED, CONFIRMED, OVERDUE, REFUNDED...)
--    renovou_em: trava de "renova uma vez só".
--    metadata: só soma anotações (divergência, cobrança dupla...).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pagamentos_saas (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ambiente               text NOT NULL CHECK (ambiente IN ('sandbox', 'production')),
  asaas_payment_id       text NOT NULL,
  asaas_subscription_id  text,
  forma                  text NOT NULL CHECK (forma IN ('pix', 'cartao')),
  plano                  text NOT NULL CHECK (plano IN ('starter', 'pro', 'premium')),
  tabela_preco           text CHECK (tabela_preco IS NULL OR tabela_preco ~ '^[0-9]{4}$'),  -- vazia = o banco decide na baixa
  valor                  numeric(10,2) NOT NULL,      -- valor cobrado (o que o Asaas mostra)
  status                 text NOT NULL,
  vencimento             date,
  pago_em                timestamptz,
  renovou_em             timestamptz,
  invoice_url            text,
  metadata               jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.pagamentos_saas ALTER COLUMN tabela_preco DROP NOT NULL;
-- Como a cobrança foi cobrada/paga, lido da API do Asaas (CREDIT_CARD, PIX...).
-- Só cobrança paga COM CARTÃO ativa a assinatura de cartão.
ALTER TABLE public.pagamentos_saas ADD COLUMN IF NOT EXISTS billing_type text;
CREATE UNIQUE INDEX IF NOT EXISTS pagamentos_saas_payment_uq ON public.pagamentos_saas (ambiente, asaas_payment_id);
CREATE INDEX IF NOT EXISTS pagamentos_saas_user_idx ON public.pagamentos_saas (user_id, created_at DESC);
ALTER TABLE public.pagamentos_saas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Ve os proprios pagamentos Asaas" ON public.pagamentos_saas;
CREATE POLICY "Ve os proprios pagamentos Asaas" ON public.pagamentos_saas
  FOR SELECT USING (auth.uid() = user_id OR is_admin());


-- ------------------------------------------------------------
-- 5) Diário da assinatura (auditoria + lista do admin)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mensalli_eventos_assinatura (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  gateway     text NOT NULL CHECK (gateway IN ('mercadopago', 'asaas')),
  tipo        text NOT NULL,
  detalhe     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mensalli_eventos_assinatura_idx
  ON public.mensalli_eventos_assinatura (created_at DESC);
ALTER TABLE public.mensalli_eventos_assinatura ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin ve eventos de assinatura" ON public.mensalli_eventos_assinatura;
CREATE POLICY "Admin ve eventos de assinatura" ON public.mensalli_eventos_assinatura
  FOR SELECT USING (is_admin());


-- ------------------------------------------------------------
-- 6) Funções
-- ------------------------------------------------------------

-- Qual gateway ESTA conta usa para pagamento NOVO: Asaas se o Asaas está
-- ligado para todos (asaas_ativo) ou se a conta está na lista de teste E é
-- cortesia (pagamento de sandbox renova a conta de verdade: só conta cortesia
-- pode testar).
CREATE OR REPLACE FUNCTION public.mensalli_gateway(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN coalesce(bool_or(
                c.asaas_ativo
                OR (p_user_id = ANY (c.asaas_contas_teste)
                    AND EXISTS (SELECT 1 FROM public.mensalli_assinatura a
                                WHERE a.user_id = p_user_id AND a.cortesia))), false)
              THEN 'asaas' ELSE 'mercadopago' END
  FROM public.mensalli_cobranca_saas_config c
  WHERE c.id = true
$$;

-- Diário (só o servidor grava)
CREATE OR REPLACE FUNCTION public.mensalli_registrar_evento(
  p_user_id uuid, p_gateway text, p_tipo text, p_detalhe jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.mensalli_eventos_assinatura (user_id, gateway, tipo, detalhe)
  VALUES (p_user_id, p_gateway, p_tipo, coalesce(p_detalhe, '{}'::jsonb))
$$;

-- Para a tela Minha Assinatura: gateway, cartão ativo em cada lado, CPF ok.
CREATE OR REPLACE FUNCTION public.meu_gateway_mensalli()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_status    text;
  v_valor     numeric;
  v_plano     text;
  v_proxima   date;
  v_doc       text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Faça login';
  END IF;
  SELECT s.status, s.valor, s.plano, s.proxima_cobranca INTO v_status, v_valor, v_plano, v_proxima
  FROM public.mensalli_asaas_assinaturas s
  WHERE s.user_id = v_uid AND s.status IN ('criando', 'aguardando_cartao', 'ativa')
  ORDER BY s.created_at DESC LIMIT 1;
  SELECT regexp_replace(coalesce(u.cpf_cnpj, ''), '\D', '', 'g') INTO v_doc
  FROM public.usuarios u WHERE u.id = v_uid;
  RETURN jsonb_build_object(
    'gateway', public.mensalli_gateway(v_uid),
    'cartao_mp_ativo', EXISTS (SELECT 1 FROM public.assinaturas_mercadopago m
                               WHERE m.user_id = v_uid AND m.status = 'authorized'),
    'cartao_asaas', CASE WHEN v_status IS NULL THEN NULL ELSE jsonb_build_object(
        'status', v_status, 'valor', v_valor, 'plano', v_plano,
        'proxima_cobranca', v_proxima) END,
    'tem_documento', length(coalesce(v_doc, '')) IN (11, 14)
  );
END;
$$;

-- ---------------------------------------------------------------------
-- mensalli_checar_cobranca_dupla: a mensalidade que ESTE pagamento cobre já
-- estava paga? Decide pela COBERTURA (vencimento antes/depois da baixa), não
-- pela distância entre datas — a distância dava falso alarme na migração
-- (MP debita em 17/12, o cliente paga a 1ª do Asaas em 20/12 para janeiro:
-- são duas mensalidades diferentes, sem alarme).
--
--   p_forma = 'cartao_asaas'  (cobrança da assinatura do Asaas, que tem
--     vencimento próprio; p_venc_novo = FIM da competência dela = vencimento
--     da cobrança + 1 mês)
--     dupla quando a conta já estava coberta até o fim dessa competência
--     (vencimento anterior ≥ fim − 5 dias): o mês que ela cobre já estava pago.
--     Migração normal (MP debitou 17/12 → vence 16/01; 1ª do Asaas vence 16/01,
--     cobre até 16/02, paga em 20/12): 16/01 < 11/02 → sem alerta.
--   p_forma = 'cartao_mp'  (débito do cartão do MP; p_ref = payment_id, já
--     gravado em pagamentos_mercadopago com o subscription_id = preapproval)
--     Primeiro decide se é o 1º DÉBITO daquela preapproval: não existe outro
--     pagamento aprovado com o mesmo subscription_id (a decisão fica aqui,
--     no banco, e não no webhook).
--     a) 1º débito: a autorização acabou de dar "agora + 30", então vencimento
--        não serve. Dupla se existe OUTRO pagamento aprovado da conta (MP de
--        outra assinatura, Asaas, Pix, Lançar ou por fora) há menos de 20 dias.
--     b) demais débitos: dupla se o débito NÃO estendeu o vencimento em pelo
--        menos 5 dias (mesmo limite do cartão do Asaas) OU se a conta já
--        estava coberta por mais de 20 dias na data do débito. A segunda
--        condição é necessária: com ativar_assinatura_usuario = maior(atual,
--        débito + 30), dois cartões que debitam em dias diferentes do mesmo
--        mês (ex.: dia 5 e dia 20) estendem 15 dias e passariam pela 1ª
--        condição sozinha. Renovação normal (débito ~3 dias antes do
--        vencimento) estende ~27 dias e tem folga ~3 → sem alerta.
--        Também acusa se OUTRO cartão do MP (outra preapproval) da conta
--        debitou a menos de 20 dias: pega dois cartões em dias bem diferentes
--        do mesmo mês (dia 5 e dia 20: estende 15 e tem folga 15).
--   p_forma = 'pix' | 'manual'  (Pix, "Lançar", "Pagamento por fora")
--     dupla quando o vencimento anterior já cobria a data do pagamento com
--     FOLGA de mais de 20 dias. Por quê 20: a mensalidade cobre 30 dias e o
--     lembrete pede o pagamento a partir de 3 dias antes; pagar com mais de
--     20 dias ainda cobertos quer dizer que o mês atual foi pago há menos de
--     10 dias — quase sempre pagamento repetido. Pix normal (D-3, D0,
--     atrasado) nunca passa de 3 dias de folga.
--   p_forma = 'cartao_mp_conciliar'  (conciliar-cartao-mp, que registra o
--     débito sem saber o vencimento antes/depois)
--     dupla quando OUTRO débito de cartão do MP da mesma conta foi aprovado a
--     menos de 20 dias (o cartão debita 1 vez por mês). Só MP×MP: a
--     migração (MP + Asaas) não entra aqui.
--
-- Não estorna nada (é dinheiro do cliente): registra no diário para o admin.
-- Uma vez por pagamento (não repete o evento).
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.mensalli_checar_cobranca_dupla(uuid, text, text, timestamptz);
CREATE OR REPLACE FUNCTION public.mensalli_checar_cobranca_dupla(
  p_user_id uuid, p_gateway text, p_ref text, p_forma text,
  p_pago_em timestamptz, p_venc_anterior timestamptz, p_venc_novo timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dupla     boolean := false;
  v_obs       text;
  v_outro     text;
  v_sub       text;
  v_primeiro  boolean;
BEGIN
  IF p_forma = 'cartao_asaas' THEN
    IF p_venc_anterior IS NOT NULL AND p_venc_novo IS NOT NULL
       AND p_venc_anterior >= p_venc_novo - interval '5 days' THEN
      v_dupla := true;
      v_obs := 'cobrança do cartão de um mês que já estava pago';
    END IF;
  ELSIF p_forma = 'cartao_mp' THEN
    SELECT q.subscription_id INTO v_sub
    FROM public.pagamentos_mercadopago q WHERE q.payment_id = p_ref LIMIT 1;
    v_primeiro := v_sub IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.pagamentos_mercadopago q
      WHERE q.subscription_id = v_sub AND q.status = 'approved' AND q.payment_id <> p_ref);
    IF v_primeiro THEN
      SELECT 'mercadopago:' || q.payment_id INTO v_outro
      FROM public.pagamentos_mercadopago q
      WHERE q.user_id = p_user_id AND q.status = 'approved' AND q.payment_id <> p_ref
        AND q.subscription_id IS DISTINCT FROM v_sub
        AND coalesce(q.data_aprovacao, q.data_pagamento, q.created_at)
            BETWEEN coalesce(p_pago_em, now()) - interval '20 days' AND coalesce(p_pago_em, now()) + interval '1 day'
      LIMIT 1;
      IF v_outro IS NULL THEN
        SELECT 'asaas:' || s.asaas_payment_id INTO v_outro
        FROM public.pagamentos_saas s
        WHERE s.user_id = p_user_id AND s.status IN ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
          AND coalesce(s.pago_em, s.updated_at)
              BETWEEN coalesce(p_pago_em, now()) - interval '20 days' AND coalesce(p_pago_em, now()) + interval '1 day'
        LIMIT 1;
      END IF;
      IF v_outro IS NOT NULL THEN
        v_dupla := true;
        v_obs := '1º débito de um cartão do MP com outro pagamento há menos de 20 dias';
      END IF;
    ELSE
      -- outro CARTÃO do MP (outra preapproval) debitou a menos de 20 dias
      SELECT 'mercadopago:' || q.payment_id INTO v_outro
      FROM public.pagamentos_mercadopago q
      WHERE q.user_id = p_user_id AND q.status = 'approved' AND q.payment_id <> p_ref
        AND q.subscription_id IS NOT NULL AND q.subscription_id IS DISTINCT FROM v_sub
        AND coalesce(q.data_aprovacao, q.data_pagamento, q.created_at)
            BETWEEN coalesce(p_pago_em, now()) - interval '20 days' AND coalesce(p_pago_em, now()) + interval '1 day'
      LIMIT 1;
      IF v_outro IS NOT NULL
         OR (p_venc_anterior IS NOT NULL AND (
               (p_venc_novo IS NOT NULL AND p_venc_novo < p_venc_anterior + interval '5 days')
               OR p_venc_anterior > coalesce(p_pago_em, now()) + interval '20 days')) THEN
        v_dupla := true;
        v_obs := 'débito do cartão do MP num mês já pago';
      END IF;
    END IF;
  ELSIF p_forma IN ('pix', 'manual') THEN
    IF p_venc_anterior IS NOT NULL
       AND p_venc_anterior > coalesce(p_pago_em, now()) + interval '20 days' THEN
      v_dupla := true;
      v_obs := 'pagamento com o mês já coberto por mais de 20 dias';
    END IF;
  ELSIF p_forma = 'cartao_mp_conciliar' THEN
    SELECT 'mercadopago:' || p.payment_id INTO v_outro
    FROM public.pagamentos_mercadopago p
    WHERE p.user_id = p_user_id AND p.status = 'approved' AND p.subscription_id IS NOT NULL
      AND p.payment_id IS DISTINCT FROM p_ref
      AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at)
          BETWEEN coalesce(p_pago_em, now()) - interval '20 days' AND coalesce(p_pago_em, now()) + interval '20 days'
    LIMIT 1;
    IF v_outro IS NOT NULL THEN
      v_dupla := true;
      v_obs := 'dois débitos de cartão do MP em menos de 20 dias';
    END IF;
  END IF;

  IF NOT v_dupla THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.mensalli_eventos_assinatura e
                 WHERE e.user_id = p_user_id AND e.tipo = 'possivel_cobranca_dupla'
                   AND e.detalhe->>'ref' = p_gateway || ':' || p_ref) THEN
    INSERT INTO public.mensalli_eventos_assinatura (user_id, gateway, tipo, detalhe)
    VALUES (p_user_id, CASE WHEN p_gateway = 'asaas' THEN 'asaas' ELSE 'mercadopago' END,
            'possivel_cobranca_dupla',
            jsonb_build_object('ref', p_gateway || ':' || p_ref, 'forma', p_forma, 'outro', v_outro,
                               'vencimento_anterior', p_venc_anterior, 'vencimento_novo', p_venc_novo,
                               'obs', v_obs || ' — conferir e estornar um'));
  END IF;
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------
-- mensalli_confirmar_pagamento_saas: baixa de uma cobrança do Asaas que o
-- webhook confirmou (status já gravado em pagamentos_saas). Faz tudo numa
-- transação e UMA vez só (renovou_em):
--   1. aplica a tabela paga (mensalli_aplicar_tabela_paga, ignorando este
--      próprio pagamento em "já pagou antes?"). Cartão de conta 2025 paga
--      2025 e continua 2025 — trocar de gateway não muda tabela;
--   2. novo vencimento:
--        Pix:    maior(vencimento atual, data do pagamento) + 30 dias
--                (mesma regra do MP);
--        cartão: maior(vencimento atual, vencimento da cobrança + 1 mês) —
--                quem paga a cobrança de janeiro em dezembro não perde dia;
--   3. usuarios + controle_planos juntos;
--   4. valor diferente do que a conta paga hoje: aceita e anota.
-- Devolve { renovou, plano_vencimento, divergencia }.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mensalli_confirmar_pagamento_saas(p_ambiente text, p_asaas_payment_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pag        public.pagamentos_saas%ROWTYPE;
  v_conta      record;
  v_pago_ts    timestamptz;
  v_novo_venc  timestamptz;
  v_limite     int;
  v_cot        record;
  v_div        text;
  v_dupla      boolean := false;
BEGIN
  SELECT * INTO v_pag FROM public.pagamentos_saas
  WHERE ambiente = p_ambiente AND asaas_payment_id = p_asaas_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pagamento % não registrado', p_asaas_payment_id;
  END IF;
  IF v_pag.status NOT IN ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH') THEN
    RETURN jsonb_build_object('renovou', false, 'motivo', 'nao_pago');
  END IF;
  IF v_pag.renovou_em IS NOT NULL THEN
    RETURN jsonb_build_object('renovou', false, 'motivo', 'ja_renovado');
  END IF;

  SELECT u.id, u.plano_vencimento INTO v_conta FROM public.usuarios u WHERE u.id = v_pag.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conta não encontrada';
  END IF;

  -- tabela vazia (aviso sem referência e cotação indisponível) = o banco decide
  PERFORM public.mensalli_aplicar_tabela_paga(v_pag.user_id, v_pag.plano, v_pag.tabela_preco, v_pag.asaas_payment_id);

  v_pago_ts := coalesce(v_pag.pago_em, now());
  IF v_pag.forma = 'cartao' AND v_pag.vencimento IS NOT NULL THEN
    v_novo_venc := greatest(
      coalesce(v_conta.plano_vencimento, '-infinity'::timestamptz),
      ((v_pag.vencimento + interval '1 month')::date::timestamp + time '12:00') AT TIME ZONE 'America/Sao_Paulo');
  ELSE
    v_novo_venc := greatest(coalesce(v_conta.plano_vencimento, v_pago_ts), v_pago_ts) + interval '30 days';
  END IF;

  v_limite := CASE v_pag.plano WHEN 'starter' THEN 200 WHEN 'pro' THEN 600 WHEN 'premium' THEN 3000 END;

  UPDATE public.usuarios
     SET plano_pago = true,
         plano = v_pag.plano,
         limite_mensal = v_limite,
         plano_vencimento = v_novo_venc,
         virou_pagante_em = coalesce(virou_pagante_em, v_pago_ts),
         cancelado_em = NULL,
         cancelado_motivo = NULL,
         updated_at = now()
   WHERE id = v_pag.user_id;

  UPDATE public.controle_planos
     SET plano = v_pag.plano, limite_mensal = v_limite, status = 'ativo', updated_at = now()
   WHERE user_id = v_pag.user_id;

  -- Divergência: o valor pago é diferente do que a conta paga hoje por este plano
  SELECT * INTO v_cot FROM public.mensalli_cotacao_interna(v_pag.user_id, v_pag.plano, v_pag.asaas_payment_id);
  IF v_cot.valor IS NOT NULL AND abs(v_pag.valor - v_cot.valor) >= 0.01 THEN
    v_div := 'valor_diferente_da_tabela';
  END IF;

  -- Cobrança dupla pela cobertura (cartão: estendeu? Pix: o mês já estava pago?)
  -- Cobrança da assinatura (cartão, ou cartão paga por Pix): competência pelo
  -- vencimento da cobrança. Pix avulso: folga sobre a data do pagamento.
  v_dupla := public.mensalli_checar_cobranca_dupla(
    v_pag.user_id, 'asaas', v_pag.asaas_payment_id,
    CASE WHEN v_pag.forma = 'cartao' AND v_pag.vencimento IS NOT NULL THEN 'cartao_asaas' ELSE 'pix' END,
    v_pago_ts, v_conta.plano_vencimento,
    CASE WHEN v_pag.forma = 'cartao' AND v_pag.vencimento IS NOT NULL
         THEN ((v_pag.vencimento + interval '1 month')::date::timestamp + time '12:00') AT TIME ZONE 'America/Sao_Paulo'
         ELSE v_novo_venc END);

  UPDATE public.pagamentos_saas
     SET renovou_em = now(), updated_at = now(),
         tabela_preco = coalesce(tabela_preco,
                                 (SELECT a.tabela_preco FROM public.mensalli_assinatura a WHERE a.user_id = v_pag.user_id)),
         metadata = metadata || jsonb_build_object('plano_vencimento_novo', v_novo_venc)
                  || CASE WHEN v_div IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
                       'divergencia', v_div, 'valor_tabela_conta', v_cot.valor, 'tabela_conta', v_cot.tabela) END
                  || CASE WHEN v_dupla THEN jsonb_build_object('possivel_cobranca_dupla', true) ELSE '{}'::jsonb END
   WHERE id = v_pag.id;

  RETURN jsonb_build_object('renovou', true, 'plano_vencimento', v_novo_venc, 'divergencia', v_div,
                            'possivel_cobranca_dupla', v_dupla);
END;
$$;


-- ------------------------------------------------------------
-- 7) CORREÇÃO DO CANCELAMENTO
--    Antes: cancelar a cobrança automática (cartão MP) desligava a conta na
--    hora (plano_pago = false), mesmo com o mês pago ou outra assinatura
--    ativa — caso PERSONAL FIGHT TRAINER, e em janeiro derrubaria todos os
--    cartões migrados para o Asaas.
--    Agora: cancelar a renovação NÃO tira o acesso nem muda a tabela. A conta
--    segue paga até plano_vencimento e só deixa de ser paga pelo caminho
--    normal de inadimplência. Só registra no diário.
--    Chamada por: cancel-subscription e mercadopago-webhook (cancelled).
--    Os caminhos do Asaas registram o próprio evento e também não desligam.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.desativar_assinatura_usuario(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  INSERT INTO public.mensalli_eventos_assinatura (user_id, gateway, tipo, detalhe)
  VALUES (p_user_id, 'mercadopago', 'renovacao_cancelada',
          jsonb_build_object('obs', 'acesso mantido até o vencimento; tabela não muda'));
END;
$function$;


-- ------------------------------------------------------------
-- 7b) ativar_assinatura_usuario NÃO ENCURTA MAIS O VENCIMENTO
--     Antes: plano_vencimento = now() + 30 dias, mesmo quando o vencimento
--     atual era mais longe (quem tinha dias pagos perdia). Agora:
--     maior(vencimento atual, agora + 30 dias). Nunca encurta, e chamar duas
--     vezes NÃO soma de novo: toda assinatura nova do MP chama esta função
--     na autorização e de novo no 1º débito (minutos depois) — as duas dão
--     "agora + 30". Renovação do MP alguns dias antes do vencimento volta a
--     dar "débito + 30", como sempre foi (o MP está saindo). Mesma assinatura, mesmo
--     SECURITY DEFINER, agora com search_path fixo (public), permissões
--     mantidas (CREATE OR REPLACE não mexe nelas; hoje: só service_role).
--     Chamadores (todos renovam por cobrança aprovada): mercadopago-webhook
--     (1ª autorização da preapproval, cobrança recorrente pelos dois avisos)
--     e confirmar-assinatura-cartao (1ª autorização). Lançar e conciliar-
--     cartao-mp calculam o vencimento sozinhos (não usam esta função).
--     Cobrança dupla do MP: forma 'cartao_mp' em mensalli_checar_cobranca_dupla.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ativar_assinatura_usuario(p_user_id uuid, p_plano text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
declare
  v_limite_mensal integer;
  v_vencimento    timestamptz;
begin
  case p_plano
    when 'premium'    then v_limite_mensal := 3000;
    when 'pro'        then v_limite_mensal := 600;
    when 'enterprise' then v_limite_mensal := -1;
    else                   v_limite_mensal := 200;   -- starter
  end case;

  select greatest(coalesce(u.plano_vencimento, now()), now() + interval '30 days')
    into v_vencimento
    from usuarios u where u.id = p_user_id;

  update usuarios
     set plano_pago        = true,
         plano             = p_plano,
         limite_mensal     = v_limite_mensal,
         plano_vencimento  = coalesce(v_vencimento, now() + interval '30 days'),
         virou_pagante_em  = coalesce(virou_pagante_em, now()),
         cancelado_em      = null,
         cancelado_motivo  = null,
         updated_at        = now()
   where id = p_user_id;

  update controle_planos
     set plano         = p_plano,
         limite_mensal = v_limite_mensal,
         status        = 'ativo',
         updated_at    = now()
   where user_id = p_user_id;

  raise notice 'Assinatura ativada: user_id=%, plano=%, limite=%, vencimento=%',
    p_user_id, p_plano, v_limite_mensal, v_vencimento;
end;
$function$;


-- Permissões
REVOKE ALL ON FUNCTION public.mensalli_gateway(uuid)                         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mensalli_registrar_evento(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.meu_gateway_mensalli()                         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mensalli_confirmar_pagamento_saas(text, text)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.desativar_assinatura_usuario(uuid)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mensalli_checar_cobranca_dupla(uuid, text, text, text, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mensalli_gateway(uuid)                         TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_registrar_evento(uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.meu_gateway_mensalli()                         TO authenticated;
GRANT EXECUTE ON FUNCTION public.mensalli_confirmar_pagamento_saas(text, text)  TO service_role;
GRANT EXECUTE ON FUNCTION public.desativar_assinatura_usuario(uuid)             TO service_role;
GRANT EXECUTE ON FUNCTION public.mensalli_checar_cobranca_dupla(uuid, text, text, text, timestamptz, timestamptz, timestamptz) TO service_role;


-- ------------------------------------------------------------
-- 8) Cron de hora em hora (minuto 50): asaas-mensalli-sincronizar
--    - cancela o cartão do MP de quem já está no Asaas (sem dupla cobrança);
--    - depois do D+4, ajusta o valor da assinatura do Asaas para a tabela nova.
--    Sem assinatura no Asaas ele não faz nada, por isso já nasce ligado.
--    Só cria se não existir.
-- ------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'asaas-mensalli-sincronizar') THEN
    PERFORM cron.schedule(
      'asaas-mensalli-sincronizar',
      '50 * * * *',
      $cmd$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/asaas-mensalli-sincronizar',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
      );
      $cmd$
    );
  END IF;
END $$;


-- ------------------------------------------------------------
-- 9) View do lembrete de WhatsApp (cron cobranca-saas) — VERSÃO FINAL
--
--    Mora SÓ aqui (saiu de sql-precos-duas-tabelas.sql em 01/12/2026).
--    Mesmas 14 colunas, mesma ordem. O que já estava em produção continua:
--      - valor pela cotação da conta; cortesia fora; trava pode_ver_painel_admin();
--      - cartão do MP (com lembrete_cartao_ativo): cartao_d3 6 dias antes do
--        vencimento (débito = vencimento − 3) e cartao_falhou 2 dias antes.
--    'aguardando_cartao' NÃO conta como cartão: a pessoa ainda não pôs o
--    cartão, então recebe os lembretes de Pix — e o Pix dela paga a MESMA 1ª
--    cobrança da assinatura (assinatura-asaas-pagar), sem risco de dupla.
--    NOVO — cartão do Asaas (assinatura 'ativa'): o Asaas debita NO
--    vencimento da conta (o vencimento é a data da próxima cobrança). Então:
--      cartao_d3 = 3 dias antes; cartao_falhou = 1 dia depois, se não renovou;
--      nada de venc_d3 / venc_hoje. venc_vencido (3 dias depois) vale p/ todos.
--    Quem tem cartão nos dois (durante a troca) segue a regra do Asaas.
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
  cartao_asaas AS (
    -- valor = o que o Asaas vai cobrar (inclui troca de plano já agendada)
    SELECT DISTINCT ON (s.user_id) s.user_id, s.valor
    FROM public.mensalli_asaas_assinaturas s
    WHERE s.status = 'ativa'
    ORDER BY s.user_id, s.updated_at DESC
  ),
  base AS (
    SELECT
      u.id AS usuario_id,
      COALESCE(NULLIF(TRIM(BOTH FROM u.nome_completo), ''), NULLIF(TRIM(BOTH FROM u.nome_empresa), ''), u.email) AS nome_cliente,
      u.telefone,
      u.plano,
      ((u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo'))::date AS data_vencimento,
      (((u.plano_vencimento AT TIME ZONE 'America/Sao_Paulo'))::date
         - ((now() AT TIME ZONE 'America/Sao_Paulo'))::date) AS dias_para_vencer,
      (cm.user_id IS NOT NULL) AS cartao_mp,
      (ca.user_id IS NOT NULL) AS cartao_asaas,
      ca.valor AS valor_cartao_asaas
    FROM public.usuarios u
    LEFT JOIN cartao_mp cm ON cm.user_id = u.id
    LEFT JOIN cartao_asaas ca ON ca.user_id = u.id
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
        -- Cartão do Asaas: débito no próprio vencimento
        WHEN b.cartao_asaas AND b.dias_para_vencer = 3  THEN 'cartao_d3'
        WHEN b.cartao_asaas AND b.dias_para_vencer = -1 THEN 'cartao_falhou'
        WHEN b.cartao_asaas AND b.dias_para_vencer = 0  THEN NULL
        -- Cartão do MP: débito = vencimento − 3 (tolerância do conciliar-cartao-mp)
        WHEN b.cartao_mp AND b.dias_para_vencer = 6 THEN 'cartao_d3'
        WHEN b.cartao_mp AND b.dias_para_vencer = 2 THEN 'cartao_falhou'
        WHEN b.cartao_mp AND b.dias_para_vencer IN (3, 0) THEN NULL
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
    -- Cartão do Asaas: o valor da assinatura (o que vai ser debitado);
    -- senão, a cotação da conta.
    coalesce(CASE WHEN m.cartao_asaas THEN m.valor_cartao_asaas END, c.valor, 0) AS valor,
    m.data_vencimento,
    m.dias_para_vencer,
    GREATEST(m.dias_para_vencer, 0)  AS dias,
    GREATEST(-m.dias_para_vencer, 0) AS dias_atraso,
    (m.cartao_mp OR m.cartao_asaas)  AS cartao,
    CASE WHEN m.cartao_asaas THEN m.data_vencimento
         WHEN m.cartao_mp    THEN m.data_vencimento - 3 END AS data_cobranca,
    c.tabela                         AS tabela_preco,
    (SELECT pp.preco FROM public.planos_precos pp, cfg
      WHERE pp.tabela = cfg.tabela_nova AND pp.plano = c.plano) AS valor_novo
  FROM marcos m
  LEFT JOIN LATERAL public.mensalli_cotacao_ou_nulo(m.usuario_id) c ON true
  WHERE m.bucket IS NOT NULL
) alvos
-- Trava das views definer (ver sql-seguranca-view-*)
WHERE (SELECT pode_ver_painel_admin());


-- ------------------------------------------------------------
-- 11) CHURN POR DATA (regra simplificada pelo dono, 01/12/2026)
--     Nenhuma regra ligada a cartão. Regra única:
--       conta paga (plano_pago), NÃO cortesia, vencida há mais de
--       churn_dias_apos_vencimento (15) dias, SEM pagamento aprovado depois
--       do vencimento (MP ou Asaas; olha a partir de 5 dias antes do
--       vencimento, para pegar pagamento que caiu mas não renovou)
--       → plano_pago = false, cancelado_em = vencimento,
--         cancelado_motivo = 'vencida_sem_pagamento'.
--
--     Por que sem exceção de cartão vivo: marcar não tira acesso nenhum (o
--     acesso já acabou no vencimento) e um pagamento depois desfaz a marca —
--     todos os caminhos de pagamento (webhook MP, conciliar-cartao-mp, baixa
--     do Asaas, "Pagamento por fora", "Lançar") gravam plano_pago = true,
--     cancelado_em = NULL, cancelado_motivo = NULL. Se o cartão ainda cair
--     depois de 15 dias, a conta volta sozinha. Com exceção de cartão, conta
--     com cartão do MP morto mas ainda "authorized" ficaria inadimplente para
--     sempre — o problema que esta regra resolve.
--
--     Não muda tabela_preco nem preço. Nunca age antes do vencimento.
--     Cortesia nunca é marcada.
--
--     ATENÇÃO — contas que pagam POR FORA (chave Pix do dono: Piratasfc,
--     Xtremeprofight, Torpedo, Renata Gehlen): o sistema só vê o pagamento
--     delas pelo botão "Pagamento por fora" em /admin/assinaturas. Sem esse
--     registro, 15 dias depois do vencimento elas viram churn (e voltam
--     assim que o pagamento for registrado). Em 01/12/2026 a simulação pegaria
--     só a Renata Gehlen (vencida em 15/11): registrar o pagamento dela antes
--     de ligar o cron, ou aceitar e registrar depois.
--
--     O cron nasce DESLIGADO: rode a simulação, confira e ligue.
--       SELECT * FROM mensalli_marcar_churn_cancelados(true);   -- não grava
--       SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'churn-vencida-sem-pagamento'), active := true);
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mensalli_marcar_churn_cancelados(p_simular boolean DEFAULT false)
RETURNS TABLE (user_id uuid, nome text, vencimento date, acao text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dias int;
  r      record;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Apenas admin ou cron';
  END IF;
  SELECT coalesce(max(c.churn_dias_apos_vencimento), 15) INTO v_dias
  FROM public.mensalli_cobranca_saas_config c WHERE c.id = true;

  FOR r IN
    SELECT u.id AS uid,
           coalesce(nullif(trim(u.nome_empresa), ''), nullif(trim(u.nome_completo), ''), u.email) AS nome_conta,
           u.plano_vencimento AS venc_ts
    FROM public.usuarios u
    LEFT JOIN public.mensalli_assinatura a ON a.user_id = u.id
    WHERE u.plano_pago = true
      AND u.cancelado_em IS NULL
      AND u.role IS DISTINCT FROM 'admin'
      AND NOT coalesce(a.cortesia, false)
      AND u.plano_vencimento IS NOT NULL
      AND u.plano_vencimento < now() - make_interval(days => v_dias)
      -- sem pagamento aprovado depois do vencimento (nem um que caiu e não renovou)
      AND NOT EXISTS (SELECT 1 FROM public.pagamentos_mercadopago p
                      WHERE p.user_id = u.id AND p.status = 'approved'
                        AND coalesce(p.data_aprovacao, p.data_pagamento, p.created_at) >= u.plano_vencimento - interval '5 days')
      AND NOT EXISTS (SELECT 1 FROM public.pagamentos_saas s
                      WHERE s.user_id = u.id AND s.status IN ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH')
                        AND coalesce(s.pago_em, s.updated_at) >= u.plano_vencimento - interval '5 days')
  LOOP
    user_id := r.uid; nome := r.nome_conta;
    vencimento := (r.venc_ts AT TIME ZONE 'America/Sao_Paulo')::date;
    IF p_simular THEN
      acao := 'marcaria_churn';
    ELSE
      UPDATE public.usuarios
         SET plano_pago = false,
             cancelado_em = r.venc_ts,
             cancelado_motivo = 'vencida_sem_pagamento',
             updated_at = now()
       WHERE id = r.uid AND plano_pago = true AND cancelado_em IS NULL;
      INSERT INTO public.mensalli_eventos_assinatura (user_id, gateway, tipo, detalhe)
      VALUES (r.uid, 'mercadopago', 'churn_marcado',
              jsonb_build_object('vencimento', vencimento, 'dias', v_dias,
                                 'obs', 'vencida sem pagamento; volta sozinha se pagar'));
      acao := 'churn_marcado';
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.mensalli_marcar_churn_cancelados(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mensalli_marcar_churn_cancelados(boolean) TO authenticated, service_role;

-- Cron diário 8h40 de Brasília (11h40 UTC). Nasce DESLIGADO; só cria se não existir.
DO $$
DECLARE
  v_job bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'churn-vencida-sem-pagamento') THEN
    v_job := cron.schedule(
      'churn-vencida-sem-pagamento',
      '40 11 * * *',
      'SELECT count(*) FROM public.mensalli_marcar_churn_cancelados(false)'
    );
    PERFORM cron.alter_job(v_job, active := false);
  END IF;
END $$;


-- Conferência
SELECT 'tabela' AS item, t AS detalhe, (to_regclass('public.' || t) IS NOT NULL)::text AS ok
FROM unnest(ARRAY['mensalli_asaas_clientes', 'mensalli_asaas_assinaturas', 'pagamentos_saas', 'mensalli_eventos_assinatura']) t
UNION ALL
SELECT 'config', 'asaas_ativo / contas_teste', asaas_ativo::text || ' / ' || cardinality(asaas_contas_teste)::text
FROM public.mensalli_cobranca_saas_config
UNION ALL
SELECT 'cron', jobname, CASE WHEN active THEN 'LIGADO' ELSE 'desligado' END
FROM cron.job WHERE jobname IN ('asaas-mensalli-sincronizar', 'churn-vencida-sem-pagamento')
UNION ALL
SELECT 'churn (simulação)', nome, acao FROM public.mensalli_marcar_churn_cancelados(true)
UNION ALL
SELECT 'lembretes de hoje', bucket || ' · ' || nome_cliente, valor::text FROM public.vw_mensalli_cobranca_saas;
