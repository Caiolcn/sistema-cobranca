-- Bloco A — régua d-3 / d0 / d+3 100% pela fila, uma conta por vez (05/12/2026)
-- ---------------------------------------------------------------------------
-- POR QUÊ: o n8n sai da régua. A fila passa a mandar tudo sozinha, com ritmo
-- por NÚMERO (prioridade nº 1: nenhum número bloqueado e toda mensagem chega).
-- Hoje uma conta com 24 cobranças manda tudo em ~15 min.
--
-- ORDEM DA VIRADA (à noite, fora da janela):
--   1. No n8n, DESATIVAR "Cobranças Automatizadas 3 em 1" ANTES de rodar
--      qualquer SQL (a pausa 8:54 / 9:20 deixa de existir; com os dois ligados
--      o aluno recebe duas vezes).
--   2. sql-fila-worker-ajustes-revisao.sql (uma vez só).
--   3. ESTE arquivo (pode rodar de novo sem estragar nada).
--   4. npx supabase functions deploy mensagens-worker --no-verify-jwt --yes
--      npx supabase functions deploy relatorio-mensagens --no-verify-jwt --yes
--   5. Antes das 8:31, conferir no painel do Supabase (Edge Functions) que as
--      duas funções estão na versão nova (o mensagens-worker em produção era a
--      v24, de 27/11, sem os ajustes de 30/11).
-- VOLTA ATRÁS: update fila_worker_cfg set ativo = false where id = true;
--              + reativar o workflow no n8n.
--
-- O QUE FAZ
--  1) fila_worker_cfg ganha o ritmo: 1 mensagem por conta a cada 4 min + sorteio
--     de 0 a 2 min (sem padrão fixo), teto de 12 por hora por conta, janela
--     8:30–18:00 (Brasília). Faltou capacidade -> janela maior, NUNCA ritmo maior.
--  2) fila_ritmo_conta: "próximo envio permitido" de cada conta.
--  3) materializar_fila_dia: além de 'barrada / whatsapp_offline', cria como
--     barrada 'plano_vencido' (plano do Mensalli vencido há até 10 dias) e
--     'limite_plano' (d-3/d0 com o uso do mês no limite). Prioridade:
--     plano_vencido > limite_plano > whatsapp_offline.
--  4) reivindicar_fila_lote reescrita:
--     - REABRE as barradas de hoje cujo motivo deixou de valer (reconectou,
--       pagou o plano, fez upgrade) — sem gastar tentativa, no ritmo normal;
--     - só pega conta cuja vez chegou e que não bateu o teto da hora (conta
--       TODO envio do número na última hora, inclusive confirmação de pagamento);
--     - 1 linha por conta, "vence hoje" primeiro;
--     - não pega mais linha presa em 'enviando' (fechar_fila_presa cuida);
--     - coluna nova "situacao": ok | paga | nao_precisava | ja_enviada |
--       plano_vencido | whatsapp_offline | limite_plano | dados.
--  5) devolver_fila / encerrar_sem_envio: usadas pelo mensagens-worker.
--  6) reivindicar_envio_barrada ("Enviar agora" da Central) passa a recusar
--     plano_vencido e limite_plano (antes só olhava a conexão).
--  7) semear_ritmo_dia (8:30, 1ª mensagem de cada conta sorteada entre 8:31 e
--     8:45) e encerrar_fila_dia (fim da janela: o que não saiu vira 'expirada'
--     com motivo 'fora_do_horario' e aparece na Central).
--  8) vigia_fila: alertas lidos pelo relatorio-mensagens {canal:'vigia'}.
--     Não chama a Evolution. Não alerta plano_vencido (é do gestor, não nosso).
--  9) Crons (UTC = BRT + 3): worker a cada minuto 8:31–17:59; remove
--     fila-worker-sobra e fila-reconciliar-pos-n8n; encerrar 18:00; vigia
--     9:15 e 12:15; fechamento 18:15.
--
-- PARA ESTICAR A JANELA (ex.: até 20:00). Teto: hora_fim <= 20:59 — as views
-- usam CURRENT_DATE e a cron trabalha em UTC, que vira o dia às 21:00 BRT.
-- Copie, troque os horários e rode tudo junto:
--   update public.fila_worker_cfg set hora_fim = '20:00' where id = true;
--   select cron.alter_job((select jobid from cron.job where jobname = 'fila-worker-tarde'),     schedule := '* 12-22 * * *');  -- até 19:59 BRT
--   select cron.alter_job((select jobid from cron.job where jobname = 'fila-encerrar'),         schedule := '0 23 * * *');     -- 20:00 BRT
--   select cron.alter_job((select jobid from cron.job where jobname = 'fila-vigia-fechamento'), schedule := '15 23 * * *');    -- 20:15 BRT
-- Regra: fila-worker-tarde vai até a hora UTC de (hora_fim - 1 min);
-- fila-encerrar = hora_fim; fechamento = hora_fim + 15 min (em UTC, +3h).
-- Para voltar ao padrão: hora_fim '18:00', '* 12-20 * * *', '0 21 * * *', '15 21 * * *'.
-- ---------------------------------------------------------------------------

