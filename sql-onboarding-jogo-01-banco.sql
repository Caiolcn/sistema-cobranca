-- =============================================================================
-- Onboarding estilo jogo — ETAPA 1: banco
-- Plano completo: tarefa "Onboarding estilo jogo (7 telas + prêmio de 7 dias
-- de teste)" do Planejamento (aba Desenvolvimento), revisto em 15/12/2026.
--
-- Sem regra de aluno de teste (decisão do dono, 15/12): na tela 1 a pessoa se
-- cadastra como aluno comum com o próprio número e apaga depois, se quiser.
--
-- 1. Estado do onboarding em usuarios:
--    onboarding_jogo_passo (0 a 6, a tela grava), onboarding_jogo_pulou_em,
--    onboarding_faixa_alunos (resposta da tela 0), onboarding_aluno_id (o
--    aluno da tela 1, para onde vai o teste) e onboarding_premio_em (só o
--    servidor grava; entra na proteção de proteger_campos_cobranca).
-- 2. onboarding_eventos: tela vista / concluída (a tela grava) e o que só o
--    servidor grava: tentativa e envio do teste, prêmio, mensagem de conexão.
-- 3. Teste pela master (tela 4): onboarding_reservar_teste() e
--    onboarding_registrar_teste(), só para a edge function (service_role).
--    3 tentativas por conta NO TOTAL, sempre para o número atual do aluno.
--    Só conta criada depois do lançamento (constante c_lancamento: trocar no
--    dia da virada); conta antiga recebe 'conta_antiga'.
-- 4. Prêmio: 4 condições — 1 aluno + chave Pix + teste enviado pela master +
--    WhatsApp conectado. Fim do teste = maior entre (criação + 7 dias) e
--    (agora + 2 dias), nunca menor que o fim atual. Vale com o teste vencido:
--    grava trial_ativo = true junto, para a régua voltar a sair.
--    Uma vez por conta; recusa conta que já pagou ou foi cancelada.
--    Sai sozinho quando o WhatsApp conecta ou quando o teste é enviado
--    (triggers), e a tela também pode pedir (resgatar_premio_onboarding).
-- 5. onboarding_status(): o que a tela e o checklist leem (condições, quantos
--    passos faltam, tentativas do teste, prêmio).
--
-- DECISÕES PENDENTES DO DONO (fora desta etapa, nada feito aqui):
--  a) A conta pode gravar mensallizap.conectado = true pela API e forjar a
--     condição do WhatsApp. Ganho: +4 dias, uma vez.
--  b) O teste vai para o telefone do aluno da tela 1, que a conta edita à
--     vontade: até 3 mensagens da master por conta para qualquer número.
--     Alternativa: aceitar só usuarios.telefone.
--  c) Não há teto de eventos de navegação por hora.
--
-- Não mexe em devedores, na régua, na fila nem nas views. Rodar inteiro no
-- SQL Editor.
-- =============================================================================

BEGIN;

