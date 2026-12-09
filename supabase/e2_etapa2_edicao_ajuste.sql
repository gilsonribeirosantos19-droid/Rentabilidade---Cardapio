-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 2 · EDIÇÃO DE SAÍDA e AJUSTE DE ESTOQUE pelo MOTOR + PROTEÇÃO dos movimentos automáticos
-- (rodar DEPOIS da etapa 1 — supabase/e2_motor_saida_entrada_perdas.sql — que já está instalada)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Princípio do AIKO (dono, 09/12): movimento gerado AUTOMATICAMENTE (perda, NF-e, transferência,
-- distribuição, inventário/ajuste, produção) só se corrige pelo PROCESSO DE ORIGEM.
--  1) estoque_mov_origem(): diz se um lançamento é automático e por qual processo se corrige.
--  2) Gatilho de proteção em saidas_estoque e entradas_estoque: recusa mudar quantidade/insumo/
--     loja/tipo ou EXCLUIR um movimento automático — exceto quando quem pede é a rotina de origem
--     (hoje: estornar_nfe) ou uma EXCEÇÃO AUTORIZADA (motivo informado), que fica registrada em
--     estoque_correcoes_excecao (quem, quando, antes/depois, motivo). Mudar outras colunas
--     (ex.: conta gerencial da nota) continua livre.
--  3) editar_saida_estoque: mesmas regras de hoje (piso zero, apaga se 0), agora pelo motor; só
--     saídas MANUAIS; usa a loja/insumo da PRÓPRIA saída; exige login + empresa do usuário.
--  4) ajustar_estoque_loja: mesmas regras de hoje (custo médio NÃO muda), agora pelo motor;
--     exige login + empresa do usuário.
-- NÃO altera nenhum saldo, custo ou movimentação existente ao rodar. Sem retroativo.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) Classificação: o lançamento é automático? por qual processo se corrige? ─────────────
create or replace function public.estoque_mov_origem(p_tabela text, p_id uuid, p_tipo text, p_motivo text, p_chave_acesso text)
returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_tabela = 'saidas_estoque' and exists (select 1 from public.perdas_itens pi where pi.saida_id = p_id)
      then 'perda do Portal — corrija pela perda'
    when p_tabela = 'saidas_estoque' and coalesce(p_motivo, '') like 'Distribuição #%'
      then 'distribuição do CD — corrija pela requisição'
    when p_tabela = 'entradas_estoque' and (coalesce(p_tipo, '') = 'nfe' or nullif(p_chave_acesso, '') is not null)
      then 'nota fiscal — use o estorno da NF-e'
    when coalesce(p_tipo, '') = 'transferencia'
      then 'transferência — corrija pela transferência'
    when coalesce(p_tipo, '') = 'ajuste'
      then 'ajuste/inventário — faça um novo ajuste ou corrija pelo inventário'
    when coalesce(p_tipo, '') = 'producao'
      then 'produção/beneficiamento — corrija pela produção'
    else null
  end
$$;
revoke all on function public.estoque_mov_origem(text, uuid, text, text, text) from public, anon, authenticated;   -- interna

-- ── 2) Registro das exceções autorizadas (só anexar) ───────────────────────────────────────
create table if not exists public.estoque_correcoes_excecao (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid,
  tabela       text not null,
  registro_id  uuid not null,
  operacao     text not null,              -- UPDATE / DELETE
  origem       text not null,              -- processo de origem do lançamento
  antes        jsonb not null,
  depois       jsonb,
  motivo       text not null,
  usuario_id   uuid,
  usuario_banco text not null default current_user,
  registrado_em timestamptz not null default now()
);
alter table public.estoque_correcoes_excecao enable row level security;
drop policy if exists tenant_select on public.estoque_correcoes_excecao;
create policy tenant_select on public.estoque_correcoes_excecao
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_correcoes_excecao from public, anon, authenticated;
grant select on public.estoque_correcoes_excecao to authenticated;
drop trigger if exists trg_correcoes_excecao_imutavel on public.estoque_correcoes_excecao;
create trigger trg_correcoes_excecao_imutavel
  before update or delete on public.estoque_correcoes_excecao
  for each row execute function public.trg_razao_somente_anexar();

-- ── 3) Gatilho de PROTEÇÃO dos movimentos automáticos ──────────────────────────────────────
-- Exceção autorizada (SQL Editor, com motivo):
--   select set_config('aiko.excecao_autorizada', 'motivo com pelo menos 15 letras', true);
--   ... o update/delete ...                       (tudo na MESMA transação)
create or replace function public.trg_protege_mov_automatico()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := case when tg_op = 'UPDATE' then to_jsonb(new) else null end;
  v_origem text; v_ctx text; v_exc text;
