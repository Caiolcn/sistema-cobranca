-- Fila de cobranças — ajustes da revisão de 30/11/2026
-- ---------------------------------------------------------------------------
-- Vai junto com o deploy do mensagens-worker (rodada de 60s, espera de 20s,
-- timeout não reenvia, flag conferida). Ordem: rode este SQL, depois publique
--   npx supabase@3.2.0 functions deploy mensagens-worker --no-verify-jwt
--
-- 1) Última rodada antes do n8n passa a ser 8:54 (a das 8:58 podia terminar
--    depois das 9:00, quando o n8n lê a mesma view — envio em dobro).
-- 2) Linha presa em 'enviando' NÃO é mais reenviada: a função pode ter morrido
--    depois da Evolution entregar. Vira 'falhou' com motivo 'envio_incerto' e o
--    gestor confere/reenvia pela Central.
-- 3) concluir_fila: linha que deu certo não carrega mais o motivo antigo
--    ("sem tempo nesta rodada" aparecia em linha concluída).
--
-- Rode tudo de uma vez no SQL Editor — e UMA VEZ SÓ. Numa 2ª execução os
-- passos 4b/4c param com erro e desfazem tudo, e o 4a duplicaria o WHEN.
-- (Já rodou? A conferência no fim mostra classe_timeout = 'incerta'.)
--
-- Bloco A (05/12/2026): este arquivo é o PASSO 1. Logo depois vem o
-- sql-fila-bloco-a.sql, que troca as crons do item 1) abaixo e reescreve o
-- reivindicar_fila_lote. O fechar_fila_presa e a classe 'incerta' daqui
-- continuam valendo. O deploy do worker vem DEPOIS dos dois SQLs.

-- 2a) reivindicar_fila_lote: tira o "pega de novo a linha presa em enviando"
DO $$
DECLARE
  d text := pg_get_functiondef('public.reivindicar_fila_lote'::regproc);
  n int;
BEGIN
  -- no filtro do ranked
  d := regexp_replace(d,
    '\s*--\s*presa:[^\n]*\n\s*OR \(f\.estado = ''enviando'' AND f\.atualizado_em < now\(\) - interval ''10 minutes''\)',
    '', 'g');
  -- no FOR UPDATE das travadas
  d := regexp_replace(d,
    'AND \(f\.estado = ''pendente''\s*OR \(f\.estado = ''enviando'' AND f\.atualizado_em < now\(\) - interval ''10 minutes''\)\)',
    'AND f.estado = ''pendente''', 'g');

  -- sobra só o "SET estado = 'enviando'"
  SELECT count(*) INTO n FROM regexp_matches(d, '''enviando''', 'g');
  IF n <> 1 THEN
    RAISE EXCEPTION 'reivindicar_fila_lote não ficou como esperado (% menções a enviando) — nada alterado', n;
  END IF;
  EXECUTE d;
END $$;

-- 2b) Fecha linha presa como incerta (roda antes de cada rodada)
CREATE OR REPLACE FUNCTION public.fechar_fila_presa()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_n int;
BEGIN
  UPDATE mensagens_fila
     SET estado = 'falhou', motivo = 'envio_incerto', atualizado_em = now()
   WHERE estado = 'enviando'
     AND atualizado_em < now() - interval '10 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;
REVOKE ALL ON FUNCTION public.fechar_fila_presa() FROM PUBLIC, anon, authenticated;

