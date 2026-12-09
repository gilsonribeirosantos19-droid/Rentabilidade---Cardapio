-- ════════════════════════════════════════════════════════════════════════════════════════════
-- VALIDAÇÃO EMERGENCIAL DE SAÍDAS DE ESTOQUE  (Fase 1 · entrega emergencial · 08/12/2026)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que faz
--   • Saída acima do SALDO  → exige JUSTIFICATIVA (modelo B): grava e fica "pendente de revisão".
--   • Saída ≥ 10× a MEDIANA → exige APROVAÇÃO na hora (modelo A), com login individual de um
--     aprovador (admin/supervisor). Se as duas ocorrerem juntas, vale a aprovação.
--   • 3× e 5× a mediana     → só REGISTRO SILENCIOSO (sem aviso na tela), para calibrar as faixas.
--
-- Como fica DESLIGADO por padrão
--   A regra só age no tenant que tiver linha em estoque_validacao_config com ativo = true.
--   Esta migration ativa SOMENTE o tenant de testes (0001). Para qualquer outro tenant
--   (Sushi PN, Mori…) o gatilho sai na primeira linha: nenhuma mudança de comportamento.
--
-- O que NÃO faz
--   • Não altera nenhuma função existente (registrar_saida_estoque, editar_saida_estoque,
--     transferir_estoque, encerrar_inventario…), nenhum dado histórico, nenhuma linha de saldo.
--   • Não valida ajustes de inventário (tipo 'ajuste') nem a distribuição do CD ('Distribuição #…').
--
-- Como a tela passa a justificativa/aprovação ao banco
--   Antes de chamar a rotina de saída de sempre, a tela grava uma AUTORIZAÇÃO de uso único
--   (registrar_justificativas_saida ou aprovar_movimentos_estoque). O gatilho procura a
--   autorização do mesmo operador + loja + insumo + quantidade, válida por 15 minutos, e a consome.
--
-- Objetos criados (todos novos)
--   tabelas : estoque_validacao_config, estoque_autorizacoes, estoque_excecoes
--   funções : _estoque_mediana_saida, _estoque_avaliar_saida, trg_validar_saida_estoque,
--             avaliar_movimentos_estoque, registrar_justificativas_saida, aprovar_movimentos_estoque
--   gatilho : trg_validar_saida_estoque  (BEFORE INSERT OR UPDATE OF quantidade ON saidas_estoque)
--
-- Reversão: ver sql_avulso/validacao_estoque_reversao.sql (3 níveis: desligar, tirar gatilho, remover).
-- ════════════════════════════════════════════════════════════════════════════════════════════

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Configuração por tenant (escrita só pelo SQL Editor; as telas só leem)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.estoque_validacao_config (
  tenant_id               uuid primary key,
  ativo                   boolean   not null default false,
  fator_aprovacao         numeric   not null default 10,             -- ≥ 10× a mediana → aprovação
  faixas_silenciosas      numeric[] not null default '{3,5}',        -- só registram (modo silencioso)
  min_amostras            int       not null default 5,              -- mínimo de saídas p/ mediana confiável
  janela_dias             int       not null default 90,             -- histórico usado na mediana
  papeis_aprovadores      text[]    not null default '{admin,supervisor}',
  validade_autorizacao_min int      not null default 15,
  tipos_validados         text[]    not null default '{consumo,perda,vencimento,descarte,transferencia}',
  atualizado_em           timestamptz not null default now()
);

alter table public.estoque_validacao_config enable row level security;
drop policy if exists tenant_select on public.estoque_validacao_config;
create policy tenant_select on public.estoque_validacao_config
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_validacao_config from anon, authenticated;
grant select on public.estoque_validacao_config to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Autorizações de uso único (justificativa do operador ou aprovação do supervisor)
--    Só as funções SECURITY DEFINER abaixo escrevem aqui — a tela NÃO consegue inserir direto.
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.estoque_autorizacoes (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  loja_id          uuid not null,
  insumo_id        uuid not null,
  tipo             text,
  quantidade       numeric not null,
  saldo_no_momento numeric,
  operador_id      uuid not null,
  operador_nome    text,
  justificativa    text not null,
  aprovador_id     uuid,
  aprovador_nome   text,
  aprovador_papel  text,
  autoaprovacao    boolean not null default false,
  criado_em        timestamptz not null default now(),
  expira_em        timestamptz not null,
  usado_em         timestamptz,
  saida_id         uuid
);
create index if not exists ix_est_aut_busca
  on public.estoque_autorizacoes (tenant_id, loja_id, insumo_id, operador_id) where usado_em is null;

