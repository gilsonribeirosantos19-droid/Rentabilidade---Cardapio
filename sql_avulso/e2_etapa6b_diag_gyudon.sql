-- E2.6b · DIAGNÓSTICO Gyudon (Mori) — por que o custo/porção dá ~R$ 166 (SOMENTE LEITURA)
with t as (select '33e81daf-662f-43d1-8684-0702e959c4f9'::uuid as tid),
fi as (
  select f.id, f.nome, f.status, f.rendimento_porcoes
    from public.fichas_tecnicas f join public.produtos p on p.id = f.produto_id join t on f.tenant_id = t.tid
   where p.nome ilike 'gyudon%'
),
it as (
  select fi.nome as ficha, fi.status, fi.rendimento_porcoes, i.id as insumo_id, i.nome as insumo,
         lower(coalesce(i.unidade_medida, 'g')) as um, it.quantidade_g, coalesce(nullif(i.rendimento_pct, 0), 100) as rend,
         i.preco_compra,
         exists (select 1 from public.fichas_tecnicas pf where pf.insumo_vinculado_id = i.id) as processado
    from fi join public.itens_ficha it on it.ficha_id = fi.id
    left join public.insumos i on i.id = it.insumo_id
)
select it.ficha || ' [' || it.status || ' · rende ' || it.rendimento_porcoes || ']' as ficha,
       coalesce(it.insumo, '(produto/combo)') || case when it.processado then ' (PROCESSADO)' else '' end as ingrediente,
       it.quantidade_g || ' ' || case when it.um in ('un', 'pct', 'cx') then it.um else 'g' end as qtd,
       it.um as unidade, it.rend as aproveit_pct,
       round(s.custo_medio, 4) as custo_medio_loja,
       to_char(s.atualizado_em at time zone 'America/Manaus', 'DD/MM/YYYY') as custo_alterado_em,
       round(ct.custo_kg, 4) as teorico_kg, ct.situacao as teorico_sit,
       round(it.preco_compra, 4) as preco_cadastro,
       round(case when it.um in ('un', 'pct', 'cx') then coalesce(nullif(s.custo_medio, 0), it.preco_compra, 0) * it.quantidade_g
                  else coalesce(nullif(s.custo_medio, 0), it.preco_compra, 0) / (it.rend / 100.0) / 1000 * it.quantidade_g end, 2) as custo_linha_hoje
  from it
  left join public.saldo_estoque s on s.insumo_id = it.insumo_id and s.tenant_id = (select tid from t)
  left join public.custo_teorico ct on ct.insumo_id = it.insumo_id and ct.loja_id = s.loja_id
 order by custo_linha_hoje desc nulls last;