-- 0) Trava: sem o passo 1, toda cron do worker dá erro antes do net.http_post
DO $$
BEGIN
  IF to_regproc('public.fechar_fila_presa') IS NULL THEN
    RAISE EXCEPTION 'Rode antes o sql-fila-worker-ajustes-revisao.sql';
  END IF;
END $$;

-- 1) Configuração do ritmo
ALTER TABLE public.fila_worker_cfg ADD COLUMN IF NOT EXISTS intervalo_min_seg       integer NOT NULL DEFAULT 240;
ALTER TABLE public.fila_worker_cfg ADD COLUMN IF NOT EXISTS intervalo_extra_max_seg integer NOT NULL DEFAULT 120;
ALTER TABLE public.fila_worker_cfg ADD COLUMN IF NOT EXISTS teto_hora_conta         integer NOT NULL DEFAULT 12;
ALTER TABLE public.fila_worker_cfg ADD COLUMN IF NOT EXISTS hora_inicio             time    NOT NULL DEFAULT '08:30';
ALTER TABLE public.fila_worker_cfg ADD COLUMN IF NOT EXISTS hora_fim                time    NOT NULL DEFAULT '18:00';

ALTER TABLE public.fila_worker_cfg DROP CONSTRAINT IF EXISTS fila_worker_cfg_janela_chk;
ALTER TABLE public.fila_worker_cfg ADD CONSTRAINT fila_worker_cfg_janela_chk
  CHECK (hora_fim <= time '20:59' AND hora_inicio < hora_fim);

UPDATE public.fila_worker_cfg
   SET max_por_rodada = 20,          -- cabe numa rodada de 60s
       max_por_conta_rodada = 1,     -- 1 por conta por rodada (o ritmo vem do intervalo)
       atualizado_em = now()
 WHERE id = true;

