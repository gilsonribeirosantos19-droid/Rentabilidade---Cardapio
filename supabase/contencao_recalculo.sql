-- ════════════════════════════════════════════════════════════════════════════════════════════
-- CONTENÇÃO DO RECÁLCULO DE CUSTO MÉDIO (Frente B · 09/12/2026) — aprovação específica do dono
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que muda:
--  1) recalc_custo_medio (botão Recalcular antigo, REESCREVIA A QUANTIDADE) → DESATIVADA e fechada.
--  2) Novo fluxo em 2 passos, só CUSTO (nunca quantidade):
--       simular_recalc_custo_medio  → mostra item a item custo atual × recalculado (não grava nada)
--       aplicar_recalc_custo_medio  → exige motivo + o "token" da simulação (se algo mudou, recusa),
--                                     trava os saldos, respeita competência fechada, registra antes/depois.
--     Só admin ou grupo com "Recalcular" = editar na Central de Permissões; loja do próprio tenant;
--     usuário com lojas restritas só nas suas lojas. Identidade vem do LOGIN, nunca dos parâmetros.
--  3) recalc_custo_medio_noturno (tarefa das 4h) → passa a SÓ SIMULAR: registra divergências em
--     custo_medio_divergencias e NÃO altera custo (antes alterava todo dia e ZERAVA o custo de item
--     que só tinha saídas). A tarefa agendada continua igual (mesmo nome/horário).
--  4) estornar_nfe → não reconstrói mais a quantidade pela história toda: desconta SÓ o que a nota
--     lançou (delta), trava a nota e os saldos, checa empresa/loja do login, registra antes/depois.
--  5) Mês fechado → passa a bloquear também EXCLUSÃO de entradas/saídas (antes só incluir/alterar).
--  6) Acesso sem login fechado em todas as rotinas de custo/recálculo.
--  7) Regra de custo médio histórico num lugar só (_custo_medio_historico), já com parâmetros
--     para a futura DATA DE CORTE (começar de uma posição inicial validada).
-- NÃO altera nenhum saldo, custo ou movimentação existente ao rodar.
-- Ordem segura: publicar a TELA nova antes (ela não tem mais o "plano B" que gravava direto).
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── A) Registro de alterações de custo (só anexar) ─────────────────────────────────────────
create table if not exists public.custo_medio_ajustes_log (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  loja_id       uuid not null,
  insumo_id     uuid not null,
  origem        text not null check (origem in ('recalculo_manual', 'estorno_nfe')),
  referencia    text,
  qtd_antes     numeric,
  qtd_depois    numeric,
  custo_antes   numeric,
  custo_depois  numeric,
  motivo        text,
  usuario_id    uuid,
  usuario_nome  text,
  criado_em     timestamptz not null default now()
);
create index if not exists custo_medio_ajustes_log_idx
  on public.custo_medio_ajustes_log (tenant_id, loja_id, insumo_id, criado_em);
alter table public.custo_medio_ajustes_log enable row level security;
drop policy if exists tenant_select on public.custo_medio_ajustes_log;
create policy tenant_select on public.custo_medio_ajustes_log
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.custo_medio_ajustes_log from anon, authenticated;
grant select on public.custo_medio_ajustes_log to authenticated;

create or replace function public.trg_log_somente_anexar()
returns trigger language plpgsql as $$
begin
  raise exception 'Registro de auditoria: não pode ser alterado nem excluído.';
end $$;
drop trigger if exists trg_custo_log_imutavel on public.custo_medio_ajustes_log;
create trigger trg_custo_log_imutavel
  before update or delete on public.custo_medio_ajustes_log
  for each row execute function public.trg_log_somente_anexar();

-- ── B) Divergências encontradas pela simulação noturna (diagnóstico, 1 linha por item) ─────
create table if not exists public.custo_medio_divergencias (
  tenant_id        uuid not null,
  loja_id          uuid not null,
  insumo_id        uuid not null,
  custo_atual      numeric,
  custo_historico  numeric,
  diferenca_pct    numeric,
  verificado_em    timestamptz not null default now(),
  primary key (tenant_id, loja_id, insumo_id)
);
alter table public.custo_medio_divergencias enable row level security;
drop policy if exists tenant_select on public.custo_medio_divergencias;
create policy tenant_select on public.custo_medio_divergencias
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.custo_medio_divergencias from anon, authenticated;
grant select on public.custo_medio_divergencias to authenticated;

