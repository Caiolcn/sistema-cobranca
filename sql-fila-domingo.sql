-- Trava de domingo na fila (07/12/2026)
-- ---------------------------------------------------------------------------
-- POR QUÊ: configuracoes_cobranca.enviar_domingo = false quer dizer "não mande
-- cobrança no domingo". Hoje só o d+3 respeita. O lembrete d-3 e a cobrança do
-- dia (d0) saem no domingo mesmo assim — vinha do n8n (desde pelo menos out/2026)
-- e a fila nova copiou. Hoje são 15 contas com a opção desligada.
--
-- REGRA APROVADA (só contas com enviar_domingo = false; as outras não mudam):
--  1) d-3 no domingo: não entra na fila e NÃO é reposto na segunda (a cobrança
--     do dia, na quarta, cobre o aluno).
--  2) d0 no domingo: não entra. Na SEGUNDA, a mensalidade que venceu no domingo
--     entra na fila como cobrança do dia (janela 'd0', tipo 'due_day',
--     origem 'reposicao_domingo') com TEXTO FIXO do sistema ("venceu ontem,
--     domingo"), não com o modelo due_day do cliente ("Hoje é o dia..."). Ao
--     enviar marca enviado_no_dia = true (o worker marca pela janela 'd0') e
--     soma no uso do plano (incrementar_uso), igual ao d0 normal.
--  3) d+3: continua como está.
--  4) Barradas (whatsapp_offline / plano_vencido / limite_plano): no domingo não
--     nascem linhas d-3/d0 para essas contas (reconectar no domingo não manda
--     nada). Na segunda, a reposição segue as mesmas regras de barrada do d0.
--
-- O QUE ESTE ARQUIVO FAZ
--  a) vw_parcelas_lembrete_3dias e vw_parcelas_no_dia: ganham a trava de
--     domingo (só exclui quem tem enviar_domingo = false). São usadas pela
--     materializar_fila_dia e pela reivindicar_fila_lote (vivas).
--  b) vw_parcelas_no_dia_domingo (NOVA): a reposição da segunda, com os mesmos
--     filtros da vw_parcelas_no_dia e o texto fixo pronto em template_mensagem
--     (Pix ou link escolhido como o worker escolhe; data em dd/mm).
--  c) materializar_fila_dia: parte 1 inclui a reposição; partes 2 e 3 (barradas)
--     respeitam o domingo e criam a reposição barrada na segunda. A parte 3
--     também deixa de criar a "reposição" de d-3 da segunda (a vw de barradas
--     offline pegava vencimento +2 na segunda — contra a regra 1).
--  d) reivindicar_fila_lote: entende a reposição (busca na view nova e aceita
--     vencimento = ontem). Mesma assinatura, sem DROP.
--  e) reivindicar_envio_barrada ("Enviar agora" da Central): recusa a reposição
--     (montaria o texto com o modelo "Hoje é o dia"). Ela reabre sozinha quando
--     o WhatsApp volta / o plano é pago, e sai pelo worker com o texto certo.
--  f) vw_central_mensagens: a reposição aparece com tipo 'due_day_domingo'
--     (rótulo "Cobrança do dia (venceu domingo)" na tela) — na fila e no envio.
--     Índice parcial pequeno para essa busca não pesar.
--
-- ORDEM: rodar este arquivo inteiro no SQL Editor (de preferência fora da
-- janela 8:30–18:00). Depois, publicar o front (rótulo novo na Central). O
-- mensagens-worker e o relatorio-mensagens NÃO mudam.
-- VOLTA ATRÁS (as duas etapas, nesta ordem — só a 1ª NÃO basta: com a trava
-- nas views e sem a reposição de segunda, a cobrança do dia de quem tem
-- enviar_domingo = false nunca sairia):
--  1) rodar de novo as partes 3 e 4 do sql-fila-bloco-a.sql
--     (materializar_fila_dia e reivindicar_fila_lote);
--  2) tirar a trava das duas views, rodando o bloco abaixo (sem os "-- "):
--
-- DO $$
-- DECLARE v text; d text; trava text := ' AND (NOT ((EXTRACT(dow FROM CURRENT_DATE) = (0)::numeric) AND (cc.enviar_domingo IS FALSE)))';
-- BEGIN
--   FOREACH v IN ARRAY ARRAY['public.vw_parcelas_no_dia', 'public.vw_parcelas_lembrete_3dias'] LOOP
--     d := rtrim(btrim(pg_get_viewdef(v::regclass)), ';');
--     IF position(trava IN d) = 0 THEN
--       RAISE EXCEPTION '%: trava não encontrada no texto da view — nada alterado', v;
--     END IF;
--     EXECUTE 'CREATE OR REPLACE VIEW ' || v || ' AS ' || replace(d, trava, '');
--   END LOOP;
-- END $$;
--
-- A view nova vw_parcelas_no_dia_domingo, o índice e o rótulo na
-- vw_central_mensagens podem ficar (sem a reposição, ficam sem uso).
-- ---------------------------------------------------------------------------