-- 2) Próximo envio permitido por conta (só o service_role mexe: RLS ligado, sem policy)
CREATE TABLE IF NOT EXISTS public.fila_ritmo_conta (
  user_id          uuid PRIMARY KEY,
  proximo_envio_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.fila_ritmo_conta ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fila_ritmo_conta FROM anon, authenticated;

-- 3) Montagem das 8:30 com barradas recuperáveis
--    Parte 1 (pendentes pelas views) e parte 3 (whatsapp_offline) iguais às de
--    antes. Parte 2 nova: os MESMOS filtros das vw_parcelas_*, menos
--    usuario_pode_enviar() (-> plano_vencido) e menos o limite do plano em
--    d-3/d0 (-> limite_plano). Roda antes da parte 3, então o ON CONFLICT
--    garante a prioridade plano_vencido > limite_plano > whatsapp_offline.
CREATE OR REPLACE FUNCTION public.materializar_fila_dia()
 RETURNS TABLE(inseridas integer, barradas integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_dia DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_quando TIMESTAMPTZ := ((v_dia + time '09:00') AT TIME ZONE 'America/Sao_Paulo');
  v_ins INT := 0; v_bar INT := 0; v_rec INT := 0;
BEGIN
  -- Parte 1: o que sai hoje
  WITH previstas AS (
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'pre_due_3days' AS tp, 'd-3' AS jan, vw.telefone FROM vw_parcelas_lembrete_3dias vw
    UNION ALL
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'due_day', 'd0',  vw.telefone FROM vw_parcelas_no_dia vw
    UNION ALL
    -- tipo 'overdue' para casar com o que o nó "Log Falha Atr" grava.
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'overdue', 'd+3', vw.telefone FROM vw_parcelas_3dias_depois vw
  ), inseridas_cte AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para, estado, origem, dedupe_key)
    SELECT DISTINCT ON (public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.jan, v_dia))
      p.user_id, p.devedor_id, p.parcela_id, p.tp, p.jan, p.telefone, v_quando, 'pendente', 'materializador',
      public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.jan, v_dia)
    FROM previstas p
    ORDER BY public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.jan, v_dia), p.tp
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_ins FROM inseridas_cte;

  -- Parte 2: barradas que podem reabrir no mesmo dia (plano_vencido / limite_plano)
  WITH base AS (
    -- d-3: filtros de vw_parcelas_lembrete_3dias, sem pode_enviar, sem limite e sem conexão
    SELECT 'd-3'::text AS jan, 'pre_due_3days'::text AS tp, m.id AS parcela_id, d.id AS devedor_id, d.user_id AS uid,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone) AS tel
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id AND cc.enviar_3_dias_antes = true
     WHERE m.status = 'pendente' AND m.enviado_3dias = false
       AND m.data_vencimento = (CURRENT_DATE + interval '3 days')
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'pro')
    UNION ALL
    -- d0: filtros de vw_parcelas_no_dia
    SELECT 'd0', 'due_day', m.id, d.id, d.user_id,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone)
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id AND cc.enviar_no_dia = true
     WHERE m.status = 'pendente' AND m.enviado_no_dia = false
       AND m.data_vencimento = CURRENT_DATE
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'starter')
    UNION ALL
    -- d+3: filtros de vw_parcelas_3dias_depois (sem limite do plano, como a view)
    SELECT 'd+3', 'overdue', m.id, d.id, d.user_id,
           COALESCE(d.responsavel_telefone, d.telefone)
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca c ON c.user_id = d.user_id
     WHERE (m.data_vencimento = (CURRENT_DATE - interval '3 days')
            OR (EXTRACT(dow FROM CURRENT_DATE) = 1 AND c.enviar_domingo = false
                AND m.data_vencimento = (CURRENT_DATE - interval '4 days')))
       AND m.status <> 'pago'
       AND (m.enviado_3dias_depois IS NULL OR m.enviado_3dias_depois = false)
       AND c.enviar_3_dias_depois = true
       AND NOT (EXTRACT(dow FROM CURRENT_DATE) = 0 AND c.enviar_domingo = false)
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND d.assinatura_ativa = true
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'pro')
  ), com_motivo AS (
    SELECT b.*,
           CASE
             WHEN NOT usuario_pode_enviar(b.uid) THEN
               CASE WHEN u.plano_vencimento::date >= CURRENT_DATE - 10
                      OR u.trial_fim::date        >= CURRENT_DATE - 10
                    THEN 'plano_vencido' END        -- vencido há mais de 10 dias: fora da fila
             WHEN b.jan IN ('d-3', 'd0') AND EXISTS (
                    SELECT 1 FROM controle_planos cp
                     WHERE cp.user_id = b.uid
                       AND cp.limite_mensal IS NOT NULL
                       AND cp.usage_count >= cp.limite_mensal) THEN 'limite_plano'
           END AS mot
      FROM base b
      JOIN usuarios u ON u.id = b.uid
  ), recuperaveis_cte AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para, estado, motivo, origem, dedupe_key)
    SELECT DISTINCT ON (public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.jan, v_dia))
      x.uid, x.devedor_id, x.parcela_id, x.tp, x.jan, x.tel, v_quando, 'barrada', x.mot, 'materializador',
      public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.jan, v_dia)
    FROM com_motivo x
    WHERE x.mot IS NOT NULL
    ORDER BY public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.jan, v_dia), x.tp
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_rec FROM recuperaveis_cte;

  -- Parte 3: WhatsApp desconectado às 8:30 (igual antes)
  WITH barradas_cte AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para, estado, motivo, origem, dedupe_key)
    SELECT DISTINCT ON (public.mensagens_fila_dedupe_key(
             o.user_id, o.parcela_id, o.devedor_id,
             CASE o.janela WHEN 'pre_due_3days' THEN 'd-3' WHEN 'due_day' THEN 'd0' ELSE 'd+3' END, v_dia))
      o.user_id, o.devedor_id, o.parcela_id,
      CASE o.janela WHEN 'pos_due_3days' THEN 'overdue' ELSE o.janela END,
      CASE o.janela WHEN 'pre_due_3days' THEN 'd-3' WHEN 'due_day' THEN 'd0' ELSE 'd+3' END,
      o.telefone, v_quando, 'barrada', 'whatsapp_offline', 'materializador',
      public.mensagens_fila_dedupe_key(
        o.user_id, o.parcela_id, o.devedor_id,
        CASE o.janela WHEN 'pre_due_3days' THEN 'd-3' WHEN 'due_day' THEN 'd0' ELSE 'd+3' END, v_dia)
    FROM vw_parcelas_barradas_offline o
    ORDER BY public.mensagens_fila_dedupe_key(
               o.user_id, o.parcela_id, o.devedor_id,
               CASE o.janela WHEN 'pre_due_3days' THEN 'd-3' WHEN 'due_day' THEN 'd0' ELSE 'd+3' END, v_dia), o.janela
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_bar FROM barradas_cte;

  RETURN QUERY SELECT v_ins, v_bar + v_rec;
END $function$;
REVOKE ALL ON FUNCTION public.materializar_fila_dia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.materializar_fila_dia() TO service_role;

-- 4) Reivindicar lote com reabertura + ritmo por conta (muda o retorno -> DROP + CREATE)
DROP FUNCTION IF EXISTS public.reivindicar_fila_lote(integer, integer, uuid[]);