-- ── C) Regra ÚNICA do custo médio histórico (mesma do noturno de antes) ───────────────────
-- Entrada com quantidade 0 = ajuste de custo (redefine). Saída baixa a quantidade (nunca < 0).
-- Data de corte (futuro): p_desde + posição inicial validada (p_q0, p_cm0).
create or replace function public._custo_medio_historico(
  p_tenant uuid, p_loja uuid, p_insumo uuid,
  p_desde timestamptz default null, p_q0 numeric default 0, p_cm0 numeric default 0)
returns numeric
language plpgsql stable set search_path = public as $$
declare m record; q numeric := coalesce(p_q0, 0); cm numeric := coalesce(p_cm0, 0);
begin
  for m in
    select e.criado_em as d, true as ent, coalesce(e.quantidade, 0)::numeric as qt, coalesce(e.custo_unitario, 0)::numeric as v
      from public.entradas_estoque e
     where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = p_insumo
       and (p_desde is null or e.criado_em > p_desde)
    union all
    select s.criado_em, false, coalesce(s.quantidade, 0)::numeric, 0::numeric
      from public.saidas_estoque s
     where s.tenant_id = p_tenant and s.loja_id = p_loja and s.insumo_id = p_insumo
       and (p_desde is null or s.criado_em > p_desde)
    order by 1, 2 desc            -- mesma data: entrada antes da saída (ordem determinística)
  loop
    if m.ent then
      if m.qt = 0 then cm := m.v;
      else
        if (q + m.qt) > 0 then cm := (q * cm + m.qt * m.v) / (q + m.qt); end if;
        q := q + m.qt;
      end if;
    else
      q := greatest(0, q - m.qt);
    end if;
  end loop;
  return round(cm, 6);
end $$;

-- ── D) Contexto do usuário para recalcular (identidade/permissão/loja vêm do LOGIN) ────────
create or replace function public._recalc_contexto(p_loja uuid)
returns public.usuarios
language plpgsql stable security definer set search_path = public as $$
declare u public.usuarios; v_lt uuid; v_admin boolean;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
  select tenant_id into v_lt from public.lojas where id = p_loja;
  if v_lt is null or v_lt <> u.tenant_id then raise exception 'Loja não encontrada.'; end if;
  v_admin := lower(coalesce(nullif(u.role, ''), u.perfil, '')) like 'admin%';
  if not v_admin and not exists (
      select 1 from public.permissoes p
       where p.tenant_id = u.tenant_id and p.perfil = u.grupo
         and p.modulo = 'ajustes/recalcular' and p.editar is true) then
    raise exception 'Sem permissão para recalcular custo médio (precisa ser administrador ou ter "Recalcular" com permissão de editar).';
  end if;
  if not v_admin
     and (u.loja_id is not null or coalesce(array_length(u.lojas_acesso, 1), 0) > 0)
     and not (p_loja = u.loja_id or p_loja::text = any (coalesce(u.lojas_acesso::text[], '{}'::text[]))) then
    raise exception 'Sem acesso a esta loja.';
  end if;
  return u;
end $$;

-- Itens cujo custo atual difere do histórico. Só itens com ao menos 1 ENTRADA e custo novo > 0
-- (nunca zera custo — antes o noturno zerava item que só tinha saídas).
create or replace function public._recalc_lista(p_tenant uuid, p_loja uuid, p_insumos uuid[])
returns table (insumo_id uuid, nome text, quantidade numeric, custo_atual numeric, custo_novo numeric)
language sql stable set search_path = public as $$
  select x.insumo_id, x.nome, x.quantidade, x.custo_atual, x.custo_novo
    from (
      select s.insumo_id, i.nome::text as nome, s.quantidade,
             round(coalesce(s.custo_medio, 0), 6) as custo_atual,
             public._custo_medio_historico(s.tenant_id, s.loja_id, s.insumo_id) as custo_novo
        from public.saldo_estoque s
        left join public.insumos i on i.id = s.insumo_id
       where s.tenant_id = p_tenant and s.loja_id = p_loja
         and (p_insumos is null or s.insumo_id = any (p_insumos))
         and exists (select 1 from public.entradas_estoque e
                      where e.tenant_id = s.tenant_id and e.loja_id = s.loja_id and e.insumo_id = s.insumo_id)
    ) x
   where x.custo_novo > 0 and x.custo_novo is distinct from x.custo_atual
   order by x.insumo_id
$$;

