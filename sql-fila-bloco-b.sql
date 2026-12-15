-- =============================================================================
-- Bloco B da saída do n8n: aniversário pela fila + view do lembrete de 1h
-- (docs/plano-disparos-sem-n8n.md)
--
-- Rodar INTEIRO no SQL Editor. Pode rodar a qualquer hora: NADA sai por causa
-- deste arquivo.
--   - O aniversário nasce DESLIGADO (fila_worker_cfg.aniversario_ativo = false):
--     a montagem do dia devolve 0 até a virada.
--   - A view do lembrete de 1h só é lida pela função lembrete-aula-1h, que só
--     roda quando o cron for criado (sql-fila-bloco-b-virada.sql).
--   - reivindicar_fila_lote continua igual para a régua; só abre espaço para a
--     linha de aniversário (que não tem mensalidade).
-- =============================================================================

BEGIN;

-- 1) Chave do aniversário na configuração da fila --------------------------
ALTER TABLE public.fila_worker_cfg
  ADD COLUMN IF NOT EXISTS aniversario_ativo boolean NOT NULL DEFAULT false;


-- 2) Montagem diária das linhas de aniversário -----------------------------
-- Mesmas regras da vw_aniversariantes_do_dia (a que o n8n lê), com estas
-- diferenças de propósito:
--   - telefone: COALESCE(NULLIF(TRIM(responsavel_telefone), ''), telefone).
--     A view do n8n fazia COALESCE(responsavel_telefone, telefone) e mandava
--     para o responsável com telefone VAZIO ('') em vez de cair no do aluno
--     (o mesmo vale para o telefone lido na hora do envio, em
--     reivindicar_fila_lote). Igual à régua d-3/d0;
--   - WhatsApp desconectado e limite do plano NÃO tiram a linha da fila: ela
--     entra e a reivindicar_fila_lote barra na hora do envio (e reabre no mesmo
--     dia quando o motivo passa). No n8n o aluno ficava sem parabéns, calado.
--   - Plano vencido há até 10 dias entra como 'barrada' (igual à régua);
--     vencido há mais tempo fica de fora.
-- Trava de domingo: conta que não envia no domingo não recebe linha no
-- domingo e, na segunda, recebe a do aniversariante de domingo.
CREATE OR REPLACE FUNCTION public.materializar_aniversarios_dia()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_dia    date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_ontem  date := (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1;
  v_dow    int  := EXTRACT(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo')::date)::int;
  v_quando timestamptz := (((now() AT TIME ZONE 'America/Sao_Paulo')::date + time '09:00') AT TIME ZONE 'America/Sao_Paulo');
  v_ativo  boolean;
  v_n      int := 0;
BEGIN
  SELECT c.aniversario_ativo INTO v_ativo FROM fila_worker_cfg c WHERE c.id = true;
  IF v_ativo IS NOT TRUE THEN
    RETURN 0;
  END IF;

  WITH aniversariantes AS (
    SELECT d.id AS devedor_id, d.user_id,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone) AS tel,
           u.plano_vencimento, u.trial_fim
      FROM devedores d
      JOIN usuarios u ON u.id = d.user_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id AND cc.enviar_aniversario = true
     WHERE d.data_nascimento IS NOT NULL
       AND (
            -- aniversário hoje (no domingo, só para quem envia no domingo)
            (EXTRACT(month FROM d.data_nascimento) = EXTRACT(month FROM v_dia)
             AND EXTRACT(day FROM d.data_nascimento) = EXTRACT(day FROM v_dia)
             AND NOT (v_dow = 0 AND cc.enviar_domingo IS FALSE))
         OR -- segunda-feira: aniversariante de domingo de quem não envia no domingo
            (v_dow = 1 AND cc.enviar_domingo IS FALSE
             AND EXTRACT(month FROM d.data_nascimento) = EXTRACT(month FROM v_ontem)
             AND EXTRACT(day FROM d.data_nascimento) = EXTRACT(day FROM v_ontem))
       )
       AND (d.enviado_aniversario_em IS NULL
            OR EXTRACT(year FROM d.enviado_aniversario_em) < EXTRACT(year FROM v_dia))
       AND (d.lixo IS NULL OR d.lixo = false)
       AND d.experimental IS NOT TRUE
       AND (d.comunicacoes_ativas IS NULL OR d.comunicacoes_ativas = true)
       AND usuario_tem_plano(d.user_id, 'pro')
       -- Conta que nunca conectou o WhatsApp (mensallizap.ultima_conexao vazio;
       -- toda conta já nasce com linha lá) não entra: viraria barrada todo dia.
       -- A desconectada que já conectou um dia entra e barra no envio.
       AND EXISTS (SELECT 1 FROM mensallizap mz
                    WHERE mz.user_id = d.user_id AND mz.ultima_conexao IS NOT NULL)
  ), com_estado AS (
    SELECT a.*,
           CASE
             WHEN usuario_pode_enviar(a.user_id) THEN 'pendente'
             WHEN a.plano_vencimento::date >= v_dia - 10
               OR a.trial_fim::date        >= v_dia - 10 THEN 'barrada'
           END AS estado
      FROM aniversariantes a
  ), inseridas AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para,
       estado, motivo, origem, dedupe_key)
    SELECT x.user_id, x.devedor_id, NULL, 'birthday', 'aniv', x.tel, v_quando,
           x.estado, CASE WHEN x.estado = 'barrada' THEN 'plano_vencido' END,
           'aniversario',
           public.mensagens_fila_dedupe_key(x.user_id, NULL, x.devedor_id, 'aniv', v_dia)
      FROM com_estado x
     WHERE x.estado IS NOT NULL
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM inseridas;

  RETURN v_n;
