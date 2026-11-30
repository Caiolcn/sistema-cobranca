-- ---------------------------------------------------------------------------
-- PLANEJAMENTO — metas e projetos do ano (/admin/planejamento, aba "Metas e projetos")
-- ---------------------------------------------------------------------------
-- Aplicado em produção em 30/11/2026 (migration planejamento_itens).
--
-- Uma linha por coisa a fazer: funcionalidade, ação de vendas, ajuste de
-- estrutura. O painel lê, cria, edita e muda o status. Só admin enxerga e
-- escreve (mesma regra de novidades e organico_posts: is_admin()).
--
-- Rollback: DROP TABLE public.planejamento_itens;
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.planejamento_itens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ano           integer NOT NULL,
  titulo        text NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 160),
  descricao     text,
  categoria     text NOT NULL DEFAULT 'produto'
                CHECK (categoria IN ('produto', 'vendas', 'retencao', 'estrutura')),
  status        text NOT NULL DEFAULT 'ideia'
                CHECK (status IN ('ideia', 'planejado', 'fazendo', 'feito')),
  prazo         date,
  concluido_em  timestamptz,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS planejamento_itens_ano_ix ON public.planejamento_itens (ano, status);

ALTER TABLE public.planejamento_itens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS planejamento_itens_admin ON public.planejamento_itens;
CREATE POLICY planejamento_itens_admin ON public.planejamento_itens
  FOR ALL TO authenticated
  USING (is_admin()) WITH CHECK (is_admin());

REVOKE ALL ON public.planejamento_itens FROM anon;
