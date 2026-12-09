-- REVERSÃO de supabase/fix_processar_recebimento_nfe_auth.sql — volta EXATAMENTE ao código anterior.
begin;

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
  select * into n from public.nfe_recebidas where id = p_nfe_id;
  if not found then raise exception 'NF-e não encontrada'; end if;
  if n.tenant_id <> public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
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
        'observacao', 'NF-e '||n.numero||'/'||n.serie||' (recebimento)', 'criado_em', v_data||'T12:00:00.000Z'));
    end if;
  end loop;

  if v_tot = 0 then raise exception 'NF-e sem itens'; end if;
  if v_unvinc > 0 then raise exception 'Recebimento: % item(ns) sem vínculo — corrija no Monitor antes.', v_unvinc; end if;

  update public.nfe_recebidas set status='processada', processada_em=now(),
    recebida_em=now(), recebida_por=p_usuario, recebida_sem_conf=p_sem_conf where id=p_nfe_id;
  return jsonb_build_object('ok', true, 'itens', v_tot);
end $function$;

grant  execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) to anon;
grant  execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) to authenticated;

commit;