-- 0) Trava: só roda em cima do Bloco A
DO $$
BEGIN
  IF to_regclass('public.fila_ritmo_conta') IS NULL OR to_regproc('public.fechar_fila_presa') IS NULL THEN
    RAISE EXCEPTION 'Rode antes o sql-fila-worker-ajustes-revisao.sql e o sql-fila-bloco-a.sql';
  END IF;
END $$;

-- a) Trava de domingo nas duas views da régua (patch cirúrgico, idempotente)
DO $$
DECLARE
  d text;
  procura text;
  trava text := ' AND (NOT ((EXTRACT(dow FROM CURRENT_DATE) = (0)::numeric) AND (cc.enviar_domingo IS FALSE)))';
  n int;
BEGIN
  -- vw_parcelas_no_dia
  d := rtrim(btrim(pg_get_viewdef('public.vw_parcelas_no_dia'::regclass)), ';');
  IF d LIKE '%enviar_domingo%' THEN
    RAISE NOTICE 'vw_parcelas_no_dia já tem a trava de domingo — nada a fazer';
  ELSE
    procura := '(m.data_vencimento = CURRENT_DATE)';
    n := (length(d) - length(replace(d, procura, ''))) / length(procura);
    IF n <> 1 THEN
      RAISE EXCEPTION 'vw_parcelas_no_dia: trecho do vencimento encontrado % vezes — nada alterado', n;
    END IF;
    EXECUTE 'CREATE OR REPLACE VIEW public.vw_parcelas_no_dia AS ' || replace(d, procura, procura || trava);
  END IF;

  -- vw_parcelas_lembrete_3dias
  d := rtrim(btrim(pg_get_viewdef('public.vw_parcelas_lembrete_3dias'::regclass)), ';');
  IF d LIKE '%enviar_domingo%' THEN
    RAISE NOTICE 'vw_parcelas_lembrete_3dias já tem a trava de domingo — nada a fazer';
  ELSE
    procura := '(m.data_vencimento = (CURRENT_DATE + ''3 days''::interval))';
    n := (length(d) - length(replace(d, procura, ''))) / length(procura);
    IF n <> 1 THEN
      RAISE EXCEPTION 'vw_parcelas_lembrete_3dias: trecho do vencimento encontrado % vezes — nada alterado', n;
    END IF;
    EXECUTE 'CREATE OR REPLACE VIEW public.vw_parcelas_lembrete_3dias AS ' || replace(d, procura, procura || trava);
  END IF;
END $$;

