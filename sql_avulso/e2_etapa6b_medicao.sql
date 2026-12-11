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

-- ── AVALIAÇÃO 3 — regra ajustada de "custo suspeito" (rodada em 11/12/2026) ──────────────────
-- A: (desvio ≥30% da mediana OU fora de 1/3–3×) E estoque coberto pelo período
-- B: A, MAS não dispara quando o custo médio está a até 10% da faixa das 3 últimas compras normais,
--    EXCETO se o histórico for instável (últimas 5: maior ÷ menor ≥ 2,5)
-- Resultado: Sushi PN A 90 → B 65 (40 em fichas, 8 lojas) · Mori 20 → 16 (4 em fichas) · Joya 4 → 3 (2 em fichas).
-- Pega Shimeji Centro, Maionese Centro, Massa Tempurá, Creme de Leite, Cebolinha Centro; não alerta Banana/Maisena.
with param as (select 120 as dias, 3 as minimo),
base as (
  select s.tenant_id, s.loja_id, l.nome as loja, s.insumo_id, i.nome as insumo, s.custo_medio as cm, s.quantidade as qtd
    from public.saldo_estoque s
    join public.insumos i on i.id = s.insumo_id
    join public.lojas l on l.id = s.loja_id
   where left(s.tenant_id::text, 8) in ('ad59e5f2', '33e81daf', 'a9b68882')
     and s.custo_medio > 0
     and not exists (select 1 from public.fichas_tecnicas f where f.insumo_vinculado_id = s.insumo_id)
),
ent as (
  select e.tenant_id, e.loja_id, e.insumo_id, e.quantidade, e.custo_unitario, e.criado_em,
         row_number() over (partition by e.tenant_id, e.loja_id, e.insumo_id order by e.criado_em desc) as rn
    from public.entradas_estoque e, param p
   where left(e.tenant_id::text, 8) in ('ad59e5f2', '33e81daf', 'a9b68882')
     and e.quantidade > 0 and e.custo_unitario > 0 and e.tipo in ('nfe', 'manual')
     and e.criado_em > now() - make_interval(days => p.dias)
),
comp as (
  select tenant_id, loja_id, insumo_id, count(*) as n, sum(quantidade) as qtd_comprada,
         (percentile_cont(0.5) within group (order by custo_unitario))::numeric as mediana,
         max(custo_unitario) filter (where rn <= 5) / nullif(min(custo_unitario) filter (where rn <= 5), 0) as razao
    from ent group by 1, 2, 3
),
rec as (
  select e.tenant_id, e.loja_id, e.insumo_id, min(e.custo_unitario) as r3min, max(e.custo_unitario) as r3max
    from (select e.*, row_number() over (partition by e.tenant_id, e.loja_id, e.insumo_id order by e.criado_em desc) as rn2
            from ent e
            join comp c on c.tenant_id = e.tenant_id and c.loja_id = e.loja_id and c.insumo_id = e.insumo_id
           where e.custo_unitario between c.mediana / 3 and c.mediana * 3) e
   where rn2 <= 3
   group by 1, 2, 3
),
usados as (
  select distinct f.tenant_id, it.insumo_id
    from public.itens_ficha it
    join public.fichas_tecnicas f on f.id = it.ficha_id
   where coalesce(f.status, 'ativa') = 'ativa'
),
ava as (
  select b.*, c.n, c.mediana, c.razao, r.r3min, r.r3max,
         case left(b.tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' when '33e81daf' then 'Mori'
                                         when 'a9b68882' then 'Joya' end as empresa,
         (abs(b.cm / c.mediana - 1) >= 0.30 or b.cm < c.mediana / 3 or b.cm > c.mediana * 3)
           and coalesce(c.qtd_comprada / nullif(b.qtd, 0), 0) >= 1                         as regra_a,
         coalesce(c.razao, 0) >= 2.5                                                         as instavel,
         b.cm between r.r3min * 0.9 and r.r3max * 1.1                                        as bate_recentes,
         exists (select 1 from usados u where u.tenant_id = b.tenant_id and u.insumo_id = b.insumo_id) as em_ficha
    from base b
    join comp c on c.tenant_id = b.tenant_id and c.loja_id = b.loja_id and c.insumo_id = b.insumo_id
    left join rec r on r.tenant_id = b.tenant_id and r.loja_id = b.loja_id and r.insumo_id = b.insumo_id
   where c.n >= (select minimo from param) and b.qtd > 0
),
fim as (
  select a.*, regra_a and (instavel or not coalesce(bate_recentes, false)) as regra_b from ava a
)
select empresa,
       count(*) filter (where regra_a) as regra_a, count(*) filter (where regra_b) as regra_b,
       count(*) filter (where regra_b and em_ficha) as b_em_fichas,
       count(*) filter (where regra_b and instavel) as b_por_instabilidade
  from fim group by empresa order by empresa;