CREATE FUNCTION public.reivindicar_fila_lote(p_limite integer DEFAULT 20, p_por_conta integer DEFAULT 1, p_contas uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(fila_id uuid, user_id uuid, devedor_id uuid, mensalidade_id uuid, tipo text, janela text, tentativas integer, instance_name text, api_key text, api_url text, template text, telefone text, nome_cliente text, nome_aluno_real text, nome_responsavel text, nome_empresa text, chave_pix text, portal_token text, metodo_pagamento text, valor numeric, valor_multa numeric, valor_juros numeric, valor_total numeric, data_vencimento date, dias_atraso integer, total_envios integer, situacao text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg    fila_worker_cfg%ROWTYPE;
  v_hoje   date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_hora   time := (now() AT TIME ZONE 'America/Sao_Paulo')::time;
  v_contas uuid[];
BEGIN
  SELECT * INTO v_cfg FROM fila_worker_cfg c WHERE c.id = true;

  -- Fora da janela ninguém manda (nem com force).
  IF v_hora < COALESCE(v_cfg.hora_inicio, time '08:30')
     OR v_hora >= COALESCE(v_cfg.hora_fim, time '18:00') THEN
    RETURN;
  END IF;

  -- Reabre as barradas de HOJE cujo motivo deixou de valer. Sem gastar
  -- tentativa; voltam como 'pendente' e saem no ritmo normal da conta.
  UPDATE mensagens_fila fb
     SET estado = 'pendente', motivo = NULL, atualizado_em = now()
   WHERE fb.estado = 'barrada'
     AND fb.mensalidade_id IS NOT NULL
     AND (fb.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
     AND (
          (fb.motivo = 'whatsapp_offline'
             AND EXISTS (SELECT 1 FROM mensallizap mz
                          WHERE mz.user_id = fb.user_id AND mz.conectado = true))
       OR (fb.motivo = 'plano_vencido' AND usuario_pode_enviar(fb.user_id))
       OR (fb.motivo = 'limite_plano'
             AND NOT EXISTS (SELECT 1 FROM controle_planos cp
                              WHERE cp.user_id = fb.user_id
                                AND cp.limite_mensal IS NOT NULL
                                AND cp.usage_count >= cp.limite_mensal))
     );

  -- Conta que apareceu na fila depois do semear_ritmo_dia (ou reabriu) ganha vez.
  -- Conta que já tem linha aqui mantém a vez dela (não fura o intervalo).
  INSERT INTO fila_ritmo_conta (user_id, proximo_envio_em)
  SELECT DISTINCT f.user_id, now()
    FROM mensagens_fila f
   WHERE f.estado = 'pendente'
     AND f.mensalidade_id IS NOT NULL
     AND (f.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date <= v_hoje
  ON CONFLICT DO NOTHING;

  -- Contas cuja vez chegou e que não bateram o teto da hora. A trava (FOR
  -- UPDATE SKIP LOCKED) + o novo "próximo envio" gravado AQUI garantem que
  -- duas rodadas sobrepostas nunca mandam duas da mesma conta.
  WITH candidatas AS (
    SELECT r.user_id
      FROM fila_ritmo_conta r
     WHERE r.proximo_envio_em <= now()
       AND (p_contas IS NULL OR r.user_id = ANY(p_contas))
       AND EXISTS (
             SELECT 1 FROM mensagens_fila f
              WHERE f.user_id = r.user_id
                AND f.estado = 'pendente'
                AND f.mensalidade_id IS NOT NULL
                AND (f.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date <= v_hoje)
       AND (  (SELECT count(*) FROM logs_mensagens l
                WHERE l.user_id = r.user_id
                  AND l.status = 'enviado'
                  AND l.enviado_em > now() - interval '1 hour')
            + (SELECT count(*) FROM mensagens_fila f2
                WHERE f2.user_id = r.user_id AND f2.estado = 'enviando')
           ) < COALESCE(v_cfg.teto_hora_conta, 12)
     ORDER BY r.proximo_envio_em
     LIMIT GREATEST(p_limite, 1)
     FOR UPDATE OF r SKIP LOCKED
  ), vez AS (
    UPDATE fila_ritmo_conta r
       SET proximo_envio_em = now() + make_interval(secs =>
             COALESCE(v_cfg.intervalo_min_seg, 240)
             + floor(random() * (COALESCE(v_cfg.intervalo_extra_max_seg, 120) + 1))),
           atualizado_em = now()
      FROM candidatas c
     WHERE r.user_id = c.user_id
    RETURNING r.user_id
  )
  SELECT array_agg(vez.user_id) INTO v_contas FROM vez;

  IF v_contas IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH ranked AS (
    SELECT f.id,
           row_number() OVER (
             PARTITION BY f.user_id
             ORDER BY CASE f.janela WHEN 'd0' THEN 1 WHEN 'd+3' THEN 2 ELSE 3 END,
                      f.agendado_para, f.id) AS rn
      FROM mensagens_fila f
     WHERE f.user_id = ANY(v_contas)
       AND f.estado = 'pendente'
       AND f.mensalidade_id IS NOT NULL
       AND (f.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date <= v_hoje
  ),
  escolhidas AS (
    SELECT ranked.id FROM ranked WHERE ranked.rn <= GREATEST(p_por_conta, 1)
  ),
  travadas AS (
    SELECT f.id FROM mensagens_fila f
     WHERE f.id IN (SELECT escolhidas.id FROM escolhidas)
       AND f.estado = 'pendente'
     FOR UPDATE SKIP LOCKED
  ),
  atualizadas AS (
    UPDATE mensagens_fila f SET estado = 'enviando', atualizado_em = now()
     WHERE f.id IN (SELECT travadas.id FROM travadas)
    RETURNING f.id, f.user_id, f.devedor_id, f.mensalidade_id,
              f.tipo, f.janela, f.tentativas, f.telefone
  )
  SELECT
    a.id, a.user_id, a.devedor_id, a.mensalidade_id,
    a.tipo::text, a.janela::text, a.tentativas,
    COALESCE(v3.evolution_instance_name, v0.evolution_instance_name, vd.evolution_instance_name)::text,
    COALESCE(v3.evolution_api_key,       v0.evolution_api_key,       vd.evolution_api_key)::text,
    COALESCE(v3.evolution_api_url,       v0.evolution_api_url,       vd.evolution_api_url)::text,
    COALESCE(v3.template_mensagem,       v0.template_mensagem,       vd.template_mensagem)::text,
    COALESCE(v3.telefone, v0.telefone, vd.telefone, a.telefone)::text,
    COALESCE(v3.nome_cliente,     v0.nome_cliente,     vd.nome_cliente)::text,
    COALESCE(v3.nome_aluno_real,  v0.nome_aluno_real,  vd.nome_aluno_real)::text,
    COALESCE(v3.nome_responsavel, v0.nome_responsavel, vd.nome_responsavel)::text,
    COALESCE(v3.nome_empresa,     v0.nome_empresa,     vd.nome_empresa)::text,
    COALESCE(v3.chave_pix,        v0.chave_pix,        vd.chave_pix)::text,
    COALESCE(v3.portal_token,     v0.portal_token,     vd.portal_token)::text,
    COALESCE(v3.metodo_pagamento, v0.metodo_pagamento, vd.metodo_pagamento)::text,
    COALESCE(v3.valor_em_aberto,  v0.valor_em_aberto,  vd.valor_em_aberto)::numeric,
    vd.valor_multa::numeric,
    vd.valor_juros::numeric,
    COALESCE(vd.valor_total, v3.valor_em_aberto, v0.valor_em_aberto)::numeric,
    COALESCE(v3.data_vencimento, v0.data_vencimento, vd.data_vencimento)::date,
    COALESCE(vd.dias_atraso, 0)::int,
    COALESCE(v3.total_envios, v0.total_envios, vd.total_envios, 0)::int,
    -- Por que a view não devolveu a parcela. Só 'dados' é falha de verdade.
    (CASE
       WHEN COALESCE(v3.parcela_id, v0.parcela_id, vd.parcela_id) IS NOT NULL THEN 'ok'
       WHEN m.id IS NULL OR m.status = 'pago' OR COALESCE(m.lixo, false) THEN 'paga'
       WHEN m.status <> 'pendente' THEN 'nao_precisava'
       -- aluno inativo, na lixeira ou com mensagens bloqueadas
       WHEN dv.id IS NULL OR dv.assinatura_ativa IS NOT TRUE
         OR COALESCE(dv.lixo, false) OR COALESCE(dv.bloquear_mensagens, false) THEN 'nao_precisava'
       -- vencimento mudou e não bate mais com a janela
       WHEN (a.janela = 'd-3' AND m.data_vencimento IS DISTINCT FROM v_hoje + 3)
         OR (a.janela = 'd0'  AND m.data_vencimento IS DISTINCT FROM v_hoje)
         OR (a.janela = 'd+3' AND (m.data_vencimento IS NULL
                                   OR m.data_vencimento NOT IN (v_hoje - 3, v_hoje - 4))) THEN 'nao_precisava'
       -- envio daquela janela desligado na configuração (ou plano sem a janela)
       WHEN cc.user_id IS NULL
         OR (a.janela = 'd-3' AND cc.enviar_3_dias_antes  IS NOT TRUE)
         OR (a.janela = 'd0'  AND cc.enviar_no_dia        IS NOT TRUE)
         OR (a.janela = 'd+3' AND cc.enviar_3_dias_depois IS NOT TRUE)
         OR (a.janela IN ('d-3', 'd+3') AND NOT usuario_tem_plano(a.user_id, 'pro')) THEN 'nao_precisava'
       WHEN (a.janela = 'd-3' AND m.enviado_3dias IS TRUE)
         OR (a.janela = 'd0'  AND m.enviado_no_dia IS TRUE)
         OR (a.janela = 'd+3' AND m.enviado_3dias_depois IS TRUE) THEN 'ja_enviada'
       WHEN NOT usuario_pode_enviar(a.user_id) THEN 'plano_vencido'
       WHEN NOT EXISTS (SELECT 1 FROM mensallizap mz
                         WHERE mz.user_id = a.user_id AND mz.conectado = true) THEN 'whatsapp_offline'
       WHEN a.janela IN ('d-3', 'd0') AND EXISTS (
              SELECT 1 FROM controle_planos cp
               WHERE cp.user_id = a.user_id
                 AND cp.limite_mensal IS NOT NULL
                 AND cp.usage_count >= cp.limite_mensal) THEN 'limite_plano'
       ELSE 'dados'
     END)::text
  FROM atualizadas a
  LEFT JOIN mensalidades m            ON m.id = a.mensalidade_id
  LEFT JOIN devedores dv              ON dv.id = m.devedor_id
  LEFT JOIN configuracoes_cobranca cc ON cc.user_id = a.user_id
  LEFT JOIN vw_parcelas_lembrete_3dias v3 ON a.janela = 'd-3' AND v3.parcela_id = a.mensalidade_id
  LEFT JOIN vw_parcelas_no_dia         v0 ON a.janela = 'd0'  AND v0.parcela_id = a.mensalidade_id
  LEFT JOIN vw_parcelas_3dias_depois   vd ON a.janela = 'd+3' AND vd.parcela_id = a.mensalidade_id;
END $function$;

REVOKE ALL ON FUNCTION public.reivindicar_fila_lote(integer, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reivindicar_fila_lote(integer, integer, uuid[]) TO service_role;

-- 5a) Devolve a linha sem gastar tentativa e devolve a vez da conta
--     (rodada sem tempo e dryRun)
CREATE OR REPLACE FUNCTION public.devolver_fila(p_fila_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_user uuid;
BEGIN
  UPDATE mensagens_fila mf
     SET estado = 'pendente', atualizado_em = now()
   WHERE mf.id = p_fila_id AND mf.estado = 'enviando'
  RETURNING mf.user_id INTO v_user;

  IF v_user IS NULL THEN
    RETURN false;
  END IF;

  UPDATE fila_ritmo_conta r SET proximo_envio_em = now(), atualizado_em = now()
   WHERE r.user_id = v_user;
  RETURN true;
END $function$;
REVOKE ALL ON FUNCTION public.devolver_fila(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.devolver_fila(uuid) TO service_role;

-- 5b) Fecha a linha que NÃO deve sair agora e devolve a vez da conta
--     (nada saiu pelo número, então não gasta o intervalo)
CREATE OR REPLACE FUNCTION public.encerrar_sem_envio(p_fila_id uuid, p_situacao text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_estado text;
  v_motivo text;
  v_user   uuid;
BEGIN
  CASE p_situacao
    WHEN 'paga', 'ja_enviada', 'nao_precisava' THEN
      v_estado := 'concluida'; v_motivo := 'nao_precisava';
    WHEN 'plano_vencido', 'whatsapp_offline', 'limite_plano' THEN
      v_estado := 'barrada';   v_motivo := p_situacao;   -- reabre sozinha no mesmo dia
    ELSE
      v_estado := 'falhou';    v_motivo := 'dados incompletos (instância, telefone ou texto)';
  END CASE;

  UPDATE mensagens_fila mf
     SET estado = v_estado, motivo = v_motivo,
         tentativas = mf.tentativas + CASE WHEN v_estado = 'falhou' THEN 1 ELSE 0 END,
         atualizado_em = now()
   WHERE mf.id = p_fila_id AND mf.estado = 'enviando'
  RETURNING mf.user_id INTO v_user;

  IF v_user IS NULL THEN
    RETURN 'nao_estava_enviando';
  END IF;

  UPDATE fila_ritmo_conta r SET proximo_envio_em = now(), atualizado_em = now()
   WHERE r.user_id = v_user;
  RETURN v_estado;
END $function$;
REVOKE ALL ON FUNCTION public.encerrar_sem_envio(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.encerrar_sem_envio(uuid, text) TO service_role;

-- 6) "Enviar agora" da Central: recusa plano vencido e limite do plano.
--    Insere a checagem logo antes da leitura da conexão. Idempotente: se já
--    tem 'plano_vencido', não mexe; se o trecho não existe 1 vez, para tudo.
DO $$
DECLARE
  d text := pg_get_functiondef('public.reivindicar_envio_barrada'::regproc);
  procura text := 'SELECT mz.conectado, mz.instance_name INTO v_zap';
  n int;
BEGIN
  IF d LIKE '%plano_vencido%' THEN
    RAISE NOTICE 'reivindicar_envio_barrada já recusa plano_vencido — nada a fazer';
    RETURN;
  END IF;
  n := (length(d) - length(replace(d, procura, ''))) / length(procura);
  IF n <> 1 THEN
    RAISE EXCEPTION 'reivindicar_envio_barrada: trecho da conexão encontrado % vezes — nada alterado', n;
  END IF;
  d := replace(d, procura,
       E'-- Bloco A: plano do Mensalli vencido ou limite do plano (d-3/d0) estourado\n'
    || E'  IF NOT public.usuario_pode_enviar(v_f.user_id) THEN\n'
    || E'    RETURN QUERY SELECT NULL::uuid, ''plano_vencido'', NULL::text, NULL::text, NULL::uuid, NULL::text; RETURN;\n'
    || E'  END IF;\n'
    || E'  IF v_f.tipo IN (''pre_due_3days'', ''due_day'') AND EXISTS (\n'
    || E'    SELECT 1 FROM controle_planos cp\n'
    || E'     WHERE cp.user_id = v_f.user_id\n'
    || E'       AND cp.limite_mensal IS NOT NULL\n'
    || E'       AND cp.usage_count >= cp.limite_mensal\n'
    || E'  ) THEN\n'
    || E'    RETURN QUERY SELECT NULL::uuid, ''limite_plano'', NULL::text, NULL::text, NULL::uuid, NULL::text; RETURN;\n'
    || E'  END IF;\n\n  '
    || procura);
  EXECUTE d;
END $$;

-- 7a) 8:30: cada conta com fila hoje ganha a 1ª vez sorteada entre 8:31 e 8:45
CREATE OR REPLACE FUNCTION public.semear_ritmo_dia()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_base timestamptz := ((v_hoje + time '08:31') AT TIME ZONE 'America/Sao_Paulo');
  v_n int;
BEGIN
  INSERT INTO fila_ritmo_conta (user_id, proximo_envio_em, atualizado_em)
  SELECT f.user_id,
         GREATEST(now(), v_base) + make_interval(secs => floor(random() * 841)),
         now()
    FROM (SELECT DISTINCT mf.user_id FROM mensagens_fila mf
           WHERE mf.estado = 'pendente'
             AND (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje) f
  ON CONFLICT (user_id) DO UPDATE
     SET proximo_envio_em = EXCLUDED.proximo_envio_em, atualizado_em = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;
REVOKE ALL ON FUNCTION public.semear_ritmo_dia() FROM PUBLIC, anon, authenticated;

-- 7b) Fim da janela: o que não saiu hoje vira 'expirada' / 'fora_do_horario'
CREATE OR REPLACE FUNCTION public.encerrar_fila_dia()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_n int;
BEGIN
  UPDATE mensagens_fila mf
     SET estado = 'expirada', motivo = 'fora_do_horario', atualizado_em = now()
   WHERE mf.estado = 'pendente'
     AND (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date
         <= (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;
REVOKE ALL ON FUNCTION public.encerrar_fila_dia() FROM PUBLIC, anon, authenticated;

-- 8) Vigia: só lê o banco. alertas vazio = tudo certo.
CREATE OR REPLACE FUNCTION public.vigia_fila()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_hoje   date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_hora   time := (now() AT TIME ZONE 'America/Sao_Paulo')::time;
  v_cfg    fila_worker_cfg%ROWTYPE;
  v_fim    time;
  v_alerta text[] := ARRAY[]::text[];
  v_n      int;
  v_txt    text;
  v_total  int; v_conc int; v_pend int; v_fora int; v_barr int; v_falhou int;
BEGIN
  SELECT * INTO v_cfg FROM fila_worker_cfg c WHERE c.id = true;
  v_fim := COALESCE(v_cfg.hora_fim, time '18:00');

  IF v_cfg.id IS NULL OR NOT v_cfg.ativo THEN
    v_alerta := v_alerta || 'Fila DESLIGADA (fila_worker_cfg.ativo = false): nenhuma cobrança sai.'::text;
  END IF;

  SELECT string_agg(nome, ', ') INTO v_txt
    FROM unnest(ARRAY['fila-worker', 'fila-worker-tarde', 'fila-materializar', 'fila-encerrar']) AS nome
   WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = nome AND j.active);
  IF v_txt IS NOT NULL THEN
    v_alerta := v_alerta || ('Cron ausente ou inativa: ' || v_txt)::text;
  END IF;

  SELECT count(*),
         count(*) FILTER (WHERE mf.estado = 'concluida'),
         count(*) FILTER (WHERE mf.estado IN ('pendente', 'enviando')),
         count(*) FILTER (WHERE mf.estado = 'expirada' AND mf.motivo = 'fora_do_horario'),
         count(*) FILTER (WHERE mf.estado = 'barrada'),
         count(*) FILTER (WHERE mf.estado = 'falhou')
    INTO v_total, v_conc, v_pend, v_fora, v_barr, v_falhou
    FROM mensagens_fila mf
   WHERE (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje;

  IF v_hora >= time '08:45' AND v_total = 0 THEN
    v_alerta := v_alerta || 'Fila de hoje VAZIA depois das 8:45 — o fila-materializar rodou?'::text;
  END IF;

  -- Conta com linha esperando e vez vencida há mais de 15 min = fila travada
  IF v_hora < v_fim THEN
    SELECT count(DISTINCT mf.user_id) INTO v_n
      FROM mensagens_fila mf
      JOIN fila_ritmo_conta r ON r.user_id = mf.user_id
     WHERE mf.estado = 'pendente'
       AND (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
       AND r.proximo_envio_em < now() - interval '15 minutes';
    IF v_n > 0 THEN
      v_alerta := v_alerta || (v_n || ' conta(s) com cobrança esperando e sem envio há mais de 15 min (fila parada?)')::text;
    END IF;
  END IF;

  SELECT count(*) INTO v_n FROM mensagens_fila mf
   WHERE mf.estado = 'enviando' AND mf.atualizado_em < now() - interval '10 minutes';
  IF v_n > 0 THEN
    v_alerta := v_alerta || (v_n || ' linha(s) presas em "enviando" há mais de 10 min')::text;
  END IF;

  SELECT count(*) INTO v_n FROM mensagens_fila mf
   WHERE (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
     AND mf.motivo IN ('timeout_incerto', 'envio_incerto');
  IF v_n > 0 THEN
    v_alerta := v_alerta || (v_n || ' envio(s) "pode ter saído" hoje — conferir na Central antes de reenviar')::text;
  END IF;

  SELECT count(*) INTO v_n FROM mensagens_fila mf
   WHERE (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
     AND mf.motivo = 'flag_nao_gravada';
  IF v_n > 0 THEN
    v_alerta := v_alerta || (v_n || ' mensagem(ns) enviada(s) sem a marca de enviado gravada (risco de repetir)')::text;
  END IF;

  IF v_fora > 0 THEN
    v_alerta := v_alerta || (v_fora || ' cobrança(s) NÃO saíram até o fim da janela (fora_do_horario) — ver Central')::text;
  END IF;

  -- plano_vencido NÃO alerta (é decisão/pagamento do gestor). limite_plano alerta.
  SELECT count(*) INTO v_n FROM mensagens_fila mf
   WHERE (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje
     AND mf.estado = 'barrada' AND mf.motivo = 'limite_plano';
  IF v_n > 0 THEN
    v_alerta := v_alerta || (v_n || ' cobrança(s) barradas por limite do plano')::text;
  END IF;

  RETURN jsonb_build_object(
    'dia', v_hoje,
    'hora', to_char(v_hora, 'HH24:MI'),
    'fechamento', v_hora >= v_fim,
    'alertas', to_jsonb(v_alerta),
    'resumo', jsonb_build_object(
      'total', v_total, 'concluidas', v_conc, 'esperando', v_pend,
      'fora_do_horario', v_fora, 'barradas', v_barr, 'falhou', v_falhou)
  );
END $function$;
REVOKE ALL ON FUNCTION public.vigia_fila() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vigia_fila() TO service_role;

-- 9) Crons (UTC). Tira as do tempo do n8n e põe as novas.
SELECT cron.unschedule(jobid) FROM cron.job
 WHERE jobname IN ('fila-worker', 'fila-worker-sobra', 'fila-worker-tarde',
                   'fila-reconciliar-pos-n8n', 'fila-encerrar', 'fila-vigia',
                   'fila-vigia-fechamento', 'fila-materializar');

-- 8:30 BRT: monta a fila do dia e sorteia a 1ª vez de cada conta
SELECT cron.schedule('fila-materializar', '30 11 * * *', $cmd$
  SELECT public.materializar_fila_dia();
  SELECT public.semear_ritmo_dia();
$cmd$);

-- 8:31–8:59 BRT, a cada minuto
SELECT cron.schedule('fila-worker', '31-59 11 * * *', $cmd$
  SELECT public.fechar_fila_presa();
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

-- 9:00–17:59 BRT, a cada minuto (a função para sozinha em hora_fim)
SELECT cron.schedule('fila-worker-tarde', '* 12-20 * * *', $cmd$
  SELECT public.fechar_fila_presa();
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/mensagens-worker',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{}'::jsonb
  );
$cmd$);

-- 18:00 BRT (= hora_fim): o que não saiu vira fora_do_horario
SELECT cron.schedule('fila-encerrar', '0 21 * * *', $cmd$
  SELECT public.fechar_fila_presa();
  SELECT public.encerrar_fila_dia();
$cmd$);

-- 9:15 e 12:15 BRT: vigia (só manda mensagem se houver alerta)
SELECT cron.schedule('fila-vigia', '15 12,15 * * *', $cmd$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/relatorio-mensagens',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{"canal":"vigia"}'::jsonb
  );
$cmd$);

-- 18:15 BRT (= hora_fim + 15 min): fechamento do dia, sempre manda
SELECT cron.schedule('fila-vigia-fechamento', '15 21 * * *', $cmd$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/relatorio-mensagens',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    body := '{"canal":"vigia"}'::jsonb
  );
$cmd$);

-- Conferência. Esperado: tem_fechar_presa = true; cfg 20/1/240/120/12/08:30/18:00;
-- crons fila-* com os horários acima (sem fila-worker-sobra e sem
-- fila-reconciliar-pos-n8n); claim_tem_situacao = true; claim_pega_presa = false;
-- claim_reabre = true; materializa_recuperaveis = true; barrada_recusa_plano = true;
-- barradas_hoje por motivo; vigia devolve JSON.
SELECT
  to_regproc('public.fechar_fila_presa') IS NOT NULL                                     AS tem_fechar_presa,
  (SELECT row_to_json(c) FROM (SELECT ativo, max_por_rodada, max_por_conta_rodada, intervalo_min_seg,
          intervalo_extra_max_seg, teto_hora_conta, hora_inicio, hora_fim
          FROM public.fila_worker_cfg WHERE id = true) c)                                 AS cfg,
  (SELECT json_agg(json_build_object('nome', jobname, 'horario', schedule, 'ativa', active) ORDER BY jobname)
     FROM cron.job WHERE jobname LIKE 'fila-%')                                           AS crons,
  (pg_get_functiondef('public.reivindicar_fila_lote'::regproc) ~ 'situacao')            AS claim_tem_situacao,
  (pg_get_functiondef('public.reivindicar_fila_lote'::regproc) ~ 'f\.estado = ''enviando'' AND') AS claim_pega_presa,
  (pg_get_functiondef('public.reivindicar_fila_lote'::regproc) ~ 'fb\.motivo = ''plano_vencido''') AS claim_reabre,
  (pg_get_functiondef('public.materializar_fila_dia'::regproc) ~ 'plano_vencido')       AS materializa_recuperaveis,
  (pg_get_functiondef('public.reivindicar_envio_barrada'::regproc) ~ '''plano_vencido''') AS barrada_recusa_plano,
  (SELECT json_object_agg(COALESCE(motivo, '(sem motivo)'), n) FROM (
     SELECT mf.motivo, count(*) AS n FROM public.mensagens_fila mf
      WHERE mf.estado = 'barrada'
        AND (mf.agendado_para AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
      GROUP BY mf.motivo) b)                                                              AS barradas_hoje,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.fila_ritmo_conta'::regclass)  AS ritmo_rls,
  public.vigia_fila()                                                                     AS vigia_agora;
