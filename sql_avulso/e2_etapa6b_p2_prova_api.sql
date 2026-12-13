-- E2.6b · PARTE 2 · PROVA: pelo app (API) ninguém consegue fingir ser o motor nem ativar a exceção
-- SOMENTE LEITURA. Pode rodar antes ou depois da instalação.
with exp as (   -- funções do schema public que o app consegue chamar (login comum)
  select p.oid, p.proname, p.prosrc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
)
select '1 o app consegue CRIAR funções no banco? (esperado não · não)' as item,
       case when has_schema_privilege('authenticated', 'public', 'create') then 'SIM' else 'não' end || ' · ' ||
       case when has_schema_privilege('anon', 'public', 'create') then 'SIM' else 'não' end as valor
union all
select '2 funções chamáveis pelo app que mexem na marca do motor / exceção (revisar)',
       coalesce(string_agg(proname, ', ' order by proname), 'nenhuma')
  from exp where prosrc ~* 'aiko\.(motor|excecao_autorizada)'
union all
select '3 funções chamáveis pelo app com SQL dinâmico (revisar)',
       coalesce(string_agg(proname, ', ' order by proname), 'nenhuma')
  from exp where prosrc ~* '\mexecute\s+(format|''|\$|[a-z_]+\s*(\|\||;|using))'
union all
select '4 configurações fixas de usuário/banco com aiko.* (esperado nenhuma)',
       coalesce((select string_agg(coalesce(r.rolname, '(banco)') || ': ' || c, ' · ')
                   from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) c
                  where c ilike 'aiko.%'), 'nenhuma')
union all
select '5 o app consegue chamar set_config direto? (só se pg_catalog estiver exposto na API)',
       coalesce((select string_agg(c, ' · ') from pg_db_role_setting s join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) c
                  where r.rolname = 'authenticator' and c ilike 'pgrst.%'), 'sem configuração no banco (padrão Supabase: só public/graphql_public expostos)');
