-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2.6b · MEDIÇÃO DE IMPACTO (somente leitura) — rodada em 11/12/2026
-- Compara o custo que as telas usam HOJE (custo médio da loja → preço do cadastro → 0)
-- com o CUSTO TEÓRICO (E2.6a), nos 4 grupos definidos pelo dono:
--   1 alterações da nova metodologia · 2 distorções conhecidas nos dados
--   3 custos parciais, estimados ou inválidos · 4 divergências ainda sem causa identificada
-- Resultados e conclusões: ARQUITETURA.md §4.5.1.
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── PARTE 1 — processados por grupo (classificação inicial por nome) ─────────────────────────
with base as (
  select p.tenant_id, p.loja, p.ficha, p.situacao, p.situacao_exibicao, p.motivos,
         p.oficial_herdado_da_ficha,
         coalesce(nullif(p.custo_oficial, 0), i.preco_compra, 0)          as custo_hoje,
         coalesce(p.custo_kg, p.custo_kg_parcial, 0)                       as custo_teorico
    from public.custo_teorico_painel p
    join public.insumos i on i.id = p.insumo_id
   where left(p.tenant_id::text, 8) in ('ad59e5f2', '33e81daf', 'a9b68882')   -- Sushi PN, Mori, Joya
),
cls as (
  select b.*, custo_teorico - custo_hoje as dif,
         case
           when situacao in ('parcial', 'estimado', 'invalido') or situacao_exibicao <> situacao
             then '3 custos parciais, estimados ou inválidos'
           when ficha ilike any (array['%empana%hot%', '%ponzu%', '%ichiban%', '%nikiri%', '%graviola%', '%tare%'])
             then '2 distorções conhecidas nos dados'
           when oficial_herdado_da_ficha or abs(custo_teorico - custo_hoje) < 0.01
             then '1 alterações da nova metodologia'
           else '4 divergências sem causa identificada'
         end as grupo
    from base b
)
select grupo,
       case left(tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN'
                                     when '33e81daf' then 'Mori'
                                     when 'a9b68882' then 'Joya' end           as empresa,
       count(*)                                                                as processado_x_loja,
       count(*) filter (where abs(dif) >= 0.01)                                as mudam,
       count(*) filter (where abs(dif) >= 0.50 and abs(dif) >= 0.05 * nullif(custo_hoje, 0)) as mudam_relevante,
       round(avg(dif) filter (where abs(dif) >= 0.01), 2)                      as dif_media_kg,
       round(max(abs(dif)), 2)                                                 as maior_dif_kg,
       (array_agg(ficha || ' @ ' || loja || ': ' || round(custo_hoje, 2) || ' → ' || round(custo_teorico, 2)
                  order by abs(dif) desc))[1]                                  as maior_caso
  from cls
 group by 1, 2
 order by 2, 1;

-- ── PARTE 1c — histórico de preço dos ingredientes suspeitos ─────────────────────────────────
with alvo as (
  select i.id as insumo_id, i.tenant_id, i.nome, i.unidade_medida, i.preco_compra,
         case when i.nome ilike '%shimeji%' then date '2026-07-21'
              when i.nome ilike '%panceta%' then date '2026-08-01' end as data_ref
    from public.insumos i
   where not exists (select 1 from public.fichas_tecnicas f where f.insumo_vinculado_id = i.id)
     and (   (left(i.tenant_id::text, 8) = 'ad59e5f2' and (i.nome ilike '%shimeji%' or i.nome ilike '%maionese%' or i.nome ilike '%maracuj%'))
          or (left(i.tenant_id::text, 8) = '33e81daf' and (i.nome ilike '%panceta%' or i.nome ilike '%mel karo%' or i.nome ilike '%tempur%')))
),
ent as (
  select a.*, e.loja_id, e.quantidade, e.custo_unitario, e.criado_em, e.tipo
    from alvo a
    join public.entradas_estoque e on e.tenant_id = a.tenant_id and e.insumo_id = a.insumo_id
   where e.custo_unitario > 0 and e.quantidade > 0
     and e.criado_em > now() - interval '240 days'
)
select case left(a.tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' else 'Mori' end           as empresa,
       a.nome as ingrediente, a.unidade_medida as unid, l.nome as loja,
       round(s.custo_medio, 2) as custo_medio_hoje, round(a.preco_compra, 2) as cadastro,
       (select count(*) from ent x where x.insumo_id = a.insumo_id and x.loja_id = l.id)          as entradas_240d,
       (select round(min(custo_unitario), 2) || ' / ' ||
               round((percentile_cont(0.5) within group (order by custo_unitario))::numeric, 2) || ' / ' ||
               round(max(custo_unitario), 2)
          from ent x where x.insumo_id = a.insumo_id and x.loja_id = l.id)                         as min_mediana_max,
       (select to_char(x.criado_em at time zone 'America/Manaus', 'DD/MM/YY') || ' R$' || round(x.custo_unitario, 2)
               || ' (' || x.tipo || ')'
          from ent x where x.insumo_id = a.insumo_id and x.loja_id = l.id
         order by x.criado_em desc limit 1)                                                       as ultima_entrada,
       (select string_agg(to_char(x.criado_em at time zone 'America/Manaus', 'DD/MM') || ' R$' || round(x.custo_unitario, 2), ' | '
                          order by x.criado_em)
          from ent x where x.insumo_id = a.insumo_id and x.loja_id = l.id
           and a.data_ref is not null
           and x.criado_em between a.data_ref - 45 and a.data_ref + 1)                            as entradas_ate_data_ref
  from alvo a
  join public.lojas l on l.tenant_id = a.tenant_id
  left join public.saldo_estoque s on s.tenant_id = a.tenant_id and s.loja_id = l.id and s.insumo_id = a.insumo_id
 where s.insumo_id is not null
    or exists (select 1 from ent x where x.insumo_id = a.insumo_id and x.loja_id = l.id)
 order by empresa, ingrediente, loja;

-- ── PARTE 2 — impacto no custo da PORÇÃO dos pratos, por grupo (classificação final) ─────────
with proc as (
  select c.tenant_id, c.loja_id, l.nome as loja, c.insumo_id, f.nome as processado,
         c.custo_kg as teorico, c.situacao,
         coalesce(nullif(s.custo_medio, 0), nullif(i.preco_compra, 0), 0) as hoje_tela,
         case
           when c.situacao in ('parcial', 'estimado', 'invalido') then 3
           when f.nome ilike any (array['%empana%hot%', '%ponzu%', '%ichiban%', '%nikiri%', '%graviola%'])
             or (left(c.tenant_id::text, 8) = '33e81daf' and f.nome ilike '%tempur%')
             or exists (select 1 from jsonb_array_elements(c.composicao) x
                         where (x->>'nome' ilike '%shimeji%' and l.nome = 'Sushi Centro')
                            or (x->>'nome' ilike '%maionese%'
                                and l.nome in ('Sushi Centro', 'Sushi Cidade Nova', 'Sushi Djalma Batista'))) then 2
           when f.nome ilike '%chassu%'
             or (left(c.tenant_id::text, 8) = '33e81daf'
                 and exists (select 1 from jsonb_array_elements(c.composicao) x where x->>'nome' ilike '%mel karo%')) then 4
           else 1
         end as grupo
    from public.custo_teorico c
    join public.fichas_tecnicas f on f.id = c.ficha_id
    join public.insumos i on i.id = c.insumo_id
    join public.lojas l on l.id = c.loja_id
    left join public.saldo_estoque s on s.tenant_id = c.tenant_id and s.loja_id = c.loja_id
                                    and s.insumo_id = c.insumo_id and s.custo_medio > 0
   where left(c.tenant_id::text, 8) in ('ad59e5f2', '33e81daf', 'a9b68882')
     and not coalesce(l.is_cd, false)
),
contrib as (
  select f.tenant_id, p.loja_id, p.loja, f.id as ficha_id, f.nome, p.grupo,
         bool_or(p.situacao = 'parcial') as tem_parcial,
         sum(case when p.situacao in ('completo', 'estimado') then
               it.quantidade_g / (case when coalesce(i.rendimento_pct, 0) > 0 then i.rendimento_pct / 100 else 1 end) / 1000
               * (p.teorico - p.hoje_tela) else 0 end)
           / max(case when coalesce(f.rendimento_porcoes, 0) > 0 then f.rendimento_porcoes else 1 end) as dif_porcao
    from public.fichas_tecnicas f
    join public.itens_ficha it on it.ficha_id = f.id
    join public.insumos i on i.id = it.insumo_id
    join proc p on p.tenant_id = f.tenant_id and p.insumo_id = it.insumo_id
   where f.insumo_vinculado_id is null and coalesce(f.status, 'ativa') = 'ativa'
   group by f.tenant_id, p.loja_id, p.loja, f.id, f.nome, p.grupo
)
select grupo,
       case left(tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' when '33e81daf' then 'Mori'
                                     when 'a9b68882' then 'Joya' end                         as empresa,
       count(distinct ficha_id) filter (where abs(dif_porcao) >= 0.01)                       as pratos_mudam_1_centavo,
       count(distinct ficha_id) filter (where abs(dif_porcao) >= 0.50)                       as pratos_mudam_50_centavos,
       count(distinct ficha_id) filter (where abs(dif_porcao) >= 1.00)                       as pratos_mudam_1_real,
       count(distinct ficha_id) filter (where tem_parcial)                                   as pratos_com_parcial,
       round(avg(dif_porcao) filter (where abs(dif_porcao) >= 0.01), 2)                      as dif_media_porcao,
       round(max(abs(dif_porcao)), 2)                                                        as maior_dif_porcao,
       (array_agg(nome || ' @ ' || loja || ': ' || case when dif_porcao > 0 then '+' else '' end || round(dif_porcao, 2)
                  order by abs(dif_porcao) desc nulls last))[1]                              as maior_caso
  from contrib
 group by 1, 2
 order by 2, 1;
