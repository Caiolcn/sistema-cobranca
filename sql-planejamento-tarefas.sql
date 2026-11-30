-- Planejamento › Tarefas (aplicado em produção em 30/11/2026)
-- Tarefas do dia a dia do dono + lembrete diário no WhatsApp (edge function
-- tarefas-lembrete, cron 7:30 de Brasília, enviado pelo WhatsApp master).

create table if not exists public.planejamento_tarefas (
  id uuid primary key default gen_random_uuid(),
  titulo text not null check (char_length(titulo) between 1 and 160),
  descricao text,
  status text not null default 'a_fazer' check (status in ('a_fazer','fazendo','feito')),
  prazo date,
  concluido_em timestamptz,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists planejamento_tarefas_status_prazo on public.planejamento_tarefas (status, prazo);
alter table public.planejamento_tarefas enable row level security;
drop policy if exists planejamento_tarefas_admin on public.planejamento_tarefas;
create policy planejamento_tarefas_admin on public.planejamento_tarefas for all to authenticated using (is_admin()) with check (is_admin());
revoke all on public.planejamento_tarefas from anon;

-- Ajustes do lembrete: lembrete_whatsapp (número), lembrete_ativo, lembrete_ultimo_envio.
create table if not exists public.planejamento_config (
  chave text primary key,
  valor text,
  atualizado_em timestamptz not null default now()
);
alter table public.planejamento_config enable row level security;
drop policy if exists planejamento_config_admin on public.planejamento_config;
create policy planejamento_config_admin on public.planejamento_config for all to authenticated using (is_admin()) with check (is_admin());
revoke all on public.planejamento_config from anon;
insert into public.planejamento_config (chave, valor) values ('lembrete_ativo','true') on conflict do nothing;

-- Cron: todo dia às 10:30 UTC (7:30 de Brasília).
select cron.schedule('tarefas-lembrete-diario', '30 10 * * *', $$
  SELECT net.http_post(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/tarefas-lembrete',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')
    ),
    body := '{}'::jsonb
  );
$$);
-- Para desligar: select cron.unschedule('tarefas-lembrete-diario');
