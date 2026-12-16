-- =============================================================================
-- Lembretes do dono no WhatsApp pessoal (pela instância master)
--
-- O dono pede "me lembra X às Y" na conversa com o Claude. O Claude grava uma
-- linha em planejamento_tarefas com lembrar_em (dia e hora). A cada minuto o
-- pg_cron confere se tem lembrete vencido e, só se tiver, chama a edge
-- function lembretes-dono, que manda pela master para o número de
-- planejamento_config.lembrete_whatsapp (o mesmo do resumo das 7:30), marca
-- lembrete_enviado_em e dá a tarefa por feita.
--
-- Funciona com o computador desligado: tudo roda no Supabase.
-- Tarefa sem lembrar_em continua igual: nada muda no resumo diário.
--
-- Pré-requisito: publicar a função lembretes-dono ANTES de rodar este SQL
--   npx.cmd supabase functions deploy lembretes-dono --no-verify-jwt
-- Rodar inteiro no SQL Editor.
-- =============================================================================

BEGIN;

ALTER TABLE public.planejamento_tarefas
  ADD COLUMN IF NOT EXISTS lembrar_em timestamptz,
  ADD COLUMN IF NOT EXISTS lembrete_enviado_em timestamptz,
  ADD COLUMN IF NOT EXISTS lembrete_tentativas smallint NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.planejamento_tarefas.lembrar_em IS
  'Quando mandar o lembrete no WhatsApp do dono (função lembretes-dono). Nulo = tarefa comum, sem lembrete.';
COMMENT ON COLUMN public.planejamento_tarefas.lembrete_enviado_em IS
  'Quando o lembrete saiu. Preenchido também durante o envio, para não sair duas vezes.';
COMMENT ON COLUMN public.planejamento_tarefas.lembrete_tentativas IS
  'Falhas de envio. A próxima tentativa espera tentativas × 5 min; depois de 5 o lembrete para e o título ganha "⚠ Lembrete não saiu · ".';

-- Só os lembretes que ainda vão sair: a busca de cada minuto fica instantânea.
CREATE INDEX IF NOT EXISTS planejamento_tarefas_lembrete_pendente_idx
  ON public.planejamento_tarefas (lembrar_em)
  WHERE lembrete_enviado_em IS NULL AND lembrar_em IS NOT NULL;

-- Cron a cada minuto. Sem lembrete vencido, não chama nada (só um SELECT).
SELECT cron.unschedule('lembretes-dono')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lembretes-dono');

SELECT cron.schedule(
  'lembretes-dono',
  '* * * * *',
  $cron$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/lembretes-dono',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb
  )
  WHERE EXISTS (
    SELECT 1 FROM public.planejamento_tarefas
     WHERE lembrar_em <= now()
       AND lembrete_enviado_em IS NULL
       AND lembrete_tentativas < 5
       AND status <> 'feito'
       -- mesma espera da função: n tentativas = n × 5 min desde a última falha
       AND (lembrete_tentativas = 0
            OR atualizado_em IS NULL
            OR atualizado_em <= now() - make_interval(mins => lembrete_tentativas * 5))
  );
  $cron$
);

COMMIT;

-- Conferência (rodar à parte depois):
--   SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'lembretes-dono';
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'planejamento_tarefas' AND column_name LIKE 'lembr%';

-- Teste (rodar à parte): cria um lembrete para daqui a 2 minutos.
--   INSERT INTO public.planejamento_tarefas (titulo, descricao, status, prazo, lembrar_em)
--   VALUES ('Lembrete · teste do lembrete no WhatsApp', NULL, 'a_fazer',
--           (now() AT TIME ZONE 'America/Sao_Paulo')::date, now() + interval '2 minutes');
--   Depois: SELECT titulo, status, lembrete_enviado_em, lembrete_tentativas
--             FROM public.planejamento_tarefas WHERE titulo LIKE 'Lembrete · teste%';

-- DESFAZER (rodar à parte, só se precisar):
--   SELECT cron.unschedule('lembretes-dono');
--   Depois, no terminal: npx.cmd supabase functions delete lembretes-dono
--   (as colunas podem ficar: sem o cron, nada lê elas)
