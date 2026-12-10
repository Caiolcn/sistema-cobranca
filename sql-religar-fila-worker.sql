-- Religar a fila de cobranças (mensagens-worker) — 30/11/2026
-- ---------------------------------------------------------------------------
-- De 25/08 a 01/11 a fila mandou a régua das 8:36 às 8:58, em ritmo, e o n8n
-- das 9h só pegava a sobra: ZERO mensagens perdidas nesse período.
--
-- 02/11: o Supabase desligou as chaves legadas e a cron da fila passou a levar
-- 401. A correção das crons (sql-crons-cron-secret.sql) deixou a fila de fora
-- de propósito, e em 27/11 o S3 da segurança a desligou de vez. Desde então
-- o n8n faz tudo sozinho às 9h e corta o "Vence hoje" em 4 min:
-- 54 + 59 + 107 + 167 mensagens não saíram em novembro.
--
-- O que este arquivo faz:
--   1) conserta reconciliar_fila: ela contava log de FALHA ("adiado_sem_tempo")
--      como mensagem enviada e fechava a linha — a mensagem nunca mais saía;
--   2) liga o worker e agenda a cron com o segredo do cron (a função já confere
--      quem chama desde o S3, então o furo de segurança continua fechado);
--   3) janelas: 8:36–8:58 (antes do n8n, como era) e 9:20–10:58 (sobra do n8n),
--      com uma reconciliação às 9:15 para a fila saber o que o n8n já mandou;
--   4) recupera HOJE: reconcilia agora, e a próxima rodada (2 min) já começa a
--      mandar as 167 "Vence hoje" que ficaram.
--
-- Sem mensagem em dobro: o worker só monta a mensagem se a parcela ainda está
-- na view do dia (flag enviado_* = false). Se o n8n já mandou, a view não traz
-- a parcela e o worker não envia.
--
-- Rode tudo de uma vez no SQL Editor. NÃO rode o n8n manualmente hoje.

-- 1) Reconciliação só casa com mensagem que SAIU de verdade
CREATE OR REPLACE FUNCTION public.reconciliar_fila()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE v_n INT;
BEGIN
  WITH casadas AS (
    SELECT DISTINCT ON (f.id) f.id AS fila_id, l.id AS log_id
    FROM mensagens_fila f
    JOIN logs_mensagens l
      ON l.user_id = f.user_id
     AND l.mensalidade_id IS NOT DISTINCT FROM f.mensalidade_id
     AND (l.enviado_em AT TIME ZONE 'America/Sao_Paulo')::date
       = (f.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date
     AND (l.tipo IS NULL OR l.tipo = f.tipo)
     AND l.status = 'enviado'   -- antes casava também com falha (adiado_sem_tempo)
    WHERE f.estado IN ('pendente', 'barrada')
      AND f.mensalidade_id IS NOT NULL
    ORDER BY f.id, l.enviado_em DESC
  )
  UPDATE mensagens_fila f
  SET estado = 'concluida', log_id = c.log_id,
      tentativas = f.tentativas + 1, atualizado_em = now()
  FROM casadas c WHERE f.id = c.fila_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;

-- 2) Liga o worker (todas as contas; ritmo de antes: 40 por rodada, 3 por conta)
UPDATE public.fila_worker_cfg
   SET ativo = true, contas = null, max_por_rodada = 40, max_por_conta_rodada = 3,
       atualizado_em = now()
 WHERE id = true;

-- 3) Crons (idempotente: tira as antigas antes de criar)
SELECT cron.unschedule(jobid) FROM cron.job
 WHERE jobname IN ('fila-worker', 'fila-worker-sobra', 'fila-reconciliar-pos-n8n');

-- 8:36–8:58 BRT (11:36–11:58 UTC), antes do n8n das 9h
SELECT cron.schedule('fila-worker', '36-58/2 11 * * *', $cmd$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

-- 9:15 BRT: marca na fila o que o n8n acabou de mandar
SELECT cron.schedule('fila-reconciliar-pos-n8n', '15 12 * * *', $cmd$ select public.reconciliar_fila() $cmd$);

-- 9:20–10:58 BRT (12:20–13:58 UTC): manda a sobra do n8n
SELECT cron.schedule('fila-worker-sobra', '20-58/2 12,13 * * *', $cmd$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

-- 4) Hoje: reconcilia já (o n8n das 9h mandou 166) para a fila ficar só com as 167
SELECT public.reconciliar_fila() AS linhas_reconciliadas_agora;

-- Conferência: worker ligado, 3 crons novas, e quantas "Vence hoje" a fila ainda vai mandar
SELECT
  (SELECT ativo FROM public.fila_worker_cfg WHERE id = true)                          AS worker_ativo,
  (SELECT count(*) FROM cron.job WHERE jobname IN ('fila-worker','fila-worker-sobra','fila-reconciliar-pos-n8n')) AS crons,
  (SELECT count(*) FROM public.mensagens_fila
    WHERE estado = 'pendente' AND janela = 'd0'
      AND (agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS vence_hoje_na_fila;
