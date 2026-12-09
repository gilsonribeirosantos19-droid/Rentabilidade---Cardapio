-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 2 — volta EXATAMENTE ao código anterior (copiado do banco em 09/12)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Não apaga nenhum dado. Movimentos já feitos pelo motor ficam no razão (imutável) e NÃO são
-- refeitos. A tabela de exceções autorizadas FICA (é histórico de auditoria).
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists trg_protege_mov_automatico on public.saidas_estoque;
drop trigger if exists trg_protege_mov_automatico on public.entradas_estoque;
drop function if exists public.trg_protege_mov_automatico();

CREATE OR REPLACE FUNCTION public.editar_saida_estoque(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_loja   uuid := (p->>'loja_id')::uuid;
  v_insumo uuid := (p->>'insumo_id')::uuid;
  v_saida  uuid := (p->>'saida_id')::uuid;
  v_nova   numeric := coalesce((p->>'nova_qtd')::numeric, 0);
  v_old numeric; v_qA numeric; v_qN numeric;
begin
  if v_tenant is null or v_loja is null or v_insumo is null or v_saida is null then
    raise exception 'tenant/loja/insumo/saida são obrigatórios';
  end if;
  if v_nova < 0 then raise exception 'quantidade inválida'; end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;

  select quantidade into v_qA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA := coalesce(v_qA, 0);

  select quantidade into v_old
    from public.saidas_estoque
   where id = v_saida and tenant_id = v_tenant;
  if not found then raise exception 'saída não encontrada'; end if;
  v_old := coalesce(v_old, 0);

  v_qN := greatest(0, round(v_qA + v_old - v_nova, 4));

  if v_nova <= 0 then
    delete from public.saidas_estoque where id = v_saida and tenant_id = v_tenant;
  else
    update public.saidas_estoque set quantidade = v_nova where id = v_saida and tenant_id = v_tenant;
  end if;

  update public.saldo_estoque set quantidade = v_qN, atualizado_em = now()
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja;

  return jsonb_build_object('ok', true, 'saldo', v_qN);
end;
$function$;

CREATE OR REPLACE FUNCTION public.ajustar_estoque_loja(p_ajuste jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_tenant uuid := (p_ajuste->>'tenant_id')::uuid;
  v_insumo uuid := (p_ajuste->>'insumo_id')::uuid;
  v_loja   uuid := (p_ajuste->>'loja_id')::uuid;
  v_nova   numeric := coalesce((p_ajuste->>'nova')::numeric, 0);
  v_motivo text := p_ajuste->>'motivo';
  v_data   timestamptz := coalesce((p_ajuste->>'criado_em')::timestamptz, now());
  v_qA numeric; v_cmA numeric; v_dif numeric; v_mov_id uuid;
begin
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_nova < 0 then raise exception 'a nova quantidade não pode ser negativa'; end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;

  select quantidade, custo_medio into v_qA, v_cmA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA  := coalesce(v_qA, 0);
  v_cmA := coalesce(v_cmA, 0);
  v_dif := round(v_nova - v_qA, 4);

  if v_dif = 0 then
    return jsonb_build_object('ok', true, 'sem_mudanca', true, 'saldo', v_qA);
  end if;

  if v_dif > 0 then
    -- entradas_estoque NÃO tem coluna motivo → o texto vai em observacao
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, observacao, custo_unitario, criado_em)
    values (v_tenant, v_insumo, v_loja, v_dif, 'ajuste', coalesce(nullif(v_motivo, ''), 'Ajuste de estoque'), round(v_cmA, 6), v_data)
    returning id into v_mov_id;
  else
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, observacao, criado_em)
    values (v_tenant, v_insumo, v_loja, abs(v_dif), 'ajuste', v_motivo, 'Ajuste de estoque', v_data)
    returning id into v_mov_id;
  end if;

  update public.saldo_estoque set quantidade = round(v_nova, 4), atualizado_em = now()
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja;

  return jsonb_build_object('ok', true, 'movimento_id', v_mov_id, 'dif', v_dif, 'saldo', v_nova);
end;
$function$;

drop function if exists public.estoque_mov_origem(text, uuid, text, text, text);

grant execute on function public.editar_saida_estoque(jsonb) to anon, authenticated;
grant execute on function public.ajustar_estoque_loja(jsonb) to anon, authenticated;

commit;

select p.proname, p.prosecdef as roda_como_dono
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('editar_saida_estoque', 'ajustar_estoque_loja', 'trg_protege_mov_automatico', 'estoque_mov_origem');