-- 1. Estado do onboarding ------------------------------------------------------
ALTER TABLE public.usuarios
  ADD COLUMN IF NOT EXISTS onboarding_jogo_passo smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS onboarding_jogo_pulou_em timestamptz,
  ADD COLUMN IF NOT EXISTS onboarding_faixa_alunos text,
  ADD COLUMN IF NOT EXISTS onboarding_aluno_id uuid REFERENCES public.devedores(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS onboarding_premio_em timestamptz;

ALTER TABLE public.usuarios DROP CONSTRAINT IF EXISTS usuarios_onboarding_jogo_passo_chk;
ALTER TABLE public.usuarios
  ADD CONSTRAINT usuarios_onboarding_jogo_passo_chk CHECK (onboarding_jogo_passo BETWEEN 0 AND 6);
ALTER TABLE public.usuarios DROP CONSTRAINT IF EXISTS usuarios_onboarding_faixa_alunos_chk;
ALTER TABLE public.usuarios
  ADD CONSTRAINT usuarios_onboarding_faixa_alunos_chk
  CHECK (onboarding_faixa_alunos IS NULL OR onboarding_faixa_alunos IN ('ate_20', '21_50', '51_150', 'mais_150'));

COMMENT ON COLUMN public.usuarios.onboarding_jogo_passo IS
  'Onboarding: última tela concluída (0 = não começou ... 6 = terminou). A tela grava.';
COMMENT ON COLUMN public.usuarios.onboarding_faixa_alunos IS
  'Resposta da tela 0: ate_20 | 21_50 | 51_150 | mais_150. Acima de 50 entra na lista de prioridade do admin.';
COMMENT ON COLUMN public.usuarios.onboarding_aluno_id IS
  'Aluno cadastrado na tela 1. O teste da master vai para o telefone ATUAL dele.';
COMMENT ON COLUMN public.usuarios.onboarding_premio_em IS
  'Quando o prêmio do onboarding foi dado. Só o servidor grava.';

-- Índice para a lista de prioridade do admin (etapa 4) e para o marco de
-- conexão do trial-avisos: só contas que ainda não ganharam o prêmio.
CREATE INDEX IF NOT EXISTS usuarios_onboarding_sem_premio_idx
  ON public.usuarios (created_at)
  WHERE onboarding_premio_em IS NULL;

-- proteger_campos_cobranca: igual à de produção + onboarding_premio_em
-- + passagem para resgatar_premio_onboarding (variável local da transação,
-- que o cliente não consegue ligar pela API).
CREATE OR REPLACE FUNCTION public.proteger_campos_cobranca()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_autorizado boolean;
BEGIN
  -- service_role e conexões sem JWT (pg_cron) são o caminho legítimo das edge
  -- functions e das RPCs de assinatura. is_admin() é o /admin.
  v_autorizado := (auth.uid() IS NULL)
               OR (auth.role() = 'service_role')
               OR is_admin();

  IF v_autorizado THEN
    RETURN NEW;
  END IF;

  -- Prêmio do onboarding: só trial_fim, trial_ativo e onboarding_premio_em,
  -- só dentro de premio_onboarding_aplicar(). O resto continua protegido.
  -- trial_ativo fica liberado porque o teste vencido precisa voltar a true
  -- (a régua, como a vw_parcelas_3dias_depois, exige trial_ativo = true).
  IF current_setting('mensalli.premio_onboarding', true) = 'on' THEN
    NEW.plano_pago       := OLD.plano_pago;
    NEW.plano_vencimento := OLD.plano_vencimento;
    NEW.virou_pagante_em := OLD.virou_pagante_em;
    NEW.cancelado_em     := OLD.cancelado_em;
    NEW.plano            := OLD.plano;
    NEW.limite_mensal    := OLD.limite_mensal;
    NEW.status_conta     := OLD.status_conta;
    RETURN NEW;
  END IF;

  -- Reverte em silêncio, igual proteger_role_admin. Levantar exceção aqui
  -- derrubaria o upsert do cadastro (Signup.js) e do perfil (PerfilUsuario.js),
  -- que mandam esses campos sem querer mudar nada.
  NEW.plano_pago       := OLD.plano_pago;
  NEW.plano_vencimento := OLD.plano_vencimento;
  NEW.virou_pagante_em := OLD.virou_pagante_em;
  NEW.cancelado_em     := OLD.cancelado_em;
  NEW.trial_fim        := OLD.trial_fim;
  NEW.trial_ativo      := OLD.trial_ativo;
  -- S8 parte 2: plano e limite só pelo admin ou pelo servidor
  NEW.plano            := OLD.plano;
  NEW.limite_mensal    := OLD.limite_mensal;
  NEW.status_conta     := OLD.status_conta;
  -- Onboarding: prêmio só pelo servidor
  NEW.onboarding_premio_em := OLD.onboarding_premio_em;

  RETURN NEW;
END;
$function$;

-- usuarios_proteger_insert: igual à de produção + onboarding_premio_em nulo
CREATE OR REPLACE FUNCTION public.usuarios_proteger_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
begin
  -- Servidor (handle_new_user roda sem JWT; edge functions com service_role)
  -- e admin passam direto.
  if auth.uid() is null or auth.role() = 'service_role' or public.is_admin() then
    return new;
  end if;

  new.role             := 'user';
  new.plano_pago       := false;
  new.plano_vencimento := null;
  new.virou_pagante_em := null;
  new.cancelado_em     := null;
  new.trial_ativo      := true;
  new.trial_fim        := now() + interval '3 days';
  new.plano            := 'pro';
  new.limite_mensal    := 600;
  new.status_conta     := 'ativo';
  new.onboarding_premio_em := null;
  new.email            := coalesce((select u.email from auth.users u where u.id = new.id), new.email);
  return new;
end;
$function$;

-- 2. Eventos -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.onboarding_eventos (
  id        bigserial PRIMARY KEY,
  user_id   uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  tipo      text NOT NULL,
  tela      smallint,
  dados     jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_eventos_tela_chk CHECK (tela IS NULL OR tela BETWEEN 0 AND 6),
  CONSTRAINT onboarding_eventos_tipo_chk CHECK (tipo IN (
    -- a tela grava
    'tela_vista', 'tela_concluida', 'pulou', 'teste_chegou', 'teste_nao_chegou',
    -- só o servidor grava
    'teste_tentativa', 'teste_enviado', 'premio_concedido', 'msg_sem_conexao'
  )),
  CONSTRAINT onboarding_eventos_dados_chk CHECK (pg_column_size(dados) <= 2000)
);

COMMENT ON TABLE public.onboarding_eventos IS
  'Onboarding estilo jogo: onde as pessoas param, tentativas do teste pela master, prêmio e mensagem de conexão.';

CREATE INDEX IF NOT EXISTS onboarding_eventos_user_tipo_idx
  ON public.onboarding_eventos (user_id, tipo, criado_em);

-- Uma vez por conta: envio do teste (o 1º que deu certo), prêmio e mensagem
-- de conexão. O índice é a trava final contra corrida.
CREATE UNIQUE INDEX IF NOT EXISTS onboarding_eventos_unico_idx
  ON public.onboarding_eventos (user_id, tipo)
  WHERE tipo IN ('teste_enviado', 'premio_concedido', 'msg_sem_conexao');

ALTER TABLE public.onboarding_eventos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS onboarding_eventos_select ON public.onboarding_eventos;
CREATE POLICY onboarding_eventos_select ON public.onboarding_eventos
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR is_admin());

