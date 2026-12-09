-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da contenção do recálculo (volta TUDO como estava antes de 09/12/2026)
-- Só rodar se for preciso desfazer. Restaura o código ORIGINAL das 3 rotinas (copiado do banco
-- em 09/12), tira os gatilhos novos e devolve as permissões. As tabelas novas (registro de
-- custo e divergências) NÃO são apagadas — guardam o histórico; ficam só sem uso.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists trg_bloq_mes_ent_del on public.entradas_estoque;
drop trigger if exists trg_bloq_mes_sai_del on public.saidas_estoque;

-- recalc_custo_medio ORIGINAL (reescrevia quantidade + custo)
create or replace function public.recalc_custo_medio(p_loja uuid, p_insumos uuid[] default null::uuid[])
 returns integer
 language plpgsql
as $function$
declare
  v_tenant uuid := get_my_tenant_id();
  ins uuid;
  r   record;
  q   numeric;
  cm  numeric;
  nq  numeric;
  n   integer := 0;
begin
  for ins in
    select distinct x.insumo_id from (
      select insumo_id from public.entradas_estoque where tenant_id = v_tenant and loja_id = p_loja
      union
      select insumo_id from public.saidas_estoque  where tenant_id = v_tenant and loja_id = p_loja
    ) x
    where p_insumos is null or x.insumo_id = any(p_insumos)
  loop
    q := 0; cm := 0;
    for r in
      select criado_em, true  as ent, coalesce(quantidade,0) as qq, coalesce(custo_unitario,0) as vv
        from public.entradas_estoque where tenant_id = v_tenant and loja_id = p_loja and insumo_id = ins
      union all
      select criado_em, false as ent, coalesce(quantidade,0) as qq, 0 as vv
        from public.saidas_estoque  where tenant_id = v_tenant and loja_id = p_loja and insumo_id = ins
      order by criado_em asc
    loop
      if r.ent then
        if r.qq = 0 then cm := r.vv;
        else nq := q + r.qq; cm := case when nq > 0 then (q*cm + r.qq*r.vv)/nq else cm end; q := nq; end if;
      else q := greatest(0, q - r.qq); end if;
    end loop;
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (v_tenant, ins, p_loja, round(q,4), round(cm,6), now())
    on conflict (tenant_id, insumo_id, loja_id)
    do update set quantidade = excluded.quantidade, custo_medio = excluded.custo_medio, atualizado_em = now();
    n := n + 1;
  end loop;
  return n;
end $function$;

-- recalc_custo_medio_noturno ORIGINAL (alterava o custo de todos os tenants)
create or replace function public.recalc_custo_medio_noturno(p_tenant uuid default null::uuid)
 returns integer
 language plpgsql
as $function$
declare r record; m record; v_q numeric; v_cm numeric; cnt int := 0;
begin
  for r in
    select distinct tenant_id, insumo_id, loja_id from (
      select tenant_id, insumo_id, loja_id from entradas_estoque
      union select tenant_id, insumo_id, loja_id from saidas_estoque
    ) x
    where insumo_id is not null and loja_id is not null
      and (p_tenant is null or tenant_id = p_tenant)
  loop
    v_q := 0; v_cm := 0;
    for m in
      select d, ent, q, v from (
        select criado_em d, true ent, coalesce(quantidade,0)::numeric q, coalesce(custo_unitario,0)::numeric v
          from entradas_estoque where tenant_id=r.tenant_id and insumo_id=r.insumo_id and loja_id=r.loja_id
        union all
        select criado_em d, false ent, coalesce(quantidade,0)::numeric q, 0::numeric v
          from saidas_estoque where tenant_id=r.tenant_id and insumo_id=r.insumo_id and loja_id=r.loja_id
      ) mv order by d
    loop
      if m.ent then
        if m.q = 0 then v_cm := m.v;
        else if (v_q+m.q) > 0 then v_cm := (v_q*v_cm + m.q*m.v)/(v_q+m.q); end if; v_q := v_q + m.q; end if;
      else v_q := greatest(0, v_q - m.q); end if;
    end loop;
    update saldo_estoque set custo_medio = round(v_cm,6), atualizado_em = now()
      where tenant_id=r.tenant_id and insumo_id=r.insumo_id and loja_id=r.loja_id
        and custo_medio is distinct from round(v_cm,6);
    if found then cnt := cnt + 1; end if;
  end loop;
  return cnt;