alter table public.estoque_autorizacoes enable row level security;
drop policy if exists tenant_select on public.estoque_autorizacoes;
create policy tenant_select on public.estoque_autorizacoes
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_autorizacoes from anon, authenticated;
grant select on public.estoque_autorizacoes to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Exceções registradas (pendentes de revisão, aprovadas e alertas silenciosos)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.estoque_excecoes (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null,
  loja_id            uuid not null,
  insumo_id          uuid not null,
  saida_id           uuid,
  operacao           text not null,                 -- insert | update
  tipo_mov           text,
  regra              text not null check (regra in ('acima_saldo','acima_fator','acima_saldo_e_fator','alerta_silencioso')),
  faixa              numeric,                       -- p/ alerta silencioso: 3 ou 5
  quantidade         numeric not null,
  quantidade_anterior numeric,                      -- p/ edição de saída
  saldo_disponivel   numeric,
  mediana_ref        numeric,
  fonte_mediana      text,                          -- loja | rede | sem_historico
  amostras           int,
  razao              numeric,
  justificativa      text,
  responsavel_id     uuid,
  responsavel_nome   text,
  aprovacao_id       uuid,
  aprovador_nome     text,
  status             text not null check (status in ('pendente_revisao','aprovada','silencioso','revisada')),
  revisado_por       uuid,
  revisado_em        timestamptz,
  observacao_revisao text,
  data_movimento     timestamptz,
  criado_em          timestamptz not null default now()
);
create index if not exists ix_est_exc_status on public.estoque_excecoes (tenant_id, status, criado_em desc);