-- b) Reposição da segunda: mensalidade que venceu no domingo, conta com
--    enviar_domingo = false. Mesmos filtros e colunas da vw_parcelas_no_dia;
--    só muda o vencimento (ontem), o dia (segunda) e o texto (fixo).
--    Placeholders renderizados pelo worker (render.ts): {{nomeCliente}} =
--    responsável quando houver, senão o aluno; {{valorMensalidade}} = R$ 0,00;
--    {{linkPagamento}} só existe com metodo 'asaas_link' + portal_token (igual
--    ao worker); a data vai pronta em dd/mm (o {{dataVencimento}} sai dd/mm/aaaa).
CREATE OR REPLACE VIEW public.vw_parcelas_no_dia_domingo AS
SELECT x.parcela_id,
       x.devedor_id,
       x.valor_em_aberto,
       x.data_vencimento,
       x.descricao,
       x.total_envios,
       x.dias_restantes,
       x.nome_cliente,
       x.telefone,
       x.user_id,
       x.plano,
       x.evolution_instance_name,
       x.evolution_api_key,
       x.evolution_api_url,
       x.chave_pix,
       x.nome_empresa,
       x.usage_count,
       x.limite_mensal,
       ('Oi, {{nomeCliente}}! Tudo bem? 😃' || E'\n\n'
        || 'Passando para lembrar que a sua mensalidade venceu ontem, domingo ('
        || to_char(x.data_vencimento, 'DD/MM') || ').' || E'\n\n'
        || '💰 Valor: {{valorMensalidade}}'
        || CASE
             WHEN x.metodo_pagamento = 'asaas_link' AND COALESCE(x.portal_token, '') <> ''
               THEN E'\n' || '🔗 Link de pagamento: {{linkPagamento}}'
             WHEN NULLIF(TRIM(BOTH FROM x.chave_pix), '') IS NOT NULL
               THEN E'\n' || '🔑 Chave Pix: {{chavePix}}'
             ELSE ''
           END
        || E'\n\n' || 'Se você já fez o pagamento, pode desconsiderar esta mensagem. Qualquer dúvida, estou à disposição!'
        || E'\n\n' || '{{nomeEmpresa}}')::text AS template_mensagem,
       x.portal_token,
       x.metodo_pagamento,
       x.nome_aluno_real,
       x.nome_responsavel
  FROM (
    SELECT m.id AS parcela_id,
           m.devedor_id,
           m.valor AS valor_em_aberto,
           m.data_vencimento,
           m.descricao,
           m.total_envios,
           0 AS dias_restantes,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_nome), ''::text), d.nome) AS nome_cliente,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''::text), d.telefone) AS telefone,
           d.user_id,
           u.plano,
           mz.instance_name AS evolution_instance_name,
           (SELECT config.valor FROM config WHERE config.chave = 'evolution_api_key'::text LIMIT 1) AS evolution_api_key,
           (SELECT config.valor FROM config WHERE config.chave = 'evolution_api_url'::text LIMIT 1) AS evolution_api_url,
           u.chave_pix,
           u.nome_empresa,
           cp.usage_count,
           cp.limite_mensal,
           d.portal_token,
           (SELECT config.valor FROM config
             WHERE config.chave = (d.user_id::text || '_metodo_pagamento_whatsapp'::text) LIMIT 1) AS metodo_pagamento,
           d.nome AS nome_aluno_real,
           NULLIF(TRIM(BOTH FROM d.responsavel_nome), ''::text) AS nome_responsavel
      FROM mensalidades m
      JOIN devedores d   ON m.devedor_id = d.id
      JOIN usuarios u    ON d.user_id = u.id
      JOIN mensallizap mz ON mz.user_id = d.user_id AND mz.conectado = true
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id
                                    AND cc.enviar_no_dia = true
                                    AND cc.enviar_domingo IS FALSE
      LEFT JOIN controle_planos cp ON cp.user_id = d.user_id
     WHERE EXTRACT(dow FROM CURRENT_DATE) = 1
       AND m.data_vencimento = CURRENT_DATE - 1
       AND m.status = 'pendente'
       AND m.enviado_no_dia = false
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (cp.usage_count < cp.limite_mensal OR cp.limite_mensal IS NULL)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_pode_enviar(u.id)
       AND usuario_tem_plano(d.user_id, 'starter')
  ) x
 WHERE (SELECT public.pode_ver_painel_admin());

REVOKE ALL ON public.vw_parcelas_no_dia_domingo FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vw_parcelas_no_dia_domingo TO service_role;

