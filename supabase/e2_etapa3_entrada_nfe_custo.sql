-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 3 — exclusão de entrada manual, estorno de NF-e e ajuste de custo médio PELO MOTOR
--               + auditoria passa a guardar também as ALTERAÇÕES de entradas/saídas.
--
-- Sem correção retroativa: nada do que já existe é recalculado, regravado ou apagado.
-- Reversão: sql_avulso/e2_etapa3_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) AUDITORIA: alterações de entradas/saídas (antes e depois completos) ──────────────────
--    Só registra quando muda algo que afeta estoque/custo (não registra troca de conta gerencial).
drop trigger if exists trg_aud_entradas_upd on public.entradas_estoque;
create trigger trg_aud_entradas_upd after update on public.entradas_estoque
  for each row when (
       old.quantidade     is distinct from new.quantidade
    or old.custo_unitario is distinct from new.custo_unitario
    or old.insumo_id      is distinct from new.insumo_id
    or old.loja_id        is distinct from new.loja_id
    or old.tipo           is distinct from new.tipo
    or old.criado_em      is distinct from new.criado_em)
  execute function public.fn_auditoria();

drop trigger if exists trg_aud_saidas_upd on public.saidas_estoque;
create trigger trg_aud_saidas_upd after update on public.saidas_estoque
  for each row when (
       old.quantidade     is distinct from new.quantidade
    or old.custo_unitario is distinct from new.custo_unitario
    or old.insumo_id      is distinct from new.insumo_id
    or old.loja_id        is distinct from new.loja_id
    or old.tipo           is distinct from new.tipo
    or old.criado_em      is distinct from new.criado_em)
  execute function public.fn_auditoria();

-- ── 2) EXCLUSÃO DE ENTRADA MANUAL pelo motor (só entradas manuais) ──────────────────────────
--    Antes: a tela apagava a linha e REESCREVIA o saldo com uma conta feita no navegador.
--    Agora: desconta só a quantidade da entrada; o custo médio tira o valor dela
--    (mesma regra do estorno de NF-e). A linha apagada fica copiada na auditoria.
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

-- ── 3) ESTORNO DE NF-e pelo motor ───────────────────────────────────────────────────────────
--    IGUAL ao atual (mesmas travas, mesma conta por delta, mesmos logs). Única troca: o saldo
--    passa a ser gravado pelo MOTOR (razão completo, mês fechado conferido) em vez de gravação direta.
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

-- ── 4) AJUSTE DE CUSTO MÉDIO pelo motor ─────────────────────────────────────────────────────
--    Antes: a tela regravava o saldo INTEIRO (inclusive a QUANTIDADE lida no navegador — se houve
--    movimento entre abrir a tela e salvar, a quantidade voltava atrás). Agora: só o custo muda.
--    Mantém o registro de hoje: uma entrada de quantidade 0, tipo 'ajuste', com o custo novo.
create or replace function public.ajustar_custo_medio(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_insumo uuid := (p->>'insumo_id')::uuid;
  v_custo  numeric := round((p->>'custo_novo')::numeric, 6);
  v_motivo text := nullif(btrim(p->>'motivo'), '');
  v_data   timestamptz := coalesce((p->>'criado_em')::timestamptz, now());
  v_chave  text := nullif(btrim(p->>'chave'), '');
  v_obs    text;
  v_loja   uuid; v_ent uuid; v_n int := 0;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_insumo is null then raise exception 'tenant/insumo são obrigatórios'; end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_custo is null or v_custo <= 0 then raise exception 'Informe o novo custo médio.'; end if;
  if jsonb_typeof(p->'lojas') is distinct from 'array' or jsonb_array_length(p->'lojas') = 0 then
    raise exception 'Selecione ao menos uma loja.';
  end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'ajuste_custo:' || v_chave end, 'ajuste_custo');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  v_obs := case when v_motivo is not null then 'Ajuste de custo médio — ' || v_motivo else 'Ajuste de custo médio' end;

  for v_loja in select distinct (x)::uuid from jsonb_array_elements_text(p->'lojas') x order by 1 loop
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (v_tenant, v_insumo, v_loja, 0, v_custo, 'ajuste', v_obs, v_data)
    returning id into v_ent;
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => 0,
      p_origem_tipo => 'ajuste_custo', p_custo_novo => v_custo, p_origem_id => v_ent::text,
      p_documento => 'entradas_estoque', p_motivo => v_obs, p_data_movimento => v_data);
    v_n := v_n + 1;
  end loop;

  v_res := jsonb_build_object('ok', true, 'lojas', v_n);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 5) PERMISSÕES ──────────────────────────────────────────────────────────────────────────
revoke all     on function public.excluir_entrada_estoque(jsonb) from public, anon;
revoke all     on function public.ajustar_custo_medio(jsonb)     from public, anon;
revoke all     on function public.estornar_nfe(uuid)             from public, anon;
grant  execute on function public.excluir_entrada_estoque(jsonb) to authenticated;
grant  execute on function public.ajustar_custo_medio(jsonb)     to authenticated;
grant  execute on function public.estornar_nfe(uuid)             to authenticated;

commit;

-- Conferência
select r.item, r.anon, r.app, r.dono
  from (
    select f.nome as item,
           has_function_privilege('anon', f.assinatura, 'execute')::text as anon,
           has_function_privilege('authenticated', f.assinatura, 'execute')::text as app,
           (select prosecdef from pg_proc where oid = f.assinatura::regprocedure)::text as dono
      from (values ('excluir_entrada_estoque', 'public.excluir_entrada_estoque(jsonb)'),
                   ('ajustar_custo_medio',     'public.ajustar_custo_medio(jsonb)'),
                   ('estornar_nfe',            'public.estornar_nfe(uuid)')) f(nome, assinatura)
    union all
    select 'auditoria de alterações em ' || c.relname, '—', '—',
           (exists (select 1 from pg_trigger t where t.tgrelid = c.oid
                     and t.tgname in ('trg_aud_entradas_upd', 'trg_aud_saidas_upd') and not t.tgisinternal))::text
      from pg_class c where c.oid in ('public.saidas_estoque'::regclass, 'public.entradas_estoque'::regclass)
  ) r;
