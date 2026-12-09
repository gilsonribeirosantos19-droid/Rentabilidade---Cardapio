-- =====================================================================================
-- FRENTE B — Levantamento: quem escreve no SALDO e nas movimentações de estoque (SÓ LEITURA)
-- Não altera nada. Não lê dado de cliente: só a "estrutura" do banco
-- (rotinas, gatilhos, permissões, regras de acesso e tarefas agendadas).
-- Resultado: uma tabela única (seção | objeto | detalhe).
-- =====================================================================================
with tabelas(nome) as (
  values ('saldo_estoque'), ('entradas_estoque'), ('saidas_estoque'), ('perdas'), ('perdas_itens'),
         ('inventarios'), ('inventario_itens'), ('historico_custo'), ('transferencias'), ('requisicoes_cd')
)
select * from (
  -- 1) Rotinas do banco que mencionam o saldo
  select '1 ROTINA' as secao,
         p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as objeto,
         concat_ws(' | ',
           case when p.prosecdef then 'roda como DONO (definer)' else 'roda como USUÁRIO (invoker)' end,
           case when p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?saldo_estoque' then 'ESCREVE no saldo' else 'só lê o saldo' end,
           case when has_function_privilege('anon', p.oid, 'execute') then 'liberada SEM login (anon)'
                when has_function_privilege('authenticated', p.oid, 'execute') then 'liberada p/ usuários logados'
                else 'fechada p/ o app' end,
           case when p.prosrc ~* 'for\s+update|advisory' then 'tem trava' else 'SEM trava' end
         ) as detalhe
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosrc ilike '%saldo_estoque%'

  union all
  -- 2) Gatilhos nas tabelas de estoque
  select '2 GATILHO', c.relname || ' · ' || t.tgname, pg_get_triggerdef(t.oid)
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and not t.tgisinternal
     and c.relname in (select nome from tabelas)

  union all
  -- 3) Permissões diretas do app (API) nas tabelas
  select '3 PERMISSÃO API', g.table_name,
         g.grantee || ': ' || string_agg(g.privilege_type, ', ' order by g.privilege_type)
    from information_schema.role_table_grants g
   where g.table_schema = 'public' and g.grantee in ('anon', 'authenticated')
     and g.table_name in (select nome from tabelas)
   group by g.table_name, g.grantee

  union all
  -- 4) Regras de acesso (RLS) nas tabelas
  select '4 REGRA RLS', p.tablename || ' · ' || p.policyname,
         p.cmd || ' | ' || coalesce(p.qual, '-') || coalesce(' | grava se: ' || p.with_check, '')
    from pg_policies p
   where p.schemaname = 'public' and p.tablename in (select nome from tabelas)

  union all
  -- 5) Tarefas agendadas que mexem em estoque/custo
  select '5 TAREFA AGENDADA', j.jobname, j.schedule || ' | ' || j.command
    from cron.job j
   where j.command ~* 'saldo|custo|estoque|recalc'
) x
order by secao, objeto;