alter table public.estoque_excecoes enable row level security;
drop policy if exists tenant_select on public.estoque_excecoes;
create policy tenant_select on public.estoque_excecoes
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_excecoes from anon, authenticated;
grant select on public.estoque_excecoes to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Mediana das saídas: mesma loja + insumo + tipo (90 dias, ≥ 5 saídas);
--    sem amostra suficiente usa a rede; sem a rede, "sem_historico" (só vale a regra do saldo).
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._estoque_mediana_saida(
  p_tenant uuid, p_loja uuid, p_insumo uuid, p_tipo text, p_dias int, p_min int, p_excluir uuid
) returns table (mediana numeric, fonte text, amostras int)
language plpgsql stable security definer set search_path = public as $$
declare v_n int; v_m numeric;
begin
  select count(*), percentile_cont(0.5) within group (order by s.quantidade)
    into v_n, v_m
    from public.saidas_estoque s
   where s.tenant_id = p_tenant and s.loja_id = p_loja and s.insumo_id = p_insumo
     and s.tipo = p_tipo and s.quantidade > 0
     and s.criado_em >= now() - make_interval(days => p_dias)
     and (p_excluir is null or s.id <> p_excluir);
  if v_n >= p_min then return query select v_m, 'loja'::text, v_n; return; end if;

  select count(*), percentile_cont(0.5) within group (order by s.quantidade)
    into v_n, v_m
    from public.saidas_estoque s
   where s.tenant_id = p_tenant and s.insumo_id = p_insumo
     and s.tipo = p_tipo and s.quantidade > 0
     and s.criado_em >= now() - make_interval(days => p_dias)
     and (p_excluir is null or s.id <> p_excluir);
  if v_n >= p_min then return query select v_m, 'rede'::text, v_n; return; end if;

  return query select null::numeric, 'sem_historico'::text, coalesce(v_n, 0);
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) Avaliação de UMA saída (usada pela tela antes de gravar e pelo gatilho na gravação)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._estoque_avaliar_saida(
  p_cfg public.estoque_validacao_config, p_loja uuid, p_insumo uuid, p_tipo text,
  p_qtd numeric, p_saida_id uuid, p_qtd_anterior numeric
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_saldo numeric; v_delta numeric; v_med numeric; v_fonte text; v_n int;
  v_razao numeric; v_acima boolean; v_exige boolean; v_faixa numeric;
begin
  select quantidade into v_saldo from public.saldo_estoque
   where tenant_id = p_cfg.tenant_id and loja_id = p_loja and insumo_id = p_insumo;
  v_saldo := coalesce(v_saldo, 0);
  v_delta := p_qtd - coalesce(p_qtd_anterior, 0);          -- edição: só o que AUMENTOU consome saldo

  select m.mediana, m.fonte, m.amostras into v_med, v_fonte, v_n
    from public._estoque_mediana_saida(p_cfg.tenant_id, p_loja, p_insumo, p_tipo,
                                       p_cfg.janela_dias, p_cfg.min_amostras, p_saida_id) m;

  v_razao := case when v_med > 0 then round(p_qtd / v_med, 2) end;
  v_acima := v_delta > 0 and v_delta > greatest(v_saldo, 0) + 0.0005;
  v_exige := v_razao is not null and v_razao >= p_cfg.fator_aprovacao;
  if not v_exige and v_razao is not null then
    select max(f) into v_faixa from unnest(p_cfg.faixas_silenciosas) f where v_razao >= f;
  end if;

  return jsonb_build_object(
    'insumo_id', p_insumo, 'loja_id', p_loja, 'tipo', p_tipo,
    'quantidade', p_qtd, 'quantidade_anterior', p_qtd_anterior, 'delta', v_delta,
    'saldo', v_saldo, 'mediana', v_med, 'fonte_mediana', v_fonte, 'amostras', v_n,
    'razao', v_razao, 'acima_saldo', v_acima, 'exige_aprovacao', v_exige,
    'exige_justificativa', (v_acima and not v_exige), 'faixa_silenciosa', v_faixa
  );
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) GATILHO — a regra autoritativa (vale para tela, Portal e chamada direta à API)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.trg_validar_saida_estoque()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cfg   public.estoque_validacao_config;
  av    jsonb;
  v_aut public.estoque_autorizacoes;
  v_uid uuid := auth.uid();
  v_nome text;
  v_exige boolean; v_acima boolean;
  v_ant numeric;
