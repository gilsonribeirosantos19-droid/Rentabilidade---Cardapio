-- ════════════════════════════════════════════════════════════════════════════════════════════
-- RECEBIMENTO · R1b — DETALHES DA CONVERSÃO (produto, vínculo, composição do custo, quantidades)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Complemento da R1 (instalada em 11/12/2026). Acrescenta ao registro de conversão (nfe_item_conversoes)
-- a coluna opcional "detalhes" com a FOTOGRAFIA do momento da entrada:
--   produto comercial (código, descrição, unidade, GTIN, NCM, unidade tributável…), vínculo usado
--   (embalagem, fator, código), composição do custo (preço da nota, rateio de impostos/frete, total da
--   nota, fator de conversão, custo final) e quantidades (nota, recebida, usada, estoque).
-- NÃO muda: quantidades, custos, saldos, custo médio, vínculos, telas, regras. Sem correção retroativa:
-- registros já existentes ficam como estão (detalhes vazio).
-- Pré-requisito: R1 instalada exatamente como conferida (a trava abaixo confere).
-- Reversão: sql_avulso/r1b_reversao.sql (volta às funções da R1; mantém a coluna e o que foi registrado).
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 0) Trava: só instala se as 2 funções ainda forem as da R1 instalada em 11/12/2026 ──
do $$
begin
  if (select md5(replace(prosrc, E'\r', '')) from pg_proc
       where oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure) <> '310b2f7e81f084eb1e1e507e5a96eeb5' then
    raise exception 'R1b NÃO instalada: registrar_entrada_estoque não é a versão da R1 conferida. Nada foi alterado.';
  end if;
  if (select md5(replace(prosrc, E'\r', '')) from pg_proc
       where oid = 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)'::regprocedure) <> '71c0cf236adb400bd3cb0e74b54199b1' then
    raise exception 'R1b NÃO instalada: processar_recebimento_nfe não é a versão da R1 conferida. Nada foi alterado.';
  end if;
end $$;

-- ── 1) Coluna opcional de detalhes (registros antigos ficam com ela vazia) ──
alter table public.nfe_item_conversoes add column if not exists detalhes jsonb;

-- ── 2) registrar_entrada_estoque: IDÊNTICA à da R1 + grava 'detalhes' quando vier no rastreio ──
create or replace function public.registrar_entrada_estoque(p_entrada jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p_entrada->>'tenant_id')::uuid;
  v_insumo uuid := (p_entrada->>'insumo_id')::uuid;
  v_loja   uuid := (p_entrada->>'loja_id')::uuid;
  v_qtd    numeric := coalesce((p_entrada->>'quantidade')::numeric, 0);
  v_custo  numeric := coalesce((p_entrada->>'custo_unitario')::numeric, 0);
  v_data   timestamptz := coalesce((p_entrada->>'criado_em')::timestamptz, now());
  v_chave  text := nullif(btrim(p_entrada->>'chave'), '');
  v_qA numeric; v_cmA numeric; v_qN numeric; v_cmN numeric;
  v_ent_id uuid; v_mot jsonb; v_reserva jsonb; v_res jsonb;
  v_rast   jsonb := case when jsonb_typeof(p_entrada->'rastreio') = 'object' then p_entrada->'rastreio' end;   -- R1
  v_item   uuid;                                                                                         -- R1
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_qtd <= 0 then raise exception 'quantidade deve ser maior que zero'; end if;
  if v_custo <= 0 then raise exception 'custo unitário deve ser maior que zero'; end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'entrada:' || v_chave end, 'entrada');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, custo_medio into v_qA, v_cmA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA  := coalesce(v_qA, 0);
  v_cmA := coalesce(v_cmA, 0);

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
    v_data, p_entrada->>'nfe_numero', p_entrada->>'chave_acesso'
  ) returning id into v_ent_id;

  v_mot := public.estoque_movimentar(
    p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => v_qtd,
    p_origem_tipo => 'entrada_' || coalesce(nullif(p_entrada->>'origem', ''), nullif(p_entrada->>'tipo', ''), 'manual'),
    p_valor_total => v_qtd * v_custo,
    p_origem_id => v_ent_id::text,
    p_documento => coalesce(p_entrada->>'documento_ref', p_entrada->>'nfe_numero'),
    p_motivo => p_entrada->>'observacao', p_data_movimento => v_data);
  v_qN  := (v_mot->>'qtd_depois')::numeric;
  v_cmN := (v_mot->>'custo_depois')::numeric;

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
    if nullif(p_entrada->>'fornecedor_id','') is not null
       and coalesce((p_entrada->>'atualizar_vinculo')::boolean, true) then
      update public.insumo_fornecedores set preco_unitario = round(v_custo,6)
       where insumo_id = v_insumo and fornecedor_id = (p_entrada->>'fornecedor_id')::uuid;
    end if;
  exception when others then null;
  end;

  -- R1 · RASTREABILIDADE DO RECEBIMENTO: guarda a conversão EFETIVAMENTE usada nesta entrada de NF-e
  -- (só quando o chamador manda 'rastreio'; sem ele, a função se comporta exatamente como antes).
  -- Mesma transação da entrada: ou grava as duas coisas, ou nenhuma.
  if v_rast is not null then
    v_item := nullif(v_rast->>'nfe_item_id', '')::uuid;
    if v_item is not null and not exists (select 1 from public.nfe_itens where id = v_item and tenant_id = v_tenant) then
      raise exception 'Rastreio: item da nota não pertence a esta empresa.';
    end if;
    insert into public.nfe_item_conversoes (
      tenant_id, nfe_id, nfe_item_id, entrada_id, loja_id, insumo_id, fornecedor_id,
      vinculo_id, regra_vinculo, embalagem_descricao, codigo_fornecedor, descricao_nfe, unidade_nfe,
      qtd_nota, qtd_recebida, valor_unitario_nota, fator, fator_custo_nota,
      qtd_estoque, custo_unitario, origem, usuario_id, data_movimento, detalhes
    ) values (
      v_tenant, nullif(v_rast->>'nfe_id', '')::uuid, v_item, v_ent_id, v_loja, v_insumo,
      nullif(p_entrada->>'fornecedor_id', '')::uuid,
      nullif(v_rast->>'vinculo_id', '')::uuid, nullif(v_rast->>'regra_vinculo', ''),
      nullif(v_rast->>'embalagem_descricao', ''), nullif(v_rast->>'codigo_fornecedor', ''),
      nullif(v_rast->>'descricao_nfe', ''), nullif(v_rast->>'unidade_nfe', ''),
      nullif(v_rast->>'qtd_nota', '')::numeric, nullif(v_rast->>'qtd_recebida', '')::numeric,
      nullif(v_rast->>'valor_unitario_nota', '')::numeric,
      coalesce(nullif(v_rast->>'fator', '')::numeric, (p_entrada->>'fator_conversao')::numeric, 1),
      nullif(v_rast->>'fator_custo_nota', '')::numeric,
      v_qtd, v_custo, coalesce(nullif(v_rast->>'origem', ''), 'desconhecida'), auth.uid(), v_data,
      case when jsonb_typeof(v_rast->'detalhes') = 'object' then v_rast->'detalhes' end   -- R1b: produto, vínculo, composição do custo, quantidades
    );
  end if;

  v_res := jsonb_build_object('ok', true, 'entrada_id', v_ent_id, 'saldo', v_qN, 'custo_medio', v_cmN);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 3) processar_recebimento_nfe (Portal): IDÊNTICA à da R1 + envia 'detalhes' ──