-- 3) concluir_fila: sucesso grava só o motivo desta tentativa (ou nenhum)
CREATE OR REPLACE FUNCTION public.concluir_fila(p_fila_id uuid, p_log_id uuid, p_ok boolean, p_transitoria boolean DEFAULT false, p_motivo text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tent  int;
  v_max   int;
  v_novo  text;
BEGIN
  SELECT max_tentativas INTO v_max FROM fila_worker_cfg WHERE id = true;
  v_max := COALESCE(v_max, 4);

  SELECT tentativas + 1 INTO v_tent FROM mensagens_fila WHERE id = p_fila_id;
  IF v_tent IS NULL THEN
    RETURN 'fila_inexistente';
  END IF;

  IF p_ok THEN
    v_novo := 'concluida';
  ELSIF p_transitoria AND v_tent < v_max THEN
    v_novo := 'pendente';   -- volta para a fila, sai na próxima rodada
  ELSE
    v_novo := 'falhou';
  END IF;

  UPDATE mensagens_fila
  SET estado        = v_novo,
      log_id        = COALESCE(p_log_id, log_id),
      motivo        = CASE WHEN p_ok THEN p_motivo ELSE COALESCE(p_motivo, motivo) END,
      tentativas    = v_tent,
      atualizado_em = now()
  WHERE id = p_fila_id;

  RETURN v_novo;
END $function$;

-- Limpa as concluídas de hoje que ficaram com motivo de tentativa anterior
UPDATE public.mensagens_fila SET motivo = NULL
 WHERE estado = 'concluida' AND motivo = 'sem tempo nesta rodada';

-- 1) e 2b) Crons: 8:36–8:54 e sobra 9:20–10:58, fechando presas antes de cada rodada
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('fila-worker', 'fila-worker-sobra');

SELECT cron.schedule('fila-worker', '36-54/2 11 * * *', $cmd$
  SELECT public.fechar_fila_presa();
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

SELECT cron.schedule('fila-worker-sobra', '20-58/2 12,13 * * *', $cmd$
  SELECT public.fechar_fila_presa();
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

-- ---------------------------------------------------------------------------
-- 4) (2ª revisão) "Pode ter saído" vira uma classe própria: 'incerta'
--    - classificar_falha: timeout_incerto/envio_incerto -> 'incerta' ANTES das
--      regras de texto ("connection closed before message completed" caía em
--      'transitoria' e a Central dizia "reenviar costuma resolver").
--    - vw_central_mensagens: linha da fila 'falhou' por envio_incerto aparece
--      (antes sumia) e log 'incerta' ganha o botão Reenviar — a tela pede
--      confirmação ("confira com o aluno") antes de reenviar.
--    - reivindicar_reenvio: aceita 'incerta' (o servidor também precisa deixar).
-- Cada troca confere que o trecho existe exatamente uma vez; senão para tudo.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  d text;
  procura text;
  n int;
BEGIN
  -- 4a) classificar_falha
  d := pg_get_functiondef('public.classificar_falha'::regproc);
  procura := 'WHEN p_status IS DISTINCT FROM ''falha'' THEN NULL';
  n := (length(d) - length(replace(d, procura, ''))) / length(procura);
  IF n <> 1 THEN RAISE EXCEPTION 'classificar_falha: trecho encontrado % vezes', n; END IF;
  d := replace(d, procura, procura || E'\n\n    WHEN p_erro_codigo IN (''timeout_incerto'', ''envio_incerto'') THEN ''incerta''');
  EXECUTE d;

  -- 4b) reivindicar_reenvio
  d := pg_get_functiondef('public.reivindicar_reenvio'::regproc);
  procura := 'OR NOT (v_log.falha_classe = ''transitoria''';
  n := (length(d) - length(replace(d, procura, ''))) / length(procura);
  IF n <> 1 THEN RAISE EXCEPTION 'reivindicar_reenvio: trecho encontrado % vezes', n; END IF;
  d := replace(d, procura, 'OR NOT (v_log.falha_classe IN (''transitoria'', ''incerta'')');
  EXECUTE d;

  -- 4c) vw_central_mensagens
  d := pg_get_viewdef('public.vw_central_mensagens'::regclass);
  FOR procura IN SELECT unnest(ARRAY[
    '(f.estado = ANY (ARRAY[''pendente''::text, ''barrada''::text, ''expirada''::text]))',
    'WHEN ''barrada''::text THEN ''barrada''::text',
    'NULL::text AS falha_classe',
    '((l.falha_classe = ''transitoria''::text) OR'
  ]) LOOP
    n := (length(d) - length(replace(d, procura, ''))) / length(procura);
    IF n <> 1 THEN RAISE EXCEPTION 'vw_central_mensagens: "%" encontrado % vezes', procura, n; END IF;
  END LOOP;

  d := replace(d,
    '(f.estado = ANY (ARRAY[''pendente''::text, ''barrada''::text, ''expirada''::text]))',
    '((f.estado = ANY (ARRAY[''pendente''::text, ''barrada''::text, ''expirada''::text])) OR ((f.estado = ''falhou''::text) AND (f.motivo = ''envio_incerto''::text)))');
  d := replace(d,
    'WHEN ''barrada''::text THEN ''barrada''::text',
    'WHEN ''barrada''::text THEN ''barrada''::text WHEN ''falhou''::text THEN ''falhou''::text');
  d := replace(d,
    'NULL::text AS falha_classe',
    'CASE WHEN (f.estado = ''falhou''::text) THEN ''incerta''::text ELSE NULL::text END AS falha_classe');
  d := replace(d,
    '((l.falha_classe = ''transitoria''::text) OR',
    '((l.falha_classe = ANY (ARRAY[''transitoria''::text, ''incerta''::text])) OR');

  EXECUTE 'CREATE OR REPLACE VIEW public.vw_central_mensagens AS ' || d;
