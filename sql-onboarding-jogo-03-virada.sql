-- =============================================================================
-- Onboarding estilo jogo — ETAPA 5: a virada
-- Plano: tarefa "Onboarding estilo jogo" do Planejamento (aba Desenvolvimento).
--
-- RODAR NA HORA DA VIRADA, antes de o site novo entrar no ar (a tela 1 nova
-- chama a função do item 1).
--
-- 1. onboarding_cadastrar_aluno(): o aluno da tela 1 entra por aqui. Trava a
--    linha da conta e só cadastra se ainda não houver aluno do onboarding:
--    duas abas, clique duplo ou resposta perdida não criam aluno repetido.
--    Aluno + 1ª mensalidade + vínculo na conta numa transação só.
--    Roda como a própria pessoa (SECURITY INVOKER): as regras de acesso de
--    devedores, mensalidades e planos continuam valendo.
-- 2. O passo do onboarding nunca volta (aba velha aberta não desfaz o avanço).
-- 3. onboarding_lancamento() passa a ser AGORA (a hora em que este arquivo
--    roda). Conta criada a partir daqui é do onboarding novo. Só na 1ª vez:
--    rodar o arquivo de novo NÃO muda a data (avisa "virada já feita").
--
-- Não mexe na régua, na fila nem nas views. Rodar inteiro no SQL Editor.
-- =============================================================================

BEGIN;

-- 1. Cadastro do aluno da tela 1 ------------------------------------------------
CREATE OR REPLACE FUNCTION public.onboarding_cadastrar_aluno(
  p_nome text,
  p_telefone text,
  p_valor numeric,
  p_vencimento date,
  p_plano_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_vinculado uuid;
  v_aluno record;
  v_novo uuid;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_sessao');
  END IF;
  IF coalesce(trim(p_nome), '') = '' OR length(p_nome) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'nome_invalido');
  END IF;
  IF regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g') !~ '^\d{10,13}$' THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'telefone_invalido');
  END IF;
  IF p_valor IS NULL OR p_valor <= 0 OR p_valor > 100000 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'valor_invalido');
  END IF;
  IF p_vencimento IS NULL OR p_vencimento < v_hoje - 31 OR p_vencimento > v_hoje + 62 THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'vencimento_invalido');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM planos WHERE id = p_plano_id AND user_id = v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'plano_invalido');
  END IF;

  -- Trava a conta: uma segunda chamada espera esta terminar e cai no "já existe"
  SELECT onboarding_aluno_id INTO v_vinculado
    FROM usuarios WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'sem_conta');
  END IF;

  IF v_vinculado IS NOT NULL THEN
    SELECT id, nome, telefone, valor_devido INTO v_aluno
      FROM devedores
     WHERE id = v_vinculado AND user_id = v_uid AND coalesce(lixo, false) = false;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'ja_existia', true, 'aluno_id', v_aluno.id,
        'nome', v_aluno.nome, 'telefone', v_aluno.telefone, 'valor_devido', v_aluno.valor_devido);
    END IF;
    -- O aluno vinculado foi apagado: cadastra de novo
  END IF;

  INSERT INTO devedores (user_id, nome, telefone, plano_id, valor_devido, data_vencimento,
                         assinatura_ativa, data_inicio_assinatura, status, portal_token)
  VALUES (v_uid, trim(p_nome), regexp_replace(p_telefone, '\D', '', 'g'), p_plano_id, p_valor,
          p_vencimento, true, v_hoje, 'pendente', replace(gen_random_uuid()::text, '-', ''))
  RETURNING id INTO v_novo;

  INSERT INTO mensalidades (user_id, devedor_id, valor, data_vencimento, status,
                            is_mensalidade, numero_mensalidade)
  VALUES (v_uid, v_novo, p_valor, p_vencimento, 'pendente', true, 1);

  UPDATE usuarios SET onboarding_aluno_id = v_novo WHERE id = v_uid;

  RETURN jsonb_build_object('ok', true, 'ja_existia', false, 'aluno_id', v_novo);
END;
$$;

REVOKE ALL ON FUNCTION public.onboarding_cadastrar_aluno(text, text, numeric, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onboarding_cadastrar_aluno(text, text, numeric, date, uuid) TO authenticated;

-- 2. Passo que nunca volta --------------------------------------------------------
-- Para zerar o passo de uma conta de teste de propósito (no SQL Editor):
--   ALTER TABLE public.usuarios DISABLE TRIGGER tr_onboarding_passo_nao_volta;
--   UPDATE public.usuarios SET onboarding_jogo_passo = 0 WHERE id = '...';
--   ALTER TABLE public.usuarios ENABLE TRIGGER tr_onboarding_passo_nao_volta;
CREATE OR REPLACE FUNCTION public.onboarding_passo_nao_volta()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF OLD.onboarding_jogo_passo IS NOT NULL
     AND (NEW.onboarding_jogo_passo IS NULL OR NEW.onboarding_jogo_passo < OLD.onboarding_jogo_passo) THEN
    NEW.onboarding_jogo_passo := OLD.onboarding_jogo_passo;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_onboarding_passo_nao_volta ON public.usuarios;
CREATE TRIGGER tr_onboarding_passo_nao_volta
  BEFORE UPDATE OF onboarding_jogo_passo ON public.usuarios
  FOR EACH ROW EXECUTE FUNCTION public.onboarding_passo_nao_volta();

-- 3. Data do lançamento = agora -------------------------------------------------------
DO $virada$
DECLARE
  v_atual timestamptz := public.onboarding_lancamento();
BEGIN
  -- Só troca a data provisória (a do SQL 02). Já trocada = não mexe.
  IF v_atual <> timestamptz '2026-12-16 00:00:00-03' THEN
    RAISE NOTICE 'Virada já feita em %, data mantida.', v_atual;
    RETURN;
  END IF;
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION public.onboarding_lancamento()
    RETURNS timestamptz
    LANGUAGE sql
    STABLE
    SET search_path TO 'public', 'pg_temp'
    AS $corpo$
      -- Virada do onboarding novo (sql-onboarding-jogo-03-virada.sql).
      -- Conta criada antes disso não manda teste nem ganha prêmio.
      SELECT timestamptz %L;
    $corpo$
  $f$, now());
END
$virada$;

REVOKE ALL ON FUNCTION public.onboarding_lancamento() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onboarding_lancamento() TO service_role;

COMMIT;

-- -----------------------------------------------------------------------------
-- DESFAZER (só se precisar voltar atrás):
--   DROP TRIGGER IF EXISTS tr_onboarding_passo_nao_volta ON public.usuarios;
--   DROP FUNCTION IF EXISTS public.onboarding_passo_nao_volta();
--   DROP FUNCTION IF EXISTS public.onboarding_cadastrar_aluno(text, text, numeric, date, uuid);
--   e recriar onboarding_lancamento() com a data antiga (sql-onboarding-jogo-02-checklist.sql).
-- -----------------------------------------------------------------------------

SELECT public.onboarding_lancamento() AS virada,
       to_regprocedure('public.onboarding_cadastrar_aluno(text,text,numeric,date,uuid)') IS NOT NULL AS cadastro_ok,
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'tr_onboarding_passo_nao_volta') AS passo_ok;