-- c) Montagem das 8:30 com a trava de domingo e a reposição da segunda.
--    Igual ao Bloco A, mais:
--     - parte 1: + reposição (vw_parcelas_no_dia_domingo). d-3/d0 de domingo
--       já saem das views (passo a);
--     - parte 2: d-3/d0 não nascem no domingo; + reposição barrada na segunda
--       (plano_vencido > limite_plano > whatsapp_offline, a mesma prioridade);
--     - parte 3: d-3/d0 offline não nascem no domingo; d-3 da segunda só para
--       quem vence em 3 dias (sem a "reposição" de vencimento +2).
--    A reposição usa 'd0-dom' na dedupe_key (não colide com nenhum d0) mas
--    grava janela 'd0' / tipo 'due_day' / origem 'reposicao_domingo'.
CREATE OR REPLACE FUNCTION public.materializar_fila_dia()
 RETURNS TABLE(inseridas integer, barradas integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_dia DATE := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_quando TIMESTAMPTZ := ((v_dia + time '09:00') AT TIME ZONE 'America/Sao_Paulo');
  v_domingo BOOLEAN := EXTRACT(dow FROM CURRENT_DATE) = 0;   -- mesmo relógio das views
  v_segunda BOOLEAN := EXTRACT(dow FROM CURRENT_DATE) = 1;
  v_ins INT := 0; v_bar INT := 0; v_rec INT := 0;
BEGIN
  -- Parte 1: o que sai hoje
  WITH previstas AS (
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'pre_due_3days' AS tp, 'd-3' AS jan, 'd-3' AS chave,
           'materializador' AS orig, vw.telefone FROM vw_parcelas_lembrete_3dias vw
    UNION ALL
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'due_day', 'd0', 'd0', 'materializador', vw.telefone FROM vw_parcelas_no_dia vw
    UNION ALL
    -- Trava de domingo: mensalidade que venceu ontem (domingo), texto fixo
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'due_day', 'd0', 'd0-dom', 'reposicao_domingo', vw.telefone FROM vw_parcelas_no_dia_domingo vw
    UNION ALL
    -- tipo 'overdue' para casar com o que o nó "Log Falha Atr" grava.
    SELECT vw.user_id, vw.devedor_id, vw.parcela_id, 'overdue', 'd+3', 'd+3', 'materializador', vw.telefone FROM vw_parcelas_3dias_depois vw
  ), inseridas_cte AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para, estado, origem, dedupe_key)
    SELECT DISTINCT ON (public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.chave, v_dia))
      p.user_id, p.devedor_id, p.parcela_id, p.tp, p.jan, p.telefone, v_quando, 'pendente', p.orig,
      public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.chave, v_dia)
    FROM previstas p
    ORDER BY public.mensagens_fila_dedupe_key(p.user_id, p.parcela_id, p.devedor_id, p.chave, v_dia), p.tp
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_ins FROM inseridas_cte;

  -- Parte 2: barradas que podem reabrir no mesmo dia (plano_vencido / limite_plano,
  -- e whatsapp_offline só para a reposição de domingo)
  WITH base AS (
    -- d-3: filtros de vw_parcelas_lembrete_3dias, sem pode_enviar, sem limite e sem conexão
    SELECT 'd-3'::text AS jan, 'pre_due_3days'::text AS tp, 'd-3'::text AS chave, 'materializador'::text AS orig,
           m.id AS parcela_id, d.id AS devedor_id, d.user_id AS uid,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone) AS tel
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id AND cc.enviar_3_dias_antes = true
     WHERE m.status = 'pendente' AND m.enviado_3dias = false
       AND m.data_vencimento = (CURRENT_DATE + interval '3 days')
       AND NOT (v_domingo AND cc.enviar_domingo IS FALSE)
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'pro')
    UNION ALL
    -- d0: filtros de vw_parcelas_no_dia
    SELECT 'd0', 'due_day', 'd0', 'materializador', m.id, d.id, d.user_id,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone)
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id AND cc.enviar_no_dia = true
     WHERE m.status = 'pendente' AND m.enviado_no_dia = false
       AND m.data_vencimento = CURRENT_DATE
       AND NOT (v_domingo AND cc.enviar_domingo IS FALSE)
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'starter')
    UNION ALL
    -- reposição de domingo: filtros de vw_parcelas_no_dia_domingo
    SELECT 'd0', 'due_day', 'd0-dom', 'reposicao_domingo', m.id, d.id, d.user_id,
           COALESCE(NULLIF(TRIM(BOTH FROM d.responsavel_telefone), ''), d.telefone)
      FROM mensalidades m
      JOIN devedores d ON d.id = m.devedor_id
      JOIN configuracoes_cobranca cc ON cc.user_id = d.user_id
                                    AND cc.enviar_no_dia = true
                                    AND cc.enviar_domingo IS FALSE
     WHERE v_segunda
       AND m.status = 'pendente' AND m.enviado_no_dia = false
       AND m.data_vencimento = CURRENT_DATE - 1
       AND d.assinatura_ativa = true
       AND (d.lixo IS NULL OR d.lixo = false)
       AND (d.bloquear_mensagens IS NULL OR d.bloquear_mensagens = false)
       AND (m.lixo IS NULL OR m.lixo = false)
       AND usuario_tem_plano(d.user_id, 'starter')
    UNION ALL
    -- d+3: filtros de vw_parcelas_3dias_depois (sem limite do plano, como a view)
    SELECT 'd+3', 'overdue', 'd+3', 'materializador', m.id, d.id, d.user_id,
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
             -- A vw de barradas offline (parte 3) não conhece a reposição
             WHEN b.orig = 'reposicao_domingo' AND NOT EXISTS (
                    SELECT 1 FROM mensallizap mz
                     WHERE mz.user_id = b.uid AND mz.conectado = true) THEN 'whatsapp_offline'
           END AS mot
      FROM base b
      JOIN usuarios u ON u.id = b.uid
  ), recuperaveis_cte AS (
    INSERT INTO mensagens_fila
      (user_id, devedor_id, mensalidade_id, tipo, janela, telefone, agendado_para, estado, motivo, origem, dedupe_key)
    SELECT DISTINCT ON (public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.chave, v_dia))
      x.uid, x.devedor_id, x.parcela_id, x.tp, x.jan, x.tel, v_quando, 'barrada', x.mot, x.orig,
      public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.chave, v_dia)
    FROM com_motivo x
    WHERE x.mot IS NOT NULL
    ORDER BY public.mensagens_fila_dedupe_key(x.uid, x.parcela_id, x.devedor_id, x.chave, v_dia), x.tp
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::int INTO v_rec FROM recuperaveis_cte;

  -- Parte 3: WhatsApp desconectado às 8:30 (igual antes, com a trava de domingo)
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
    LEFT JOIN configuracoes_cobranca cfd ON cfd.user_id = o.user_id
    WHERE NOT (o.janela IN ('pre_due_3days', 'due_day') AND v_domingo AND cfd.enviar_domingo IS FALSE)
      -- d-3 só para quem vence em 3 dias (regra 1: sem reposição de d-3 na segunda)
      AND NOT (o.janela = 'pre_due_3days' AND o.data_vencimento IS DISTINCT FROM CURRENT_DATE + 3)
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