-- ── E) Passo 1: SIMULAR (não grava nada) ──────────────────────────────────────────────────
create or replace function public.simular_recalc_custo_medio(p_loja uuid, p_insumos uuid[] default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u public.usuarios; v_itens jsonb; v_token text; v_tot int;
begin
  u := public._recalc_contexto(p_loja);
  select count(*) into v_tot from public.saldo_estoque s
   where s.tenant_id = u.tenant_id and s.loja_id = p_loja
     and (p_insumos is null or s.insumo_id = any (p_insumos));
  select coalesce(jsonb_agg(jsonb_build_object(
           'insumo_id', l.insumo_id, 'nome', l.nome, 'quantidade', l.quantidade,
           'custo_atual', l.custo_atual, 'custo_novo', l.custo_novo) order by l.nome), '[]'::jsonb),
         md5(coalesce(string_agg(l.insumo_id::text || ':' || l.custo_atual::text || ':' || l.custo_novo::text, '|' order by l.insumo_id), ''))
    into v_itens, v_token
    from public._recalc_lista(u.tenant_id, p_loja, p_insumos) l;
  return jsonb_build_object('analisados', v_tot, 'divergentes', jsonb_array_length(v_itens),
                            'itens', v_itens, 'token', v_token);
end $$;

-- ── F) Passo 2: APLICAR (só custo; exige motivo e a MESMA simulação) ─────────────────────
create or replace function public.aplicar_recalc_custo_medio(p_loja uuid, p_insumos uuid[], p_token text, p_motivo text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u public.usuarios; v_token text; v_n int := 0; l record; v_comp text := to_char(now(), 'YYYY-MM');
begin
  u := public._recalc_contexto(p_loja);
  if length(trim(coalesce(p_motivo, ''))) < 10 then
    raise exception 'Informe o motivo do recálculo (mínimo 10 caracteres).';
  end if;
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = u.tenant_id and f.loja_id = p_loja
                and f.competencia = v_comp and f.situacao = 'fechado') then
    raise exception 'Competência % fechada para esta loja — reabra o Fechamento de Custo antes de alterar custos.', v_comp;
  end if;
  -- trava os saldos (ordem fixa): ninguém movimenta esses itens até terminar
  perform 1 from public.saldo_estoque s
   where s.tenant_id = u.tenant_id and s.loja_id = p_loja
     and (p_insumos is null or s.insumo_id = any (p_insumos))
   order by s.insumo_id
     for update;
  select md5(coalesce(string_agg(x.insumo_id::text || ':' || x.custo_atual::text || ':' || x.custo_novo::text, '|' order by x.insumo_id), ''))
    into v_token from public._recalc_lista(u.tenant_id, p_loja, p_insumos) x;
  if v_token is distinct from p_token then
    raise exception 'Os dados mudaram desde a simulação (houve movimentação). Simule de novo antes de aplicar.';
  end if;
  for l in select * from public._recalc_lista(u.tenant_id, p_loja, p_insumos) loop
    update public.saldo_estoque
       set custo_medio = l.custo_novo, atualizado_em = now()          -- SÓ o custo; quantidade intocada
     where tenant_id = u.tenant_id and loja_id = p_loja and insumo_id = l.insumo_id;
    insert into public.custo_medio_ajustes_log
      (tenant_id, loja_id, insumo_id, origem, qtd_antes, qtd_depois, custo_antes, custo_depois, motivo, usuario_id, usuario_nome)
    values (u.tenant_id, p_loja, l.insumo_id, 'recalculo_manual', l.quantidade, l.quantidade,
            l.custo_atual, l.custo_novo, trim(p_motivo), u.id, u.nome);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('aplicados', v_n);
end $$;

-- ── G) Botão antigo: DESATIVADO — não faz nada e devolve 0.
-- Não dá erro de propósito: a tela ANTIGA (ainda em produção até publicar a nova), quando esta rotina
-- falhava, caía num "plano B" no navegador que GRAVAVA O SALDO DIRETO. Devolvendo 0, ela só mostra
-- "0 itens recalculados" e não grava nada. A tela nova não usa mais esta rotina.
create or replace function public.recalc_custo_medio(p_loja uuid, p_insumos uuid[] default null)
returns integer language plpgsql as $$
begin
  return 0;   -- contenção 09/12/2026: use Simular → Aplicar (Ajustes › Recalcular)
end $$;