end $function$;

-- estornar_nfe ORIGINAL (invoker; reconstruía quantidade pela história)
create or replace function public.estornar_nfe(p_nfe_id uuid)
 returns jsonb
 language plpgsql
 security invoker
as $function$
declare
  v_nfe      public.nfe_recebidas%rowtype;
  v_ref      text;
  v_chave    text;
  v_tenant   uuid;
  r          record;
  v_tot      numeric;
  v_sai      numeric;
  v_cm       numeric;
  v_pares    int := 0;
  v_apagadas int := 0;
begin
  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id;
  if not found then raise exception 'NF-e não encontrada'; end if;
  v_tenant := v_nfe.tenant_id;
  v_ref := v_nfe.numero::text || '/' || v_nfe.serie::text;
  v_chave := v_nfe.chave_acesso;
  drop table if exists _estorno_pares;
  create temp table _estorno_pares on commit drop as
    select distinct insumo_id, loja_id
    from public.entradas_estoque
    where tenant_id = v_tenant
      and ( (v_chave is not null and chave_acesso = v_chave)
            or (chave_acesso is null and nfe_numero = v_ref) );
  select count(*) into v_pares from _estorno_pares;
  delete from public.entradas_estoque
   where tenant_id = v_tenant
     and ( (v_chave is not null and chave_acesso = v_chave)
           or (chave_acesso is null and nfe_numero = v_ref) );
  get diagnostics v_apagadas = row_count;
  for r in select insumo_id, loja_id from _estorno_pares loop
    select coalesce(sum(quantidade), 0),
           case when coalesce(sum(quantidade), 0) > 0
                then sum(quantidade * coalesce(custo_unitario, 0)) / sum(quantidade)
                else 0 end
      into v_tot, v_cm
      from public.entradas_estoque
     where tenant_id = v_tenant and insumo_id = r.insumo_id
       and loja_id is not distinct from r.loja_id;
    select coalesce(sum(quantidade), 0) into v_sai
      from public.saidas_estoque
     where tenant_id = v_tenant and insumo_id = r.insumo_id
       and loja_id is not distinct from r.loja_id;
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (v_tenant, r.insumo_id, r.loja_id, round(v_tot - v_sai, 6), round(v_cm, 6), now())
    on conflict (tenant_id, insumo_id, loja_id)
    do update set quantidade = excluded.quantidade,
                  custo_medio = excluded.custo_medio,
                  atualizado_em = excluded.atualizado_em;
  end loop;
  update public.nfe_recebidas
     set status = 'pronta', processada_em = null
   where id = p_nfe_id;
  begin
    insert into public.nfe_log (tenant_id, nfe_id, acao, descricao)
    values (v_tenant, p_nfe_id, 'estorno',
      'NF-e ' || v_nfe.numero || ' estornada (atômica) — ' || v_apagadas
      || ' entradas removidas, ' || v_pares || ' itens recalculados; voltou ao Monitor');
  exception when others then null; end;
  return jsonb_build_object('ok', true, 'apagadas', v_apagadas, 'pares', v_pares, 'ref', v_ref);
end;
$function$;

-- permissões como eram (todas liberadas por padrão)
grant execute on function public.recalc_custo_medio(uuid, uuid[])     to public, anon, authenticated;
grant execute on function public.recalc_custo_medio_noturno(uuid)     to public, anon, authenticated;
grant execute on function public.estornar_nfe(uuid)                   to public, anon, authenticated;
grant execute on function public.custo_medio_ate(uuid, date, uuid)    to public, anon, authenticated;
-- rotinas novas ficam fechadas
revoke all on function public.simular_recalc_custo_medio(uuid, uuid[])                from public, anon, authenticated;
revoke all on function public.aplicar_recalc_custo_medio(uuid, uuid[], text, text)    from public, anon, authenticated;

commit;