-- A tela só grava eventos de navegação da própria conta. Tentativa, envio,
-- prêmio e mensagem só o servidor grava (service_role passa por fora da RLS).
DROP POLICY IF EXISTS onboarding_eventos_insert ON public.onboarding_eventos;
CREATE POLICY onboarding_eventos_insert ON public.onboarding_eventos
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND tipo IN ('tela_vista', 'tela_concluida', 'pulou', 'teste_chegou', 'teste_nao_chegou')
  );

-- Sem UPDATE e sem DELETE para quem está logado: o histórico não muda.
REVOKE UPDATE, DELETE, TRUNCATE ON public.onboarding_eventos FROM anon, authenticated;
REVOKE ALL ON public.onboarding_eventos FROM anon;
GRANT SELECT, INSERT ON public.onboarding_eventos TO authenticated;
GRANT USAGE ON SEQUENCE public.onboarding_eventos_id_seq TO authenticated;

-- 3. Condições (núcleo, sem GRANT) ------------------------------------------------
-- Uma regra só para o prêmio, o checklist e a tela 4.
CREATE OR REPLACE FUNCTION public.onboarding_condicoes(p_uid uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'aluno', EXISTS (
      SELECT 1 FROM devedores d
       WHERE d.user_id = p_uid
         AND d.lixo IS NOT TRUE
         AND d.experimental IS NOT TRUE),
    'pix', EXISTS (
      SELECT 1 FROM usuarios u
       WHERE u.id = p_uid AND length(btrim(coalesce(u.chave_pix, ''))) > 0),
    'teste', EXISTS (
      SELECT 1 FROM onboarding_eventos e
       WHERE e.user_id = p_uid AND e.tipo = 'teste_enviado'),
    'whatsapp', EXISTS (
      SELECT 1 FROM mensallizap m
       WHERE m.user_id = p_uid AND m.conectado IS TRUE)
  );