END $function$;

REVOKE ALL ON FUNCTION public.materializar_aniversarios_dia() FROM PUBLIC, anon, authenticated;


-- 3) reivindicar_fila_lote: aceita a linha de aniversário -------------------
-- Idêntica à que está no ar, com quatro mudanças (marcadas "Bloco B"):
--   a) os filtros "mensalidade_id IS NOT NULL" passam a aceitar tipo 'birthday';
--   b) aniversário sai depois das cobranças da conta (ordem 4);
--   c) dados do aniversário (instância, telefone atual, nome, modelo da conta);
--   d) situação do aniversário calculada antes da régua (sem mensalidade, a
--      régua o daria como 'paga').
CREATE OR REPLACE FUNCTION public.reivindicar_fila_lote(p_limite integer DEFAULT 20, p_por_conta integer DEFAULT 1, p_contas uuid[] DEFAULT NULL::uuid[])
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
     AND (fb.mensalidade_id IS NOT NULL OR fb.tipo = 'birthday')   -- Bloco B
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
     AND (f.mensalidade_id IS NOT NULL OR f.tipo = 'birthday')   -- Bloco B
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
                AND (f.mensalidade_id IS NOT NULL OR f.tipo = 'birthday')   -- Bloco B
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
             ORDER BY CASE f.janela WHEN 'd0' THEN 1 WHEN 'd+3' THEN 2
                                    WHEN 'aniv' THEN 4 ELSE 3 END,   -- Bloco B
                      f.agendado_para, f.id) AS rn
      FROM mensagens_fila f
     WHERE f.user_id = ANY(v_contas)
       AND f.estado = 'pendente'
       AND (f.mensalidade_id IS NOT NULL OR f.tipo = 'birthday')   -- Bloco B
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
              f.tipo, f.janela, f.tentativas, f.telefone,
              (f.origem = 'reposicao_domingo') AS repo_dom
  )
  SELECT
    a.id, a.user_id, a.devedor_id, a.mensalidade_id,
    a.tipo::text, a.janela::text, a.tentativas,
    COALESCE(v3.evolution_instance_name, v0.evolution_instance_name, v0d.evolution_instance_name, vd.evolution_instance_name, ab.instance_name)::text,
    COALESCE(v3.evolution_api_key,       v0.evolution_api_key,       v0d.evolution_api_key,       vd.evolution_api_key,       ab.api_key)::text,
    COALESCE(v3.evolution_api_url,       v0.evolution_api_url,       v0d.evolution_api_url,       vd.evolution_api_url,       ab.api_url)::text,
    COALESCE(v3.template_mensagem,       v0.template_mensagem,       v0d.template_mensagem,       vd.template_mensagem,       ab.template)::text,
    COALESCE(v3.telefone, v0.telefone, v0d.telefone, vd.telefone, ab.telefone, a.telefone)::text,
    COALESCE(v3.nome_cliente,     v0.nome_cliente,     v0d.nome_cliente,     vd.nome_cliente,     ab.nome)::text,
    COALESCE(v3.nome_aluno_real,  v0.nome_aluno_real,  v0d.nome_aluno_real,  vd.nome_aluno_real,  ab.nome)::text,
    COALESCE(v3.nome_responsavel, v0.nome_responsavel, v0d.nome_responsavel, vd.nome_responsavel, ab.nome_responsavel)::text,
    COALESCE(v3.nome_empresa,     v0.nome_empresa,     v0d.nome_empresa,     vd.nome_empresa,     ab.nome_empresa)::text,
    COALESCE(v3.chave_pix,        v0.chave_pix,        v0d.chave_pix,        vd.chave_pix)::text,
    COALESCE(v3.portal_token,     v0.portal_token,     v0d.portal_token,     vd.portal_token)::text,
    COALESCE(v3.metodo_pagamento, v0.metodo_pagamento, v0d.metodo_pagamento, vd.metodo_pagamento)::text,
    COALESCE(v3.valor_em_aberto,  v0.valor_em_aberto,  v0d.valor_em_aberto,  vd.valor_em_aberto)::numeric,
    vd.valor_multa::numeric,
    vd.valor_juros::numeric,
    COALESCE(vd.valor_total, v3.valor_em_aberto, v0.valor_em_aberto, v0d.valor_em_aberto)::numeric,
    COALESCE(v3.data_vencimento, v0.data_vencimento, v0d.data_vencimento, vd.data_vencimento)::date,
    COALESCE(vd.dias_atraso, 0)::int,
    COALESCE(v3.total_envios, v0.total_envios, v0d.total_envios, vd.total_envios, 0)::int,
    -- Por que a view não devolveu a parcela. Só 'dados' é falha de verdade.
    (CASE
       -- Bloco B: aniversário não tem mensalidade; decide antes da régua.
       WHEN a.janela = 'aniv' THEN
         CASE
           WHEN ab.devedor_id IS NULL OR ab.lixo OR ab.experimental
             OR ab.comunicacoes_ativas IS FALSE THEN 'nao_precisava'
           WHEN ab.enviado_aniversario_em IS NOT NULL
            AND EXTRACT(year FROM ab.enviado_aniversario_em) >= EXTRACT(year FROM v_hoje) THEN 'ja_enviada'
           WHEN ab.enviar_aniversario IS NOT TRUE
             OR NOT usuario_tem_plano(a.user_id, 'pro') THEN 'nao_precisava'
           WHEN NOT usuario_pode_enviar(a.user_id) THEN 'plano_vencido'
           WHEN ab.conectado IS NOT TRUE THEN 'whatsapp_offline'
           WHEN EXISTS (
                  SELECT 1 FROM controle_planos cp
                   WHERE cp.user_id = a.user_id
                     AND cp.limite_mensal IS NOT NULL
                     AND cp.usage_count >= cp.limite_mensal) THEN 'limite_plano'
           ELSE 'ok'
         END
       WHEN COALESCE(v3.parcela_id, v0.parcela_id, v0d.parcela_id, vd.parcela_id) IS NOT NULL THEN 'ok'
       WHEN m.id IS NULL OR m.status = 'pago' OR COALESCE(m.lixo, false) THEN 'paga'
       WHEN m.status <> 'pendente' THEN 'nao_precisava'
       -- aluno inativo, na lixeira ou com mensagens bloqueadas
       WHEN dv.id IS NULL OR dv.assinatura_ativa IS NOT TRUE
         OR COALESCE(dv.lixo, false) OR COALESCE(dv.bloquear_mensagens, false) THEN 'nao_precisava'
       -- vencimento mudou e não bate mais com a janela (reposição: venceu ontem)
       WHEN (a.janela = 'd-3' AND m.data_vencimento IS DISTINCT FROM v_hoje + 3)
         OR (a.janela = 'd0'  AND m.data_vencimento IS DISTINCT FROM
                                  CASE WHEN a.repo_dom THEN v_hoje - 1 ELSE v_hoje END)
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
  LEFT JOIN vw_parcelas_lembrete_3dias v3  ON a.janela = 'd-3' AND v3.parcela_id = a.mensalidade_id
  LEFT JOIN vw_parcelas_no_dia         v0  ON a.janela = 'd0'  AND NOT a.repo_dom AND v0.parcela_id = a.mensalidade_id
  LEFT JOIN vw_parcelas_no_dia_domingo v0d ON a.janela = 'd0'  AND a.repo_dom     AND v0d.parcela_id = a.mensalidade_id
  LEFT JOIN vw_parcelas_3dias_depois   vd  ON a.janela = 'd+3' AND vd.parcela_id = a.mensalidade_id
  -- Bloco B: dados do aniversário, lidos na hora do envio (mesmas fontes da
  -- vw_aniversariantes_do_dia que o n8n usava).
  LEFT JOIN LATERAL (
    SELECT d.id AS devedor_id,
           d.nome,
           NULLIF(TRIM(BOTH FROM d.responsavel_nome), '') AS nome_responsavel,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone) AS telefone,
           COALESCE(d.lixo, false) AS lixo,
           (d.experimental IS TRUE) AS experimental,
           d.comunicacoes_ativas,
           d.enviado_aniversario_em,
           u.nome_empresa,
           mz.instance_name,
           mz.conectado,
           cca.enviar_aniversario,
           (SELECT cfg.valor FROM config cfg WHERE cfg.chave = 'evolution_api_key' LIMIT 1) AS api_key,
           (SELECT cfg.valor FROM config cfg WHERE cfg.chave = 'evolution_api_url' LIMIT 1) AS api_url,
           (SELECT t.mensagem FROM templates t
             WHERE t.user_id = a.user_id AND t.tipo = 'birthday' AND t.ativo = true
             ORDER BY (t.is_padrao IS TRUE), t.updated_at DESC NULLS LAST
             LIMIT 1) AS template
      FROM devedores d
      JOIN usuarios u ON u.id = d.user_id
      LEFT JOIN mensallizap mz ON mz.user_id = d.user_id
      LEFT JOIN configuracoes_cobranca cca ON cca.user_id = d.user_id
     WHERE d.id = a.devedor_id AND d.user_id = a.user_id
  ) ab ON a.janela = 'aniv';
