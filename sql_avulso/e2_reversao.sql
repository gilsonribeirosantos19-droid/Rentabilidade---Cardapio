-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 — volta EXATAMENTE ao que estava antes (código copiado do banco em 09/12)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- ORDEM: 1º voltar o app (Portal de Perdas / Movimentação / Entrada do Portal) para a versão
-- anterior; 2º rodar este arquivo. Não apaga nenhum dado: perdas, saídas e o razão ficam.
-- As 2 colunas novas de perdas_itens (saida_id, movimentou_estoque) FICAM (guardam a história de
-- quais perdas já baixaram estoque — apagar faria a Movimentação contá-las 2x).
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop function if exists public.registrar_perda(jsonb);

CREATE OR REPLACE FUNCTION public.registrar_saida_estoque(p_saida jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_tenant uuid := (p_saida->>'tenant_id')::uuid;
  v_insumo uuid := (p_saida->>'insumo_id')::uuid;
  v_loja   uuid := (p_saida->>'loja_id')::uuid;
  v_qtd    numeric := coalesce((p_saida->>'quantidade')::numeric, 0);
  v_neg    boolean := coalesce((p_saida->>'permite_negativo')::boolean, false);
  v_clamp  boolean := coalesce((p_saida->>'clamp_zero')::boolean, false);
  v_qA numeric; v_qN numeric;
  v_sai_id uuid;
begin
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_qtd <= 0 then raise exception 'quantidade deve ser maior que zero'; end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;

  select quantidade into v_qA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA := coalesce(v_qA, 0);
  v_qN := round(v_qA - v_qtd, 4);

  if v_clamp then
    v_qN := greatest(0, v_qN);
  elsif v_qN < 0 and not v_neg then
    raise exception 'Saldo insuficiente: saída de % supera o saldo disponível (%).', v_qtd, v_qA;
  end if;

  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, responsavel, criado_em)
  values (
    v_tenant, v_insumo, v_loja, v_qtd, p_saida->>'tipo',
    p_saida->>'motivo', p_saida->>'responsavel',
    coalesce((p_saida->>'criado_em')::timestamptz, now())
  ) returning id into v_sai_id;

  update public.saldo_estoque set quantidade = v_qN, atualizado_em = now()
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja;

  return jsonb_build_object('ok', true, 'saida_id', v_sai_id, 'saldo', v_qN);
end;
$function$;

