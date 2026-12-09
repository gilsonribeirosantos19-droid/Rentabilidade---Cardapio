-- ════════════════════════════════════════════════════════════════════════════════════════════
-- FRENTE B · E1 — LIVRO-RAZÃO + MOTOR CENTRAL + MODO OBSERVAÇÃO (rascunho p/ aprovação específica)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que cria (NADA existente é alterado; nenhuma rotina atual muda de comportamento):
--  A) estoque_operacoes   → "carimbo" de cada operação (chave única por empresa) = anti-duplicidade.
--  B) estoque_razao       → livro-razão SÓ-ANEXAR: toda mudança de saldo/custo, com antes/depois,
--                           documento, motivo, usuário, loja, data do movimento e data do registro.
--  C) Gatilho de OBSERVAÇÃO no saldo_estoque → registra no razão TODA gravação no saldo, venha de onde
--     vier (motor, rotina, API direta, tarefa agendada, SQL manual), e identifica QUEM gravou.
--     À PROVA DE FALHA: se o registro der erro, ele só avisa (warning) — a operação de estoque segue.
--     NÃO BLOQUEIA NADA (bloqueio é a E3/E4, só depois dos critérios objetivos abaixo).
--  D) estoque_movimentar  → o MOTOR central (interno, sem acesso pela API). Trava a linha do saldo,
--                           impede duplicidade pela chave, respeita mês fechado, valida empresa/loja/
--                           insumo, calcula quantidade e custo médio numa regra só e registra no razão.
--                           Na E1 NINGUÉM chama o motor ainda (a migração das rotinas é a E2).
--  E) Visões de acompanhamento: estoque_razao_observacao (quem ainda grava por fora) e
--     estoque_reconciliacao (saldo atual × último registro do razão).
--
-- Permissões: anon NÃO acessa nada novo. authenticated só LÊ o razão/operações da própria empresa
-- (RLS por tenant). Ninguém grava direto no razão: só o gatilho e o motor (donos do banco).
-- NÃO altera nenhum saldo, custo ou movimentação existente ao rodar. Sem retroativo.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── A) Operações (anti-duplicidade) ─────────────────────────────────────────────────────────
create table if not exists public.estoque_operacoes (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  chave        text not null,                 -- ex.: 'nfe:<nfe_id>:item:<n>' / 'transf:<id>'
  origem_tipo  text not null,
  resultado    jsonb,
  usuario_id   uuid,
  criado_em    timestamptz not null default now(),
  constraint estoque_operacoes_chave_uk unique (tenant_id, chave)
);
alter table public.estoque_operacoes enable row level security;
drop policy if exists tenant_select on public.estoque_operacoes;
create policy tenant_select on public.estoque_operacoes
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_operacoes from public, anon, authenticated;
grant select on public.estoque_operacoes to authenticated;

-- ── B) Livro-razão (só anexar) ──────────────────────────────────────────────────────────────
create table if not exists public.estoque_razao (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity,   -- ordem exata (várias linhas na mesma transação)
  tenant_id       uuid not null,
  loja_id         uuid not null,
  insumo_id       uuid not null,
  operacao_sql    text not null,                         -- INSERT / UPDATE / DELETE no saldo
  qtd_antes       numeric,
  qtd_depois      numeric,
  delta_qtd       numeric,
  custo_antes     numeric,
  custo_depois    numeric,
  via_motor       boolean not null default false,
  canal           text not null,                         -- motor | rotina | api_direta | cron | sql_manual
  rotina          text,                                  -- função de fora pra dentro que gravou (ou caminho da API)
  cadeia          text,                                  -- pilha completa de funções (diagnóstico)
  origem_tipo     text,                                  -- (motor) entrada_nfe, saida, transferencia, ...
  origem_id       text,
  documento       text,
  motivo          text,
  operacao_id     uuid references public.estoque_operacoes(id),
  usuario_id      uuid,
  usuario_nome    text,
  data_movimento  timestamptz,                           -- data do fato (motor); na observação = registro
  registrado_em   timestamptz not null default now()
);
create index if not exists estoque_razao_item_idx  on public.estoque_razao (tenant_id, loja_id, insumo_id, seq desc);
create index if not exists estoque_razao_canal_idx on public.estoque_razao (tenant_id, canal, registrado_em);
create index if not exists estoque_razao_op_idx    on public.estoque_razao (operacao_id) where operacao_id is not null;
alter table public.estoque_razao enable row level security;
drop policy if exists tenant_select on public.estoque_razao;
create policy tenant_select on public.estoque_razao
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_razao from public, anon, authenticated;
grant select on public.estoque_razao to authenticated;

create or replace function public.trg_razao_somente_anexar()
returns trigger language plpgsql as $$
begin
  raise exception 'Livro-razão do estoque: registro não pode ser alterado nem excluído.';