-- ── H) Noturno: SÓ SIMULA (registra divergências, não altera custo) ──────────────────────
create or replace function public.recalc_custo_medio_noturno(p_tenant uuid default null)
returns integer
language plpgsql set search_path = public as $$
declare r record; v_h numeric; cnt int := 0;
begin
  for r in
    select s.tenant_id, s.loja_id, s.insumo_id, round(coalesce(s.custo_medio, 0), 6) as atual
      from public.saldo_estoque s
     where s.loja_id is not null and s.insumo_id is not null
       and (p_tenant is null or s.tenant_id = p_tenant)
       and exists (select 1 from public.entradas_estoque e
                    where e.tenant_id = s.tenant_id and e.loja_id = s.loja_id and e.insumo_id = s.insumo_id)
  loop
    v_h := public._custo_medio_historico(r.tenant_id, r.loja_id, r.insumo_id);
    if v_h is distinct from r.atual then
      insert into public.custo_medio_divergencias
        (tenant_id, loja_id, insumo_id, custo_atual, custo_historico, diferenca_pct, verificado_em)
      values (r.tenant_id, r.loja_id, r.insumo_id, r.atual, v_h,
              case when r.atual > 0 then round((v_h - r.atual) / r.atual * 100, 4) end, now())
      on conflict (tenant_id, loja_id, insumo_id) do update
        set custo_atual = excluded.custo_atual, custo_historico = excluded.custo_historico,
            diferenca_pct = excluded.diferenca_pct, verificado_em = now();
      cnt := cnt + 1;
    else
      delete from public.custo_medio_divergencias
       where tenant_id = r.tenant_id and loja_id = r.loja_id and insumo_id = r.insumo_id;
    end if;
  end loop;
  return cnt;
end $$;

-- ── I) Estorno de NF-e por DELTA (não reconstrói a quantidade pela história) ─────────────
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
  --    a auditoria de entradas registra cada exclusão)
  delete from public.entradas_estoque
   where tenant_id = v_tenant
     and ( (v_chave is not null and chave_acesso = v_chave)
           or (chave_acesso is null and nfe_numero = v_ref) );
  get diagnostics v_apagadas = row_count;

  -- 4) desconta SÓ o que a nota lançou (delta) e registra antes/depois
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
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (v_tenant, r.insumo_id, r.loja_id, round(v_nq, 4), round(v_ncm, 6), now())
    on conflict (tenant_id, insumo_id, loja_id)
    do update set quantidade = excluded.quantidade, custo_medio = excluded.custo_medio, atualizado_em = now();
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

-- ── J) Mês fechado também barra EXCLUSÃO ────────────────────────────────────────────────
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
drop trigger if exists trg_bloq_mes_ent_del on public.entradas_estoque;
create trigger trg_bloq_mes_ent_del before delete on public.entradas_estoque
  for each row execute function public.bloqueia_exclusao_mes_fechado();
drop trigger if exists trg_bloq_mes_sai_del on public.saidas_estoque;
create trigger trg_bloq_mes_sai_del before delete on public.saidas_estoque
  for each row execute function public.bloqueia_exclusao_mes_fechado();

-- ── K) Permissões (quem pode executar o quê) ─────────────────────────────────────────────
revoke all on function public._custo_medio_historico(uuid, uuid, uuid, timestamptz, numeric, numeric) from public, anon, authenticated;
revoke all on function public._recalc_contexto(uuid)                         from public, anon, authenticated;
revoke all on function public._recalc_lista(uuid, uuid, uuid[])              from public, anon, authenticated;
revoke all on function public.recalc_custo_medio(uuid, uuid[])               from public, anon;   -- logado continua podendo chamar: agora não faz nada (evita o plano B da tela antiga)
revoke all on function public.recalc_custo_medio_noturno(uuid)               from public, anon, authenticated;   -- só a tarefa agendada
revoke all on function public.trg_log_somente_anexar()                       from public, anon, authenticated;
revoke all on function public.bloqueia_exclusao_mes_fechado()                from public, anon, authenticated;
revoke all on function public.simular_recalc_custo_medio(uuid, uuid[])       from public, anon;
revoke all on function public.aplicar_recalc_custo_medio(uuid, uuid[], text, text) from public, anon;
revoke all on function public.estornar_nfe(uuid)                             from public, anon;
revoke all on function public.custo_medio_ate(uuid, date, uuid)              from public, anon;
grant execute on function public.simular_recalc_custo_medio(uuid, uuid[])    to authenticated;
grant execute on function public.aplicar_recalc_custo_medio(uuid, uuid[], text, text) to authenticated;
grant execute on function public.estornar_nfe(uuid)                          to authenticated;
grant execute on function public.custo_medio_ate(uuid, date, uuid)           to authenticated;
grant execute on function public.recalc_custo_medio(uuid, uuid[])             to authenticated;

commit;

-- Conferência (só leitura): quem pode executar cada rotina
select p.proname as rotina,
       case when p.prosecdef then 'definer' else 'invoker' end as modo,
       has_function_privilege('anon', p.oid, 'execute') as sem_login_pode,
       has_function_privilege('authenticated', p.oid, 'execute') as logado_pode
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('recalc_custo_medio', 'recalc_custo_medio_noturno', 'simular_recalc_custo_medio',
                     'aplicar_recalc_custo_medio', 'estornar_nfe', 'custo_medio_ate',
                     '_custo_medio_historico', '_recalc_contexto', '_recalc_lista')
 order by 1;