begin
  -- Tenant sem a regra ligada (ex.: Sushi PN hoje): sai aqui e NADA muda.
  select * into cfg from public.estoque_validacao_config where tenant_id = new.tenant_id and ativo;
  if not found then return new; end if;

  if not (coalesce(new.tipo, '') = any (cfg.tipos_validados)) then return new; end if;   -- ajuste de inventário etc.
  if coalesce(new.motivo, '') like 'Distribuição #%' then return new; end if;            -- fluxo do CD (fora do escopo)

  if tg_op = 'UPDATE' then
    if new.quantidade <= old.quantidade then return new; end if;                          -- reduzir nunca é bloqueado
    v_ant := old.quantidade;
  end if;

  av := public._estoque_avaliar_saida(cfg, new.loja_id, new.insumo_id, new.tipo, new.quantidade,
                                      case when tg_op = 'UPDATE' then old.id end, v_ant);
  v_exige := (av->>'exige_aprovacao')::boolean;
  v_acima := (av->>'acima_saldo')::boolean;
  select nome into v_nome from public.usuarios where id = v_uid;

  if v_exige or v_acima then
    select * into v_aut
      from public.estoque_autorizacoes a
     where a.tenant_id = new.tenant_id and a.loja_id = new.loja_id and a.insumo_id = new.insumo_id
       and abs(a.quantidade - new.quantidade) < 0.0005
       and a.usado_em is null and a.expira_em > now()
       and (v_uid is null or a.operador_id = v_uid)
       and (not v_exige or a.aprovador_id is not null)
     order by (a.aprovador_id is not null) desc, a.criado_em desc
     limit 1
     for update;

    if not found then
      if v_exige then
        raise exception 'AIKO_VALIDACAO:APROVACAO|Saída de % é %× a mediana (%): precisa de aprovação de um supervisor.',
          new.quantidade, av->>'razao', av->>'mediana' using detail = av::text;
      else
        raise exception 'AIKO_VALIDACAO:JUSTIFICATIVA|Saída de % supera o saldo disponível (%): informe a justificativa.',
          new.quantidade, av->>'saldo' using detail = av::text;
      end if;
    end if;

    update public.estoque_autorizacoes set usado_em = now(), saida_id = new.id where id = v_aut.id;

    insert into public.estoque_excecoes (
      tenant_id, loja_id, insumo_id, saida_id, operacao, tipo_mov, regra, quantidade, quantidade_anterior,
      saldo_disponivel, mediana_ref, fonte_mediana, amostras, razao, justificativa,
      responsavel_id, responsavel_nome, aprovacao_id, aprovador_nome, status, data_movimento)
    values (
      new.tenant_id, new.loja_id, new.insumo_id, new.id, lower(tg_op), new.tipo,
      case when v_exige and v_acima then 'acima_saldo_e_fator' when v_exige then 'acima_fator' else 'acima_saldo' end,
      new.quantidade, v_ant, (av->>'saldo')::numeric, (av->>'mediana')::numeric, av->>'fonte_mediana',
      (av->>'amostras')::int, (av->>'razao')::numeric, v_aut.justificativa,
      coalesce(v_uid, v_aut.operador_id), coalesce(v_nome, v_aut.operador_nome), v_aut.id, v_aut.aprovador_nome,
      case when v_aut.aprovador_id is not null then 'aprovada' else 'pendente_revisao' end,
      new.criado_em);
  end if;

  -- Modo silencioso (3× / 5×): só registra, não avisa nem bloqueia.
  if av->>'faixa_silenciosa' is not null then
    insert into public.estoque_excecoes (
      tenant_id, loja_id, insumo_id, saida_id, operacao, tipo_mov, regra, faixa, quantidade, quantidade_anterior,
      saldo_disponivel, mediana_ref, fonte_mediana, amostras, razao, responsavel_id, responsavel_nome, status, data_movimento)
    values (
      new.tenant_id, new.loja_id, new.insumo_id, new.id, lower(tg_op), new.tipo, 'alerta_silencioso',
      (av->>'faixa_silenciosa')::numeric, new.quantidade, v_ant, (av->>'saldo')::numeric, (av->>'mediana')::numeric,
      av->>'fonte_mediana', (av->>'amostras')::int, (av->>'razao')::numeric, v_uid, v_nome, 'silencioso', new.criado_em);
  end if;

  return new;
end $$;