CREATE OR REPLACE FUNCTION public.processar_recebimento_nfe(p_nfe_id uuid, p_recebido jsonb DEFAULT '{}'::jsonb, p_sem_conf boolean DEFAULT false, p_usuario text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  n public.nfe_recebidas; it public.nfe_itens; v_ifv public.insumo_fornecedores;
  v_forn_id uuid; v_has boolean;
  v_fator numeric; v_qc numeric; v_qe numeric; v_custo numeric; v_motivo text;
  v_data text; v_dup int; v_tot int := 0; v_unvinc int := 0;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;                    -- (1)
  select * into n from public.nfe_recebidas where id = p_nfe_id for update;                      -- (3)
  if not found then raise exception 'NF-e não encontrada'; end if;
  if n.tenant_id is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;   -- (2)
  if n.loja_id is null then raise exception 'NF-e sem loja definida'; end if;

  if n.chave_acesso is not null then
    select count(*) into v_dup from public.entradas_estoque where tenant_id=n.tenant_id and tipo='nfe' and chave_acesso=n.chave_acesso;
  else
    select count(*) into v_dup from public.entradas_estoque where tenant_id=n.tenant_id and tipo='nfe' and nfe_numero = n.numero||'/'||n.serie;
  end if;
  if v_dup > 0 then
    update public.nfe_recebidas set status='processada', processada_em=now(), recebida_em=coalesce(recebida_em,now()) where id=p_nfe_id;
    return jsonb_build_object('ok', true, 'msg', 'ja_no_estoque');
  end if;

  select id into v_forn_id from public.fornecedores
    where tenant_id=n.tenant_id
      and regexp_replace(coalesce(cnpj,''),'\D','','g') = regexp_replace(coalesce(n.cnpj_emitente,''),'\D','','g') limit 1;

  v_data := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');   -- data da chegada = agora

  for it in select * from public.nfe_itens where nfe_id = p_nfe_id loop
    v_tot := v_tot + 1; v_has := false;
    if it.vinculacao_id is not null then
      select * into v_ifv from public.insumo_fornecedores where id = it.vinculacao_id;
      if found then v_has := true; end if;
    end if;
    if not v_has and v_forn_id is not null and coalesce(it.codigo_item_fornecedor,'') <> '' then
      select * into v_ifv from public.insumo_fornecedores
        where tenant_id=n.tenant_id and fornecedor_id=v_forn_id and coalesce(codigo_fornecedor,'')=it.codigo_item_fornecedor limit 1;
      if found then v_has := true; end if;
    end if;

    if p_sem_conf then v_qc := coalesce(it.quantidade,0);
    else v_qc := coalesce((p_recebido -> it.id::text ->> 'q')::numeric, it.quantidade, 0); end if;
    v_motivo := case when not p_sem_conf and abs(v_qc - coalesce(it.quantidade,0)) > 1e-9 then (p_recebido -> it.id::text ->> 'm') else null end;

    update public.nfe_itens set qtd_recebida=v_qc, divergencia_motivo=v_motivo, recebido_em=now(), recebido_por=p_usuario where id=it.id;

    if not v_has then v_unvinc := v_unvinc + 1; continue; end if;

    v_fator := coalesce(v_ifv.qtd_por_embalagem, 1);
    v_qe := round(v_qc * v_fator, 6);
    v_custo := round(coalesce(it.valor_unitario,0) / nullif(v_fator,0), 6);
    if v_qe > 0 and v_custo is not null and v_custo > 0 then
      perform public.registrar_entrada_estoque(jsonb_build_object(
        'tenant_id', n.tenant_id, 'insumo_id', v_ifv.insumo_id, 'loja_id', n.loja_id,
        'fornecedor_id', v_forn_id, 'fornecedor_nome', n.nome_emitente,
        'quantidade', v_qe, 'custo_unitario', v_custo, 'unidade_compra', it.unidade_nfe, 'fator_conversao', v_fator,
        'tipo', 'nfe', 'origem', 'nfe', 'documento_ref', n.numero,
        'nfe_numero', n.numero||'/'||n.serie, 'chave_acesso', n.chave_acesso,
        'observacao', 'NF-e '||n.numero||'/'||n.serie||' (recebimento)', 'criado_em', v_data||'T12:00:00.000Z',
        -- R1 · rastreabilidade: o que foi usado nesta conversão (o Portal NÃO rateia impostos/frete → fator_custo_nota = 1)
        'rastreio', jsonb_build_object(
          'nfe_id', n.id, 'nfe_item_id', it.id, 'vinculo_id', v_ifv.id,
          'regra_vinculo', case when it.vinculacao_id is not distinct from v_ifv.id then 'vinculo_do_item' else 'fornecedor_codigo' end,
          'embalagem_descricao', v_ifv.embalagem_descricao, 'codigo_fornecedor', it.codigo_item_fornecedor,
          'descricao_nfe', it.descricao_nfe, 'unidade_nfe', it.unidade_nfe,
          'qtd_nota', it.quantidade, 'qtd_recebida', v_qc, 'valor_unitario_nota', it.valor_unitario,
          'fator', v_fator, 'fator_custo_nota', 1, 'origem', 'portal',
          -- R1b · detalhes do momento da entrada (mesmo formato do Monitor)
          'detalhes', jsonb_build_object(
            'produto', jsonb_build_object('codigo', it.codigo_item_fornecedor, 'descricao', it.descricao_nfe, 'unidade', it.unidade_nfe,
              'unidade_tributavel', it.unidade_tributavel, 'quantidade_tributavel', it.quantidade_tributavel,
              'valor_unitario_tributavel', it.valor_unitario_tributavel, 'gtin_comercial', it.gtin_comercial,
              'gtin_tributavel', it.gtin_tributavel, 'ncm', it.ncm, 'cfop', it.cfop, 'cest', it.cest),
            'vinculo', to_jsonb(v_ifv),   -- fotografia do vínculo inteiro no momento (embalagem, fator, código…)
            'custo', jsonb_build_object('valor_unitario_nota', it.valor_unitario, 'valor_total_item', it.valor_total,
              'fator_nota', 1, 'rateio_aplicado', false, 'rateio_motivo', 'Portal não rateia impostos/frete (unificação prevista na R2)',
              'fator_conversao', v_fator, 'custo_unitario', v_custo, 'formula', 'valor unitário da nota ÷ fator de conversão'),
            'quantidades', jsonb_build_object('qtd_nota', it.quantidade, 'qtd_recebida', v_qc, 'qtd_usada', v_qc, 'qtd_estoque', v_qe)))));
    end if;
  end loop;

  if v_tot = 0 then raise exception 'NF-e sem itens'; end if;
  if v_unvinc > 0 then raise exception 'Recebimento: % item(ns) sem vínculo — corrija no Monitor antes.', v_unvinc; end if;

  update public.nfe_recebidas set status='processada', processada_em=now(),
    recebida_em=now(), recebida_por=p_usuario, recebida_sem_conf=p_sem_conf where id=p_nfe_id;
  return jsonb_build_object('ok', true, 'itens', v_tot);
end $function$;
revoke execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) from public, anon;
grant  execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) to authenticated;

commit;

-- ── Conferência pós-instalação (somente leitura) ──
select 'coluna detalhes' as item,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'nfe_item_conversoes' and column_name = 'detalhes')::text as valor
union all select 'app grava conversões direto?', has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'insert')::text
union all select 'anon executa recebimento do Portal?', has_function_privilege('anon', 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)', 'execute')::text
union all select 'registros de conversão até agora', (select count(*) from public.nfe_item_conversoes)::text;
