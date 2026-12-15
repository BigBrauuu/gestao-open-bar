-- Gestao Open Bar: estrutura do banco no Supabase (versao 2)
-- Cole tudo em: Supabase > SQL Editor > New query > Run
-- Pode rodar mais de uma vez sem problema. Nao apaga nenhum dado.

-- =====================================================================
-- CODIGO DA EQUIPE: na PRIMEIRA vez, troque OPENBAR2026 pelo codigo que quiser.
-- Rodar este arquivo de novo NAO muda o codigo que ja esta salvo.
-- Para trocar o codigo depois, rode so esta linha (com o codigo novo):
-- update privado.equipe set codigo = 'CODIGO-NOVO' where id = 1;
-- Quem ja entrou na equipe continua entrando normalmente, sem digitar de novo.
-- =====================================================================
create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;
create table if not exists privado.equipe (id int primary key default 1 check (id = 1), codigo text not null);
insert into privado.equipe (id, codigo) values (1, 'OPENBAR2026')
on conflict (id) do nothing;
-- membros da equipe: quem digitou o codigo certo uma vez fica aqui para sempre
create table if not exists privado.membros (user_id uuid primary key, nome text, email text, entrou_em timestamptz not null default now());

-- Tabelas (cada registro guarda os dados do app em formato JSON)
create table if not exists public.produtos (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.compras (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.eventos (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.gastos (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.historico (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.drinks (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.cotacoes (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());
create table if not exists public.config (id text primary key, data jsonb not null default '{}'::jsonb, atualizado_em timestamptz not null default now());

-- Corrige tabelas que ja existiam com estrutura diferente (acrescenta colunas que faltam)
do $$
declare
t text;
tipo text;
begin
foreach t in array array['produtos', 'compras', 'eventos', 'gastos', 'historico', 'drinks', 'cotacoes', 'config'] loop
-- cria a tabela se ainda nao existir
execute format('create table if not exists public.%I (id text primary key, data jsonb not null default ''{}''::jsonb, atualizado_em timestamptz not null default now())', t);
-- coluna data ou atualizado_em com tipo errado (ex.: criada como date): guarda a antiga com outro nome
select data_type into tipo from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'data';
if tipo is not null and tipo <> 'jsonb' then
execute format('alter table public.%I rename column data to %I', t, 'data_antiga_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS'));
end if;
select data_type into tipo from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'atualizado_em';
if tipo is not null and tipo <> 'timestamp with time zone' then
execute format('alter table public.%I rename column atualizado_em to %I', t, 'atualizado_em_antigo_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS'));
end if;
-- colunas que o app precisa
execute format('alter table public.%I add column if not exists data jsonb not null default ''{}''::jsonb', t);
execute format('alter table public.%I add column if not exists atualizado_em timestamptz not null default now()', t);
-- o id precisa ser texto
select data_type into tipo from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'id';
if tipo is null then
execute format('alter table public.%I add column id text', t);
execute format('update public.%I set id = gen_random_uuid()::text where id is null', t);
elsif tipo <> 'text' then
execute format('alter table public.%I alter column id drop identity if exists', t);
execute format('alter table public.%I alter column id drop default', t);
execute format('alter table public.%I alter column id type text using id::text', t);
end if;
-- o id precisa ser unico (chave)
if not exists (
select 1 from pg_index i
join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
where i.indrelid = format('public.%I', t)::regclass and i.indisunique and i.indnatts = 1 and a.attname = 'id'
) then
execute format('create unique index if not exists %I on public.%I (id)', t || '_id_unico', t);
end if;
-- colunas extras obrigatorias (criadas antes) deixam de ser obrigatorias, para o app conseguir gravar
for tipo in select column_name from information_schema.columns
where table_schema = 'public' and table_name = t and is_nullable = 'NO' and column_default is null
and column_name not in ('id', 'data', 'atualizado_em') loop
execute format('alter table public.%I alter column %I drop not null', t, tipo);
end loop;
end loop;
end $$;


-- Diz se quem esta logado faz parte da equipe
create or replace function public.sou_membro()
returns boolean language sql stable security definer set search_path = '' as $$
select exists (select 1 from privado.membros m where m.user_id = auth.uid())
or coalesce(upper(trim(auth.jwt() -> 'user_metadata' ->> 'codigo')) = (select upper(trim(e.codigo)) from privado.equipe e where e.id = 1), false)
$$;
revoke all on function public.sou_membro() from public, anon;
grant execute on function public.sou_membro() to authenticated;

-- Entra na equipe com o codigo (uma vez so). Devolve true se a pessoa ja e ou passou a ser membro.
create or replace function public.entrar_equipe(p_codigo text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
if auth.uid() is null then return false; end if;
if exists (select 1 from privado.membros m where m.user_id = auth.uid()) then return true; end if;
if upper(trim(coalesce(p_codigo, ''))) <> '' and upper(trim(p_codigo)) = (select upper(trim(e.codigo)) from privado.equipe e where e.id = 1) then
insert into privado.membros (user_id, nome, email)
values (auth.uid(), auth.jwt() -> 'user_metadata' ->> 'nome', auth.jwt() ->> 'email')
on conflict (user_id) do nothing;
return true;
end if;
return false;
end $$;
revoke all on function public.entrar_equipe(text) from public, anon;
grant execute on function public.entrar_equipe(text) to authenticated;

-- Seguranca: so quem fez login E tem o codigo da equipe le e grava
alter table public.produtos enable row level security;
alter table public.compras enable row level security;
alter table public.eventos enable row level security;
alter table public.gastos enable row level security;
alter table public.historico enable row level security;
alter table public.drinks enable row level security;
alter table public.cotacoes enable row level security;
alter table public.config enable row level security;

drop policy if exists equipe on public.produtos;
drop policy if exists equipe on public.compras;
drop policy if exists equipe on public.eventos;
drop policy if exists equipe on public.gastos;
drop policy if exists equipe on public.historico;
drop policy if exists equipe on public.drinks;
drop policy if exists equipe on public.cotacoes;
drop policy if exists equipe on public.config;
create policy equipe on public.produtos for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.compras for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.eventos for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.gastos for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.historico for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.drinks for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.cotacoes for all to authenticated using (public.sou_membro()) with check (public.sou_membro());
create policy equipe on public.config for all to authenticated using (public.sou_membro()) with check (public.sou_membro());

-- Permissoes das tabelas para quem fez login
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.produtos to authenticated;
grant select, insert, update, delete on public.compras to authenticated;
grant select, insert, update, delete on public.eventos to authenticated;
grant select, insert, update, delete on public.gastos to authenticated;
grant select, insert, update, delete on public.historico to authenticated;
grant select, insert, update, delete on public.drinks to authenticated;
grant select, insert, update, delete on public.cotacoes to authenticated;
grant select, insert, update, delete on public.config to authenticated;
revoke all on public.produtos, public.compras, public.eventos, public.gastos, public.historico, public.drinks, public.cotacoes, public.config from anon;

-- Grava ou atualiza so os campos enviados
create or replace function public.mesclar(p_tabela text, p_id text, p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare r jsonb;
begin
if p_tabela not in ('produtos', 'compras', 'eventos', 'gastos', 'historico', 'drinks', 'cotacoes', 'config') then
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
if p_tabela not in ('produtos', 'compras', 'eventos', 'gastos', 'historico', 'drinks', 'cotacoes') then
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
foreach t in array array['produtos', 'compras', 'eventos', 'gastos', 'historico', 'drinks', 'cotacoes', 'config'] loop
if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
execute format('alter publication supabase_realtime add table public.%I', t);
end if;
end loop;
end $$;

-- avisa o Data API para reler a estrutura das tabelas
notify pgrst, 'reload schema';