drop trigger if exists trg_validar_saida_estoque on public.saidas_estoque;
create trigger trg_validar_saida_estoque
  before insert or update of quantidade on public.saidas_estoque
  for each row execute function public.trg_validar_saida_estoque();

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) RPC: avaliar antes de gravar (a tela pergunta o que vai ser exigido)
--    p_itens: [{ loja_id, insumo_id, tipo, quantidade, saida_id? }]
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.avaliar_movimentos_estoque(p_itens jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant uuid := get_my_tenant_id();
  cfg public.estoque_validacao_config;
  it jsonb; v_out jsonb := '[]'::jsonb; v_ant numeric; v_sid uuid;
begin
  if v_tenant is null then raise exception 'usuário sem tenant'; end if;
  select * into cfg from public.estoque_validacao_config where tenant_id = v_tenant and ativo;
  if not found then return jsonb_build_object('ativo', false, 'itens', '[]'::jsonb); end if;

  for it in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) loop
    if not exists (select 1 from public.lojas l where l.id = (it->>'loja_id')::uuid and l.tenant_id = v_tenant) then
      raise exception 'loja fora do seu tenant';
    end if;
    if not (coalesce(it->>'tipo', '') = any (cfg.tipos_validados)) then
      v_out := v_out || jsonb_build_object('insumo_id', it->>'insumo_id', 'loja_id', it->>'loja_id', 'validado', false);
      continue;
    end if;
    v_sid := nullif(it->>'saida_id', '')::uuid; v_ant := null;
    if v_sid is not null then
      select quantidade into v_ant from public.saidas_estoque where id = v_sid and tenant_id = v_tenant;
    end if;
    v_out := v_out || (public._estoque_avaliar_saida(cfg, (it->>'loja_id')::uuid, (it->>'insumo_id')::uuid,
                         it->>'tipo', (it->>'quantidade')::numeric, v_sid, v_ant) || jsonb_build_object('validado', true));
  end loop;

  return jsonb_build_object('ativo', true, 'fator_aprovacao', cfg.fator_aprovacao, 'itens', v_out);
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8) RPC: o OPERADOR registra a justificativa (modelo B) — gera autorização de uso único
--    p_itens: [{ loja_id, insumo_id, tipo, quantidade, justificativa }]
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.registrar_justificativas_saida(p_itens jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid := get_my_tenant_id(); v_nome text;
  cfg public.estoque_validacao_config; it jsonb; v_id uuid; v_out jsonb := '[]'::jsonb; v_just text; v_saldo numeric;
begin
  if v_uid is null or v_tenant is null then raise exception 'login obrigatório'; end if;
  select * into cfg from public.estoque_validacao_config where tenant_id = v_tenant and ativo;
  if not found then raise exception 'validação de estoque não está ativa neste tenant'; end if;
  select nome into v_nome from public.usuarios where id = v_uid;

  for it in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) loop
    v_just := btrim(coalesce(it->>'justificativa', ''));
    if length(v_just) < 5 then raise exception 'Justificativa obrigatória (mínimo 5 caracteres).'; end if;
    if not exists (select 1 from public.lojas l where l.id = (it->>'loja_id')::uuid and l.tenant_id = v_tenant) then
      raise exception 'loja fora do seu tenant';
    end if;
    select quantidade into v_saldo from public.saldo_estoque
     where tenant_id = v_tenant and loja_id = (it->>'loja_id')::uuid and insumo_id = (it->>'insumo_id')::uuid;
    insert into public.estoque_autorizacoes (tenant_id, loja_id, insumo_id, tipo, quantidade, saldo_no_momento,
                                             operador_id, operador_nome, justificativa, expira_em)
    values (v_tenant, (it->>'loja_id')::uuid, (it->>'insumo_id')::uuid, it->>'tipo', (it->>'quantidade')::numeric,
            v_saldo, v_uid, v_nome, v_just, now() + make_interval(mins => cfg.validade_autorizacao_min))
    returning id into v_id;
    v_out := v_out || jsonb_build_object('insumo_id', it->>'insumo_id', 'loja_id', it->>'loja_id', 'autorizacao_id', v_id);
  end loop;
  return v_out;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9) RPC: o APROVADOR (login próprio) aprova (modelo A) — chamada com a sessão DO APROVADOR
--    p_itens: [{ loja_id, insumo_id, tipo, quantidade }] · p_operador = quem vai lançar
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.aprovar_movimentos_estoque(p_itens jsonb, p_justificativa text, p_operador uuid)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); u jsonb; v_tenant uuid; v_papel text; v_lojas jsonb; v_opnome text;
  cfg public.estoque_validacao_config; it jsonb; v_id uuid; v_out jsonb := '[]'::jsonb; v_just text; v_saldo numeric;