end $$;
drop trigger if exists trg_estoque_razao_imutavel on public.estoque_razao;
create trigger trg_estoque_razao_imutavel
  before update or delete on public.estoque_razao
  for each row execute function public.trg_razao_somente_anexar();
drop trigger if exists trg_estoque_operacoes_imutavel on public.estoque_operacoes;
create trigger trg_estoque_operacoes_imutavel
  before delete on public.estoque_operacoes
  for each row execute function public.trg_razao_somente_anexar();

-- ── C) Gatilho de OBSERVAÇÃO no saldo_estoque (não bloqueia; à prova de falha) ──────────────
-- Roda UMA VEZ POR COMANDO (não por linha): um fechamento de inventário com 800 itens gera 800
-- registros no razão com UM único insert e UMA única proteção de falha — sem custo por linha.
create or replace function public.trg_estoque_razao_observa()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_motor  jsonb;
  v_ctx    text;
  v_chain  text[];
  v_rotina text;
  v_canal  text;
  v_path   text;
  v_app    text;
  v_uid    uuid;
  v_nome   text;
  v_dmov   timestamptz;
begin
  begin
    v_motor := nullif(current_setting('aiko.motor', true), '')::jsonb;

    -- quem gravou: pilha de funções do banco (de dentro pra fora), sem o próprio gatilho/bloco anônimo
    get diagnostics v_ctx = pg_context;
    select array_agg(m[1] order by ord) into v_chain
      from regexp_matches(v_ctx, 'function "?(?:public\.)?([A-Za-z0-9_\.]+)', 'g') with ordinality as t(m, ord);
    v_chain := array_remove(array_remove(v_chain, 'trg_estoque_razao_observa'), 'inline_code_block');
    if coalesce(array_length(v_chain, 1), 0) > 0 then
      v_rotina := v_chain[array_length(v_chain, 1)];          -- a mais de fora = ponto de entrada
    end if;

    v_path := nullif(current_setting('request.path', true), '');   -- PostgREST (app / Edge Functions)
    v_app  := current_setting('application_name', true);

    v_canal := case
      when v_motor is not null                     then 'motor'
      when v_app = 'pg_cron'                       then 'cron'
      when v_rotina is not null                    then 'rotina'
      when v_path is not null                      then 'api_direta'
      else 'sql_manual'
    end;
    if v_rotina is null and v_path is not null then
      v_rotina := coalesce(current_setting('request.method', true), '') || ' ' || v_path;
    end if;

    v_uid := auth.uid();
    if v_uid is not null then
      select coalesce(nome, email) into v_nome from public.usuarios where id = v_uid;
    end if;
    v_dmov := coalesce((v_motor->>'data_movimento')::timestamptz, now());

    if TG_OP = 'INSERT' then
      insert into public.estoque_razao (
        tenant_id, loja_id, insumo_id, operacao_sql, qtd_antes, qtd_depois, delta_qtd, custo_antes, custo_depois,
        via_motor, canal, rotina, cadeia, origem_tipo, origem_id, documento, motivo, operacao_id,
        usuario_id, usuario_nome, data_movimento)
      select n.tenant_id, n.loja_id, n.insumo_id, 'INSERT', 0, n.quantidade, coalesce(n.quantidade, 0), null, n.custo_medio,
             v_motor is not null, v_canal, v_rotina, array_to_string(v_chain, ' < '),
             v_motor->>'origem_tipo', v_motor->>'origem_id', v_motor->>'documento', v_motor->>'motivo',
             nullif(v_motor->>'operacao_id', '')::uuid, v_uid, v_nome, v_dmov
        from novo n
       -- linha "vazia" criada só para travar (motor/upsert) não é movimento
       where not (coalesce(n.quantidade, 0) = 0 and coalesce(n.custo_medio, 0) = 0);

    elsif TG_OP = 'UPDATE' then
      insert into public.estoque_razao (
        tenant_id, loja_id, insumo_id, operacao_sql, qtd_antes, qtd_depois, delta_qtd, custo_antes, custo_depois,
        via_motor, canal, rotina, cadeia, origem_tipo, origem_id, documento, motivo, operacao_id,
        usuario_id, usuario_nome, data_movimento)
      select n.tenant_id, n.loja_id, n.insumo_id, 'UPDATE', o.quantidade, n.quantidade,
             coalesce(n.quantidade, 0) - coalesce(o.quantidade, 0), o.custo_medio, n.custo_medio,
             v_motor is not null, v_canal, v_rotina, array_to_string(v_chain, ' < '),
             v_motor->>'origem_tipo', v_motor->>'origem_id', v_motor->>'documento', v_motor->>'motivo',
             nullif(v_motor->>'operacao_id', '')::uuid, v_uid, v_nome, v_dmov
        from novo n
        join velho o on o.tenant_id = n.tenant_id and o.loja_id = n.loja_id and o.insumo_id = n.insumo_id
       -- update que não muda quantidade nem custo (ex.: só atualizado_em) não é movimento
       where o.quantidade is distinct from n.quantidade or o.custo_medio is distinct from n.custo_medio;

    else  -- DELETE
      insert into public.estoque_razao (
        tenant_id, loja_id, insumo_id, operacao_sql, qtd_antes, qtd_depois, delta_qtd, custo_antes, custo_depois,
        via_motor, canal, rotina, cadeia, origem_tipo, origem_id, documento, motivo, operacao_id,
        usuario_id, usuario_nome, data_movimento)
      select o.tenant_id, o.loja_id, o.insumo_id, 'DELETE', o.quantidade, 0, -coalesce(o.quantidade, 0), o.custo_medio, null,
             v_motor is not null, v_canal, v_rotina, array_to_string(v_chain, ' < '),
             v_motor->>'origem_tipo', v_motor->>'origem_id', v_motor->>'documento', v_motor->>'motivo',
             nullif(v_motor->>'operacao_id', '')::uuid, v_uid, v_nome, v_dmov
        from velho o;
    end if;
  exception when others then
    -- OBSERVAÇÃO nunca derruba operação de estoque: só avisa
    raise warning 'estoque_razao (observação) não registrou: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.trg_estoque_razao_observa() from public, anon, authenticated;