-- d) Reivindicar lote: igual ao Bloco A, mais a reposição de domingo
--    (dados e texto vêm da vw_parcelas_no_dia_domingo; vencimento esperado =
--    ontem). Mesmo retorno -> CREATE OR REPLACE, sem DROP.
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
              f.tipo, f.janela, f.tentativas, f.telefone,
              (f.origem = 'reposicao_domingo') AS repo_dom
  )
  SELECT
    a.id, a.user_id, a.devedor_id, a.mensalidade_id,
    a.tipo::text, a.janela::text, a.tentativas,
    COALESCE(v3.evolution_instance_name, v0.evolution_instance_name, v0d.evolution_instance_name, vd.evolution_instance_name)::text,
    COALESCE(v3.evolution_api_key,       v0.evolution_api_key,       v0d.evolution_api_key,       vd.evolution_api_key)::text,
    COALESCE(v3.evolution_api_url,       v0.evolution_api_url,       v0d.evolution_api_url,       vd.evolution_api_url)::text,
    COALESCE(v3.template_mensagem,       v0.template_mensagem,       v0d.template_mensagem,       vd.template_mensagem)::text,
    COALESCE(v3.telefone, v0.telefone, v0d.telefone, vd.telefone, a.telefone)::text,
    COALESCE(v3.nome_cliente,     v0.nome_cliente,     v0d.nome_cliente,     vd.nome_cliente)::text,
    COALESCE(v3.nome_aluno_real,  v0.nome_aluno_real,  v0d.nome_aluno_real,  vd.nome_aluno_real)::text,
    COALESCE(v3.nome_responsavel, v0.nome_responsavel, v0d.nome_responsavel, vd.nome_responsavel)::text,
    COALESCE(v3.nome_empresa,     v0.nome_empresa,     v0d.nome_empresa,     vd.nome_empresa)::text,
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
  LEFT JOIN vw_parcelas_3dias_depois   vd  ON a.janela = 'd+3' AND vd.parcela_id = a.mensalidade_id;
