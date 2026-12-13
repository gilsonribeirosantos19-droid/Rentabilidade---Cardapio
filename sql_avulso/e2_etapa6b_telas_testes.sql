-- E2.6b · TELAS — testes no AMBIENTE DE TESTES (tenant 0001). TODAS AS CONSULTAS SÃO SOMENTE LEITURA.
-- Rodar UMA POR VEZ, na ordem: T1 (antes) → salvar ficha de processado no preview (tenant de testes) → T2 (depois) → T3 → T4.

-- T1 · IMPRESSÃO DIGITAL ANTES (somente leitura) — tenant de testes
with t as (select '00000000-0000-0000-0000-000000000001'::uuid as tid)
select 'saldo_estoque (quantidade + custo médio)' as item,
       count(*)::text || ' linhas · ' || md5(coalesce(string_agg(s.insumo_id::text || s.loja_id::text || coalesce(s.quantidade, 0)::text || coalesce(s.custo_medio, 0)::text, '|' order by s.insumo_id, s.loja_id), '')) as valor
  from public.saldo_estoque s, t where s.tenant_id = t.tid
union all
select 'insumos (preço de compra)',
       count(*)::text || ' linhas · ' || md5(coalesce(string_agg(i.id::text || coalesce(i.preco_compra, 0)::text, '|' order by i.id), ''))
  from public.insumos i, t where i.tenant_id = t.tid
union all
select 'fichas de processado no tenant de testes',
       coalesce(string_agg(f.nome || ' (insumo ' || coalesce(i.nome, '?') || ')', ' · ' order by f.nome), 'nenhuma')
  from public.fichas_tecnicas f join t on f.tenant_id = t.tid
  left join public.insumos i on i.id = f.insumo_vinculado_id
 where f.insumo_vinculado_id is not null
union all
select 'trava da Parte 2 instalada? (esperado 0)',
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))
union all
select 'funções do banco que gravam preco_compra/custo_medio (só motor esperado)',
       (select string_agg(distinct p.proname, ', ' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.prosrc ~* '(update\s+(public\.)?insumos[^;]*preco_compra|custo_medio\s*=)');

-- T0 · PREPARAÇÃO DO TESTE (somente leitura) — escolhe insumo vinculado com saldo e ingredientes com custo
with t as (select '00000000-0000-0000-0000-000000000001'::uuid as tid),
sal as (
  select s.loja_id, l.nome as loja, s.insumo_id, i.nome as insumo, i.unidade_medida as um,
         s.quantidade, s.custo_medio, i.preco_compra, i.ativo,
         exists (select 1 from public.fichas_tecnicas f where f.tenant_id = s.tenant_id and f.insumo_vinculado_id = s.insumo_id) as ja_vinculado
    from public.saldo_estoque s join t on s.tenant_id = t.tid
    join public.insumos i on i.id = s.insumo_id and i.tenant_id = t.tid
    left join public.lojas l on l.id = s.loja_id
)
select 'A lojas do tenant de testes' as secao, string_agg(l.nome || case when l.tenant_id = t.tid then '' else ' (OUTRO TENANT!)' end, ' · ' order by l.nome) as detalhe
  from public.lojas l, t where l.tenant_id = t.tid
union all
select 'B saldos com lojas de outro tenant (esperado 0)', count(*)::text
  from public.saldo_estoque s join t on s.tenant_id = t.tid join public.lojas l on l.id = s.loja_id where l.tenant_id <> t.tid
union all
select 'C ' || coalesce(loja, '—') || ' · ' || insumo,
       format('qtd %s %s · custo médio %s · preço compra %s · %s · %s',
              coalesce(quantidade::text, 'NULL'), coalesce(um, '?'), coalesce(custo_medio::text, 'NULL'), coalesce(preco_compra::text, 'NULL'),
              case when ativo then 'ativo' else 'INATIVO' end, case when ja_vinculado then 'JÁ é processado' else 'livre' end)
  from sal
order by 1;
