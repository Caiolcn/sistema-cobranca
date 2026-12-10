-- =====================================================================
-- Reset mensal do uso do plano sai do n8n e vem para o Supabase (pg_cron)
-- Bloco B do docs/plano-disparos-sem-n8n.md — obrigatório antes de 01/01/2027.
--
-- O que o n8n fazia (workflow "MensalliZap - Reset Mensal de Uso",
-- n8n-workflows/agente-reset-mensal.json), dia 1º às 00:01 BRT:
--   PATCH controle_planos?usage_count=gte.0  ->  usage_count = 0
--   Todas as contas (sem filtro de plano/trial), sem RPC, sem gravar log
--   no banco (só um resumo dentro da execução do n8n).
--
-- O que este arquivo cria:
--   1) tabela reset_mensal_uso_log: 1 linha por mês resetado (é a trava
--      de "uma vez por mês" e o registro para auditar);
--   2) função resetar_uso_mensal(): zera controle_planos.usage_count de
--      todas as contas, uma vez por mês (mês de Brasília);
--   3) cron "reset-mensal-uso": dia 1º às 03:01 UTC = 00:01 BRT.
--
-- Por que é seguro rodar de novo / junto com o n8n:
--   - a 2ª chamada no mesmo mês não faz nada (o mês já está no log);
--   - fora do dia 1º a função não zera nada, a não ser com p_forcar => true
--     (para recuperar um dia 1º em que o cron falhou);
--   - se o n8n e o cron rodarem no mesmo minuto, os dois só gravam 0.
--
-- O contador zerado é o mesmo que a fila lê para barrar por limite
-- (materializar_fila_dia, reivindicar_fila_lote, reivindicar_envio_barrada:
-- usage_count >= limite_mensal). Quem estourou em dezembro volta a enviar
-- na montagem das 8:30 do dia 1º.
--
-- RODAR ESTE ARQUIVO NÃO ZERA NADA. Só cria a tabela, a função e o cron,
-- e marca dezembro/2026 como já resetado (o n8n zerou em 01/12).
-- =====================================================================

-- 0) Guarda: precisa da coluna usage_count e do pg_cron
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'controle_planos'
                   AND column_name = 'usage_count') THEN
    RAISE EXCEPTION 'controle_planos.usage_count não existe — nada alterado';
  END IF;
  IF to_regnamespace('cron') IS NULL THEN
    RAISE EXCEPTION 'pg_cron não está instalado — nada alterado';
  END IF;
END $$;

-- 1) Registro dos resets (trava de uma vez por mês)
CREATE TABLE IF NOT EXISTS public.reset_mensal_uso_log (
  mes            text PRIMARY KEY CHECK (mes ~ '^\d{4}-\d{2}$'),  -- 'YYYY-MM' (Brasília)
  executado_em   timestamptz NOT NULL DEFAULT now(),
  origem         text NOT NULL DEFAULT 'pg_cron',
  contas_zeradas integer,
  uso_zerado     integer
);
ALTER TABLE public.reset_mensal_uso_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reset_mensal_uso_log FROM anon, authenticated;

-- Dezembro/2026 já foi zerado pelo n8n em 01/12: marca para a função
-- nunca zerar o uso de dezembro se alguém chamar antes de 01/01.
INSERT INTO public.reset_mensal_uso_log (mes, executado_em, origem)
VALUES ('2026-12', '2026-12-01 00:01:00-03', 'n8n')
ON CONFLICT (mes) DO NOTHING;

-- 2) Função do reset
CREATE OR REPLACE FUNCTION public.resetar_uso_mensal(
  p_simular boolean DEFAULT false,
  p_forcar  boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_agora  timestamp := now() AT TIME ZONE 'America/Sao_Paulo';
  v_mes    text      := to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM');
  v_contas integer;
  v_uso    integer;
BEGIN
  SELECT count(*), coalesce(sum(usage_count), 0)
    INTO v_contas, v_uso
    FROM controle_planos
   WHERE usage_count IS DISTINCT FROM 0;

  IF p_simular THEN
    RETURN jsonb_build_object(
      'status', 'simulacao', 'mes', v_mes,
      'ja_resetado', EXISTS (SELECT 1 FROM reset_mensal_uso_log WHERE mes = v_mes),
      'contas_que_zerariam', v_contas, 'uso_que_zeraria', v_uso);
  END IF;

  IF extract(day FROM v_agora) <> 1 AND NOT p_forcar THEN
    RETURN jsonb_build_object('status', 'fora_do_dia_1', 'mes', v_mes);
  END IF;

  -- Trava: só um reset por mês (duas chamadas ao mesmo tempo também caem aqui)
  INSERT INTO reset_mensal_uso_log (mes, origem)
  VALUES (v_mes, CASE WHEN p_forcar THEN 'manual' ELSE 'pg_cron' END)
  ON CONFLICT (mes) DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'ja_resetado', 'mes', v_mes);
  END IF;

  -- Mesmo efeito do n8n: todas as contas voltam a 0
  UPDATE controle_planos
     SET usage_count = 0
   WHERE usage_count IS DISTINCT FROM 0;
  GET DIAGNOSTICS v_contas = ROW_COUNT;

  UPDATE reset_mensal_uso_log
     SET contas_zeradas = v_contas, uso_zerado = v_uso
   WHERE mes = v_mes;

  RETURN jsonb_build_object('status', 'resetado', 'mes', v_mes,
                            'contas_zeradas', v_contas, 'uso_zerado', v_uso);
END $function$;

REVOKE ALL ON FUNCTION public.resetar_uso_mensal(boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resetar_uso_mensal(boolean, boolean) TO service_role;

-- 3) Cron: dia 1º às 03:01 UTC = 00:01 BRT (pg_cron roda em UTC)
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'reset-mensal-uso';
SELECT cron.schedule('reset-mensal-uso', '1 3 1 * *', $$SELECT public.resetar_uso_mensal();$$);

-- 4) Conferência (não zera nada)
SELECT
  to_regprocedure('public.resetar_uso_mensal(boolean,boolean)') IS NOT NULL AS funcao_existe,
  (SELECT schedule FROM cron.job WHERE jobname = 'reset-mensal-uso')        AS cron_horario_utc,
  (SELECT active   FROM cron.job WHERE jobname = 'reset-mensal-uso')        AS cron_ativo,
  (SELECT string_agg(mes || ' (' || origem || ')', ', ' ORDER BY mes)
     FROM public.reset_mensal_uso_log)                                       AS meses_ja_resetados,
  (SELECT count(*) FROM public.controle_planos
    WHERE usage_count IS DISTINCT FROM 0)                                    AS previa_contas_que_zerariam,
  (SELECT coalesce(sum(usage_count), 0) FROM public.controle_planos
    WHERE usage_count IS DISTINCT FROM 0)                                    AS previa_uso_que_zeraria;
