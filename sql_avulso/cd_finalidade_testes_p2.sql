-- ── CD POR FINALIDADE · teste complementar das 87 diferenças (somente leitura) ──
-- O CD não tem movimento, então "todas" e "só venda" deveriam dar o mesmo custo.
-- Mostra: maior diferença individual, diferença acumulada e evidência da causa
-- (movimentos do mesmo insumo no MESMO instante = empate de ordem) + estabilidade da própria função.
with t as (select l.tenant_id from public.lojas l where l.tenant_id::text like 'ad59e5f2%' limit 1),
todas  as (select * from public.custo_medio_ate((select tenant_id from t), current_date, null, false)),
todas2 as (select * from public.custo_medio_ate((select tenant_id from t), current_date, null, false)),
venda  as (select * from public.custo_medio_ate((select tenant_id from t), current_date, null, true)),
cdmov  as (select (select count(*) from public.entradas_estoque e join public.lojas l on l.id = e.loja_id
                    where l.tenant_id = (select tenant_id from t) and l.is_cd is true) as ent,
                  (select count(*) from public.saidas_estoque s join public.lojas l on l.id = s.loja_id
                    where l.tenant_id = (select tenant_id from t) and l.is_cd is true) as sai),
dif as (select a.insumo_id, a.custo_medio as c_todas, v.custo_medio as c_venda,
               abs(a.custo_medio - v.custo_medio) as d
          from todas a join venda v using (insumo_id)
         where a.custo_medio is distinct from v.custo_medio),
-- insumos com 2+ movimentos no MESMO instante (entrada×entrada, saída×saída ou entrada×saída)
mov as (select e.insumo_id, e.criado_em from public.entradas_estoque e
         where e.tenant_id = (select tenant_id from t) and e.criado_em <= (current_date::text || 'T23:59:59')::timestamptz
        union all
        select s.insumo_id, s.criado_em from public.saidas_estoque s
         where s.tenant_id = (select tenant_id from t) and s.criado_em <= (current_date::text || 'T23:59:59')::timestamptz),
empate as (select distinct insumo_id from mov group by insumo_id, criado_em having count(*) > 1)
select 'movimentos do CD (entradas / saídas)' as teste,
       (select ent || ' / ' || sai from cdmov) as resultado
union all
select 'itens com diferença', (select count(*) from dif)::text
union all
select 'maior diferença individual (R$ por unidade)', coalesce((select to_char(max(d), 'FM999990.000000000') from dif), '0')
union all
select 'diferença acumulada (soma de todas, R$ por unidade)', coalesce((select to_char(sum(d), 'FM999990.000000000') from dif), '0')
union all
select 'diferença acumulada × saldo atual da empresa (R$ no estoque)',
       coalesce((select to_char(sum(x.d * coalesce(s.qtd, 0)), 'FM999999990.00')
                   from dif x
                   left join (select insumo_id, sum(greatest(quantidade, 0)) as qtd from public.saldo_estoque
                               where tenant_id = (select tenant_id from t) group by insumo_id) s using (insumo_id)), '0')
union all
select 'diferenças acima de R$ 0,01', (select count(*) from dif where d >= 0.01)::text
union all
select 'CAUSA: itens com diferença que têm movimentos no mesmo instante',
       (select count(*) from dif x where x.insumo_id in (select insumo_id from empate))::text
         || ' de ' || (select count(*) from dif)::text
union all
select 'CAUSA: a versão "todas" rodada 2x muda sozinha?',
       (select count(*) from todas a join todas2 b using (insumo_id)
         where a.custo_medio is distinct from b.custo_medio)::text || ' itens'
union all
select 'exemplo: ' || coalesce(i.nome, '?'),
       'todas ' || to_char(x.c_todas, 'FM999990.000000000') || ' × só venda ' || to_char(x.c_venda, 'FM999990.000000000')
  from (select * from dif order by d desc limit 5) x
  left join public.insumos i on i.id = x.insumo_id;
