-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 4B — volta o estorno de NF-e e a exclusão de entrada ao estado da 4A
--   Mantém: colunas lojas/concedida_por_id em permissoes_especiais e o log da NF-e aceitando
--   'estorno' (inofensivos). Nenhum saldo/custo é alterado por esta reversão.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop function if exists public.estornar_nfe_excecao(jsonb);
drop function if exists public.simular_estorno_nfe(uuid);
drop function if exists public._estornar_nfe_aplicar(uuid, text);
drop function if exists public._estorno_nfe_analisar(uuid, boolean);
drop function if exists public.salvar_permissoes_especiais(jsonb);

-- estorno de NF-e: versão da etapa 3 (pelo motor, sem níveis)
create or replace function public.estornar_nfe(p_nfe_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u          public.usuarios;
  v_nfe      public.nfe_recebidas%rowtype;
  v_ref      text;
  v_chave    text;
  v_tenant   uuid;
  v_gerente  boolean;
  r          record;
  v_q        numeric;
  v_cm       numeric;
  v_nq       numeric;
  v_ncm      numeric;
  v_pares    int := 0;
  v_apagadas int := 0;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;

  -- trava a nota: dois estornos ao mesmo tempo não passam
  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id for update;
  if not found or v_nfe.tenant_id is distinct from u.tenant_id then raise exception 'NF-e não encontrada'; end if;

  v_tenant  := v_nfe.tenant_id;
  v_ref     := v_nfe.numero::text || '/' || v_nfe.serie::text;
  v_chave   := v_nfe.chave_acesso;
  v_gerente := lower(coalesce(nullif(u.role, ''), u.perfil, '')) = 'gerente';

  -- 1) o que ESTA nota lançou, por insumo/loja (quantidade e valor)
  drop table if exists _estorno_itens;
  create temp table _estorno_itens on commit drop as
    select insumo_id, loja_id,
           sum(coalesce(quantidade, 0)) as qtd,
           sum(coalesce(quantidade, 0) * coalesce(custo_unitario, 0)) as valor
      from public.entradas_estoque
     where tenant_id = v_tenant
       and ( (v_chave is not null and chave_acesso = v_chave)
             or (chave_acesso is null and nfe_numero = v_ref) )
     group by insumo_id, loja_id;
  select count(*) into v_pares from _estorno_itens;

  if v_gerente and exists (select 1 from _estorno_itens where loja_id is distinct from u.loja_id) then
    raise exception 'Sem acesso para estornar nota de outra loja.';
  end if;

  -- 2) trava os saldos afetados (ordem fixa)
  perform 1 from public.saldo_estoque s
    join _estorno_itens i on i.insumo_id = s.insumo_id and i.loja_id = s.loja_id
   where s.tenant_id = v_tenant
   order by s.loja_id, s.insumo_id
     for update of s;

  -- 3) apaga as entradas desta nota (o gatilho de mês fechado barra se a data estiver fechada;
  --    a auditoria de entradas registra cada exclusão com a linha completa)
  delete from public.entradas_estoque
   where tenant_id = v_tenant
     and ( (v_chave is not null and chave_acesso = v_chave)
           or (chave_acesso is null and nfe_numero = v_ref) );
  get diagnostics v_apagadas = row_count;

  -- 4) desconta SÓ o que a nota lançou (delta) — PELO MOTOR — e registra antes/depois
  for r in select * from _estorno_itens where loja_id is not null order by loja_id, insumo_id loop
    select quantidade, custo_medio into v_q, v_cm
      from public.saldo_estoque
     where tenant_id = v_tenant and insumo_id = r.insumo_id and loja_id = r.loja_id;
    v_q  := coalesce(v_q, 0);
    v_cm := coalesce(v_cm, 0);
    v_nq := v_q - r.qtd;
    v_ncm := v_cm;
    -- custo: tira o valor da nota da média SÓ se o saldo ainda contém a nota inteira; senão mantém
    if v_nq > 0 and v_q >= r.qtd then
      v_ncm := (v_q * v_cm - r.valor) / v_nq;
      if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
    end if;

    if r.qtd <> 0 then
      perform public.estoque_movimentar(
        p_tenant => v_tenant, p_loja => r.loja_id, p_insumo => r.insumo_id, p_delta_qtd => -r.qtd,
        p_origem_tipo => 'estorno_nfe', p_origem_id => p_nfe_id::text, p_documento => 'NF-e ' || v_ref,
        p_motivo => 'estorno da NF-e ' || v_ref, p_permite_negativo => true);
    end if;
    if round(v_ncm, 6) is distinct from round(v_cm, 6) then
      perform public.estoque_movimentar(
        p_tenant => v_tenant, p_loja => r.loja_id, p_insumo => r.insumo_id, p_delta_qtd => 0,
        p_origem_tipo => 'estorno_nfe', p_custo_novo => round(v_ncm, 6), p_origem_id => p_nfe_id::text,
        p_documento => 'NF-e ' || v_ref, p_motivo => 'custo médio sem o valor da NF-e ' || v_ref);
    end if;

    insert into public.custo_medio_ajustes_log
      (tenant_id, loja_id, insumo_id, origem, referencia, qtd_antes, qtd_depois, custo_antes, custo_depois, usuario_id, usuario_nome)
    values (v_tenant, r.loja_id, r.insumo_id, 'estorno_nfe', 'NF-e ' || v_ref, v_q, round(v_nq, 4), v_cm, round(v_ncm, 6), u.id, u.nome);
  end loop;

  -- 5) devolve a nota ao Monitor — SEMPRE (mesmo sem entradas: destrava nota presa)
  update public.nfe_recebidas set status = 'pronta', processada_em = null where id = p_nfe_id;

  -- 6) log da nota (não derruba o estorno se a tabela de log falhar)
  begin
    insert into public.nfe_log (tenant_id, nfe_id, acao, descricao)
    values (v_tenant, p_nfe_id, 'estorno',
      'NF-e ' || v_nfe.numero || ' estornada (delta) — ' || v_apagadas
      || ' entradas removidas, ' || v_pares || ' itens descontados do saldo; voltou ao Monitor');
  exception when others then null; end;

  return jsonb_build_object('ok', true, 'apagadas', v_apagadas, 'pares', v_pares, 'ref', v_ref);
