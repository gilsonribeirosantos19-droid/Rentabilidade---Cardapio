-- E2.6b · PARTE 2 · PRÉ-VERIFICAÇÃO E MAPA DE CAMINHOS DE GRAVAÇÃO (SOMENTE LEITURA)
with fn as (
  select p.oid, p.proname,
         p.prosrc ~* '(insert\s+into\s+(public\.)?saldo_estoque|update\s+(public\.)?saldo_estoque|delete\s+from\s+(public\.)?saldo_estoque)' as grava_saldo,
         p.prosrc ~* 'update\s+(public\.)?insumos[^;]*preco_compra' as grava_preco,
         has_function_privilege('authenticated', p.oid, 'execute') as app_chama
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind = 'f'
),
gat as (
  select c.relname as tabela, t.tgname, p.proname
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
   where not t.tgisinternal and c.relname <> 'saldo_estoque'
     and p.prosrc ~* '(insert\s+into\s+(public\.)?saldo_estoque|update\s+(public\.)?saldo_estoque|delete\s+from\s+(public\.)?saldo_estoque)'
)
select '1 pré-requisitos: parte 1 e telas validadas (esperado sim · sim)' as item,
       (case when exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_p1' and validada_em is not null) then 'sim' else 'NÃO' end) || ' · ' ||
       (case when exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_telas' and validada_em is not null) then 'sim' else 'NÃO' end) as valor
union all
select '2 trava já instalada? (esperado 0)', (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))
union all
select '3 funções que gravam o SALDO (o app pode chamar = marcado *)',
       coalesce((select string_agg(proname || case when app_chama then '*' else '' end, ', ' order by proname) from fn where grava_saldo), 'nenhuma')
union all
select '4 funções que gravam PREÇO DE COMPRA (o app pode chamar = *)',
       coalesce((select string_agg(proname || case when app_chama then '*' else '' end, ', ' order by proname) from fn where grava_preco), 'nenhuma')
union all
select '5 gatilhos de OUTRAS tabelas que gravam o saldo (tabela → função)',
       coalesce((select string_agg(tabela || ' → ' || proname, ', ' order by tabela) from gat), 'nenhum')
union all
select '6 processados que ficarão protegidos (insumo × empresa)',
       (select count(distinct (tenant_id, insumo_vinculado_id))::text from public.fichas_tecnicas where insumo_vinculado_id is not null)
union all
select '7 linhas de saldo de processado com custo > 0 (não mudam — só passam a ser protegidas)',
       (select count(*)::text from public.saldo_estoque s
         where coalesce(s.custo_medio, 0) > 0
           and exists (select 1 from public.fichas_tecnicas f where f.tenant_id = s.tenant_id and f.insumo_vinculado_id = s.insumo_id))
union all
select '8 permissões do app na tabela de saldo (políticas RLS)',
       coalesce((select string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'saldo_estoque'), 'nenhuma')
order by 1;