$function$;

-- 4. Prêmio --------------------------------------------------------------------
-- Devolve {ok, motivo, trial_fim, trial_fim_antes}. motivo quando ok = false:
--   sem_login | sem_permissao | conta_nao_encontrada | ja_premiado |
--   conta_paga | conta_cancelada | faltam_passos (com faltam: [...])
-- A tela diz "mais 4 dias" só quando trial_fim - trial_fim_antes for 4 dias.
CREATE OR REPLACE FUNCTION public.premio_onboarding_aplicar(p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_u      record;
  v_c      jsonb;
  v_faltam text[];
  v_fim    timestamptz;
BEGIN
  SELECT id, created_at, trial_fim, plano_pago, virou_pagante_em, cancelado_em, onboarding_premio_em
    INTO v_u
    FROM usuarios
   WHERE id = p_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_nao_encontrada');
  END IF;
  IF v_u.onboarding_premio_em IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'ja_premiado', 'trial_fim', v_u.trial_fim);
  END IF;
  IF v_u.plano_pago IS TRUE OR v_u.virou_pagante_em IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_paga');
  END IF;
  IF v_u.cancelado_em IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_cancelada');
  END IF;

  v_c := public.onboarding_condicoes(p_uid);
  SELECT coalesce(array_agg(k ORDER BY k), '{}') INTO v_faltam
    FROM jsonb_each(v_c) AS t(k, v)
   WHERE v = 'false'::jsonb;

  IF cardinality(v_faltam) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'faltam_passos', 'faltam', to_jsonb(v_faltam));
  END IF;

  -- Teste vencido também ganha: reabre até a nova data.
  v_fim := GREATEST(v_u.created_at + interval '7 days',
                    now() + interval '2 days',
                    coalesce(v_u.trial_fim, now()));

  PERFORM set_config('mensalli.premio_onboarding', 'on', true);
  UPDATE usuarios
     SET trial_fim = v_fim,
         trial_ativo = true,
         onboarding_premio_em = now()
   WHERE id = p_uid;
  PERFORM set_config('mensalli.premio_onboarding', '', true);

  INSERT INTO onboarding_eventos (user_id, tipo, dados)
  VALUES (p_uid, 'premio_concedido',
          jsonb_build_object('trial_fim_antes', v_u.trial_fim, 'trial_fim', v_fim))
  ON CONFLICT (user_id, tipo)
    WHERE tipo IN ('teste_enviado', 'premio_concedido', 'msg_sem_conexao')
    DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'trial_fim', v_fim, 'trial_fim_antes', v_u.trial_fim);
END;
$function$;

-- Tela: a própria conta logada (tela 6 e checklist).
CREATE OR REPLACE FUNCTION public.resgatar_premio_onboarding()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_login');
  END IF;
  RETURN public.premio_onboarding_aplicar(auth.uid());
END;
$function$;

