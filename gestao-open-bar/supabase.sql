-- Gestao Open Bar: estrutura do banco no Supabase
-- Cole tudo em: Supabase > SQL Editor > New query > Run
-- Pode rodar mais de uma vez sem problema. Nao apaga nenhum dado.

create table if not exists public.produtos (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.compras (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.eventos (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.config (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());

-- Seguranca: so quem fez login no app le e grava
alter table public.produtos enable row level security;
alter table public.compras enable row level security;
alter table public.eventos enable row level security;
alter table public.config enable row level security;

drop policy if exists equipe on public.produtos;
drop policy if exists equipe on public.compras;
drop policy if exists equipe on public.eventos;
drop policy if exists equipe on public.config;
create policy equipe on public.produtos for all to authenticated using (true) with check (true);
create policy equipe on public.compras for all to authenticated using (true) with check (true);
create policy equipe on public.eventos for all to authenticated using (true) with check (true);
create policy equipe on public.config for all to authenticated using (true) with check (true);

-- Grava ou atualiza so os campos enviados
create or replace function public.mesclar(p_tabela text, p_id text, p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare r jsonb;
begin
if p_tabela not in ('produtos', 'compras', 'eventos', 'config') then
raise exception 'tabela invalida: %', p_tabela;
end if;
execute format('insert into %I as t (id, data) values ($1, $2) on conflict (id) do update set data = t.data || excluded.data, atualizado_em = now() returning data', p_tabela)
into r using p_id, coalesce(p_patch, '{}'::jsonb);
return r;
end $$;

-- Soma ou subtrai um numero de um campo (ex.: estoque) direto no servidor
create or replace function public.ajustar_campo(p_tabela text, p_id text, p_campo text, p_delta numeric)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare r jsonb;
begin
if p_tabela not in ('produtos', 'compras', 'eventos') then
raise exception 'tabela invalida: %', p_tabela;
end if;
if p_campo !~ '^[A-Za-z_]+$' then
raise exception 'campo invalido: %', p_campo;
end if;
execute format('update %I set data = jsonb_set(data, $3, to_jsonb(round(coalesce((data->>%L)::numeric, 0) + $1, 3))), atualizado_em = now() where id = $2 returning data', p_tabela, p_campo)
into r using p_delta, p_id, array[p_campo];
return r;
end $$;

revoke all on function public.mesclar(text, text, jsonb) from public, anon;
revoke all on function public.ajustar_campo(text, text, text, numeric) from public, anon;
grant execute on function public.mesclar(text, text, jsonb) to authenticated;
grant execute on function public.ajustar_campo(text, text, text, numeric) to authenticated;

-- Atualizacao em tempo real entre os aparelhos
do $$
declare t text;
begin
foreach t in array array['produtos', 'compras', 'eventos', 'config'] loop
if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
execute format('alter publication supabase_realtime add table public.%I', t);
end if;
end loop;
end $$;
