-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 6b · PARTE 2 — TRAVA: a ficha técnica NUNCA mais grava no custo oficial nem no cadastro
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- VERSÃO ATÔMICA (13/12): tudo dentro de UM ÚNICO bloco DO = uma transação só.
--   Pré-requisitos + impressão digital ANTES + estrutura + impressão digital DEPOIS + registro.
--   Qualquer erro em qualquer ponto desfaz TUDO (nada fica pela metade).
--   (A versão anterior usava BEGIN/COMMIT + tabela temporária, que o SQL Editor não manteve
--    entre comandos — a estrutura ficou gravada mesmo com a conferência falhando.)
--
-- O que faz: recusa a gravação DIRETA (pela API do app ou SQL avulso) de:
--   • saldo_estoque.custo_medio  de um insumo PROCESSADO (insumo vinculado a ficha técnica):
--       inserir linha com custo, alterar o custo, APAGAR a linha com custo (zeraria o custo) ou
--       trocar insumo/loja/empresa da linha (moveria um custo para o processado)
--   • insumos.preco_compra       de um insumo PROCESSADO
-- Continuam permitidos (custo oficial formado por movimentação real):
--   • o MOTOR de estoque (entradas de produção, inventário, ajuste de custo, perdas…)
--   • rotinas do banco (transferências, CD, recalc do custo oficial, estornos…)
--   • exceção autorizada e rastreável — SÓ no SQL Editor (nunca pela API do app), registrada na auditoria:
--       select set_config('aiko.excecao_autorizada', 'motivo com pelo menos 15 letras', true);
--       ... o comando ...                                   (tudo na MESMA transação)
-- O que NÃO faz: não altera nenhum valor existente (custo médio, quantidades, preço de cadastro,
-- histórico). Insumos comprados (não processados) não são afetados. Sem retroativo.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $inst$
declare
  v_falta text[] := '{}';
  v_s0 text; v_p0 text; v_s1 text; v_p1 text;
