-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 4A (desfaz supabase/e2_etapa4a_protecao.sql)
-- • Movimentos já feitos pelo motor e registros de auditoria/exceção FICAM (nada é reprocessado).
-- • A tabela permissoes_especiais FICA (histórico de concessões); só a checagem sai de uso.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- 1) mês fechado: versões anteriores (UTC, só data nova na alteração)
create or replace function public.bloqueia_mov_mes_fechado()
returns trigger language plpgsql as $$
declare v_comp text;
begin
  if new.criado_em is null or new.loja_id is null then return new; end if;
  v_comp := to_char(new.criado_em, 'YYYY-MM');
  if exists (
    select 1 from public.fechamento_custo f
    where f.tenant_id = new.tenant_id
      and f.loja_id  = new.loja_id
      and f.competencia = v_comp
      and f.situacao = 'fechado'
  ) then
    raise exception 'Mês % já fechado para esta loja — reabra o Fechamento de Custo para lançar/editar nessa data.', v_comp;
  end if;
  return new;
end $$;

create or replace function public.bloqueia_exclusao_mes_fechado()
returns trigger language plpgsql as $$
declare v_comp text;
begin
  if old.criado_em is null or old.loja_id is null then return old; end if;
  v_comp := to_char(old.criado_em, 'YYYY-MM');
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = old.tenant_id and f.loja_id = old.loja_id
                and f.competencia = v_comp and f.situacao = 'fechado') then
    raise exception 'Mês % já fechado para esta loja — não é possível excluir/estornar movimentação dessa data. Reabra o Fechamento de Custo.', v_comp;
  end if;
  return old;
end $$;
revoke all on function public.bloqueia_exclusao_mes_fechado() from public, anon, authenticated;

-- 2) exclusão de entrada: versão da etapa 3 (corrigida)
create or replace function public.excluir_entrada_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_id     uuid := (p->>'entrada_id')::uuid;
  v_chave  text := nullif(btrim(p->>'chave'), '');
  e public.entradas_estoque;
  v_origem text; v_q numeric; v_cm numeric; v_qtd numeric; v_valor numeric; v_nq numeric; v_ncm numeric;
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
  v_valor := v_qtd * coalesce(e.custo_unitario, 0);
  v_nq  := round(v_q - v_qtd, 4);
  v_ncm := v_cm;
  -- custo: tira o valor da entrada da média SÓ se o saldo ainda contém a entrada inteira; senão mantém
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

  v_res := jsonb_build_object('ok', true, 'saldo', v_nq, 'custo', v_ncm);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- 3) edição de saída: versão da etapa 2
create or replace function public.editar_saida_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_saida  uuid := (p->>'saida_id')::uuid;
  v_nova   numeric := coalesce((p->>'nova_qtd')::numeric, 0);
  v_chave  text := nullif(btrim(p->>'chave'), '');
  s public.saidas_estoque;
  v_origem text; v_qA numeric; v_qN numeric; v_old numeric;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_saida is null then raise exception 'tenant/loja/insumo/saida são obrigatórios'; end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_nova < 0 then raise exception 'quantidade inválida'; end if;

  select * into s from public.saidas_estoque where id = v_saida and tenant_id = v_tenant for update;
  if not found then raise exception 'saída não encontrada'; end if;
  -- a tela manda loja/insumo: precisam ser os da própria saída
  if (nullif(p->>'loja_id', '') is not null and (p->>'loja_id')::uuid is distinct from s.loja_id)
     or (nullif(p->>'insumo_id', '') is not null and (p->>'insumo_id')::uuid is distinct from s.insumo_id) then
    raise exception 'A saída não corresponde à loja/insumo informados.';
  end if;
  v_origem := public.estoque_mov_origem('saidas_estoque', s.id, s.tipo, s.motivo, null);
  if v_origem is not null then
    raise exception 'Esta saída foi gerada automaticamente (%). Ela não pode ser editada pela tela de saídas.', v_origem;
  end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'editar_saida:' || v_chave end, 'editar_saida');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, s.insumo_id, s.loja_id, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade into v_qA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = s.insumo_id and loja_id = s.loja_id
   for update;
  v_qA  := coalesce(v_qA, 0);
  v_old := coalesce(s.quantidade, 0);
  v_qN  := greatest(0, round(v_qA + v_old - v_nova, 4));      -- mesma regra de hoje (piso zero)

  -- altera/apaga a saída ANTES de mexer no saldo (a validação de aumento vê o saldo de antes — igual a hoje)
  if v_nova <= 0 then
    delete from public.saidas_estoque where id = v_saida and tenant_id = v_tenant;
  else
    update public.saidas_estoque set quantidade = v_nova where id = v_saida and tenant_id = v_tenant;
  end if;

  if v_qN <> v_qA then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => s.loja_id, p_insumo => s.insumo_id, p_delta_qtd => v_qN - v_qA,
      p_origem_tipo => case when v_nova <= 0 then 'saida_exclusao' else 'saida_edicao' end,
      p_origem_id => v_saida::text, p_documento => 'saidas_estoque',
      p_motivo => format('quantidade %s → %s', v_old, v_nova), p_permite_negativo => true);
  end if;

  v_res := jsonb_build_object('ok', true, 'saldo', v_qN);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

revoke all     on function public.excluir_entrada_estoque(jsonb) from public, anon;
revoke all     on function public.editar_saida_estoque(jsonb)    from public, anon;
grant  execute on function public.excluir_entrada_estoque(jsonb) to authenticated;
grant  execute on function public.editar_saida_estoque(jsonb)    to authenticated;

-- 4) funções novas saem
drop function if exists public._estoque_dependencias(uuid, uuid, uuid, timestamptz, uuid);
drop function if exists public.tem_permissao_especial(text);

commit;

select 'exclusão com dependências' as item, ((select prosrc from pg_proc where oid = 'public.excluir_entrada_estoque(jsonb)'::regprocedure) like '%_estoque_dependencias%')::text as valor
union all select 'mês fechado em Brasília', ((select prosrc from pg_proc where oid = 'public.bloqueia_mov_mes_fechado()'::regprocedure) like '%America/Sao_Paulo%')::text;
