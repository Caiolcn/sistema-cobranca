-- ============================================================
-- COBRANÇA SAAS × CARTÃO RECORRENTE (Mercado Pago)
--
-- Problema: quem assina no cartão recebia "vence em 3 dias" / "vence hoje"
-- às 9h, mas o MP só debita no dia seguinte ao nosso vencimento (o MP cobra
-- no mesmo dia todo mês; o sistema somava +30 dias), à tarde. E como o MP
-- nunca avisou a gente da cobrança, o plano vencia e as cobranças dos alunos
-- pausavam até alguém lançar à mão em /admin/assinaturas.
--
-- Agora:
--   - edge fn `conciliar-cartao-mp` (cron de hora em hora) consulta o MP,
--     registra a cobrança e põe plano_vencimento = próxima cobrança + 3 dias;
--   - esta view NÃO manda venc_d3 / venc_hoje pra quem tem cartão ativo.
--     No lugar:
--       cartao_d3     → 3 dias antes do débito, aviso tranquilo ("vai debitar")
--       cartao_falhou → 1 dia depois do débito, se a conta não renovou
--     venc_vencido (3 dias depois do vencimento) continua valendo pra todos.
--
-- Data do débito = vencimento − 3 dias (a tolerância da conciliação).
-- ⚠️ Mesma constante de TOLERANCIA_DIAS em conciliar-cartao-mp. Mudou lá, muda aqui.
--
-- Rodar no SQL Editor DEPOIS de publicar `conciliar-cartao-mp` (--no-verify-jwt)
-- e de conferir a simulação (sql-conciliar-cartao-mp-simulacao.sql).
-- E DEPOIS de sql-asaas-mensalli.sql (lá mora a view, com a parte do
-- cartão desligada; aqui só ligamos lembrete_cartao_ativo).
-- `cobranca-saas` já está no ar com os modelos cartao_d3/cartao_falhou (06/11).
-- ============================================================

-- 1) Modelos das 2 mensagens novas.
--    Variáveis extras: {{data_cobranca}} (dia do débito no cartão)
INSERT INTO templates_admin (tipo, titulo, mensagem) VALUES
(
  'cartao_d3',
  'Cobrança SaaS — cartão: 3 dias antes do débito',
  E'Oi {{nome}}! 👋\n\nSó um aviso rápido: a mensalidade do seu plano {{plano}} (*R$ {{valor}}*) vai ser debitada automaticamente no seu cartão em *{{data_cobranca}}*.\n\nNão precisa fazer nada 😉\n\nQualquer dúvida, é só chamar! 🙌'
),
(
  'cartao_falhou',
  'Cobrança SaaS — cartão: débito não aprovado',
  E'Oi {{nome}}! 👋\n\nTentamos debitar a mensalidade do seu plano {{plano}} (*R$ {{valor}}*) no cartão em {{data_cobranca}}, mas o pagamento não foi aprovado.\n\nPra não pausar as cobranças dos seus alunos, atualize o cartão ou pague por aqui:\n👉 https://www.mensalli.com.br/app/assinatura?renovar=1\n\nQualquer dúvida, é só chamar! 🙌'
)
ON CONFLICT (tipo) DO NOTHING;

-- 2) Liga a parte do cartão na view do lembrete.
--    ⚠️ ATUALIZADO em 01/12/2026 (reajuste jan/2027): a view
--    vw_mensalli_cobranca_saas agora mora SÓ em sql-asaas-mensalli.sql
--    (versão final, com a parte do cartão dentro). Aqui só ligamos a chave.
--    Assim nenhum dos dois arquivos desfaz o outro ao rodar de novo.
--    (Em produção esta chave JÁ está ligada; rodar de novo não muda nada.)
UPDATE mensalli_cobranca_saas_config
   SET lembrete_cartao_ativo = true, updated_at = now()
 WHERE id = true AND lembrete_cartao_ativo IS DISTINCT FROM true;

-- 3) Conciliação do cartão de hora em hora (minuto 40). Pega o débito do MP
--    no máximo 1h depois e roda antes do disparo das 9h BRT.
SELECT cron.unschedule('conciliar-cartao-mp')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'conciliar-cartao-mp');

SELECT cron.schedule(
  'conciliar-cartao-mp',
  '40 * * * *',
  $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/conciliar-cartao-mp',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- Conferência: a cron existe e a view devolve os mesmos campos de antes + cartao/data_cobranca.
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'conciliar-cartao-mp';
SELECT bucket, nome_cliente, data_vencimento, cartao, data_cobranca FROM vw_mensalli_cobranca_saas;
