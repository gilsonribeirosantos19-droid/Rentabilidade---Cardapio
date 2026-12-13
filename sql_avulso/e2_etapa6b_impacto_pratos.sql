-- E2.6b · IMPACTO NOS PRATOS — custo anterior × novo custo teórico (SOMENTE LEITURA)
-- anterior = método antigo das telas: processado pelo custo OFICIAL do estoque (gravado pela ficha antiga)
-- novo     = processado pelo custo TEÓRICO da loja (E2.6a); insumo comprado igual nos dois (custo médio da loja → cadastro)
-- Mesma escolha de ficha nos dois lados (ativa > rascunho > arquivada) → a diferença isola o efeito dos processados.
-- Pratos-loja com venda nos últimos 30 dias. CD não vende → fica fora.
with recursive params as (select current_date - 30 as de),
emp as (select * from (values ('ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5'::uuid, 'Sushi PN'),
                              ('33e81daf-662f-43d1-8684-0702e959c4f9'::uuid, 'Mori'),
                              ('a9b68882-5e10-4999-8fa9-4cf104625c0d'::uuid, 'Joya')) v(tid, empresa)),
fic as (   -- ficha que representa cada produto
  select distinct on (f.tenant_id, f.produto_id)
         f.tenant_id, f.produto_id, f.id, coalesce(f.status, 'ativa') as status, f.preco_venda,
         case when f.rendimento_porcoes > 0 then f.rendimento_porcoes else 1 end as por,
         (f.insumo_vinculado_id is not null and f.rendimento_receita_g > 0) as semi, f.rendimento_receita_g
    from public.fichas_tecnicas f join emp on emp.tid = f.tenant_id
   where f.produto_id is not null
   order by f.tenant_id, f.produto_id, case coalesce(f.status, 'ativa') when 'ativa' then 0 when 'rascunho' then 1 else 2 end, f.id
),
proc as (select distinct f.tenant_id, f.insumo_vinculado_id as insumo_id from public.fichas_tecnicas f join emp on emp.tid = f.tenant_id where f.insumo_vinculado_id is not null),
vend as (
  select v.tenant_id, v.loja_id, p.id as produto_id, sum(v.qtd) as qtd, sum(v.faturado) as fat
    from public.vendas_produto_dia v join emp on emp.tid = v.tenant_id, params
    join public.produtos p on true
   where p.tenant_id = v.tenant_id and trim(p.codigo_pdv) = trim(v.produto_id::text) and v.data >= params.de
   group by 1, 2, 3
),
raiz as (select fic.* from fic where fic.status <> 'arquivada' and exists (select 1 from vend where vend.tenant_id = fic.tenant_id and vend.produto_id = fic.produto_id)),
exp as (   -- desce combos / meia porção (multiplicador acumulado por porção do prato raiz)
  select r.tenant_id, r.produto_id as raiz, r.id as ficha_id, r.status, (1.0 / r.por)::numeric as mult, 0 as nivel, array[r.produto_id] as caminho
    from raiz r
  union all
  select e.tenant_id, e.raiz, b.id, b.status,
         e.mult * it.quantidade_g / (case when b.semi then b.rendimento_receita_g / 1000.0 else b.por end), e.nivel + 1, e.caminho || b.produto_id
    from exp e
    join public.itens_ficha it on it.ficha_id = e.ficha_id and it.produto_id is not null
    join fic b on b.tenant_id = e.tenant_id and b.produto_id = it.produto_id
   where e.nivel < 6 and not (b.produto_id = any(e.caminho))
),
marca_exp as (
  select e.tenant_id, e.raiz,
         bool_or(e.nivel > 0 and e.status = 'rascunho') as usa_rascunho,
         bool_or(e.nivel > 0 and e.status = 'arquivada') as usa_arquivada,
         bool_or(exists (select 1 from public.itens_ficha it where it.ficha_id = e.ficha_id and it.produto_id is not null
                          and not exists (select 1 from fic b where b.tenant_id = e.tenant_id and b.produto_id = it.produto_id))) as combo_sem_ficha
    from exp e group by 1, 2
),
folha as (
  select e.tenant_id, e.raiz, it.insumo_id, sum(e.mult * it.quantidade_g) as qtd
    from exp e join public.itens_ficha it on it.ficha_id = e.ficha_id and it.insumo_id is not null
   group by 1, 2, 3
),
lc as (
  select v.tenant_id, v.loja_id, f.raiz, f.insumo_id, i.nome, (pr.insumo_id is not null) as eh_proc,
         case when lower(coalesce(i.unidade_medida, i.unidade_compra, 'g')) in ('un', 'pct', 'cx') then f.qtd
              else f.qtd / 1000.0 / (case when i.rendimento_pct > 0 then i.rendimento_pct else 100 end / 100.0) end as fator,
         s.custo_medio as cm, i.preco_compra as pc, i.id is null as sem_cadastro, ct.situacao as sit_t, ct.custo_kg, ct.custo_kg_parcial
    from vend v
    join folha f on f.tenant_id = v.tenant_id and f.raiz = v.produto_id
    left join public.insumos i on i.id = f.insumo_id
    left join proc pr on pr.tenant_id = v.tenant_id and pr.insumo_id = f.insumo_id
    left join public.saldo_estoque s on s.tenant_id = v.tenant_id and s.loja_id = v.loja_id and s.insumo_id = f.insumo_id
    left join lateral (select c.situacao, c.custo_kg, c.custo_kg_parcial from public.custo_teorico c
                        where c.tenant_id = v.tenant_id and c.loja_id = v.loja_id and c.insumo_id = f.insumo_id
                        order by c.calculado_em desc limit 1) ct on true
),
lc2 as (
  select *,
         case when coalesce(cm, 0) > 0 then cm when coalesce(pc, 0) > 0 then pc else 0 end as base_antes,
         case when not eh_proc then (case when coalesce(cm, 0) > 0 then cm when coalesce(pc, 0) > 0 then pc else 0 end)
              when sit_t in ('completo', 'estimado') and coalesce(custo_kg, 0) > 0 then custo_kg
              when sit_t = 'parcial' then coalesce(custo_kg_parcial, 0)
              else (case when coalesce(cm, 0) > 0 then cm when coalesce(pc, 0) > 0 then pc else 0 end) end as base_depois
    from lc
),
lc3 as (
  select *,
         (sem_cadastro or base_depois = 0 or (eh_proc and sit_t = 'parcial')) as f_parcial,
         ((not eh_proc and coalesce(cm, 0) <= 0 and coalesce(pc, 0) > 0)
           or (eh_proc and sit_t = 'estimado')
           or (eh_proc and coalesce(sit_t, 'x') not in ('completo', 'estimado', 'parcial') and base_depois > 0)) as f_estimado
    from lc2
),
prato as (
  select l.tenant_id, l.loja_id, l.raiz,
         sum(l.base_antes * l.fator) as custo_antes, sum(l.base_depois * l.fator) as custo_depois,
         bool_or(l.f_parcial) as parcial, bool_or(l.f_estimado) as estimado,
         (select string_agg(x.nome || ' ' || to_char(x.d, 'FMS999G990D00'), ' · ' order by abs(x.d) desc)
            from (select l2.nome, (l2.base_depois - l2.base_antes) * l2.fator as d from lc3 l2
                   where l2.tenant_id = l.tenant_id and l2.loja_id = l.loja_id and l2.raiz = l.raiz and l2.eh_proc
                     and abs((l2.base_depois - l2.base_antes) * l2.fator) >= 0.01
                   order by abs((l2.base_depois - l2.base_antes) * l2.fator) desc limit 3) x) as processados
    from lc3 l group by 1, 2, 3
),
fim as (
  select emp.empresa, lj.nome as loja, p.nome as produto, v.qtd, v.fat,
         coalesce(nullif(fc.preco_venda, 0), nullif(p.preco_venda, 0)) as preco,
         pr.custo_antes, pr.custo_depois, pr.processados,
         case when pr.parcial or coalesce(m.combo_sem_ficha, false) then 'incompleto' when pr.estimado then 'estimado' else 'completo' end
           || case when m.usa_rascunho then ' +rascunho' else '' end || case when m.usa_arquivada then ' +arquivada' else '' end as situacao
    from prato pr
    join emp on emp.tid = pr.tenant_id
    join vend v on v.tenant_id = pr.tenant_id and v.loja_id = pr.loja_id and v.produto_id = pr.raiz
    join public.produtos p on p.id = pr.raiz
    join fic fc on fc.tenant_id = pr.tenant_id and fc.produto_id = pr.raiz
    left join public.lojas lj on lj.id = pr.loja_id
    left join marca_exp m on m.tenant_id = pr.tenant_id and m.raiz = pr.raiz
)
select '1 RESUMO' as secao, empresa, '—' as loja, split_part(situacao, ' ', 1) as produto_ou_situacao,
       count(*)::text as pratos_loja, round(sum(qtd))::text as qtd_30d, null::text as preco,
       to_char(sum(custo_antes * qtd), 'FM999G999G990D00') as custo_antes, to_char(sum(custo_depois * qtd), 'FM999G999G990D00') as custo_depois,
       to_char(sum((custo_depois - custo_antes) * qtd), 'FMS999G999G990D00') as dif_rs,
       to_char(100 * sum((custo_depois - custo_antes) * qtd) / nullif(sum(custo_antes * qtd), 0), 'FMS9990D0') || '%' as dif_pct,
       to_char(100 * sum(custo_antes * qtd) / nullif(sum(fat), 0), 'FM990D0') || '%' as cmv_antes,
       to_char(100 * sum(custo_depois * qtd) / nullif(sum(fat), 0), 'FM990D0') || '%' as cmv_depois,
       null::text as margem_antes, null::text as margem_depois,
       'faturamento 30d R$ ' || to_char(sum(fat), 'FM999G999G990D00') as processados
  from fim group by empresa, split_part(situacao, ' ', 1)
union all
select '2 DESTAQUES', empresa, loja, produto || ' [' || situacao || ']',
       '1', round(qtd)::text, to_char(preco, 'FM9990D00'),
       to_char(custo_antes, 'FM9990D00'), to_char(custo_depois, 'FM9990D00'),
       to_char(custo_depois - custo_antes, 'FMS9990D00'),
       to_char(100 * (custo_depois - custo_antes) / nullif(custo_antes, 0), 'FMS9990D0') || '%',
       to_char(100 * custo_antes / nullif(preco, 0), 'FM990D0') || '%', to_char(100 * custo_depois / nullif(preco, 0), 'FM990D0') || '%',
       to_char(100 * (preco - custo_antes) / nullif(preco, 0), 'FM990D0') || '%', to_char(100 * (preco - custo_depois) / nullif(preco, 0), 'FM990D0') || '%',
       'impacto 30d R$ ' || to_char((custo_depois - custo_antes) * qtd, 'FMS999G990D00') || ' · ' || coalesce(processados, '—')
  from (select * from fim where abs(custo_depois - custo_antes) >= 0.01
         order by abs((custo_depois - custo_antes) * qtd) desc limit 40) d
order by 1, 2, 4;
