-- ============================================================
-- META CAPI: TRIGGER DO BANCO VOLTA A FALAR COM A FUNÇÃO (01/12/2026)
--
-- Problema: meta_capi_enviar() chamava a edge function meta-capi com a
-- service_role LEGADA no Authorization. Desde 02/11/2026 à noite o gateway
-- recusa: 401 "Legacy API keys are disabled". Último evento do banco que
-- chegou ao Meta: 02/11 15:10. Desde então 58 eventos (Purchase e
-- AtivouWhatsApp) ficaram sem resposta em meta_capi_eventos. O
-- CompleteRegistration (vem do navegador) continuou funcionando.
-- A correção das crons (sql-crons-cron-secret.sql, 06/11) não pegou esta
-- função porque ela é chamada por trigger, não por cron.
--
-- Correção: mesmo esquema das crons — header x-cron-secret com o segredo
-- do Vault (cron_secret). A função meta-capi passa a aceitar esse header.
--
-- ORDEM (importante):
--   1) publicar a função ANTES deste SQL:
--        npx supabase functions deploy meta-capi --no-verify-jwt --yes
--      (com verify_jwt ligado o gateway recusaria a chamada sem JWT)
--   2) PARTE 1 deste arquivo (troca o cabeçalho da função do banco)
--   3) PARTE 2 (opcional): reenvia os eventos perdidos dos últimos 7 dias,
--      que é o máximo que o Meta aceita. Os mais antigos se perderam.
--
-- Nada aqui imprime segredo: o valor sai do Vault na hora da chamada.
-- ============================================================


-- ======================= PARTE 1: função do banco =======================
CREATE OR REPLACE FUNCTION public.meta_capi_enviar(p_user_id uuid, p_event_name text, p_event_id text, p_valor numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id         uuid;
  v_request_id bigint;
  v_url        text;
  v_segredo    text;
begin
  -- Trava de idempotência: o UNIQUE em event_id faz o segundo disparo virar
  -- no-op. Se não inseriu, é porque já foi enviado — não repete o HTTP.
  insert into public.meta_capi_eventos (user_id, event_name, event_id, valor, origem)
  values (p_user_id, p_event_name, p_event_id, p_valor, 'trigger')
  on conflict (event_id) do nothing
  returning id into v_id;

  if v_id is null then
    return;
  end if;

  select decrypted_secret into v_url     from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into v_segredo from vault.decrypted_secrets where name = 'cron_secret';

  if v_url is null or v_segredo is null then
    raise warning 'meta_capi_enviar: vault sem project_url/cron_secret';
    return;
  end if;

  -- x-cron-secret no lugar da service_role legada (desligada). Ver
  -- supabase/functions/_shared/cron-auth.ts.
  select net.http_post(
    url := v_url || '/functions/v1/meta-capi',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'x-cron-secret', v_segredo
    ),
    body := jsonb_build_object(
      'event_name', p_event_name,
      'event_id',   p_event_id,
      'user_id',    p_user_id,
      'valor',      p_valor,
      'origem',     'trigger',
      'event_time', floor(extract(epoch from now()))::bigint
    )
  ) into v_request_id;

  update public.meta_capi_eventos set request_id = v_request_id where id = v_id;
exception when others then
  -- Medição NUNCA derruba a transação que a chamou (webhook de pagamento,
  -- ativação de assinatura). O erro fica como warning no log.
  raise warning 'meta_capi_enviar falhou (% / %): %', p_event_name, p_user_id, sqlerrm;
end;
$function$;

-- Permissão igual à de antes: só o banco/service_role executa.
REVOKE ALL ON FUNCTION public.meta_capi_enviar(uuid, text, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_capi_enviar(uuid, text, text, numeric) TO service_role;


-- ======================= PARTE 2: reenviar os perdidos (7 dias) =======================
-- Primeiro rode só o SELECT de baixo para ver quantos vão. Depois troque
-- v_confirmado para true e rode o bloco DO.
SELECT e.event_name, count(*) AS vai_reenviar,
       min(e.created_at AT TIME ZONE 'America/Sao_Paulo') AS mais_antigo
  FROM public.meta_capi_eventos e
 WHERE e.origem = 'trigger' AND e.resposta IS NULL
   AND e.created_at > now() - interval '6 days 20 hours'   -- margem antes do limite de 7 dias do Meta
 GROUP BY 1;

DO $$
DECLARE
  v_confirmado boolean := false;   -- << troque para true para reenviar
  v_url        text;
  v_segredo    text;
  r            record;
  v_req        bigint;
  v_total      int := 0;
BEGIN
  IF NOT v_confirmado THEN
    RAISE NOTICE 'Reenvio não rodou: confira o SELECT e troque v_confirmado para true.';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_url     FROM vault.decrypted_secrets WHERE name = 'project_url';
  SELECT decrypted_secret INTO v_segredo FROM vault.decrypted_secrets WHERE name = 'cron_secret';
  IF v_url IS NULL OR v_segredo IS NULL THEN
    RAISE EXCEPTION 'Vault sem project_url/cron_secret';
  END IF;

  FOR r IN
    SELECT e.id, e.user_id, e.event_name, e.event_id, e.valor, e.created_at
      FROM public.meta_capi_eventos e
     WHERE e.origem = 'trigger' AND e.resposta IS NULL
       AND e.created_at > now() - interval '6 days 20 hours'
  LOOP
    -- Mesmo event_id de antes: se algum já tiver chegado ao Meta, ele deduplica.
    SELECT net.http_post(
      url := v_url || '/functions/v1/meta-capi',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_segredo),
      body := jsonb_build_object(
        'event_name', r.event_name,
        'event_id',   r.event_id,
        'user_id',    r.user_id,
        'valor',      r.valor,
        'origem',     'trigger',
        'event_time', floor(extract(epoch from r.created_at))::bigint
      )
    ) INTO v_req;
    UPDATE public.meta_capi_eventos SET request_id = v_req WHERE id = r.id;
    v_total := v_total + 1;
  END LOOP;

  RAISE NOTICE 'Reenviados: % evento(s). Confira daqui a ~1 minuto com a conferência de baixo.', v_total;
END $$;


-- ======================= Conferência =======================
-- 1) A função do banco já usa o segredo novo (deve dizer "cron_secret"):
-- 2) Depois do próximo pagamento/ativação, ou ~1 min após a PARTE 2,
--    os eventos recentes devem ter resposta do Meta (events_received = 1).
SELECT 'meta_capi_enviar' AS item,
       CASE WHEN pg_get_functiondef('public.meta_capi_enviar(uuid,text,text,numeric)'::regprocedure) ILIKE '%cron_secret%'
            THEN 'cron_secret' ELSE 'AINDA LEGADO' END AS detalhe,
       NULL::text AS resposta
UNION ALL
SELECT e.event_name || ' · ' || to_char(e.created_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI'),
       CASE WHEN e.resposta IS NULL THEN 'sem resposta ainda' ELSE 'respondido' END,
       left(e.resposta::text, 80)
  FROM (SELECT * FROM public.meta_capi_eventos WHERE origem = 'trigger'
        ORDER BY created_at DESC LIMIT 10) e;