END $$;

-- ---------------------------------------------------------------------------
-- 5) (3ª revisão) 'incerta' entra em toda contagem de falha
--    Os relatórios contavam falha só com a lista fixa
--    ('transitoria','permanente','config','indeterminada'): a mensagem que
--    "pode ter saído" sumia do resumo das 12h e da saúde das mensagens.
--    vw_mensagens_saude é security_invoker: a opção é reaplicada depois do
--    CREATE OR REPLACE (que zera as opções da view).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f text;
  d text;
  procura text := '''config'',''indeterminada'')';
  n int;
  opcoes text[];
BEGIN
  FOREACH f IN ARRAY ARRAY['relatorio_mensagens_dia', 'relatorio_mensagens_falhas_dia'] LOOP
    d := pg_get_functiondef(('public.' || f)::regproc);
    n := (length(d) - length(replace(d, procura, ''))) / length(procura);
    IF n = 0 THEN RAISE EXCEPTION '%: lista de classes não encontrada', f; END IF;
    d := replace(d, procura, '''config'',''indeterminada'',''incerta'')');
    EXECUTE d;
    RAISE NOTICE '%: % listas atualizadas', f, n;
  END LOOP;

  procura := '''config''::text, ''indeterminada''::text]';
  d := pg_get_viewdef('public.vw_mensagens_saude'::regclass);
  n := (length(d) - length(replace(d, procura, ''))) / length(procura);
  IF n <> 2 THEN RAISE EXCEPTION 'vw_mensagens_saude: lista encontrada % vezes (esperado 2)', n; END IF;
  SELECT reloptions INTO opcoes FROM pg_class WHERE oid = 'public.vw_mensagens_saude'::regclass;
  d := replace(d, procura, '''config''::text, ''indeterminada''::text, ''incerta''::text]');
  EXECUTE 'CREATE OR REPLACE VIEW public.vw_mensagens_saude AS ' || d;
  IF opcoes IS NOT NULL THEN
    EXECUTE format('ALTER VIEW public.vw_mensagens_saude SET (%s)', array_to_string(opcoes, ', '));
  END IF;
END $$;

-- Logs antigos de timeout_incerto (se houver) passam pela classificação nova
UPDATE public.logs_mensagens SET erro_codigo = erro_codigo
 WHERE erro_codigo IN ('timeout_incerto', 'envio_incerto');

-- Conferência: esperado enviando_no_claim = false, crons = 2 com os horários
-- novos, classe_timeout = 'incerta' (inclusive com o texto "connection closed")
SELECT
  (pg_get_functiondef('public.reivindicar_fila_lote'::regproc) ~ 'f\.estado = ''enviando'' AND') AS enviando_no_claim,
  (SELECT json_agg(json_build_object('nome', jobname, 'horario', schedule))
     FROM cron.job WHERE jobname IN ('fila-worker', 'fila-worker-sobra'))           AS crons,
  public.classificar_falha('falha', 'timeout_incerto', 'connection closed before message completed') AS classe_timeout,
  (pg_get_functiondef('public.reivindicar_reenvio'::regproc) ~ 'incerta')             AS reenvio_aceita_incerta,
  (pg_get_functiondef('public.relatorio_mensagens_dia'::regproc) ~ 'incerta')         AS relatorio_conta_incerta,
  (SELECT reloptions FROM pg_class WHERE oid = 'public.vw_mensagens_saude'::regclass) AS saude_opcoes;