END $function$;

REVOKE ALL ON FUNCTION public.reivindicar_fila_lote(integer, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reivindicar_fila_lote(integer, integer, uuid[]) TO service_role;

-- e) "Enviar agora" da Central recusa a reposição de domingo (montaria o texto
--    com o modelo due_day do cliente, "Hoje é o dia do vencimento"). Insere a
--    checagem antes da leitura do status da mensalidade. Idempotente.
DO $$
DECLARE
  d text := pg_get_functiondef('public.reivindicar_envio_barrada'::regproc);
  procura text := 'SELECT m.status INTO v_status FROM mensalidades m WHERE m.id = v_f.mensalidade_id;';
  n int;
BEGIN
  IF d LIKE '%reposicao_domingo%' THEN
    RAISE NOTICE 'reivindicar_envio_barrada já recusa a reposição de domingo — nada a fazer';
    RETURN;
  END IF;
  n := (length(d) - length(replace(d, procura, ''))) / length(procura);
  IF n <> 1 THEN
    RAISE EXCEPTION 'reivindicar_envio_barrada: trecho do status encontrado % vezes — nada alterado', n;
  END IF;
  d := replace(d, procura,
       E'-- Trava de domingo: a reposição só sai pelo worker (texto fixo "venceu ontem")\n'
    || E'  IF EXISTS (SELECT 1 FROM mensagens_fila x WHERE x.id = p_fila_id AND x.origem = ''reposicao_domingo'') THEN\n'
    || E'    RETURN QUERY SELECT NULL::uuid, ''tipo_nao_suportado'', NULL::text, NULL::text, NULL::uuid, NULL::text; RETURN;\n'
    || E'  END IF;\n\n  '
    || procura);
  EXECUTE d;
END $$;

-- f) Central de Mensagens: a reposição aparece como 'due_day_domingo'
--    ("Cobrança do dia (venceu domingo)"), na fila e no envio (log ligado à
--    linha da fila por mensagens_fila.log_id). Índice parcial: só as linhas de
--    reposição, para a busca por log não pesar na view.
CREATE INDEX IF NOT EXISTS idx_fila_log_reposicao_domingo
  ON public.mensagens_fila (log_id) WHERE origem = 'reposicao_domingo';

DO $$
DECLARE
  d text := rtrim(btrim(pg_get_viewdef('public.vw_central_mensagens'::regclass)), ';');
  p1 text := 'f.tipo,';
  p2 text := 'COALESCE(l.tipo,';
  p3 text := '''cobranca_manual''::text) AS tipo';
  n1 int; n2 int; n3 int;
BEGIN
  IF d LIKE '%due_day_domingo%' THEN
    RAISE NOTICE 'vw_central_mensagens já conhece a reposição de domingo — nada a fazer';
    RETURN;
  END IF;
  n1 := (length(d) - length(replace(d, p1, ''))) / length(p1);
  n2 := (length(d) - length(replace(d, p2, ''))) / length(p2);
  n3 := (length(d) - length(replace(d, p3, ''))) / length(p3);
  IF n1 <> 1 OR n2 <> 1 OR n3 <> 1 THEN
    RAISE EXCEPTION 'vw_central_mensagens: trechos encontrados %/%/% vezes (esperado 1/1/1) — nada alterado', n1, n2, n3;
  END IF;
  d := replace(d, p1,
         'CASE WHEN f.origem = ''reposicao_domingo''::text THEN ''due_day_domingo''::text ELSE f.tipo END AS tipo,');
  d := replace(d, p2,
         'CASE WHEN l.tipo = ''due_day''::text AND EXISTS (SELECT 1 FROM mensagens_fila rd '
      || 'WHERE rd.log_id = l.id AND rd.origem = ''reposicao_domingo''::text) '
      || 'THEN ''due_day_domingo''::text ELSE COALESCE(l.tipo,');
  d := replace(d, p3, '''cobranca_manual''::text) END AS tipo');
  EXECUTE 'CREATE OR REPLACE VIEW public.vw_central_mensagens AS ' || d;