-- Dono / servidor: confere de novo uma conta (mesmas 4 condições).
CREATE OR REPLACE FUNCTION public.conceder_premio_onboarding(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT ((auth.uid() IS NULL) OR (auth.role() = 'service_role') OR is_admin()) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_permissao');
  END IF;
  RETURN public.premio_onboarding_aplicar(p_user_id);
END;
$function$;

-- Prêmio automático: quando o WhatsApp conecta e quando o teste é enviado.
-- Nunca derruba quem disparou (webhook da Evolution, tela de conexão, edge
-- function do teste): qualquer erro vira só um aviso no log do banco.
CREATE OR REPLACE FUNCTION public.onboarding_tentar_premio()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Filtro SEM trava: reconexão de conta que nunca mandou o teste pela master
  -- (quase todas) sai aqui, sem tocar no FOR UPDATE de usuarios. Só conta do
  -- onboarding novo, ainda sem prêmio, chega em premio_onboarding_aplicar.
  IF NOT EXISTS (SELECT 1 FROM onboarding_eventos e
                  WHERE e.user_id = NEW.user_id AND e.tipo = 'teste_enviado') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM usuarios u
              WHERE u.id = NEW.user_id AND u.onboarding_premio_em IS NULL) THEN
    BEGIN
      PERFORM public.premio_onboarding_aplicar(NEW.user_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'onboarding_tentar_premio %: %', NEW.user_id, SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$function$;

-- Só quando conectado muda de fato (o whatsapp-bot regrava conectado = true
-- em toda reconexão; sem o OLD IS DISTINCT FROM a trigger rodaria em todas).
DROP TRIGGER IF EXISTS onboarding_premio_ao_conectar ON public.mensallizap;
DROP TRIGGER IF EXISTS onboarding_premio_ao_conectar_ins ON public.mensallizap;
DROP TRIGGER IF EXISTS onboarding_premio_ao_conectar_upd ON public.mensallizap;
CREATE TRIGGER onboarding_premio_ao_conectar_ins
  AFTER INSERT ON public.mensallizap
  FOR EACH ROW
  WHEN (NEW.conectado IS TRUE)
  EXECUTE FUNCTION public.onboarding_tentar_premio();
CREATE TRIGGER onboarding_premio_ao_conectar_upd
  AFTER UPDATE OF conectado ON public.mensallizap
  FOR EACH ROW
  WHEN (NEW.conectado IS TRUE AND OLD.conectado IS DISTINCT FROM NEW.conectado)
  EXECUTE FUNCTION public.onboarding_tentar_premio();

DROP TRIGGER IF EXISTS onboarding_premio_ao_enviar_teste ON public.onboarding_eventos;
CREATE TRIGGER onboarding_premio_ao_enviar_teste
  AFTER INSERT ON public.onboarding_eventos
  FOR EACH ROW
  WHEN (NEW.tipo = 'teste_enviado')
  EXECUTE FUNCTION public.onboarding_tentar_premio();

-- 5. Teste pela master (tela 4) --------------------------------------------------
-- A edge function (service_role) chama reservar antes de mandar e registrar
-- depois. Reservar trava a linha da conta: dois cliques ao mesmo tempo contam
-- como duas tentativas, nunca passam de 3.
-- Devolve {ok, motivo, tentativa_id, telefone, aluno, chave_pix, tentativas, restantes}
-- motivo quando ok = false: conta_nao_encontrada | conta_antiga | sem_aluno |
--   aluno_sem_telefone | sem_pix | sem_tentativas
-- conta_antiga: criada antes do lançamento do onboarding novo. Sem teste não
-- há prêmio automático; o dono continua podendo dar com conceder_premio_onboarding.
CREATE OR REPLACE FUNCTION public.onboarding_reservar_teste(p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_max   CONSTANT int := 3;
  -- TROCAR NO DIA DA VIRADA pela data e hora em que o onboarding novo entrar
  -- no ar. Conta criada antes disso não manda teste (e não ganha prêmio).
  c_lancamento CONSTANT timestamptz := timestamptz '2026-12-16 00:00:00-03';
  v_u     record;
  v_aluno record;
  v_feitas int;
  v_id    bigint;
BEGIN
  SELECT id, created_at, chave_pix, onboarding_aluno_id INTO v_u
    FROM usuarios WHERE id = p_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_nao_encontrada');
  END IF;
  IF v_u.created_at IS NULL OR v_u.created_at < c_lancamento THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_antiga');
  END IF;

  SELECT count(*)::int INTO v_feitas
    FROM onboarding_eventos
   WHERE user_id = p_uid AND tipo = 'teste_tentativa';
  IF v_feitas >= c_max THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_tentativas', 'tentativas', v_feitas, 'restantes', 0);
  END IF;

  -- Só o aluno da tela 1, e só se for desta conta e estiver fora da lixeira.
  SELECT d.id, d.nome, d.telefone INTO v_aluno
    FROM devedores d
   WHERE d.id = v_u.onboarding_aluno_id
     AND d.user_id = p_uid
     AND d.lixo IS NOT TRUE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_aluno');
  END IF;
  IF length(regexp_replace(coalesce(v_aluno.telefone, ''), '\D', '', 'g')) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'aluno_sem_telefone');
  END IF;
  IF length(btrim(coalesce(v_u.chave_pix, ''))) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_pix');
  END IF;

  INSERT INTO onboarding_eventos (user_id, tipo, tela, dados)
  VALUES (p_uid, 'teste_tentativa', 4, jsonb_build_object('status', 'reservada', 'aluno_id', v_aluno.id))
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true, 'tentativa_id', v_id,
    'telefone', v_aluno.telefone, 'aluno', v_aluno.nome, 'chave_pix', v_u.chave_pix,
    'tentativas', v_feitas + 1, 'restantes', c_max - v_feitas - 1);