END $function$;


-- 4) View do lembrete de 1h, lida só pela função lembrete-aula-1h ----------
-- Mesmas três fontes e regras da vw_aulas_lembrete_1hora (a do n8n), com:
--   - `conectado` como COLUNA, não filtro: WhatsApp caído deixa a aula sem
--     carimbo e a função tenta de novo na rodada seguinte (mesma lição do
--     lembrete de 24h). No n8n a aula sumia da view e ficava sem lembrete;
--   - sem chave da Evolution e sem modelo (a função busca);
--   - janela de 53 a 65 min antes da aula (12 min), com a função rodando a
--     cada 5 min (o n8n: 55 a 75 min, a cada 15). O aluno recebe mais perto de
--     "1 hora"; cada aula passa por 2 ou 3 rodadas (3 em horário de 5 em 5
--     min). O carimbo lembrete_enviado_em é lido nos três ramos, então quem
--     já recebeu não volta na rodada seguinte;
--   - só o service_role lê (sem pode_ver_painel_admin, igual à de 24h).
DROP VIEW IF EXISTS public.vw_aulas_lembrete_1h;
CREATE VIEW public.vw_aulas_lembrete_1h AS
  -- aula avulsa / experimental (agendamentos)
  SELECT 'agendamentos'::text AS origem,
         ag.id AS registro_id,
         ag.devedor_id, ag.user_id,
         a.horario, a.descricao,
         d.nome AS nome_cliente,
         d.telefone,
         u.nome_empresa,
         mz.instance_name AS evolution_instance_name,
         COALESCE(mz.conectado, false) AS conectado
    FROM agendamentos ag
    JOIN aulas a ON a.id = ag.aula_id
    JOIN devedores d ON d.id = ag.devedor_id
    JOIN usuarios u ON u.id = ag.user_id
    JOIN configuracoes_cobranca cc ON cc.user_id = ag.user_id AND cc.enviar_lembrete_aula = true
    LEFT JOIN mensallizap mz ON mz.user_id = ag.user_id
    LEFT JOIN controle_planos cp ON cp.user_id = ag.user_id
   WHERE ag.status = 'confirmado'
     AND a.ativo = true
     AND (d.lixo IS NULL OR d.lixo = false)
     AND (d.comunicacoes_ativas IS NULL OR d.comunicacoes_ativas = true)
     AND ((ag.data + a.horario) AT TIME ZONE 'America/Sao_Paulo') >= now() + interval '53 minutes'
     AND ((ag.data + a.horario) AT TIME ZONE 'America/Sao_Paulo') <= now() + interval '65 minutes'
     AND ag.lembrete_enviado_em IS NULL
     AND (cp.usage_count < cp.limite_mensal OR cp.limite_mensal IS NULL)
     AND usuario_pode_enviar(ag.user_id)
     AND usuario_tem_plano(ag.user_id, 'pro')
  UNION ALL
  -- aluno fixo de turma (aulas_fixos)
  SELECT 'aulas_fixos'::text,
         af.id,
         af.devedor_id, af.user_id,
         a.horario, a.descricao,
         d.nome,
         d.telefone,
         u.nome_empresa,
         mz.instance_name,
         COALESCE(mz.conectado, false)
    FROM aulas_fixos af
    JOIN aulas a ON a.id = af.aula_id
    JOIN devedores d ON d.id = af.devedor_id
    JOIN usuarios u ON u.id = af.user_id
    JOIN configuracoes_cobranca cc ON cc.user_id = af.user_id AND cc.enviar_lembrete_aula = true
    LEFT JOIN mensallizap mz ON mz.user_id = af.user_id
    LEFT JOIN controle_planos cp ON cp.user_id = af.user_id
   WHERE a.ativo = true
     AND (d.lixo IS NULL OR d.lixo = false)
     AND (d.comunicacoes_ativas IS NULL OR d.comunicacoes_ativas = true)
     AND a.dia_semana::numeric = EXTRACT(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo'))
     AND a.horario >= (now() AT TIME ZONE 'America/Sao_Paulo')::time + interval '53 minutes'
     AND a.horario <= (now() AT TIME ZONE 'America/Sao_Paulo')::time + interval '65 minutes'
     AND (af.lembrete_enviado_em IS NULL
          OR (af.lembrete_enviado_em AT TIME ZONE 'America/Sao_Paulo')::date < (now() AT TIME ZONE 'America/Sao_Paulo')::date)
     AND NOT EXISTS (SELECT 1 FROM ausencias_fixos ax
                      WHERE ax.aula_id = af.aula_id AND ax.devedor_id = af.devedor_id
                        AND ax.data = (now() AT TIME ZONE 'America/Sao_Paulo')::date)
     AND (cp.usage_count < cp.limite_mensal OR cp.limite_mensal IS NULL)
     AND usuario_pode_enviar(af.user_id)
     AND usuario_tem_plano(af.user_id, 'pro')
  UNION ALL
  -- aluno individual da Agenda Nova (aulas.devedor_id)
  SELECT 'aulas'::text,
         a.id,
         a.devedor_id, a.user_id,
         a.horario, a.descricao,
         d.nome,
         d.telefone,
         u.nome_empresa,
         mz.instance_name,
         COALESCE(mz.conectado, false)
    FROM aulas a
    JOIN devedores d ON d.id = a.devedor_id
    JOIN usuarios u ON u.id = a.user_id
    JOIN configuracoes_cobranca cc ON cc.user_id = a.user_id AND cc.enviar_lembrete_aula = true
    LEFT JOIN mensallizap mz ON mz.user_id = a.user_id
    LEFT JOIN controle_planos cp ON cp.user_id = a.user_id
   WHERE a.ativo = true
     AND a.devedor_id IS NOT NULL
     AND (d.lixo IS NULL OR d.lixo = false)
     AND (d.comunicacoes_ativas IS NULL OR d.comunicacoes_ativas = true)
     AND a.dia_semana::numeric = EXTRACT(dow FROM (now() AT TIME ZONE 'America/Sao_Paulo'))
     AND a.horario >= (now() AT TIME ZONE 'America/Sao_Paulo')::time + interval '53 minutes'
     AND a.horario <= (now() AT TIME ZONE 'America/Sao_Paulo')::time + interval '65 minutes'
     AND (a.lembrete_enviado_em IS NULL
          OR (a.lembrete_enviado_em AT TIME ZONE 'America/Sao_Paulo')::date < (now() AT TIME ZONE 'America/Sao_Paulo')::date)
     AND NOT EXISTS (SELECT 1 FROM ausencias_fixos ax
                      WHERE ax.aula_id = a.id AND ax.devedor_id = a.devedor_id
                        AND ax.data = (now() AT TIME ZONE 'America/Sao_Paulo')::date)
     AND NOT EXISTS (SELECT 1 FROM presencas p
                      WHERE p.aula_id = a.id AND p.devedor_id = a.devedor_id
                        AND p.presente = false
                        AND p.data = (now() AT TIME ZONE 'America/Sao_Paulo')::date)
     AND NOT EXISTS (SELECT 1 FROM aulas_fixos af2
                      WHERE af2.aula_id = a.id AND af2.devedor_id = a.devedor_id)
     AND (cp.usage_count < cp.limite_mensal OR cp.limite_mensal IS NULL)
     AND usuario_pode_enviar(a.user_id)
     AND usuario_tem_plano(a.user_id, 'pro');

-- Ninguém de fora lê: telefone e nome de aluno de todas as contas.
REVOKE ALL ON public.vw_aulas_lembrete_1h FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vw_aulas_lembrete_1h TO service_role;

COMMIT;

-- Conferência (rodar à parte, depois do COMMIT):
--   SELECT aniversario_ativo FROM fila_worker_cfg;                          -- false
--   SELECT public.materializar_aniversarios_dia();                          -- 0 (desligado)
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--    WHERE table_name = 'vw_aulas_lembrete_1h';                             -- só postgres e service_role