CREATE OR REPLACE FUNCTION public.registrar_entrada_estoque(p_entrada jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_tenant uuid := (p_entrada->>'tenant_id')::uuid;
  v_insumo uuid := (p_entrada->>'insumo_id')::uuid;
  v_loja   uuid := (p_entrada->>'loja_id')::uuid;
  v_qtd    numeric := coalesce((p_entrada->>'quantidade')::numeric, 0);
  v_custo  numeric := coalesce((p_entrada->>'custo_unitario')::numeric, 0);
  v_qA numeric; v_cmA numeric; v_qAc numeric; v_qN numeric; v_cmN numeric;
  v_ent_id uuid;
begin
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_qtd <= 0 then raise exception 'quantidade deve ser maior que zero'; end if;
  if v_custo <= 0 then raise exception 'custo unitário deve ser maior que zero'; end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;

  select quantidade, custo_medio into v_qA, v_cmA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;

  v_qA  := coalesce(v_qA, 0);
  v_cmA := coalesce(v_cmA, 0);
  v_qAc := greatest(0, v_qA);
  v_qN  := round(v_qA + v_qtd, 4);
  v_cmN := case when (v_qAc + v_qtd) > 0
                then round((v_qAc * v_cmA + v_qtd * v_custo) / (v_qAc + v_qtd), 6)
                else v_custo end;

  insert into public.entradas_estoque (
    tenant_id, insumo_id, loja_id, fornecedor_id, fornecedor_nome,
    quantidade, quantidade_fornecedor, unidade_compra, fator_conversao,
    custo_unitario, lote, validade, tipo, observacao, responsavel, criado_em,
    nfe_numero, chave_acesso
  ) values (
    v_tenant, v_insumo, v_loja,
    nullif(p_entrada->>'fornecedor_id','')::uuid, p_entrada->>'fornecedor_nome',
    v_qtd, (p_entrada->>'quantidade_fornecedor')::numeric, p_entrada->>'unidade_compra',
    (p_entrada->>'fator_conversao')::numeric,
    v_custo, p_entrada->>'lote', nullif(p_entrada->>'validade','')::date,
    coalesce(p_entrada->>'tipo','manual'), p_entrada->>'observacao', p_entrada->>'responsavel',
    coalesce((p_entrada->>'criado_em')::timestamptz, now()),
    p_entrada->>'nfe_numero', p_entrada->>'chave_acesso'
  ) returning id into v_ent_id;

  update public.saldo_estoque
     set quantidade = v_qN, custo_medio = v_cmN, atualizado_em = now()
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja;

  begin
    insert into public.historico_custo (
      tenant_id, insumo_id, loja_id, saldo_anterior, custo_medio_anterior,
      qtd_entrada, custo_entrada, novo_custo_medio, impacto_pct, origem, documento_ref
    ) values (
      v_tenant, v_insumo, v_loja, round(v_qA,4), round(v_cmA,4),
      round(v_qtd,4), round(v_custo,4), round(v_cmN,4),
      case when v_cmA > 0 then round(((v_cmN - v_cmA)/v_cmA)*100, 4) else null end,
      coalesce(p_entrada->>'origem','manual'), p_entrada->>'documento_ref'
    );
  exception when others then null;
  end;

  begin
    if nullif(p_entrada->>'fornecedor_id','') is not null then
      update public.insumo_fornecedores set preco_unitario = round(v_custo,6)
       where insumo_id = v_insumo and fornecedor_id = (p_entrada->>'fornecedor_id')::uuid;
    end if;
  exception when others then null;
  end;

  return jsonb_build_object('ok', true, 'entrada_id', v_ent_id, 'saldo', v_qN, 'custo_medio', v_cmN);
end;
$function$;

drop function if exists public._estoque_reservar_chave(uuid, text, text);

-- motor como instalado na E1 (sem o arredondamento)
create or replace function public.estoque_movimentar(
  p_tenant           uuid,
  p_loja             uuid,
  p_insumo           uuid,
  p_delta_qtd        numeric,                 -- + entra · − sai · 0 = só ajuste de custo
  p_origem_tipo      text,                    -- entrada_nfe, saida, perda, transferencia_saida, ...
  p_valor_total      numeric     default null,-- entradas: valor total (forma o custo médio); null = custo atual
  p_custo_novo       numeric     default null,-- só com delta 0: ajuste explícito de custo
  p_origem_id        text        default null,
  p_documento        text        default null,
  p_motivo           text        default null,
  p_data_movimento   timestamptz default now(),
  p_chave            text        default null,-- mesma chave 2x = não movimenta de novo
  p_permite_negativo boolean     default true -- comportamento atual; cada rotina decide na E2
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_op   uuid;
  v_res  jsonb;
  v_q    numeric; v_cm numeric;
  v_q2   numeric; v_cm2 numeric;
  v_base numeric;
begin
  -- validações de integridade
  if p_tenant is null or p_loja is null or p_insumo is null or p_delta_qtd is null
     or coalesce(btrim(p_origem_tipo), '') = '' then
    raise exception 'Motor de estoque: empresa, loja, insumo, quantidade e origem são obrigatórios.';
  end if;
  if not exists (select 1 from public.lojas where id = p_loja and tenant_id = p_tenant) then
    raise exception 'Motor de estoque: loja não pertence à empresa.';
  end if;
  if not exists (select 1 from public.insumos where id = p_insumo and tenant_id = p_tenant) then
    raise exception 'Motor de estoque: insumo não pertence à empresa.';
  end if;
  if p_delta_qtd = 0 and p_custo_novo is null then
    raise exception 'Motor de estoque: nada a movimentar.';
  end if;
  if p_delta_qtd <> 0 and p_custo_novo is not null then
    raise exception 'Motor de estoque: custo novo só é aceito em ajuste de custo (quantidade 0).';
  end if;
  if p_custo_novo is not null and p_custo_novo < 0 or p_valor_total is not null and p_valor_total < 0 then
    raise exception 'Motor de estoque: valor/custo não pode ser negativo.';
  end if;
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = p_tenant and f.loja_id = p_loja and f.situacao = 'fechado'
                and f.competencia = to_char(p_data_movimento at time zone 'America/Sao_Paulo', 'YYYY-MM')) then
    raise exception 'Motor de estoque: competência % fechada para esta loja.',
      to_char(p_data_movimento at time zone 'America/Sao_Paulo', 'YYYY-MM');
  end if;

  -- anti-duplicidade: a 2ª chamada com a mesma chave espera a 1ª terminar e devolve o mesmo resultado
  if p_chave is not null then
    insert into public.estoque_operacoes (tenant_id, chave, origem_tipo, usuario_id)
    values (p_tenant, p_chave, p_origem_tipo, auth.uid())
    on conflict (tenant_id, chave) do nothing
    returning id into v_op;
    if v_op is null then
      select jsonb_build_object('status', 'duplicada', 'resultado_original', resultado)
        into v_res from public.estoque_operacoes where tenant_id = p_tenant and chave = p_chave;
      return v_res;
    end if;
  end if;

  -- trava a linha do saldo (cria vazia se não existir)
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_tenant, p_insumo, p_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, coalesce(custo_medio, 0) into v_q, v_cm
    from public.saldo_estoque
   where tenant_id = p_tenant and loja_id = p_loja and insumo_id = p_insumo
   for update;
  v_q := coalesce(v_q, 0);

  -- regra única de quantidade e custo médio
  if p_delta_qtd = 0 then
    v_q2 := v_q; v_cm2 := p_custo_novo;
  elsif p_delta_qtd > 0 then
    v_q2 := v_q + p_delta_qtd;
    if p_valor_total is null then
      v_cm2 := v_cm;                               -- entra pelo custo atual
    else
      v_base := greatest(v_q, 0);                  -- saldo negativo não "puxa" o custo
      v_cm2  := (v_base * v_cm + p_valor_total) / (v_base + p_delta_qtd);
    end if;
  else
    v_q2 := v_q + p_delta_qtd; v_cm2 := v_cm;      -- saída não muda custo médio
    if not p_permite_negativo and v_q2 < 0 then
      raise exception 'Saldo insuficiente: disponível %, saída %.', v_q, abs(p_delta_qtd);
    end if;
  end if;

  -- grava (o gatilho de observação registra no razão com os dados do motor)
  perform set_config('aiko.motor', jsonb_build_object(
    'origem_tipo', p_origem_tipo, 'origem_id', p_origem_id, 'documento', p_documento,
    'motivo', p_motivo, 'data_movimento', p_data_movimento, 'operacao_id', v_op)::text, true);
  update public.saldo_estoque
     set quantidade = v_q2, custo_medio = v_cm2, atualizado_em = now()
   where tenant_id = p_tenant and loja_id = p_loja and insumo_id = p_insumo;
  perform set_config('aiko.motor', '', true);

  v_res := jsonb_build_object(
    'status', 'ok', 'operacao_id', v_op,
    'qtd_antes', v_q, 'qtd_depois', v_q2, 'custo_antes', v_cm, 'custo_depois', v_cm2,
    'valor_movimento', round(abs(p_delta_qtd) * case when p_delta_qtd > 0 and p_valor_total is not null
                                                     then p_valor_total / p_delta_qtd else v_cm end, 6));
  if v_op is not null then
    update public.estoque_operacoes set resultado = v_res where id = v_op;
  end if;
  return v_res;
end $$;
revoke all on function public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)
  from public, anon, authenticated;


revoke all on function public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)
  from public, anon, authenticated;

-- permissões como eram antes
grant execute on function public.registrar_saida_estoque(jsonb)   to anon, authenticated;
grant execute on function public.registrar_entrada_estoque(jsonb) to anon, authenticated;

commit;

-- Conferência: as duas rotinas voltaram a rodar como quem chama (roda_como_dono = false)
select p.proname, p.prosecdef as roda_como_dono
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('registrar_saida_estoque', 'registrar_entrada_estoque', 'registrar_perda', '_estoque_reservar_chave');