begin
  -- ── PRÉ-REQUISITOS (se faltar qualquer um, NADA é instalado) ─────────────────────────────
  if to_regclass('public.implantacao_etapas') is null then
    raise exception 'E2.6b parte 2 NÃO instalada — a parte 1 ainda não foi instalada (sem registro de implantação).';
  end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_p1' and instalada_em is not null and validada_em is not null) then
    v_falta := v_falta || 'parte 1 instalada e VALIDADA'::text;
  end if;
  if to_regprocedure('public.referencia_custo(uuid,uuid,uuid,timestamp with time zone,jsonb)') is null
     or to_regclass('public.custo_alerta') is null then
    v_falta := v_falta || 'objetos da parte 1 presentes no banco'::text;
  end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_telas' and instalada_em is not null and validada_em is not null) then
    v_falta := v_falta || 'telas novas publicadas e VALIDADAS (caminho antigo de gravação desativado)'::text;
  end if;
  if exists (select 1 from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) then
    v_falta := v_falta || 'trava ainda NÃO instalada (já está instalada — nada a fazer)'::text;
  end if;
  if array_length(v_falta, 1) > 0 then
    raise exception 'E2.6b parte 2 (trava) NÃO instalada — fora de ordem. Falta: %', array_to_string(v_falta, '; ');
  end if;

  -- ── impressão digital ANTES (a instalação é só estrutura: não pode mudar nenhum dado) ─────
  select md5(coalesce(string_agg(tenant_id::text || insumo_id::text || loja_id::text || coalesce(quantidade::text, 'N') || coalesce(custo_medio::text, 'N'), '|' order by tenant_id, insumo_id, loja_id), ''))
    into v_s0 from public.saldo_estoque;
  select md5(coalesce(string_agg(id::text || coalesce(preco_compra::text, 'N'), '|' order by id), ''))
    into v_p0 from public.insumos;

  -- ── quem está gravando: rotina do banco (pilha de funções) ou gravação direta? ────────────
  create or replace function public._e26b_gravacao_direta()
  returns boolean language plpgsql stable set search_path = public as $fn$
  declare v_ctx text; v_chain text[];
  begin
    -- NÃO confia em marca de sessão (aiko.motor): só a PILHA real de funções do banco conta.
    -- O motor é uma função → aparece na pilha. Um usuário não consegue "fingir" ser o motor.
    get diagnostics v_ctx = pg_context;
    select array_agg(m[1]) into v_chain
      from regexp_matches(v_ctx, 'function "?(?:public\.)?([A-Za-z0-9_\.]+)', 'g') as t(m);
    v_chain := array_remove(array_remove(array_remove(array_remove(v_chain,
                 '_e26b_gravacao_direta'), 'trg_protege_custo_processado'), 'trg_protege_preco_processado'), 'inline_code_block');
    return coalesce(array_length(v_chain, 1), 0) = 0;          -- nenhuma rotina do banco na pilha = gravação direta
  end $fn$;

  create or replace function public._e26b_excecao(p_tenant uuid, p_entidade text, p_registro text, p_desc text, p_dados jsonb)
  returns boolean language plpgsql security definer set search_path = public as $fn$
  declare v_exc text := nullif(btrim(current_setting('aiko.excecao_autorizada', true)), '');
  begin
    if v_exc is null or length(v_exc) < 15 then return false; end if;
    -- exceção só vale FORA da API do app (SQL Editor/administração do banco).
    -- Chamada vinda do app (login do usuário, sessão 'authenticator') nunca ativa a exceção.
    if session_user in ('authenticator', 'anon', 'authenticated')
       or nullif(current_setting('request.jwt.claims', true), '') is not null then return false; end if;
    insert into public.auditoria (tenant_id, usuario_id, usuario_nome, acao, entidade, registro_id, registro_desc, dados)
    values (p_tenant, auth.uid(), coalesce((select coalesce(u.nome, u.email) from public.usuarios u where u.id = auth.uid()), session_user),
            'UPDATE', p_entidade || '.excecao_autorizada', p_registro, p_desc, p_dados || jsonb_build_object('motivo', v_exc));
    return true;
  end $fn$;

  -- ── 1) custo médio oficial do processado ──────────────────────────────────────────────────
  create or replace function public.trg_protege_custo_processado()
  returns trigger language plpgsql security definer set search_path = public as $fn$
  declare v_ret record;
  begin
    if tg_op = 'DELETE' then v_ret := old; else v_ret := new; end if;
    -- nada de custo mudou → passa (ex.: motor mexendo só na quantidade)
    if tg_op = 'UPDATE' and new.custo_medio is not distinct from old.custo_medio
       and new.insumo_id is not distinct from old.insumo_id and new.loja_id is not distinct from old.loja_id
       and new.tenant_id is not distinct from old.tenant_id then return new; end if;
    if tg_op = 'INSERT' and coalesce(new.custo_medio, 0) = 0 then return new; end if;     -- linha vazia (trava do motor)
    if tg_op = 'DELETE' and coalesce(old.custo_medio, 0) = 0 then return old; end if;     -- linha sem custo
    if not public._e26b_gravacao_direta() then return v_ret; end if;                      -- motor / rotina do banco
    if not exists (select 1 from public.fichas_tecnicas f
                    where (tg_op <> 'DELETE' and f.tenant_id = new.tenant_id and f.insumo_vinculado_id = new.insumo_id)
                       or (tg_op <> 'INSERT' and f.tenant_id = old.tenant_id and f.insumo_vinculado_id = old.insumo_id)) then
      return v_ret;                                                                      -- insumo comprado: regra normal
    end if;
    if public._e26b_excecao(coalesce(new.tenant_id, old.tenant_id), 'saldo_estoque.custo_processado',
         coalesce(new.insumo_id, old.insumo_id)::text,
         (select nome from public.insumos where id = coalesce(new.insumo_id, old.insumo_id)),
         jsonb_build_object('operacao', tg_op, 'loja_id', coalesce(new.loja_id, old.loja_id),
                            'custo_antes', case when tg_op <> 'INSERT' then old.custo_medio end,
                            'custo_depois', case when tg_op <> 'DELETE' then new.custo_medio end)) then
      return v_ret;
    end if;
    raise exception 'O custo deste processado é calculado automaticamente pela ficha técnica (custo teórico) e não altera mais o custo oficial do estoque. A ficha foi salva normalmente — atualize a página para usar a versão nova do sistema.';
  end $fn$;

  drop trigger if exists trg_protege_custo_processado on public.saldo_estoque;
  create trigger trg_protege_custo_processado
    before insert or update of custo_medio, insumo_id, loja_id, tenant_id or delete on public.saldo_estoque
    for each row execute function public.trg_protege_custo_processado();

  -- ── 2) preço de cadastro do processado ────────────────────────────────────────────────────
  create or replace function public.trg_protege_preco_processado()
  returns trigger language plpgsql security definer set search_path = public as $fn$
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
  end $fn$;

  drop trigger if exists trg_protege_preco_processado on public.insumos;
  create trigger trg_protege_preco_processado
    before update of preco_compra on public.insumos
    for each row execute function public.trg_protege_preco_processado();

  revoke all on function public._e26b_gravacao_direta()                      from public, anon, authenticated;
  revoke all on function public._e26b_excecao(uuid, text, text, text, jsonb) from public, anon, authenticated;
  revoke all on function public.trg_protege_custo_processado()               from public, anon, authenticated;
  revoke all on function public.trg_protege_preco_processado()               from public, anon, authenticated;

  -- ── impressão digital DEPOIS: se qualquer dado mudou, desfaz TUDO ─────────────────────────
  -- (se uma loja movimentar estoque exatamente durante a instalação, ela é desfeita por segurança;
  --  basta rodar de novo)
  select md5(coalesce(string_agg(tenant_id::text || insumo_id::text || loja_id::text || coalesce(quantidade::text, 'N') || coalesce(custo_medio::text, 'N'), '|' order by tenant_id, insumo_id, loja_id), ''))
    into v_s1 from public.saldo_estoque;
  select md5(coalesce(string_agg(id::text || coalesce(preco_compra::text, 'N'), '|' order by id), ''))
    into v_p1 from public.insumos;
  if v_s0 is distinct from v_s1 or v_p0 is distinct from v_p1 then
    raise exception 'E2.6b parte 2 NÃO instalada — dados mudaram durante a instalação (nada foi gravado). Rode de novo.';
  end if;

  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('e2_6b_p2', now(), null, jsonb_build_object('arquivo', 'supabase/e2_etapa6b_p2_trava_custo_oficial.sql'))
  on conflict (etapa) do update set instalada_em = now(), validada_em = null, detalhe = excluded.detalhe;

  raise notice 'E2.6b parte 2 instalada (travas + funções + registro), dados intactos.';
end $inst$;

-- ── Conferência (somente leitura — rodar SOZINHA depois) ───────────────────────────────────
-- select 'travas instaladas (esperado 2)' as item,
--        (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))::text as valor;