begin
  if v_uid is null then raise exception 'login do aprovador obrigatório'; end if;
  select to_jsonb(x) into u from public.usuarios x where x.id = v_uid;
  if u is null then raise exception 'aprovador sem cadastro de usuário'; end if;
  if (u->>'ativo') = 'false' then raise exception 'aprovador inativo'; end if;
  v_tenant := (u->>'tenant_id')::uuid;
  v_papel  := lower(coalesce(nullif(u->>'role', ''), u->>'perfil', ''));

  select * into cfg from public.estoque_validacao_config where tenant_id = v_tenant and ativo;
  if not found then raise exception 'validação de estoque não está ativa neste tenant'; end if;
  if not (v_papel = any (cfg.papeis_aprovadores)) then
    raise exception 'Este usuário (%) não tem permissão para aprovar.', v_papel;
  end if;

  select nome into v_opnome from public.usuarios where id = p_operador and tenant_id = v_tenant;
  if not found then raise exception 'operador não pertence ao mesmo tenant do aprovador'; end if;

  v_just := btrim(coalesce(p_justificativa, ''));
  if length(v_just) < 5 then raise exception 'Justificativa obrigatória (mínimo 5 caracteres).'; end if;

  v_lojas := u->'lojas_acesso';
  for it in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb)) loop
    if not exists (select 1 from public.lojas l where l.id = (it->>'loja_id')::uuid and l.tenant_id = v_tenant) then
      raise exception 'loja fora do tenant do aprovador';
    end if;
    if v_papel <> 'admin' and jsonb_typeof(v_lojas) = 'array' and jsonb_array_length(v_lojas) > 0
       and not (v_lojas ? (it->>'loja_id')) then
      raise exception 'O aprovador não tem acesso a esta loja.';
    end if;
    select quantidade into v_saldo from public.saldo_estoque
     where tenant_id = v_tenant and loja_id = (it->>'loja_id')::uuid and insumo_id = (it->>'insumo_id')::uuid;
    insert into public.estoque_autorizacoes (tenant_id, loja_id, insumo_id, tipo, quantidade, saldo_no_momento,
                                             operador_id, operador_nome, justificativa,
                                             aprovador_id, aprovador_nome, aprovador_papel, autoaprovacao, expira_em)
    values (v_tenant, (it->>'loja_id')::uuid, (it->>'insumo_id')::uuid, it->>'tipo', (it->>'quantidade')::numeric,
            v_saldo, p_operador, v_opnome, v_just, v_uid, u->>'nome', v_papel, (p_operador = v_uid),
            now() + make_interval(mins => cfg.validade_autorizacao_min))
    returning id into v_id;
    v_out := v_out || jsonb_build_object('insumo_id', it->>'insumo_id', 'loja_id', it->>'loja_id', 'autorizacao_id', v_id);
  end loop;
  return v_out;
end $$;

-- Permissões das funções: só usuários logados; as internas (_…) e o gatilho não são chamáveis pela API.
revoke all on function public._estoque_mediana_saida(uuid, uuid, uuid, text, int, int, uuid) from public, anon, authenticated;
revoke all on function public._estoque_avaliar_saida(public.estoque_validacao_config, uuid, uuid, text, numeric, uuid, numeric) from public, anon, authenticated;
revoke all on function public.trg_validar_saida_estoque() from public, anon, authenticated;
revoke all on function public.avaliar_movimentos_estoque(jsonb) from public, anon;
revoke all on function public.registrar_justificativas_saida(jsonb) from public, anon;
revoke all on function public.aprovar_movimentos_estoque(jsonb, text, uuid) from public, anon;
grant execute on function public.avaliar_movimentos_estoque(jsonb) to authenticated;
grant execute on function public.registrar_justificativas_saida(jsonb) to authenticated;
grant execute on function public.aprovar_movimentos_estoque(jsonb, text, uuid) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 10) Ativação: SOMENTE o tenant de testes. Nenhum outro tenant recebe linha.
-- ─────────────────────────────────────────────────────────────────────────────
insert into public.estoque_validacao_config (tenant_id, ativo)
values ('00000000-0000-0000-0000-000000000001', true)
on conflict (tenant_id) do update set ativo = true, atualizado_em = now();

-- Conferência (aparece no resultado): só 1 tenant ativo, e ele é o de testes.
select tenant_id, ativo, fator_aprovacao, faixas_silenciosas, papeis_aprovadores
  from public.estoque_validacao_config;

commit;
