-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 5B — GRADE DO INVENTÁRIO COM A MESMA CONTA DO ENCERRAMENTO (só leitura)
--   A grade comparava a contagem com uma FOTO do saldo (tirada quando o item entrou no inventário),
--   enquanto o encerramento compara com a posição NA DATA DA CONTAGEM. Resultado: a tela podia
--   mostrar "falta" onde o banco lança "sobra" (ex.: Abacate, Loja Teste 2).
--   Esta função devolve, por item do inventário:
--     posicao_na_data  = entradas − saídas até a data da contagem (mesma regra do encerramento)
--     mov_depois       = o que entrou/saiu depois (preservado)
--     custo            = custo médio atual da loja (ou preço de compra, se sem custo) — igual ao encerramento
--     ajuste_lancado   = ajuste já lançado por ESTE inventário (livro-razão), nos encerrados pelo motor
--     encerrado_motor  = este inventário foi encerrado pela regra nova (E2.5)
-- SECURITY INVOKER: lê com as permissões de quem está logado (RLS por empresa vale). Não grava nada.
-- Reversão: drop function public.inventario_posicoes(uuid);
-- ════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.inventario_posicoes(p_inventario_id uuid)
returns table (insumo_id uuid, posicao_na_data numeric, mov_depois numeric, custo numeric,
               ajuste_lancado numeric, encerrado_motor boolean)
language sql stable security invoker set search_path = public as $$
  with v as (
    select i.id, i.tenant_id, i.loja_id,
           ((coalesce(i.data_final, i.data_inicial, (i.criado_em at time zone 'America/Sao_Paulo')::date)
             + time '12:00') at time zone 'UTC') as ref,
           exists (select 1 from public.inventario_eventos ev
                    where ev.inventario_id = i.id and ev.evento = 'encerramento') as pelo_motor
      from public.inventarios i
     where i.id = p_inventario_id
  ),
  aj as (
    select r.insumo_id, sum(r.delta_qtd) as q
      from public.estoque_razao r, v
     where r.tenant_id = v.tenant_id and r.loja_id = v.loja_id
       and r.origem_tipo = 'inventario'
       and r.motivo like '%(' || v.id::text || ')'
     group by r.insumo_id
  )
  select distinct on (ii.insumo_id)
         ii.insumo_id,
         round(coalesce(en.ate, 0) - coalesce(sa.ate, 0), 4),
         round(coalesce(en.dep, 0) - coalesce(sa.dep, 0), 4),
         round(case when coalesce(s.custo_medio, 0) > 0 then s.custo_medio else coalesce(ins.preco_compra, 0) end, 6),
         case when v.pelo_motor then round(coalesce(aj.q, 0), 4) end,
         v.pelo_motor
    from v
    join public.inventario_itens ii on ii.inventario_id = v.id
    join public.insumos ins on ins.id = ii.insumo_id
    left join public.saldo_estoque s on s.tenant_id = v.tenant_id and s.loja_id = v.loja_id and s.insumo_id = ii.insumo_id
    left join aj on aj.insumo_id = ii.insumo_id
    left join lateral (
      select sum(e.quantidade) filter (where e.criado_em <= v.ref) as ate,
             sum(e.quantidade) filter (where e.criado_em >  v.ref) as dep
        from public.entradas_estoque e
       where e.insumo_id = ii.insumo_id and coalesce(e.loja_id, v.loja_id) = v.loja_id) en on true
    left join lateral (
      select sum(x.quantidade) filter (where x.criado_em <= v.ref) as ate,
             sum(x.quantidade) filter (where x.criado_em >  v.ref) as dep
        from public.saidas_estoque x
       where x.insumo_id = ii.insumo_id and coalesce(x.loja_id, v.loja_id) = v.loja_id) sa on true
   order by ii.insumo_id
$$;
revoke all on function public.inventario_posicoes(uuid) from public, anon;
grant execute on function public.inventario_posicoes(uuid) to authenticated;

-- ── CONFERÊNCIA (só leitura) — Abacate da Loja Teste 2 (tenant de testes) ───────────────────
-- esperado: posicao_na_data 12 (0 antes + 12 do ajuste), mov_depois 73.2, ajuste_lancado 12, encerrado_motor true
select i.nome, p.*
  from public.inventarios inv
  join public.lojas l on l.id = inv.loja_id
  cross join lateral public.inventario_posicoes(inv.id) p
  join public.insumos i on i.id = p.insumo_id
 where inv.tenant_id = '00000000-0000-0000-0000-000000000001'
   and l.nome ilike 'Loja Teste 2%'
   and coalesce(inv.data_final, inv.data_inicial) = date '2026-11-30'
   and i.nome ilike 'abacate%';