END $$;

-- Conferência. Esperado: views_com_trava = true/true; view_reposicao = true;
-- materializa_reposicao / claim_reposicao / barrada_recusa_reposicao /
-- central_rotulo = true. "previa": para as contas com enviar_domingo = false,
-- quantas linhas a regra nova segura no domingo 13/12 (d-3 e d0, que antes
-- sairiam) e quantas reposições entram na segunda 14/12 — com os dados de
-- AGORA (pagamentos e cadastros até lá mudam o número).
WITH dias(dia) AS (VALUES (date '2026-12-13'), (date '2026-12-14')),
previa AS (
  SELECT x.dia, j.jan, m.id AS parcela_id, d.user_id AS uid
    FROM dias x
   CROSS JOIN (VALUES ('d-3 segurado no domingo'), ('d0 segurado no domingo'), ('reposicao na segunda')) j(jan)
    JOIN public.configuracoes_cobranca cc ON cc.enviar_domingo IS FALSE
    JOIN public.devedores d    ON d.user_id = cc.user_id
    JOIN public.mensalidades m ON m.devedor_id = d.id
   WHERE m.status = 'pendente'
     AND d.assinatura_ativa = true
     AND COALESCE(d.lixo, false) = false
     AND COALESCE(d.bloquear_mensagens, false) = false
     AND COALESCE(m.lixo, false) = false
     AND (   (j.jan = 'd-3 segurado no domingo' AND EXTRACT(dow FROM x.dia) = 0
              AND m.data_vencimento = x.dia + 3 AND m.enviado_3dias = false
              AND cc.enviar_3_dias_antes = true AND public.usuario_tem_plano(d.user_id, 'pro'))
          OR (j.jan = 'd0 segurado no domingo' AND EXTRACT(dow FROM x.dia) = 0
              AND m.data_vencimento = x.dia AND m.enviado_no_dia = false
              AND cc.enviar_no_dia = true AND public.usuario_tem_plano(d.user_id, 'starter'))
          OR (j.jan = 'reposicao na segunda' AND EXTRACT(dow FROM x.dia) = 1
              AND m.data_vencimento = x.dia - 1 AND m.enviado_no_dia = false
              AND cc.enviar_no_dia = true AND public.usuario_tem_plano(d.user_id, 'starter')))
)
SELECT
  (pg_get_viewdef('public.vw_parcelas_no_dia'::regclass) ~ 'enviar_domingo')                     AS trava_vw_no_dia,
  (pg_get_viewdef('public.vw_parcelas_lembrete_3dias'::regclass) ~ 'enviar_domingo')             AS trava_vw_lembrete_3dias,
  (to_regclass('public.vw_parcelas_no_dia_domingo') IS NOT NULL)                                 AS view_reposicao,
  (pg_get_functiondef('public.materializar_fila_dia'::regproc) ~ 'reposicao_domingo')            AS materializa_reposicao,
  (pg_get_functiondef('public.reivindicar_fila_lote'::regproc) ~ 'vw_parcelas_no_dia_domingo')   AS claim_reposicao,
  (pg_get_functiondef('public.reivindicar_envio_barrada'::regproc) ~ 'reposicao_domingo')        AS barrada_recusa_reposicao,
  (pg_get_viewdef('public.vw_central_mensagens'::regclass) ~ 'due_day_domingo')                  AS central_rotulo,
  (SELECT count(*) FROM public.configuracoes_cobranca WHERE enviar_domingo IS FALSE)             AS contas_sem_domingo,
  (SELECT json_agg(json_build_object('dia', p.dia, 'o_que', p.jan, 'linhas', p.n, 'contas', p.c) ORDER BY p.dia, p.jan)
     FROM (SELECT dia, jan, count(*) AS n, count(DISTINCT uid) AS c FROM previa GROUP BY dia, jan) p) AS previa;