END;
$function$;

-- p_codigo: código curto do resultado (ok, http_502, rede...). Sem número,
-- sem corpo da Evolution.
CREATE OR REPLACE FUNCTION public.onboarding_registrar_teste(p_tentativa_id bigint, p_ok boolean, p_codigo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid;
BEGIN
  UPDATE onboarding_eventos
     SET dados = dados || jsonb_build_object(
           'status', CASE WHEN p_ok THEN 'enviada' ELSE 'falhou' END,
           'codigo', left(coalesce(p_codigo, ''), 40))
   WHERE id = p_tentativa_id AND tipo = 'teste_tentativa'
  RETURNING user_id INTO v_uid;

  IF v_uid IS NOT NULL AND p_ok THEN
    INSERT INTO onboarding_eventos (user_id, tipo, tela, dados)
    VALUES (v_uid, 'teste_enviado', 4, jsonb_build_object('tentativa_id', p_tentativa_id))
    ON CONFLICT (user_id, tipo)
      WHERE tipo IN ('teste_enviado', 'premio_concedido', 'msg_sem_conexao')
      DO NOTHING;
  END IF;
END;
$function$;

-- 6. O que a tela e o checklist leem ------------------------------------------------
-- Devolve {condicoes:{aluno,pix,teste,whatsapp}, faltam (0 a 4), premio_em,
--   trial_fim, passo, faixa, aluno_id, teste_tentativas, teste_restantes}
CREATE OR REPLACE FUNCTION public.onboarding_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_u   record;
  v_c   jsonb;
  v_t   int;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_login');
  END IF;
  SELECT trial_fim, onboarding_premio_em, onboarding_jogo_passo, onboarding_faixa_alunos, onboarding_aluno_id
    INTO v_u FROM usuarios WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_nao_encontrada');
  END IF;

  v_c := public.onboarding_condicoes(v_uid);
  SELECT count(*)::int INTO v_t
    FROM onboarding_eventos WHERE user_id = v_uid AND tipo = 'teste_tentativa';

  RETURN jsonb_build_object(
    'ok', true,
    'condicoes', v_c,
    'faltam', (SELECT count(*) FROM jsonb_each(v_c) AS t(k, v) WHERE v = 'false'::jsonb),
    'premio_em', v_u.onboarding_premio_em,
    'trial_fim', v_u.trial_fim,
    'passo', v_u.onboarding_jogo_passo,
    'faixa', v_u.onboarding_faixa_alunos,
    'aluno_id', v_u.onboarding_aluno_id,
    'teste_tentativas', v_t,
    'teste_restantes', GREATEST(0, 3 - v_t));
END;
$function$;

-- Permissões ---------------------------------------------------------------------
-- Núcleo e funções do servidor: ninguém de fora chama.
REVOKE ALL ON FUNCTION public.onboarding_condicoes(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.premio_onboarding_aplicar(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.onboarding_tentar_premio() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.onboarding_reservar_teste(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.onboarding_registrar_teste(bigint, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onboarding_reservar_teste(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.onboarding_registrar_teste(bigint, boolean, text) TO service_role;
-- Tela (conta logada).
REVOKE ALL ON FUNCTION public.resgatar_premio_onboarding() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resgatar_premio_onboarding() TO authenticated;
REVOKE ALL ON FUNCTION public.onboarding_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onboarding_status() TO authenticated;
-- Dono / servidor (a função confere is_admin por dentro).
REVOKE ALL ON FUNCTION public.conceder_premio_onboarding(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conceder_premio_onboarding(uuid) TO authenticated, service_role;

COMMIT;

-- Conferência (rodar à parte depois):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'usuarios' AND column_name LIKE 'onboarding_%';
--   -- espera: onboarding_aluno_id, onboarding_completed, onboarding_faixa_alunos,
--   --         onboarding_jogo_passo, onboarding_jogo_pulou_em, onboarding_premio_em, onboarding_step
--   SELECT has_function_privilege('anon', 'public.resgatar_premio_onboarding()', 'execute') AS anon_resgata,             -- false
--          has_function_privilege('authenticated', 'public.resgatar_premio_onboarding()', 'execute') AS logado_resgata,  -- true
--          has_function_privilege('authenticated', 'public.onboarding_status()', 'execute') AS logado_status,            -- true
--          has_function_privilege('authenticated', 'public.premio_onboarding_aplicar(uuid)', 'execute') AS nucleo_aberto, -- false
--          has_function_privilege('authenticated', 'public.onboarding_reservar_teste(uuid)', 'execute') AS reserva_aberta, -- false
--          has_function_privilege('anon', 'public.conceder_premio_onboarding(uuid)', 'execute') AS anon_concede;         -- false
--   SELECT tgname FROM pg_trigger WHERE tgname LIKE 'onboarding_premio_%' ORDER BY 1;
--   -- 3 linhas: onboarding_premio_ao_conectar_ins, onboarding_premio_ao_conectar_upd,
--   --           onboarding_premio_ao_enviar_teste
--   -- Depois do teste do prêmio numa conta (trocar o id): trial_ativo tem que vir true
--   -- SELECT id, trial_ativo, trial_fim, onboarding_premio_em
--   --   FROM public.usuarios WHERE id = '00000000-0000-0000-0000-000000000000';
--   SELECT p.proname, position('onboarding_premio_em' in pg_get_functiondef(p.oid)) > 0 AS protege_premio
--     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'public' AND p.proname IN ('proteger_campos_cobranca', 'usuarios_proteger_insert');  -- as duas true

-- DESFAZER (rodar à parte, só se precisar):
--   DROP TRIGGER IF EXISTS onboarding_premio_ao_conectar_ins ON public.mensallizap;
--   DROP TRIGGER IF EXISTS onboarding_premio_ao_conectar_upd ON public.mensallizap;
--   DROP TRIGGER IF EXISTS onboarding_premio_ao_enviar_teste ON public.onboarding_eventos;
--   DROP FUNCTION IF EXISTS public.onboarding_tentar_premio();
--   DROP FUNCTION IF EXISTS public.onboarding_status();
--   DROP FUNCTION IF EXISTS public.onboarding_registrar_teste(bigint, boolean, text);
--   DROP FUNCTION IF EXISTS public.onboarding_reservar_teste(uuid);
--   DROP FUNCTION IF EXISTS public.conceder_premio_onboarding(uuid);
--   DROP FUNCTION IF EXISTS public.resgatar_premio_onboarding();
--   DROP FUNCTION IF EXISTS public.premio_onboarding_aplicar(uuid);
--   DROP FUNCTION IF EXISTS public.onboarding_condicoes(uuid);
-- As duas funções de proteção podem ficar na versão nova: sem a função do
-- prêmio, ninguém liga 'mensalli.premio_onboarding', e a linha a mais só
-- protege uma coluna. A tabela onboarding_eventos e as colunas novas também
-- podem ficar: nada fora do onboarding lê elas.
