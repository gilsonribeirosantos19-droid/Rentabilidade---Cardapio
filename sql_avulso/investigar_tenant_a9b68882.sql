-- ════════════════════════════════════════════════════════════════════════════════════════════
-- INVESTIGAÇÃO (SOMENTE LEITURA) · tenant a9b68882-5e10-4999-8fa9-4cf104625c0d
-- Não altera nem exclui nada: só SELECT. Resultado único (UNION ALL) para o SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════════════════════
with t as (select 'a9b68882-5e10-4999-8fa9-4cf104625c0d'::uuid as id),
contagens as (
  select c.table_name::text as tabela,
         (xpath('/row/n/text()',
            query_to_xml(format('select count(*) as n from public.%I where tenant_id = %L', c.table_name, (select id from t)),
                         false, true, '')))[1]::text::bigint as linhas
    from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name
   where c.table_schema = 'public' and c.column_name = 'tenant_id' and tb.table_type = 'BASE TABLE'
)
select 1 as ordem, 'CADASTRO DA EMPRESA' as item, to_jsonb(x)::text as detalhe
  from public.tenants x where x.id = (select id from t)
union all
select 2, 'LOJA', to_jsonb(l)::text
  from public.lojas l where l.tenant_id = (select id from t)
union all
select 3, 'USUÁRIO', jsonb_build_object('nome', to_jsonb(u)->>'nome', 'perfil', to_jsonb(u)->>'perfil',
                                        'ativo', to_jsonb(u)->>'ativo', 'criado', to_jsonb(u)->>'created_at')::text
  from public.usuarios u where u.tenant_id = (select id from t)
union all
select 4, 'TABELA: ' || tabela, linhas::text || ' linha(s)'
  from contagens where linhas > 0
union all
select 5, 'ÚLTIMA ATIVIDADE (auditoria)', max(to_jsonb(a)->>'created_at')
  from public.auditoria a where a.tenant_id = (select id from t)
union all
select 6, 'TAREFA AGENDADA QUE CITA ESTE TENANT', j.jobname || ' · ' || j.schedule || ' · ativa=' || j.active
  from cron.job j where j.command ilike '%a9b68882%'
order by 1, 2;
