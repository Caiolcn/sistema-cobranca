-- =============================================================================
-- Bloco B — VIRADA: liga o aniversário pela fila e o lembrete de 1h pelo
-- Supabase. A partir daqui as mensagens SAEM.
--
-- Rodar só depois de:
--   1. sql-fila-bloco-b.sql rodado;
--   2. funções publicadas: mensagens-worker e lembrete-aula-1h (--no-verify-jwt);
--   3. dryRun conferido (texto igual ao do n8n);
--   4. no n8n, DESLIGADOS os workflows "MensalliZap - Aniversário Automático"
--      e "Lembrete de Aulas (1h antes)".
-- =============================================================================

-- 1) Aniversário: chave ligada + montagem diária às 8:28 (antes da régua, que
--    monta às 8:30 e semeia o ritmo das contas junto).
UPDATE public.fila_worker_cfg SET aniversario_ativo = true, atualizado_em = now() WHERE id = true;

SELECT cron.schedule(
  'fila-aniversario',
  '28 11 * * *',                       -- 8:28 BRT
  $$SELECT public.materializar_aniversarios_dia();$$
);

-- 2) Lembrete de 1h: a cada 5 min, o dia todo.
SELECT cron.schedule(
  'lembrete-aula-1h',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/lembrete-aula-1h',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
  $$
);

-- 3) Virada depois das 8:28? Monte o aniversário de hoje na mão (não repete:
--    a dedupe_key e o carimbo do ano impedem). Os do dia que o n8n já mandou
--    têm carimbo e não entram.
SELECT public.materializar_aniversarios_dia() AS aniversarios_na_fila_hoje;


-- -----------------------------------------------------------------------------
-- DESFAZER (se algo der errado)
--
-- Rode UMA LINHA DE CADA VEZ (selecione a linha e execute): cron.unschedule
-- de um job que não existe dá erro e, rodado em bloco, para tudo o que vem
-- depois. Em seguida, religue os dois workflows no n8n.
--
-- O UPDATE da última linha expira NA HORA as linhas de aniversário que ainda
-- não saíram (pendentes ou barradas). Atenção: o n8n de aniversário roda uma
-- vez por dia, às 10h. Desfeito ANTES das 10h, ele pega hoje mesmo quem ficou
-- sem parabéns. Desfeito DEPOIS das 10h, os aniversariantes de hoje que ainda
-- estavam na fila ficam SEM parabéns, a não
-- ser que você rode o workflow "MensalliZap - Aniversário Automático" na mão
-- no n8n (abrir o workflow > Execute workflow). Ele só pega quem ainda não tem
-- o carimbo do ano, então não repete quem a fila já mandou.
--
--   UPDATE public.fila_worker_cfg SET aniversario_ativo = false WHERE id = true;
--   SELECT cron.unschedule('fila-aniversario');
--   SELECT cron.unschedule('lembrete-aula-1h');
--   UPDATE public.mensagens_fila SET estado = 'expirada', motivo = 'desfeito', atualizado_em = now() WHERE tipo = 'birthday' AND estado IN ('pendente', 'barrada');
-- -----------------------------------------------------------------------------
