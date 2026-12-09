-- =====================================================================================
-- Exceções de Estoque — LEITURA só para APROVADORES (09/12/2026)
-- Antes: qualquer usuário logado do tenant conseguia ler estoque_excecoes e o histórico pela API.
-- Depois: só lê quem é aprovador (mesma regra do revisar_excecao_estoque:
--         lower(role || perfil) ∈ papeis_aprovadores do tenant) e está ativo.
-- Tenant SEM configuração de validação → ninguém lê (não tem a funcionalidade).
-- NÃO altera nenhum dado. Só troca a regra de leitura (policy) das 2 tabelas.
-- Escrita continua fechada (só o banco grava, via trigger/RPC security definer).
-- =====================================================================================
begin;

create or replace function public._pode_ver_excecoes_estoque()
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare u jsonb; v_papel text;
begin
  if auth.uid() is null then return false; end if;
  select to_jsonb(x) into u from public.usuarios x where x.id = auth.uid();
  if u is null or (u->>'ativo') = 'false' then return false; end if;
  v_papel := lower(coalesce(nullif(u->>'role', ''), u->>'perfil', ''));
  return exists (
    select 1 from public.estoque_validacao_config c
     where c.tenant_id = (u->>'tenant_id')::uuid
       and v_papel = any (c.papeis_aprovadores)
  );
end $$;
revoke all on function public._pode_ver_excecoes_estoque() from public, anon;
grant execute on function public._pode_ver_excecoes_estoque() to authenticated;

drop policy if exists tenant_select on public.estoque_excecoes;
create policy tenant_select on public.estoque_excecoes
  for select using (
    tenant_id = (select get_my_tenant_id())
    and (select public._pode_ver_excecoes_estoque())
  );

drop policy if exists tenant_select on public.estoque_excecoes_historico;
create policy tenant_select on public.estoque_excecoes_historico
  for select using (
    tenant_id = (select get_my_tenant_id())
    and (select public._pode_ver_excecoes_estoque())
  );

commit;

-- Conferência (só leitura): as 2 regras novas
select tablename, policyname, cmd, qual
  from pg_policies
 where schemaname = 'public'
   and tablename in ('estoque_excecoes', 'estoque_excecoes_historico')
 order by tablename;

-- -------------------------------------------------------------------------------------
-- REVERSÃO (só se precisar voltar como era — NÃO rodar junto):
-- begin;
-- drop policy if exists tenant_select on public.estoque_excecoes;
-- create policy tenant_select on public.estoque_excecoes for select using (tenant_id = (select get_my_tenant_id()));
-- drop policy if exists tenant_select on public.estoque_excecoes_historico;
-- create policy tenant_select on public.estoque_excecoes_historico for select using (tenant_id = (select get_my_tenant_id()));
-- commit;
-- -------------------------------------------------------------------------------------
