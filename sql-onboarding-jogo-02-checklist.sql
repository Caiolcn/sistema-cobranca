-- =============================================================================
-- Onboarding estilo jogo — ETAPA 4: checklist, passe-livre e "parou na conexão"
-- Plano: tarefa "Onboarding estilo jogo" do Planejamento (aba Desenvolvimento).
--
-- 1. onboarding_lancamento(): a data do lançamento num lugar só. Antes era a
--    constante c_lancamento dentro de onboarding_reservar_teste; agora as duas
--    leem daqui. NO DIA DA VIRADA troque só esta função.
-- 2. onboarding_reservar_teste(): igual à da etapa 1, lendo a data da função.
-- 3. onboarding_status(): ganha três campos que a Home e o bloqueio de teste
--    vencido leem:
--      novo        conta criada depois do lançamento (onboarding novo)
--      pulou_em    quando a pessoa tocou em "Pular por agora"
--      pode_premio conta nova, sem prêmio, nunca pagou e não cancelou
-- 4. Template do marco "parou na conexão" (trial-avisos), editável no admin.
-- 5. Rodada extra do trial-avisos às 8h05 (Brasília) só para esse marco: quem
--    passou das 3h depois das 20h recebe às 8h do dia seguinte.
--
-- Não mexe em devedores, na régua, na fila nem nas views. Rodar inteiro no
-- SQL Editor.
-- =============================================================================

BEGIN;

-- 1. Data do lançamento -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.onboarding_lancamento()
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  -- TROCAR NO DIA DA VIRADA pela data e hora em que o onboarding novo entrar
  -- no ar. Conta criada antes disso não manda teste nem ganha prêmio.
  SELECT timestamptz '2026-12-16 00:00:00-03';
$$;

REVOKE ALL ON FUNCTION public.onboarding_lancamento() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onboarding_lancamento() TO service_role;

-- 2. Reserva do teste (mesma regra da etapa 1) -----------------------------------
CREATE OR REPLACE FUNCTION public.onboarding_reservar_teste(p_uid uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_max   CONSTANT int := 3;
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
  IF v_u.created_at IS NULL OR v_u.created_at < public.onboarding_lancamento() THEN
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

REVOKE ALL ON FUNCTION public.onboarding_reservar_teste(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onboarding_reservar_teste(uuid) TO service_role;

-- 3. Status (+ novo, pulou_em, pode_premio) -------------------------------------
CREATE OR REPLACE FUNCTION public.onboarding_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_u   record;
  v_c   jsonb;
  v_t   int;
  v_novo boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_login');
  END IF;
  SELECT created_at, trial_fim, onboarding_premio_em, onboarding_jogo_passo, onboarding_faixa_alunos,
         onboarding_aluno_id, onboarding_jogo_pulou_em, plano_pago, virou_pagante_em, cancelado_em
    INTO v_u FROM usuarios WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'conta_nao_encontrada');
  END IF;

  v_c := public.onboarding_condicoes(v_uid);
  SELECT count(*)::int INTO v_t
    FROM onboarding_eventos WHERE user_id = v_uid AND tipo = 'teste_tentativa';
  v_novo := v_u.created_at IS NOT NULL AND v_u.created_at >= public.onboarding_lancamento();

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
    'teste_restantes', GREATEST(0, 3 - v_t),
    'novo', v_novo,
    'pulou_em', v_u.onboarding_jogo_pulou_em,
    'pode_premio', v_novo
                   AND v_u.onboarding_premio_em IS NULL
                   AND v_u.plano_pago IS NOT TRUE
                   AND v_u.virou_pagante_em IS NULL
                   AND v_u.cancelado_em IS NULL);
END;
$function$;

REVOKE ALL ON FUNCTION public.onboarding_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onboarding_status() TO authenticated;

-- 4. Template do marco "parou na conexão" ---------------------------------------
-- Editável depois no /admin > Retenção > Editar mensagens. Sem template a
-- função não envia.
INSERT INTO public.templates_admin (tipo, titulo, mensagem)
SELECT 'trial_parou_conexao',
       'Onboarding: recebeu o teste e não conectou (3h depois)',
       E'Oi, {{nome}}! Vi que você já recebeu a cobrança de teste no seu WhatsApp. Falta só conectar o seu número para seus alunos receberem do mesmo jeito, e você ainda ganha mais dias de teste. Leva 1 minuto:\n👉 https://www.mensalli.com.br/app/onboarding?tela=5'
WHERE NOT EXISTS (SELECT 1 FROM public.templates_admin WHERE tipo = 'trial_parou_conexao');

COMMIT;

-- 5. Rodada das 8h05 (Brasília = 11h05 UTC), só o marco "parou na conexão" ----
-- Fora da transação: cron.schedule com o mesmo nome substitui o job.
SELECT cron.schedule(
  'trial-avisos-parou-conexao-0805',
  '5 11 * * *',
  $cron$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/trial-avisos',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{"so":"parou_conexao"}'::jsonb
  );
  $cron$
);

-- Conferência (rodar depois, uma por vez):
--   SELECT public.onboarding_lancamento();
--   SELECT tipo, titulo FROM templates_admin WHERE tipo = 'trial_parou_conexao';
--   SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'trial-avisos%';
--
-- Desfazer:
--   SELECT cron.unschedule('trial-avisos-parou-conexao-0805');
--   DELETE FROM templates_admin WHERE tipo = 'trial_parou_conexao';
--   (onboarding_status e onboarding_reservar_teste: rodar de novo as versões
--    do sql-onboarding-jogo-01-banco.sql; onboarding_lancamento pode ficar.)
