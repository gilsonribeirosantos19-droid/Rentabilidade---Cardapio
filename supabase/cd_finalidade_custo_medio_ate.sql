-- ── CD POR FINALIDADE · custo_medio_ate passa a poder ignorar unidades CD ──
-- Regra do dono (10/12): unidade marcada como CD (lojas.is_cd) NÃO entra no custo dos pratos
-- nem no CMV teórico sobre vendas. Vale pela FINALIDADE da unidade, nunca pelo nome.
-- O que muda: novo parâmetro opcional p_so_venda (padrão = false = comportamento de hoje).
--   p_so_venda = true e p_loja nulo → mistura só as unidades de VENDA (ignora as marcadas como CD).
--   Com p_loja informado, nada muda (refaz só aquela unidade, seja CD ou não).
-- Cálculo, aritmética e ordem dos movimentos: IDÊNTICOS à versão atual. Sem retroativo.
begin;

drop function if exists public.custo_medio_ate(uuid, date, uuid);

create or replace function public.custo_medio_ate(p_tenant uuid, p_ate date, p_loja uuid default null,
                                                  p_so_venda boolean default false)
returns table(insumo_id uuid, custo_medio double precision)
language plpgsql
stable
as $$
declare
  r        record;
  cur_ins  uuid := null;
  q        double precision := 0;
  cm       double precision := 0;
  lim      timestamptz := (p_ate::text || 'T23:59:59')::timestamptz;   -- mesmo teto/fuso da consulta do front
begin
  for r in
    select e.insumo_id as ins, e.criado_em as dt, true as ent,
           coalesce(e.quantidade, 0)::double precision   as qt,
           coalesce(e.custo_unitario, 0)::double precision as v
      from public.entradas_estoque e
     where e.tenant_id = p_tenant and e.criado_em <= lim
       and (p_loja is null or e.loja_id = p_loja)
       and (p_loja is not null or not coalesce(p_so_venda, false)
            or not exists (select 1 from public.lojas l
                            where l.id = e.loja_id and l.tenant_id = p_tenant and l.is_cd is true))
    union all
    select s.insumo_id, s.criado_em, false,
           coalesce(s.quantidade, 0)::double precision, 0::double precision
      from public.saidas_estoque s
     where s.tenant_id = p_tenant and s.criado_em <= lim
       and (p_loja is null or s.loja_id = p_loja)
       and (p_loja is not null or not coalesce(p_so_venda, false)
            or not exists (select 1 from public.lojas l
                            where l.id = s.loja_id and l.tenant_id = p_tenant and l.is_cd is true))
    order by ins, dt, ent desc
  loop
    if r.ins is distinct from cur_ins then
      if cur_ins is not null then
        insumo_id := cur_ins; custo_medio := cm; return next;
      end if;
      cur_ins := r.ins; q := 0; cm := 0;
    end if;

    if r.ent then
      if r.qt = 0 then
        if r.v > 0 then cm := r.v; end if;                          -- ajuste de custo médio
      else
        if (q + r.qt) > 0 then cm := (q * cm + r.qt * r.v) / (q + r.qt); end if;
        q := q + r.qt;
      end if;
    else
      q := greatest(0::double precision, q - r.qt);                 -- saída não mexe no custo médio
    end if;
  end loop;

  if cur_ins is not null then
    insumo_id := cur_ins; custo_medio := cm; return next;
  end if;
end;
$$;

revoke all on function public.custo_medio_ate(uuid, date, uuid, boolean) from public, anon;
grant execute on function public.custo_medio_ate(uuid, date, uuid, boolean) to authenticated;

commit;

-- ROLLBACK (volta exatamente à versão anterior):
--   rodar supabase/custo_medio_ate.sql depois de: drop function public.custo_medio_ate(uuid, date, uuid, boolean);
--   e reaplicar: revoke all on function public.custo_medio_ate(uuid, date, uuid) from public, anon;
--                grant execute on function public.custo_medio_ate(uuid, date, uuid) to authenticated;
