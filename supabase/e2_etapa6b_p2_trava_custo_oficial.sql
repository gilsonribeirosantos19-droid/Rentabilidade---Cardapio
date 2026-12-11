-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 6b · PARTE 2 — TRAVA: a ficha técnica NUNCA mais grava no custo oficial nem no cadastro
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- ORDEM OBRIGATÓRIA: instalar SÓ DEPOIS de publicar a versão das telas que não grava mais
-- (FichaModal sem o upsert em saldo_estoque e sem o update em insumos.preco_compra).
--
-- O que faz: recusa a gravação DIRETA (pela API do app ou SQL avulso) de:
--   • saldo_estoque.custo_medio  de um insumo PROCESSADO (insumo vinculado a ficha técnica)
--   • insumos.preco_compra       de um insumo PROCESSADO
-- Continuam permitidos (custo oficial formado por movimentação real):
--   • o MOTOR de estoque (entradas de produção, inventário, ajuste de custo, perdas…)
--   • rotinas do banco (transferências, CD, recalc do custo oficial, estornos…)
--   • exceção autorizada e rastreável (SQL Editor), registrada na auditoria:
--       select set_config('aiko.excecao_autorizada', 'motivo com pelo menos 15 letras', true);
--       ... o comando ...                                   (tudo na MESMA transação)
-- O que NÃO faz: não altera nenhum valor existente (custo médio, quantidades, preço de cadastro,
-- histórico). Insumos comprados (não processados) não são afetados. Sem retroativo.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- quem está gravando: rotina do banco (pilha de funções) ou gravação direta?
create or replace function public._e26b_gravacao_direta()
returns boolean language plpgsql stable set search_path = public as $$
declare v_ctx text; v_chain text[];
begin
  if nullif(current_setting('aiko.motor', true), '') is not null then return false; end if;   -- motor de estoque
  get diagnostics v_ctx = pg_context;
  select array_agg(m[1]) into v_chain
    from regexp_matches(v_ctx, 'function "?(?:public\.)?([A-Za-z0-9_\.]+)', 'g') as t(m);
  v_chain := array_remove(array_remove(array_remove(array_remove(v_chain,
               '_e26b_gravacao_direta'), 'trg_protege_custo_processado'), 'trg_protege_preco_processado'), 'inline_code_block');
  return coalesce(array_length(v_chain, 1), 0) = 0;          -- nenhuma rotina do banco na pilha = gravação direta
end $$;

create or replace function public._e26b_excecao(p_tenant uuid, p_entidade text, p_registro text, p_desc text, p_dados jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_exc text := nullif(btrim(current_setting('aiko.excecao_autorizada', true)), '');
begin
  if v_exc is null or length(v_exc) < 15 then return false; end if;
  insert into public.auditoria (tenant_id, usuario_id, usuario_nome, acao, entidade, registro_id, registro_desc, dados)
  values (p_tenant, auth.uid(), coalesce((select coalesce(u.nome, u.email) from public.usuarios u where u.id = auth.uid()), current_user),
          'UPDATE', p_entidade || '.excecao_autorizada', p_registro, p_desc, p_dados || jsonb_build_object('motivo', v_exc));
  return true;
end $$;

-- ── 1) custo médio oficial do processado ────────────────────────────────────────────────────
create or replace function public.trg_protege_custo_processado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.custo_medio is not distinct from old.custo_medio then return new; end if;
  if tg_op = 'INSERT' and coalesce(new.custo_medio, 0) = 0 then return new; end if;     -- linha vazia (trava do motor)
  if not public._e26b_gravacao_direta() then return new; end if;
  if not exists (select 1 from public.fichas_tecnicas f
                  where f.tenant_id = new.tenant_id and f.insumo_vinculado_id = new.insumo_id) then
    return new;                                                                        -- insumo comprado: regra normal
  end if;
  if public._e26b_excecao(new.tenant_id, 'saldo_estoque.custo_processado', new.insumo_id::text,
       (select nome from public.insumos where id = new.insumo_id),
       jsonb_build_object('loja_id', new.loja_id, 'custo_antes', case when tg_op = 'UPDATE' then old.custo_medio end,
                          'custo_depois', new.custo_medio)) then
    return new;
  end if;
  raise exception 'O custo deste processado é calculado automaticamente pela ficha técnica (custo teórico) e não altera mais o custo oficial do estoque. A ficha foi salva normalmente — atualize a página para usar a versão nova do sistema.';
end $$;

drop trigger if exists trg_protege_custo_processado on public.saldo_estoque;
create trigger trg_protege_custo_processado
  before insert or update of custo_medio on public.saldo_estoque
  for each row execute function public.trg_protege_custo_processado();

-- ── 2) preço de cadastro do processado ──────────────────────────────────────────────────────
create or replace function public.trg_protege_preco_processado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.preco_compra is not distinct from old.preco_compra then return new; end if;
  if not public._e26b_gravacao_direta() then return new; end if;
  if not exists (select 1 from public.fichas_tecnicas f
                  where f.tenant_id = new.tenant_id and f.insumo_vinculado_id = new.id) then
    return new;
  end if;
  if public._e26b_excecao(new.tenant_id, 'insumos.preco_compra_processado', new.id::text, new.nome,
       jsonb_build_object('preco_antes', old.preco_compra, 'preco_depois', new.preco_compra)) then
    return new;
  end if;
  raise exception 'O custo deste processado é calculado automaticamente pela ficha técnica (custo teórico) e não grava mais no cadastro. A ficha foi salva normalmente — atualize a página para usar a versão nova do sistema.';
end $$;

drop trigger if exists trg_protege_preco_processado on public.insumos;
create trigger trg_protege_preco_processado
  before update of preco_compra on public.insumos
  for each row execute function public.trg_protege_preco_processado();

revoke all on function public._e26b_gravacao_direta()                              from public, anon, authenticated;
revoke all on function public._e26b_excecao(uuid, text, text, text, jsonb)         from public, anon, authenticated;
revoke all on function public.trg_protege_custo_processado()                       from public, anon, authenticated;
revoke all on function public.trg_protege_preco_processado()                       from public, anon, authenticated;

commit;

-- ── Conferência (somente leitura) ──────────────────────────────────────────────────────────
select 'travas instaladas (esperado 2)' as item,
       (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))::text as valor
union all
select 'processados protegidos (insumo × empresa)',
       (select count(distinct (tenant_id, insumo_vinculado_id)) from public.fichas_tecnicas where insumo_vinculado_id is not null)::text
union all
select 'rotinas intactas', (select string_agg(jobname || ' ativo=' || active, ' | ' order by jobname) from cron.job
                             where jobname in ('recalc-custo-medio', 'custo-teorico-fila', 'custo-teorico-conferencia',
                                               'custo-alerta-fila', 'custo-alerta-conferencia'));
