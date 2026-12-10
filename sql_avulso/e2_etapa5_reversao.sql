-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 5 (encerramento de inventário pelo motor)
--   Volta o encerramento EXATAMENTE como estava antes (versão do banco conferida em 10/12/2026),
--   tira os gatilhos de proteção, a função de reabrir e a análise.
--   FICAM (não atrapalham nada): tabelas inventario_ocorrencias / inventario_eventos (histórico),
--   o valor 'reabrir_inventario' aceito em permissoes_especiais.
--   Inventários encerrados pela versão nova CONTINUAM encerrados (os ajustes já lançados são
--   movimentos normais — nada é desfeito).
--   ⚠️ Depois de reverter, a tela nova chama encerrar_inventario com 4 parâmetros e vai falhar:
--      voltar também a tela (Inventario.tsx) para a versão anterior.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists trg_inventario_protege on public.inventarios;
drop trigger if exists trg_inventario_protege on public.inventario_itens;
drop function if exists public.trg_inventario_protege();

drop function if exists public.reabrir_inventario(jsonb);
drop function if exists public.encerrar_inventario(uuid, boolean, text, text);
drop function if exists public._inventario_analisar(uuid, boolean);

-- versão ANTERIOR (idêntica à que estava no banco)
create or replace function public.encerrar_inventario(p_inventario_id uuid, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_inv public.inventarios%rowtype; v_data timestamptz; v_loja uuid; v_tenant uuid;
  r record; v_entAte numeric; v_saiAte numeric; v_entApos numeric; v_saiApos numeric;
  v_pos numeric; v_diff numeric; v_hoje numeric; v_custo numeric; v_plan jsonb := '[]'::jsonb;
begin
  select * into v_inv from public.inventarios where id = p_inventario_id;
  if not found then raise exception 'Inventário não encontrado'; end if;
  if v_inv.status is distinct from 'ativo' then raise exception 'Inventário já encerrado'; end if;
  v_tenant := v_inv.tenant_id; v_loja := v_inv.loja_id;
  v_data := (coalesce(v_inv.data_final, v_inv.data_inicial, current_date)::date + time '12:00')::timestamptz;
  for r in
    select ii.insumo_id, ii.qtd_contada, i.nome, i.preco_compra
    from public.inventario_itens ii join public.insumos i on i.id = ii.insumo_id
    where ii.inventario_id = p_inventario_id
      and ii.qtd_contada is not null   -- só itens CONTADOS; não contado fica intacto (não zera)
  loop
    select coalesce(sum(quantidade),0) into v_entAte  from public.entradas_estoque where insumo_id=r.insumo_id and coalesce(loja_id,v_loja)=v_loja and criado_em<=v_data;
    select coalesce(sum(quantidade),0) into v_saiAte  from public.saidas_estoque  where insumo_id=r.insumo_id and coalesce(loja_id,v_loja)=v_loja and criado_em<=v_data;
    select coalesce(sum(quantidade),0) into v_entApos from public.entradas_estoque where insumo_id=r.insumo_id and coalesce(loja_id,v_loja)=v_loja and criado_em>v_data;
    select coalesce(sum(quantidade),0) into v_saiApos from public.saidas_estoque  where insumo_id=r.insumo_id and coalesce(loja_id,v_loja)=v_loja and criado_em>v_data;
    v_pos := round(v_entAte - v_saiAte, 4);
    v_diff := round(r.qtd_contada - v_pos, 4);
    v_hoje := round(r.qtd_contada + (v_entApos - v_saiApos), 4);
    select custo_medio into v_custo from public.saldo_estoque where insumo_id=r.insumo_id and loja_id=v_loja;
    if coalesce(v_custo,0) <= 0 then v_custo := coalesce(r.preco_compra,0); end if;
    v_custo := coalesce(v_custo,0);
    v_plan := v_plan || jsonb_build_object('insumo',r.nome,'qtd_contada',r.qtd_contada,'pos_na_data',v_pos,'ajuste',v_diff,'qtd_hoje',greatest(v_hoje,0),'custo_medio',round(v_custo,6));
    if not p_dry_run then
      if v_diff > 0 then
        insert into public.entradas_estoque (tenant_id,insumo_id,loja_id,quantidade,custo_unitario,tipo,observacao,criado_em)
        values (v_tenant,r.insumo_id,v_loja,v_diff,v_custo,'ajuste','Ajuste de inventário',v_data);
      elsif v_diff < 0 then
        insert into public.saidas_estoque (tenant_id,insumo_id,loja_id,quantidade,tipo,motivo,criado_em)
        values (v_tenant,r.insumo_id,v_loja,abs(v_diff),'ajuste','Ajuste de inventário',v_data);
      end if;
      insert into public.saldo_estoque (tenant_id,insumo_id,loja_id,quantidade,custo_medio,atualizado_em)
      values (v_tenant,r.insumo_id,v_loja,greatest(v_hoje,0),round(v_custo,6),now())
      on conflict (tenant_id,insumo_id,loja_id)
      do update set quantidade=excluded.quantidade, custo_medio=excluded.custo_medio, atualizado_em=excluded.atualizado_em;
    end if;
  end loop;
  if not p_dry_run then update public.inventarios set status='encerrado' where id=p_inventario_id; end if;
  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'itens',jsonb_array_length(v_plan),'plano',v_plan);