begin
  if tg_op = 'UPDATE'
     and new.quantidade is not distinct from old.quantidade
     and new.insumo_id  is not distinct from old.insumo_id
     and new.loja_id    is not distinct from old.loja_id
     and new.tipo       is not distinct from old.tipo then
    return new;                                   -- mudou só coluna administrativa (ex.: conta gerencial)
  end if;

  v_origem := public.estoque_mov_origem(tg_table_name, old.id, old.tipo, v_old->>'motivo', v_old->>'chave_acesso');
  if v_origem is null then
    return case when tg_op = 'DELETE' then old else new end;   -- lançamento manual: segue a regra normal
  end if;

  -- a própria rotina de origem pode corrigir (pilha de chamadas do banco — não dá p/ forjar pela API)
  get diagnostics v_ctx = pg_context;
  if v_ctx ~ 'function (public\.)?(estornar_nfe|estornar_perda|corrigir_perda|estornar_transferencia|estornar_distribuicao|encerrar_inventario|reabrir_inventario)\(' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- exceção autorizada e rastreável
  v_exc := nullif(btrim(current_setting('aiko.excecao_autorizada', true)), '');
  if v_exc is not null and length(v_exc) >= 15 then
    insert into public.estoque_correcoes_excecao (tenant_id, tabela, registro_id, operacao, origem, antes, depois, motivo, usuario_id)
    values (old.tenant_id, tg_table_name, old.id, tg_op, v_origem, v_old, v_new, v_exc, auth.uid());
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  raise exception 'Este lançamento foi gerado automaticamente (%). Ele não pode ser alterado nem excluído direto no estoque.', v_origem;
end $$;
revoke all on function public.trg_protege_mov_automatico() from public, anon, authenticated;

drop trigger if exists trg_protege_mov_automatico on public.saidas_estoque;
create trigger trg_protege_mov_automatico
  before update or delete on public.saidas_estoque
  for each row execute function public.trg_protege_mov_automatico();
drop trigger if exists trg_protege_mov_automatico on public.entradas_estoque;
create trigger trg_protege_mov_automatico
  before update or delete on public.entradas_estoque
  for each row execute function public.trg_protege_mov_automatico();

-- ── 4) EDIÇÃO DE SAÍDA pelo motor (só saídas manuais) ──────────────────────────────────────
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

-- ── 5) AJUSTE DE ESTOQUE pelo motor (custo médio NÃO muda — igual a hoje) ──────────────────
create or replace function public.ajustar_estoque_loja(p_ajuste jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p_ajuste->>'tenant_id')::uuid;
  v_insumo uuid := (p_ajuste->>'insumo_id')::uuid;
  v_loja   uuid := (p_ajuste->>'loja_id')::uuid;
  v_nova   numeric := coalesce((p_ajuste->>'nova')::numeric, 0);
  v_motivo text := p_ajuste->>'motivo';
  v_data   timestamptz := coalesce((p_ajuste->>'criado_em')::timestamptz, now());
  v_chave  text := nullif(btrim(p_ajuste->>'chave'), '');
  v_qA numeric; v_cmA numeric; v_dif numeric; v_mov_id uuid;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_nova < 0 then raise exception 'a nova quantidade não pode ser negativa'; end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'ajuste:' || v_chave end, 'ajuste');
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
  v_dif := round(v_nova - v_qA, 4);

  if v_dif = 0 then
    return jsonb_build_object('ok', true, 'sem_mudanca', true, 'saldo', v_qA);
  end if;

  if v_dif > 0 then
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, observacao, custo_unitario, criado_em)
    values (v_tenant, v_insumo, v_loja, v_dif, 'ajuste', coalesce(nullif(v_motivo, ''), 'Ajuste de estoque'), round(v_cmA, 6), v_data)
    returning id into v_mov_id;
  else
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, observacao, criado_em)
    values (v_tenant, v_insumo, v_loja, abs(v_dif), 'ajuste', v_motivo, 'Ajuste de estoque', v_data)
    returning id into v_mov_id;
  end if;

  -- saldo final = nova quantidade (igual a hoje); custo médio fica como está (valor_total vazio)
  perform public.estoque_movimentar(
    p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => round(v_nova, 4) - v_qA,
    p_origem_tipo => 'ajuste', p_origem_id => v_mov_id::text,
    p_documento => case when v_dif > 0 then 'entradas_estoque' else 'saidas_estoque' end,
    p_motivo => coalesce(nullif(v_motivo, ''), 'Ajuste de estoque'), p_data_movimento => v_data,
    p_permite_negativo => true);

  v_res := jsonb_build_object('ok', true, 'movimento_id', v_mov_id, 'dif', v_dif, 'saldo', v_nova);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 6) PERMISSÕES ──────────────────────────────────────────────────────────────────────────
revoke execute on function public.editar_saida_estoque(jsonb) from public, anon;
revoke execute on function public.ajustar_estoque_loja(jsonb) from public, anon;
grant  execute on function public.editar_saida_estoque(jsonb) to authenticated;
grant  execute on function public.ajustar_estoque_loja(jsonb) to authenticated;

commit;

-- Conferência
select r.item,
       r.anon, r.app, r.dono
  from (
    select 'editar_saida_estoque' as item,
           has_function_privilege('anon', 'public.editar_saida_estoque(jsonb)', 'execute')::text as anon,
           has_function_privilege('authenticated', 'public.editar_saida_estoque(jsonb)', 'execute')::text as app,
           (select prosecdef from pg_proc where oid = 'public.editar_saida_estoque(jsonb)'::regprocedure)::text as dono
    union all
    select 'ajustar_estoque_loja',
           has_function_privilege('anon', 'public.ajustar_estoque_loja(jsonb)', 'execute')::text,
           has_function_privilege('authenticated', 'public.ajustar_estoque_loja(jsonb)', 'execute')::text,
           (select prosecdef from pg_proc where oid = 'public.ajustar_estoque_loja(jsonb)'::regprocedure)::text
    union all
    select 'proteção em ' || c.relname, '—', '—',
           (exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_protege_mov_automatico' and not t.tgisinternal))::text
      from pg_class c where c.oid in ('public.saidas_estoque'::regclass, 'public.entradas_estoque'::regclass)
  ) r;