end $$;
revoke all on function public.estornar_nfe(uuid) from public, anon;
grant execute on function public.estornar_nfe(uuid) to authenticated;

-- exclusão de entrada manual: versão da 4A (permissão especial sem loja)
create or replace function public.excluir_entrada_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_id     uuid := (p->>'entrada_id')::uuid;
  v_chave  text := nullif(btrim(p->>'chave'), '');
  v_exc    text := nullif(btrim(p->>'excecao_motivo'), '');
  e public.entradas_estoque;
  v_origem text; v_q numeric; v_cm numeric; v_qtd numeric; v_valor numeric; v_nq numeric; v_ncm numeric;
  v_dep jsonb; v_nivel text; v_porque text;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_id is null then raise exception 'tenant/entrada são obrigatórios'; end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;

  -- trava contra repetição ANTES de procurar a entrada (a 2ª chamada com a mesma chave responde 'já feita')
  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'excluir_entrada:' || v_chave end, 'excluir_entrada');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  select * into e from public.entradas_estoque where id = v_id and tenant_id = v_tenant for update;
  if not found then raise exception 'entrada não encontrada'; end if;
  if e.loja_id is null or e.insumo_id is null then raise exception 'entrada sem loja/insumo'; end if;
  v_origem := public.estoque_mov_origem('entradas_estoque', e.id, e.tipo, null, e.chave_acesso);
  if v_origem is not null then
    raise exception 'Esta entrada foi gerada automaticamente (%). Ela não pode ser excluída pela tela de entradas.', v_origem;
  end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, e.insumo_id, e.loja_id, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, custo_medio into v_q, v_cm
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = e.insumo_id and loja_id = e.loja_id
   for update;
  v_q   := coalesce(v_q, 0);
  v_cm  := coalesce(v_cm, 0);
  v_qtd := coalesce(e.quantidade, 0);

  -- dependências
  v_dep := public._estoque_dependencias(v_tenant, e.loja_id, e.insumo_id, e.criado_em, e.id);
  v_porque := concat_ws(', ',
    case when (v_dep->>'inventarios')::int > 0 then 'inventário posterior' end,
    case when (v_dep->>'saidas_ajuste')::int + (v_dep->>'entradas_ajuste_qtd')::int > 0 then 'ajuste de estoque posterior' end,
    case when (v_dep->>'entradas_ajuste_custo')::int > 0 then 'ajuste de custo médio posterior' end,
    case when (v_dep->>'saidas_transferencia')::int + (v_dep->>'entradas_transferencia')::int > 0 then 'transferência posterior' end,
    case when (v_dep->>'saidas_producao')::int + (v_dep->>'entradas_producao')::int > 0 then 'produção posterior' end,
    case when v_qtd > 0 and v_q < v_qtd then 'saldo atual menor que a entrada (mercadoria já usada)' end);
  if v_porque <> '' then
    v_nivel := 'bloqueado';
  elsif (v_dep->>'saidas_consumo')::int > 0 then
    v_nivel := 'excecao';
  else
    v_nivel := 'livre';
  end if;

  if v_nivel = 'bloqueado' then
    raise exception 'Não é possível excluir esta entrada: %. O impacto no estoque e no custo não pode ser determinado com segurança — a correção deve ser feita pelo estorno rastreável (em desenvolvimento).', v_porque;
  end if;
  if v_nivel = 'excecao' then
    if not public.tem_permissao_especial('excluir_entrada_com_dependencias') then
      raise exception 'Esta entrada já teve % saída(s) depois dela. A exclusão exige a permissão especial "excluir entrada com dependências".', (v_dep->>'saidas_consumo')::int;
    end if;
    if v_exc is null or length(v_exc) < 15 then
      raise exception 'Esta entrada já teve saídas depois dela. Informe a justificativa da exclusão (mínimo 15 caracteres).';
    end if;
  end if;

  -- conta (custo: tira o valor da entrada da média só se o saldo ainda contém a entrada inteira)
  v_valor := v_qtd * coalesce(e.custo_unitario, 0);
  v_nq  := round(v_q - v_qtd, 4);
  v_ncm := v_cm;
  if v_qtd > 0 and v_nq > 0 and v_q >= v_qtd then
    v_ncm := (v_q * v_cm - v_valor) / v_nq;
    if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
  end if;
  v_ncm := round(v_ncm, 6);

  delete from public.entradas_estoque where id = v_id and tenant_id = v_tenant;

  if v_qtd <> 0 then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => e.loja_id, p_insumo => e.insumo_id, p_delta_qtd => -v_qtd,
      p_origem_tipo => 'entrada_exclusao', p_origem_id => v_id::text, p_documento => 'entradas_estoque',
      p_motivo => format('exclusão de entrada manual: %s × %s', v_qtd, coalesce(e.custo_unitario, 0)),
      p_permite_negativo => true);
  end if;
  if v_ncm is distinct from round(v_cm, 6) then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => e.loja_id, p_insumo => e.insumo_id, p_delta_qtd => 0,
      p_origem_tipo => 'entrada_exclusao', p_custo_novo => v_ncm, p_origem_id => v_id::text,
      p_documento => 'entradas_estoque', p_motivo => 'custo médio sem o valor da entrada excluída');
  end if;

  -- exceção: documento original + motivo + responsável + impactos (custo marcado como provisório)
  if v_nivel = 'excecao' then
    insert into public.estoque_correcoes_excecao (tenant_id, tabela, registro_id, operacao, origem, antes, depois, motivo, usuario_id)
    values (v_tenant, 'entradas_estoque', v_id, 'DELETE', 'entrada manual com dependências', to_jsonb(e),
            jsonb_build_object('saldo_antes', v_q, 'saldo_depois', v_nq, 'custo_antes', round(v_cm, 6), 'custo_depois', v_ncm,
                               'custo_provisorio', true, 'dependencias', v_dep),
            v_exc, auth.uid());
  end if;

  v_res := jsonb_build_object('ok', true, 'saldo', v_nq, 'custo', v_ncm, 'nivel', v_nivel, 'custo_provisorio', v_nivel = 'excecao');
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;
revoke all     on function public.excluir_entrada_estoque(jsonb) from public, anon;
grant  execute on function public.excluir_entrada_estoque(jsonb) to authenticated;

drop function if exists public.tem_permissao_especial(text, uuid);
drop function if exists public._usuario_acessa_loja(uuid, uuid);

commit;

select (to_regprocedure('public.estornar_nfe_excecao(jsonb)') is null) as excecao_removida,
       ((select prosrc from pg_proc where oid = 'public.estornar_nfe(uuid)'::regprocedure) not like '%_estorno_nfe_analisar%') as estorno_voltou_etapa3;