end; $function$;
grant execute on function public.encerrar_inventario(uuid, boolean) to authenticated, anon;

-- permissões especiais: volta a gerenciar só as 2 da 4B
create or replace function public.salvar_permissoes_especiais(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u       public.usuarios;
  v_alvo  public.usuarios;
  it      jsonb;
  v_perm  text;
  v_lojas uuid[];
  v_keep  text[] := '{}';
  v_mot   text := nullif(btrim(p->>'motivo'), '');
  c_geridas constant text[] := array['excluir_entrada_com_dependencias', 'estornar_nfe_com_dependencias'];
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
  if lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' then
    raise exception 'Somente administradores podem conceder ou retirar permissões especiais.';
  end if;

  select * into v_alvo from public.usuarios where id = (p->>'usuario_id')::uuid and tenant_id = u.tenant_id;
  if not found then raise exception 'Usuário não encontrado.'; end if;

  for it in select * from jsonb_array_elements(coalesce(p->'permissoes', '[]'::jsonb)) loop
    v_perm := it->>'permissao';
    if v_perm is null or not (v_perm = any (c_geridas)) then
      raise exception 'Permissão especial desconhecida: %', coalesce(v_perm, '(vazia)');
    end if;
    v_lojas := case when jsonb_typeof(it->'lojas') = 'array' and jsonb_array_length(it->'lojas') > 0
                    then array(select x::uuid from jsonb_array_elements_text(it->'lojas') x)
                    else null end;
    if v_lojas is not null and exists (
         select 1 from unnest(v_lojas) l where not public._usuario_acessa_loja(v_alvo.id, l)) then
      raise exception 'Uma das lojas escolhidas não está entre as lojas que % acessa. Ajuste o acesso do usuário primeiro.', coalesce(v_alvo.nome, 'o usuário');
    end if;

    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, lojas, motivo, concedida_por, concedida_por_id, concedida_em)
    values (u.tenant_id, v_alvo.id, v_perm, v_lojas, v_mot, coalesce(u.nome, u.email, u.id::text), u.id, now())
    on conflict (tenant_id, usuario_id, permissao) do update
       set lojas = excluded.lojas,
           motivo = coalesce(excluded.motivo, public.permissoes_especiais.motivo),
           concedida_por = excluded.concedida_por,
           concedida_por_id = excluded.concedida_por_id,
           concedida_em = now()
     where public.permissoes_especiais.lojas is distinct from excluded.lojas;
    v_keep := v_keep || v_perm;
  end loop;

  delete from public.permissoes_especiais
   where tenant_id = u.tenant_id and usuario_id = v_alvo.id
     and permissao = any (c_geridas) and not (permissao = any (v_keep));

  return jsonb_build_object('ok', true, 'permissoes', to_jsonb(v_keep));
end $$;
revoke all on function public.salvar_permissoes_especiais(jsonb) from public, anon;
grant execute on function public.salvar_permissoes_especiais(jsonb) to authenticated;

commit;

select 'encerrar_inventario antiga' as item,
       (to_regprocedure('public.encerrar_inventario(uuid, boolean)') is not null)::text as valor, 'true' as esperado
union all select 'versão nova removida',
       (to_regprocedure('public.encerrar_inventario(uuid, boolean, text, text)') is null)::text, 'true'
union all select 'gatilhos removidos',
       (select count(*) from pg_trigger where tgname = 'trg_inventario_protege')::text, '0';