-- (o PostgreSQL exige 1 gatilho por tipo de operação quando o gatilho lê o "lote" de linhas)
drop trigger if exists trg_estoque_razao_observa     on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_ins     on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_upd     on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_del     on public.saldo_estoque;
create trigger trg_estoque_razao_obs_ins after insert on public.saldo_estoque
  referencing new table as novo
  for each statement execute function public.trg_estoque_razao_observa();
create trigger trg_estoque_razao_obs_upd after update on public.saldo_estoque
  referencing old table as velho new table as novo
  for each statement execute function public.trg_estoque_razao_observa();
create trigger trg_estoque_razao_obs_del after delete on public.saldo_estoque
  referencing old table as velho
  for each statement execute function public.trg_estoque_razao_observa();

-- ── D) MOTOR central (interno — na E1 ninguém chama ainda) ──────────────────────────────────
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

-- ── E) Acompanhamento (respeitam o RLS de quem consulta) ────────────────────────────────────
create or replace view public.estoque_razao_observacao
with (security_invoker = true) as
select tenant_id, canal, coalesce(rotina, '(sem rotina)') as rotina,
       count(*)                                                    as gravacoes,
       count(*) filter (where registrado_em >= now() - interval '7 days') as ultimos_7_dias,
       min(registrado_em) as primeira_vez,
       max(registrado_em) as ultima_vez
  from public.estoque_razao
 group by tenant_id, canal, coalesce(rotina, '(sem rotina)');

create or replace view public.estoque_reconciliacao
with (security_invoker = true) as
select s.tenant_id, s.loja_id, s.insumo_id,
       s.quantidade  as qtd_saldo,   r.qtd_depois   as qtd_razao,
       s.custo_medio as custo_saldo, r.custo_depois as custo_razao,
       case
         when r.seq is null then 'sem_movimento_desde_inicio'
         when s.quantidade is distinct from r.qtd_depois
           or coalesce(s.custo_medio, 0) is distinct from coalesce(r.custo_depois, 0) then 'DIVERGENTE'
         else 'ok'
       end as situacao
  from public.saldo_estoque s
  left join lateral (
    select x.seq, x.qtd_depois, x.custo_depois
      from public.estoque_razao x
     where x.tenant_id = s.tenant_id and x.loja_id = s.loja_id and x.insumo_id = s.insumo_id
     order by x.seq desc limit 1) r on true;

revoke all on public.estoque_razao_observacao, public.estoque_reconciliacao from public, anon, authenticated;
grant select on public.estoque_razao_observacao, public.estoque_reconciliacao to authenticated;

commit;

-- Conferência (somente leitura) — deve mostrar: anon sem nada; authenticated só SELECT; motor fechado
select 'estoque_razao'      as objeto, has_table_privilege('anon', 'public.estoque_razao', 'select') as anon_le,
       has_table_privilege('authenticated', 'public.estoque_razao', 'select') as auth_le,
       has_table_privilege('authenticated', 'public.estoque_razao', 'insert') as auth_grava
union all
select 'estoque_operacoes', has_table_privilege('anon', 'public.estoque_operacoes', 'select'),
       has_table_privilege('authenticated', 'public.estoque_operacoes', 'select'),
       has_table_privilege('authenticated', 'public.estoque_operacoes', 'insert')
union all
select 'estoque_movimentar (executar)',
       has_function_privilege('anon', 'public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)', 'execute'),
       has_function_privilege('authenticated', 'public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)', 'execute'),
       null;
