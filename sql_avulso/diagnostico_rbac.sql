-- DIAGNÓSTICO RBAC (usuários, grupos e permissões) — SOMENTE LEITURA. Não altera nada.
with emp(p, n) as (values ('ad59e5f2', 'Sushi PN'), ('33e81daf', 'Mori'), ('a9b68882', 'Joya'), ('00000000', 'Testes')),
u as (
  select left(x.tenant_id::text, 8) p, x.*, lower(coalesce(nullif(trim(x.role), ''), x.perfil, '')) papel
    from public.usuarios x where x.ativo is not false),
g as (
  select left(ga.tenant_id::text, 8) p, ga.tenant_id, ga.nome,
         (select count(*) from public.permissoes pm where pm.tenant_id = ga.tenant_id and pm.perfil = ga.nome) linhas,
         (select count(*) from public.permissoes pm where pm.tenant_id = ga.tenant_id and pm.perfil = ga.nome and pm.visualizar) ve,
         (select count(*) from public.permissoes pm where pm.tenant_id = ga.tenant_id and pm.perfil = ga.nome and (pm.criar or pm.editar or pm.excluir)) grava,
         (select count(*) from public.permissoes pm where pm.tenant_id = ga.tenant_id and pm.perfil = ga.nome
             and not (coalesce(pm.criar,false) = coalesce(pm.editar,false) and coalesce(pm.editar,false) = coalesce(pm.excluir,false))) acao_fina,
         (select count(*) from u where u.tenant_id = ga.tenant_id and u.grupo = ga.nome) usuarios
    from public.grupos_acesso ga),
fn as (
  select p.proname, p.prosecdef, lower(p.prosrc) src,
         has_function_privilege('authenticated', p.oid, 'execute') app
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f')
-- 1) USUÁRIOS por empresa e papel
select '1 usuários' secao, coalesce(e.n, u.p) || ' · ' || u.papel item,
       count(*) || ' ativos · sem grupo ' || count(*) filter (where coalesce(u.grupo, '') = '')
       || ' · grupo inexistente ' || count(*) filter (where coalesce(u.grupo, '') <> '' and not exists (select 1 from public.grupos_acesso ga where ga.tenant_id = u.tenant_id and ga.nome = u.grupo))
       || ' · grupo SEM matriz ' || count(*) filter (where coalesce(u.grupo, '') <> '' and not exists (select 1 from public.permissoes pm where pm.tenant_id = u.tenant_id and pm.perfil = u.grupo))
       || ' · com loja fixa ' || count(*) filter (where u.loja_id is not null)
       || ' · com lista de lojas ' || count(*) filter (where coalesce(array_length(u.lojas_acesso, 1), 0) > 0) valor
  from u left join emp e on e.p = u.p group by e.n, u.p, u.papel
union all
-- 2) GRUPOS: usuários, linhas na matriz, telas visíveis, telas com gravação, linhas com ação fina (criar≠editar≠excluir)
select '2 grupos', coalesce(e.n, g.p) || ' · ' || g.nome,
       g.usuarios || ' usuários · matriz ' || g.linhas || ' telas · vê ' || g.ve || ' · grava ' || g.grava || ' · ação diferenciada ' || g.acao_fina
  from g left join emp e on e.p = g.p
union all
-- 3) Linhas de matriz com nome de grupo que não existe mais (grupo renomeado/excluído)
select '3 matriz órfã', coalesce(e.n, left(pm.tenant_id::text, 8)) || ' · ' || pm.perfil, count(*) || ' linhas'
  from public.permissoes pm left join emp e on e.p = left(pm.tenant_id::text, 8)
 where not exists (select 1 from public.grupos_acesso ga where ga.tenant_id = pm.tenant_id and ga.nome = pm.perfil)
 group by 1, 2
union all
-- 4) Permissões especiais concedidas (as únicas checadas pelo banco)
select '4 permissões especiais', coalesce(e.n, left(pe.tenant_id::text, 8)) || ' · ' || pe.permissao, count(*) || ' usuário(s)'
  from public.permissoes_especiais pe left join emp e on e.p = left(pe.tenant_id::text, 8) group by 1, 2
union all
-- 5) Políticas RLS das tabelas de acesso
select '5 políticas', c.relname || ' · ' || pol.polname,
       case pol.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'TODAS' end
       || ' · ' || left(regexp_replace(coalesce(pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid), ''), '\s+', ' ', 'g'), 140)
  from pg_policy pol join pg_class c on c.oid = pol.polrelid
 where c.relname in ('usuarios', 'grupos_acesso', 'permissoes', 'permissoes_sistemas', 'permissoes_especiais')
union all
-- 6) Funções do banco chamáveis pelo app
select '6 funções do app', 'total chamáveis pelo app', count(*)::text from fn where app
union all
select '6 funções do app', 'que gravam dados (insert/update/delete)', count(*)::text from fn where app and src ~ '(insert into|update |delete from)'
union all
select '6 funções do app', '...dessas, checam permissão do usuário (especial/admin/matriz)',
       count(*) || ': ' || coalesce(string_agg(proname, ', ' order by proname), '—')
  from fn where app and src ~ '(insert into|update |delete from)'
   and src ~ '(tem_permissao_especial|is_admin|role.{0,40}admin|from public\.permissoes |papeis_aprovadores)'
union all
select '6 funções do app', '...gravam e checam SÓ login/empresa (amostra de movimentação)',
       coalesce(string_agg(proname, ', ' order by proname), '—')
  from fn where app and src ~ '(insert into|update |delete from)'
   and src !~ '(tem_permissao_especial|is_admin|role.{0,40}admin|from public\.permissoes |papeis_aprovadores)'
   and proname ~ '(estoque|entrada|saida|perda|transfer|inventario|ajust|estorn|nfe|pedido|producao|requisic)'
union all
-- 7) Tabelas sem RLS no schema public (esperado 0)
select '7 tabelas sem RLS', 'public', count(*) || ': ' || coalesce(string_agg(c.relname, ', '), '—')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
union all
-- 8) Tabelas que o app pode gravar só com a regra "mesma empresa" (sem filtro de loja/papel na política)
select '8 gravação só por empresa', 'tabelas', count(*)::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
   and has_table_privilege('authenticated', c.oid, 'insert')
   and not exists (select 1 from pg_policy pol where pol.polrelid = c.oid
                   and coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ~* '(loja|role|admin|lojas_acesso)')
order by 1, 2;
