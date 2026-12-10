-- ── CD POR FINALIDADE · teste complementar (somente leitura) ──
-- O CD não tem nenhum movimento, então "todas" e "só venda" deveriam dar o mesmo custo.
-- Mede o TAMANHO das 87 diferenças e roda a versão "todas" DUAS vezes para ver se ela muda sozinha.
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
         where a.custo_medio is distinct from v.custo_medio)
select 'movimentos do CD (entradas / saídas)' as teste,
       (select ent || ' / ' || sai from cdmov) as resultado
union all
select 'diferenças acima de R$ 0,01', (select count(*) from dif where d >= 0.01)::text
union all
select 'diferenças só de arredondamento (< R$ 0,000001)', (select count(*) from dif where d < 0.000001)::text
union all
select 'maior diferença (R$)', coalesce((select to_char(max(d), 'FM999990.000000000') from dif), '0')
union all
select '"todas" rodada 2x dá resultados diferentes entre si?',
       (select count(*) from todas a join todas2 b using (insumo_id)
         where a.custo_medio is distinct from b.custo_medio)::text || ' itens'
union all
select 'exemplo: ' || coalesce(i.nome, '?'),
       'todas ' || round(x.c_todas::numeric, 4) || ' × só venda ' || round(x.c_venda::numeric, 4)
  from (select * from dif order by d desc limit 5) x
  left join public.insumos i on i.id = x.insumo_id;
