-- ── CD POR FINALIDADE · testes (somente leitura) — rodar DEPOIS da instalação ──
with t as (select l.tenant_id from public.lojas l where l.tenant_id::text like 'ad59e5f2%' limit 1),
antes as (select * from public.custo_medio_ate((select tenant_id from t), current_date, null, false)),
venda as (select * from public.custo_medio_ate((select tenant_id from t), current_date, null, true)),
cd as (select l.id from public.lojas l where l.tenant_id = (select tenant_id from t) and l.is_cd is true limit 1),
loja_cd_f as (select * from public.custo_medio_ate((select tenant_id from t), current_date, (select id from cd), false)),
loja_cd_t as (select * from public.custo_medio_ate((select tenant_id from t), current_date, (select id from cd), true))
select 'padrão (sem p_so_venda) continua respondendo'  as teste,
       (select count(*) from antes) > 0         as ok,
       (select count(*) from antes)::text       as detalhe
union all
select 'só venda: diferenças vs todas (esperado: só itens que passaram pelo CD)',
       true,
       (select count(*) from antes a join venda v using (insumo_id) where a.custo_medio is distinct from v.custo_medio)::text
         || ' itens diferentes; ' ||
       (select count(*) from antes a where not exists (select 1 from venda v where v.insumo_id = a.insumo_id))::text
         || ' itens só existem no CD'
union all
select 'com loja informada, p_so_venda não muda nada',
       not exists (select 1 from loja_cd_f f full join loja_cd_t g using (insumo_id)
                    where f.custo_medio is distinct from g.custo_medio),
       (select count(*) from loja_cd_f)::text || ' itens no CD'
union all
select 'permissão: só usuário logado executa',
       not has_function_privilege('anon', 'public.custo_medio_ate(uuid, date, uuid, boolean)', 'execute')
       and has_function_privilege('authenticated', 'public.custo_medio_ate(uuid, date, uuid, boolean)', 'execute'),
       'anon=não, logado=sim'
union all
select 'versão antiga (3 parâmetros) removida',
       not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'custo_medio_ate' and p.pronargs = 3),
       (select count(*) from pg_proc where proname = 'custo_medio_ate')::text || ' versão(ões)';
