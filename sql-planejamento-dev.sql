-- Planejamento › Desenvolvimento (10/12/2026)
-- ---------------------------------------------------------------------------
-- O que está sendo feito no código: a fazer, fazendo (em qual computador),
-- pronto para subir e no ar. Serve para o PC e o notebook não mexerem na mesma
-- coisa ao mesmo tempo. Só admin lê e escreve, igual às outras abas.
--
-- Pode rodar mais de uma vez: a carga inicial só entra com a tabela vazia.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.planejamento_dev (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo        text NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 160),
  descricao     text,
  tipo          text NOT NULL DEFAULT 'funcionalidade'
                CHECK (tipo IN ('funcionalidade', 'layout', 'bug', 'seguranca', 'estrutura')),
  status        text NOT NULL DEFAULT 'a_fazer'
                CHECK (status IN ('a_fazer', 'fazendo', 'pronto', 'no_ar')),
  prioridade    text NOT NULL DEFAULT 'media'
                CHECK (prioridade IN ('alta', 'media', 'baixa')),
  computador    text CHECK (computador IN ('pc', 'notebook')),
  item_id       uuid REFERENCES public.planejamento_itens(id) ON DELETE SET NULL,
  concluido_em  timestamptz,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS planejamento_dev_status_ix ON public.planejamento_dev (status, prioridade);

ALTER TABLE public.planejamento_dev ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS planejamento_dev_admin ON public.planejamento_dev;
CREATE POLICY planejamento_dev_admin ON public.planejamento_dev
  FOR ALL TO authenticated
  USING (is_admin()) WITH CHECK (is_admin());

REVOKE ALL ON public.planejamento_dev FROM anon;

-- Carga inicial: o que estava em aberto em 10/12/2026.
INSERT INTO public.planejamento_dev (titulo, descricao, tipo, status, prioridade, computador, item_id)
SELECT d.titulo, d.descricao, d.tipo, d.status, d.prioridade, d.computador,
       (SELECT i.id FROM public.planejamento_itens i WHERE i.titulo = d.meta LIMIT 1)
FROM (VALUES
  ('Repaginada do layout (dezembro)',
   'Telas no ramo wip: CRM, Alunos e ficha, Relatórios, Configuração, Contratos, Anamnese, Bio, Loja, Agendamento Online e componentes do design system.',
   'layout', 'fazendo', 'alta', 'pc', NULL),
  ('Assinatura no Asaas: terminar de testar',
   'Pré-requisito da migração da base e da tabela nova de preços em janeiro.',
   'funcionalidade', 'a_fazer', 'alta', NULL, 'Assinatura no Asaas pronta e testada'),
  ('Segurança: itens da etapa 2 da auditoria',
   'Lista e prioridade no documento local da auditoria de 27/11.',
   'seguranca', 'a_fazer', 'alta', NULL, NULL),
  ('Renovar a chave da Evolution',
   'Servidor da Evolution, config e segredo da função evolution-proxy, tudo junto.',
   'seguranca', 'a_fazer', 'alta', NULL, NULL),
  ('Conferir em 01/01 o reset mensal do uso pelo pg_cron',
   'Tem que aparecer 2027-01 | pg_cron no reset_mensal_uso_log. Se não aparecer, rodar resetar_uso_mensal(p_forcar => true).',
   'estrutura', 'a_fazer', 'alta', NULL, 'Régua de cobrança 100% pela fila (n8n para de enviar)'),
  ('Conferir em 13/12 a trava de domingo da fila',
   'As contas com envio no domingo desligado não podem ter d-3 nem d0 no domingo.',
   'estrutura', 'a_fazer', 'media', NULL, 'Régua de cobrança 100% pela fila (n8n para de enviar)'),
  ('Aniversário e lembrete de aula pela fila (Bloco B)',
   'Tirar do n8n as duas últimas mensagens automáticas.',
   'funcionalidade', 'a_fazer', 'media', NULL, 'Desligar o n8n de vez'),
  ('Limpeza dos índices duplicados',
   'SQL pronto (sql-limpeza-01-indices-duplicados.sql), opcional.',
   'estrutura', 'a_fazer', 'baixa', NULL, NULL)
) AS d(titulo, descricao, tipo, status, prioridade, computador, meta)
WHERE NOT EXISTS (SELECT 1 FROM public.planejamento_dev);

SELECT status, count(*) AS cartoes FROM public.planejamento_dev GROUP BY status ORDER BY status;
