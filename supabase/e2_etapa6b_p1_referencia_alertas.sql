-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 6b · PARTE 1 — REFERÊNCIA CENTRAL DE CUSTO + ALERTA DE CUSTO SUSPEITO (informativo)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que faz:
--  A) Parâmetros configuráveis por empresa (padrão: 120 dias, mínimo 3 compras, 30%, 1/3–3×,
--     margem 10% das 3 últimas compras, instabilidade ≥ 2,5 nas últimas 5).
--  B) UMA função central de referência de custo: public.referencia_custo(empresa, loja, insumo, data).
--     Nível atual: insumo × loja (compras NF-e + manual da própria loja). R3/R4 e Compras vão
--     ACRESCENTAR níveis (produto comercial + fornecedor + embalagem) NESTA MESMA função.
--     Toda referência hoje é "legada, não validada" (o conceito de compra validada nasce na R3/R4).
--  C) Avaliação do alerta (Regra B aprovada em 11/12/2026, com níveis de gravidade):
--       elevado    = custo médio abaixo de 1/3 ou acima de 3× da mediana — SEMPRE (mesmo com estoque
--                    anterior ou explicação pelas últimas compras)
--       moderado   = desvio ≥ 30% da mediana, estoque coberto pelo período E (histórico instável OU
--                    não acompanha as 3 últimas compras normais)
--       explicado  = desvio ≥ 30%, mas explicado por estoque anterior ou pelas últimas compras
--                    (não aparece como alerta; fica disponível para consulta)
--       sem_alerta = desvio < 30%  ·  sem_referencia = menos de 3 compras no período (estado próprio)
--       nao_avaliado = sem custo médio na loja, ou processado (custo vem da ficha)
--  D) Fila (gatilho só marca quando o custo médio muda) + rotina a cada 5 min + conferência noturna
--     (03:15 Manaus). As TELAS SÓ LEEM o resultado.
--  E) Propagação: visão custo_teorico_alertas — para cada processado × loja, os alertas dos
--     ingredientes crus (inclusive dentro de receitas intermediárias, com o "via").
-- O que NÃO faz: NÃO altera custo médio oficial, custo teórico, quantidades, valores de estoque,
-- preço de cadastro, fichas nem histórico. Nenhum bloqueio, nenhuma correção automática.
-- Sem retroativo. Não mexe nas funções/rotinas da E2.6a nem na recalc-custo-medio.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── PRÉ-REQUISITOS (se faltar qualquer um, NADA é instalado: a transação inteira é desfeita) ──
do $$
declare v_falta text[] := '{}';
begin
  if to_regclass('cron.job') is null then v_falta := v_falta || 'extensão pg_cron'::text; end if;
  if to_regprocedure('public.get_my_tenant_id()') is null then v_falta := v_falta || 'função get_my_tenant_id()'::text; end if;
  -- E2.6a (custo teórico) instalada e com as rotinas ativas
  if to_regclass('public.custo_teorico') is null then v_falta := v_falta || 'E2.6a: tabela custo_teorico'::text; end if;
  if to_regprocedure('public.processar_custo_teorico(uuid,integer)') is null then v_falta := v_falta || 'E2.6a: processar_custo_teorico'::text; end if;
  if to_regprocedure('public.trg_ct_somente_anexar()') is null then v_falta := v_falta || 'E2.6a: trg_ct_somente_anexar'::text; end if;
  if to_regclass('cron.job') is not null and (select count(*) from cron.job
       where jobname in ('custo-teorico-fila', 'custo-teorico-conferencia') and active) < 2 then
    v_falta := v_falta || 'E2.6a: rotinas custo-teorico-fila/conferencia ativas'::text;
  end if;
  if to_regclass('public.custo_teorico') is not null and (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'custo_teorico' and column_name in ('consumo_por_kg', 'composicao')) < 2 then
    v_falta := v_falta || 'E2.6a: colunas consumo_por_kg/composicao'::text;
  end if;
  -- colunas usadas pela referência de custo e pela avaliação
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'entradas_estoque'
       and column_name in ('tenant_id', 'loja_id', 'insumo_id', 'quantidade', 'custo_unitario', 'tipo', 'criado_em')) < 7 then
    v_falta := v_falta || 'colunas de entradas_estoque'::text;
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'saldo_estoque'
       and column_name in ('tenant_id', 'loja_id', 'insumo_id', 'quantidade', 'custo_medio')) < 5 then
    v_falta := v_falta || 'colunas de saldo_estoque'::text;
  end if;
  if array_length(v_falta, 1) > 0 then
    raise exception 'E2.6b parte 1 NÃO instalada — pré-requisitos ausentes: %', array_to_string(v_falta, '; ');
  end if;
end $$;

-- ── Controle de implantação (vale para todas as etapas daqui em diante) ─────────────────────
-- Cada etapa registra aqui quando foi instalada e quando foi validada; a etapa seguinte CONFERE
-- este registro e se recusa a instalar se a anterior não estiver instalada E validada.
-- Tabela técnica: invisível para o app (RLS sem política, sem permissão).
create table if not exists public.implantacao_etapas (
  etapa        text primary key,
  instalada_em timestamptz,
  validada_em  timestamptz,
  detalhe      jsonb not null default '{}'::jsonb
);
alter table public.implantacao_etapas enable row level security;
revoke all on public.implantacao_etapas from public, anon, authenticated;

-- ── 0) Índice de apoio (só acelera leitura; se já existir, não faz nada) ────────────────────
create index if not exists idx_entradas_estoque_cmv on public.entradas_estoque (tenant_id, loja_id, insumo_id, criado_em);

-- ── A) Parâmetros ───────────────────────────────────────────────────────────────────────────
create table if not exists public.custo_referencia_parametros (
  tenant_id     uuid primary key,
  parametros    jsonb not null default '{}'::jsonb,   -- só as chaves que diferem do padrão
  atualizado_em timestamptz not null default now(),
  observacao    text
);

create or replace function public._cr_parametros(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'dias', 120, 'minimo_compras', 3, 'desvio_moderado', 0.30, 'fator_elevado', 3,
           'margem_recentes', 0.10, 'n_recentes', 3, 'n_instabilidade', 5, 'razao_instavel', 2.5,
           'tipos_compra', jsonb_build_array('nfe', 'manual'))
         || coalesce((select p.parametros from public.custo_referencia_parametros p where p.tenant_id = p_tenant), '{}'::jsonb)
$$;

-- ── B) FUNÇÃO CENTRAL DE REFERÊNCIA DE CUSTO ────────────────────────────────────────────────
-- Devolve a referência de compras de um insumo numa loja, na mesma unidade de estoque
-- (custo_unitario das entradas já vem convertido). Cada uso decide o que fazer com a situação:
-- o recebimento (R3/R4) ignora referência 'instavel'; o alerta usa 'instavel' como motivo.
create or replace function public.referencia_custo(p_tenant uuid, p_loja uuid, p_insumo uuid,
                                                   p_data timestamptz default null, p_param jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_p     jsonb := coalesce(p_param, public._cr_parametros(p_tenant));
  v_ate   timestamptz := coalesce(p_data, now());
  v_dias  int     := (v_p->>'dias')::int;
  v_min   int     := (v_p->>'minimo_compras')::int;
  v_fator numeric := (v_p->>'fator_elevado')::numeric;
  v_nrec  int     := (v_p->>'n_recentes')::int;
  v_ninst int     := (v_p->>'n_instabilidade')::int;
  v_rinst numeric := (v_p->>'razao_instavel')::numeric;
  v_tipos text[]  := array(select jsonb_array_elements_text(v_p->'tipos_compra'));
  v_n int; v_qtd numeric; v_med numeric; v_prim timestamptz; v_ult timestamptz; v_orig jsonb;
  v_fmin numeric; v_fmax numeric; v_nfora int; v_rmin numeric; v_rmax numeric; v_razao numeric; v_sit text;
begin
  with c as (
    select e.id, e.tipo, e.quantidade, e.custo_unitario, e.criado_em
      from public.entradas_estoque e
     where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = p_insumo
       and e.criado_em > v_ate - make_interval(days => v_dias) and e.criado_em <= v_ate
       and e.quantidade > 0 and e.custo_unitario > 0 and e.tipo = any (v_tipos)
  ), agg as (
    select count(*)::int as n, sum(quantidade) as q,
           (percentile_cont(0.5) within group (order by custo_unitario))::numeric as med,
           min(criado_em) as prim, max(criado_em) as ult
      from c
  ), norm as (
    select c.* from c, agg where c.custo_unitario between agg.med / v_fator and agg.med * v_fator
  ), rec as (
    select n.custo_unitario from norm n order by n.criado_em desc, n.id desc limit v_nrec
  ), ultc as (
    select x.custo_unitario from c x order by x.criado_em desc, x.id desc limit v_ninst
  )
  select agg.n, agg.q, agg.med, agg.prim, agg.ult,
         (select coalesce(jsonb_object_agg(o.tipo, o.n), '{}'::jsonb) from (select tipo, count(*) as n from c group by tipo) o),
         (select min(custo_unitario) from norm), (select max(custo_unitario) from norm),
         agg.n - (select count(*)::int from norm),
         (select min(custo_unitario) from rec), (select max(custo_unitario) from rec),
         (select case when count(*) >= 2 then max(custo_unitario) / nullif(min(custo_unitario), 0) end from ultc)
    into v_n, v_qtd, v_med, v_prim, v_ult, v_orig, v_fmin, v_fmax, v_nfora, v_rmin, v_rmax, v_razao
    from agg;

  v_sit := case when coalesce(v_n, 0) < v_min then 'sem_referencia'
                when coalesce(v_razao, 0) >= v_rinst then 'instavel'
                else 'valida' end;

  return jsonb_build_object(
    'nivel', 'insumo_loja', 'situacao', v_sit, 'validacao', 'legada_nao_validada',
    'n_compras', coalesce(v_n, 0), 'qtd_comprada', v_qtd, 'mediana', round(v_med, 6),
    'faixa_min', v_fmin, 'faixa_max', v_fmax, 'fora_do_padrao', coalesce(v_nfora, 0),
    'recentes_min', v_rmin, 'recentes_max', v_rmax, 'razao_instabilidade', round(v_razao, 4),
    'primeira_compra', v_prim, 'ultima_compra', v_ult, 'origem', coalesce(v_orig, '{}'::jsonb),
    'periodo_dias', v_dias, 'ate', v_ate, 'parametros', v_p);
end $$;

-- ── C) Avaliação do alerta de UM insumo numa loja (só lê) ───────────────────────────────────
create or replace function public._ca_avaliar(p_tenant uuid, p_loja uuid, p_insumo uuid, p_param jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_p    jsonb := coalesce(p_param, public._cr_parametros(p_tenant));
  v_dmod numeric := (v_p->>'desvio_moderado')::numeric;
  v_fat  numeric := (v_p->>'fator_elevado')::numeric;
  v_marg numeric := (v_p->>'margem_recentes')::numeric;
  v_cm numeric; v_q numeric; v_r jsonb; v_med numeric; v_desv numeric; v_rmin numeric; v_rmax numeric;
  v_elev boolean; v_cob boolean; v_bate boolean; v_inst boolean; v_nivel text; v_mot text[] := '{}';
begin
  select s.custo_medio, s.quantidade into v_cm, v_q
    from public.saldo_estoque s where s.tenant_id = p_tenant and s.loja_id = p_loja and s.insumo_id = p_insumo;

  if coalesce(v_cm, 0) <= 0 then
    return jsonb_build_object('nivel', 'nao_avaliado', 'custo_avaliado', v_cm, 'quantidade_avaliada', v_q,
                              'motivos', jsonb_build_array('Sem custo médio nesta loja'));
  end if;
  if exists (select 1 from public.fichas_tecnicas f where f.tenant_id = p_tenant and f.insumo_vinculado_id = p_insumo) then
    return jsonb_build_object('nivel', 'nao_avaliado', 'custo_avaliado', v_cm, 'quantidade_avaliada', v_q,
                              'motivos', jsonb_build_array('Processado: o custo vem da ficha técnica (custo teórico)'));
  end if;

  v_r := public.referencia_custo(p_tenant, p_loja, p_insumo, now(), v_p);
  if v_r->>'situacao' = 'sem_referencia' then
    return jsonb_build_object('nivel', 'sem_referencia', 'custo_avaliado', v_cm, 'quantidade_avaliada', v_q, 'referencia', v_r,
      'motivos', jsonb_build_array(format('Sem referência confiável: %s compra(s) nos últimos %s dias (mínimo %s)',
                                          v_r->>'n_compras', v_p->>'dias', v_p->>'minimo_compras')));
  end if;

  v_med  := (v_r->>'mediana')::numeric;
  v_rmin := (v_r->>'recentes_min')::numeric;
  v_rmax := (v_r->>'recentes_max')::numeric;
  v_desv := v_cm / v_med - 1;
  v_elev := v_cm < v_med / v_fat or v_cm > v_med * v_fat;
  v_cob  := coalesce(v_q, 0) <= 0 or coalesce((v_r->>'qtd_comprada')::numeric, 0) >= v_q;
  v_bate := v_rmin is not null and v_cm between v_rmin * (1 - v_marg) and v_rmax * (1 + v_marg);
  v_inst := v_r->>'situacao' = 'instavel';

  if v_elev then
    v_nivel := 'elevado';
    v_mot := v_mot || format('Custo médio R$ %s × mediana das compras R$ %s: fora da faixa de 1/3 a 3× (suspeita elevada)',
                             round(v_cm, 2), round(v_med, 2));
  elsif abs(v_desv) >= v_dmod and v_cob and (v_inst or not v_bate) then
    v_nivel := 'moderado';
    v_mot := v_mot || format('Custo médio R$ %s está %s%% %s da mediana das compras (R$ %s); limite %s%%',
                             round(v_cm, 2), round(abs(v_desv) * 100), case when v_desv > 0 then 'acima' else 'abaixo' end,
                             round(v_med, 2), round(v_dmod * 100));
  elsif abs(v_desv) >= v_dmod then
    v_nivel := 'explicado';
    v_mot := v_mot || format('Custo médio R$ %s está %s%% %s da mediana (R$ %s), mas há explicação provável',
                             round(v_cm, 2), round(abs(v_desv) * 100), case when v_desv > 0 then 'acima' else 'abaixo' end,
                             round(v_med, 2));
  else
    v_nivel := 'sem_alerta';
  end if;

  if v_inst then
    v_mot := v_mot || format('Histórico instável: nas últimas %s compras o maior preço é %s× o menor',
                             v_p->>'n_instabilidade', round((v_r->>'razao_instabilidade')::numeric, 2));
  end if;
  if not v_cob then
    v_mot := v_mot || 'Parte do estoque atual foi comprada antes do período analisado (pode explicar a diferença)'::text;
  end if;
  if v_bate and v_nivel in ('explicado', 'elevado') then
    v_mot := v_mot || 'O custo médio acompanha as últimas compras (variação recente de preço)'::text;
  end if;

  return jsonb_build_object('nivel', v_nivel, 'desvio', round(v_desv, 6), 'custo_avaliado', v_cm, 'quantidade_avaliada', v_q,
                            'estoque_coberto', v_cob, 'acompanha_recentes', v_bate, 'motivos', to_jsonb(v_mot), 'referencia', v_r);
end $$;

-- ── D) Tabelas de resultado (atual + histórico só-anexar), fila e execuções ────────────────
create table if not exists public.custo_alerta (
  tenant_id            uuid not null,
  loja_id              uuid not null,
  insumo_id            uuid not null,
  nivel                text not null check (nivel in ('elevado', 'moderado', 'explicado', 'sem_alerta', 'sem_referencia', 'nao_avaliado')),
  desvio               numeric,
  custo_avaliado       numeric,
  quantidade_avaliada  numeric,
  mediana              numeric,
  faixa_min            numeric,
  faixa_max            numeric,
  recentes_min         numeric,
  recentes_max         numeric,
  n_compras            int,
  situacao_referencia  text,          -- valida | instavel | sem_referencia
  validacao_referencia text,          -- legada_nao_validada (até a R3/R4)
  motivos              text[] not null default '{}',
  referencia           jsonb,         -- resultado completo da função central (origem, período, parâmetros)
  avaliado_em          timestamptz not null default now(),   -- última avaliação
  alterado_em          timestamptz not null default now(),   -- última vez que o nível/motivo mudou
  motivo_avaliacao     text,
  primary key (tenant_id, loja_id, insumo_id)
);

create table if not exists public.custo_alerta_historico (
  id                   uuid primary key default gen_random_uuid(),
  seq                  bigint generated always as identity,
  tenant_id            uuid not null,
  loja_id              uuid not null,
  insumo_id            uuid not null,
  nivel                text not null,
  desvio               numeric,
  custo_avaliado       numeric,
  mediana              numeric,
  situacao_referencia  text,
  motivos              text[] not null default '{}',
  referencia           jsonb,
  motivo_avaliacao     text,
  vigente_desde        timestamptz not null default now()
);
create index if not exists custo_alerta_hist_idx on public.custo_alerta_historico (tenant_id, loja_id, insumo_id, seq desc);

create table if not exists public.custo_alerta_fila (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  loja_id           uuid not null,
  insumo_id         uuid not null,
  motivo            text not null,
  desde             timestamptz not null default now(),
  geracao           bigint not null default 1,
  tentativas        int not null default 0,
  proxima_tentativa timestamptz not null default now(),
  ultimo_erro       text,
  constraint custo_alerta_fila_uk unique (tenant_id, loja_id, insumo_id)
);
create index if not exists custo_alerta_fila_prox_idx on public.custo_alerta_fila (proxima_tentativa);

create table if not exists public.custo_alerta_execucoes (
  id         bigint generated always as identity primary key,
  modo       text not null check (modo in ('fila', 'verificacao', 'instalacao')),
  tenant_id  uuid,
  inicio     timestamptz not null,
  fim        timestamptz not null,
  duracao_ms int not null,
  itens      int not null default 0,
  alterados  int not null default 0,
  falhas     int not null default 0,
  detalhe    jsonb
);

drop trigger if exists trg_ca_hist_imutavel on public.custo_alerta_historico;
create trigger trg_ca_hist_imutavel before update or delete on public.custo_alerta_historico
  for each row execute function public.trg_ct_somente_anexar();

-- RLS: app só LÊ o da própria empresa; ninguém grava pela API
do $$
declare t text;
begin
  foreach t in array array['custo_alerta', 'custo_alerta_historico', 'custo_alerta_fila',
                           'custo_alerta_execucoes', 'custo_referencia_parametros'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_select on public.%I', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    if t <> 'custo_alerta_execucoes' then
      execute format('create policy tenant_select on public.%I for select using (tenant_id = (select get_my_tenant_id()))', t);
      execute format('grant select on public.%I to authenticated', t);
    end if;
  end loop;
end $$;

-- grava o resultado (atual + histórico quando o nível ou os motivos mudam). NUNCA toca saldo/insumos.
create or replace function public._ca_gravar(p_tenant uuid, p_loja uuid, p_insumo uuid, p_res jsonb, p_motivo text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_mot text[]; v_ref jsonb := p_res->'referencia'; v_mudou boolean;
  o_existe boolean; o_nivel text; o_mot text[];
begin
  select coalesce(array_agg(x), '{}') into v_mot from jsonb_array_elements_text(coalesce(p_res->'motivos', '[]'::jsonb)) x;
  select true, a.nivel, a.motivos into o_existe, o_nivel, o_mot
    from public.custo_alerta a where a.tenant_id = p_tenant and a.loja_id = p_loja and a.insumo_id = p_insumo;
  v_mudou := not coalesce(o_existe, false) or o_nivel is distinct from (p_res->>'nivel') or o_mot is distinct from v_mot;

  insert into public.custo_alerta as a (
    tenant_id, loja_id, insumo_id, nivel, desvio, custo_avaliado, quantidade_avaliada, mediana, faixa_min, faixa_max,
    recentes_min, recentes_max, n_compras, situacao_referencia, validacao_referencia, motivos, referencia,
    avaliado_em, alterado_em, motivo_avaliacao)
  values (
    p_tenant, p_loja, p_insumo, p_res->>'nivel', (p_res->>'desvio')::numeric, (p_res->>'custo_avaliado')::numeric,
    (p_res->>'quantidade_avaliada')::numeric, (v_ref->>'mediana')::numeric, (v_ref->>'faixa_min')::numeric,
    (v_ref->>'faixa_max')::numeric, (v_ref->>'recentes_min')::numeric, (v_ref->>'recentes_max')::numeric,
    (v_ref->>'n_compras')::int, v_ref->>'situacao', v_ref->>'validacao', v_mot, v_ref, now(), now(), left(p_motivo, 200))
  on conflict (tenant_id, loja_id, insumo_id) do update set
    nivel = excluded.nivel, desvio = excluded.desvio, custo_avaliado = excluded.custo_avaliado,
    quantidade_avaliada = excluded.quantidade_avaliada, mediana = excluded.mediana, faixa_min = excluded.faixa_min,
    faixa_max = excluded.faixa_max, recentes_min = excluded.recentes_min, recentes_max = excluded.recentes_max,
    n_compras = excluded.n_compras, situacao_referencia = excluded.situacao_referencia,
    validacao_referencia = excluded.validacao_referencia, motivos = excluded.motivos, referencia = excluded.referencia,
    avaliado_em = now(),
    alterado_em = case when v_mudou then now() else a.alterado_em end,
    motivo_avaliacao = case when v_mudou then excluded.motivo_avaliacao else a.motivo_avaliacao end;

  if v_mudou then
    insert into public.custo_alerta_historico (tenant_id, loja_id, insumo_id, nivel, desvio, custo_avaliado, mediana,
                                               situacao_referencia, motivos, referencia, motivo_avaliacao)
    values (p_tenant, p_loja, p_insumo, p_res->>'nivel', (p_res->>'desvio')::numeric, (p_res->>'custo_avaliado')::numeric,
            (v_ref->>'mediana')::numeric, v_ref->>'situacao', v_mot, v_ref, left(p_motivo, 200));
  end if;
  return v_mudou;
end $$;

-- ── E) Marcação de pendência: custo médio mudou (1 vez por comando; à prova de falha) ──────
create or replace function public.trg_ca_saldo()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if TG_OP = 'INSERT' then
      insert into public.custo_alerta_fila as q (tenant_id, loja_id, insumo_id, motivo)
      select distinct n.tenant_id, n.loja_id, n.insumo_id, 'custo médio mudou'
        from novo n where coalesce(n.custo_medio, 0) > 0 and n.loja_id is not null
      on conflict (tenant_id, loja_id, insumo_id)
      do update set geracao = q.geracao + 1, tentativas = 0, proxima_tentativa = now(), ultimo_erro = null;
    else
      insert into public.custo_alerta_fila as q (tenant_id, loja_id, insumo_id, motivo)
      select distinct n.tenant_id, n.loja_id, n.insumo_id, 'custo médio mudou'
        from novo n
        join velho o on o.tenant_id = n.tenant_id and o.loja_id = n.loja_id and o.insumo_id = n.insumo_id
       where o.custo_medio is distinct from n.custo_medio and n.loja_id is not null
      on conflict (tenant_id, loja_id, insumo_id)
      do update set geracao = q.geracao + 1, tentativas = 0, proxima_tentativa = now(), ultimo_erro = null;
    end if;
  exception when others then
    raise warning 'alerta de custo: pendência não registrada (a conferência da madrugada corrige): %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists trg_ca_saldo_ins on public.saldo_estoque;
create trigger trg_ca_saldo_ins after insert on public.saldo_estoque
  referencing new table as novo for each statement execute function public.trg_ca_saldo();
drop trigger if exists trg_ca_saldo_upd on public.saldo_estoque;
create trigger trg_ca_saldo_upd after update on public.saldo_estoque
  referencing old table as velho new table as novo for each statement execute function public.trg_ca_saldo();

-- ── F) Rotinas: FILA (a cada 5 min) e CONFERÊNCIA (madrugada) ───────────────────────────────
create or replace function public.processar_custo_alertas(p_tenant uuid default null, p_limite int default 1000)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ini timestamptz := clock_timestamp(); r record; v_res jsonb; v_par jsonb; v_par_t uuid;
  v_itens int := 0; v_alt int := 0; v_falhas int := 0; v_det jsonb := '[]'::jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtext('aiko_custo_alerta')) then
    return jsonb_build_object('status', 'ocupado');
  end if;
  for r in select * from public.custo_alerta_fila q
            where q.proxima_tentativa <= now() and (p_tenant is null or q.tenant_id = p_tenant)
            order by q.tenant_id, q.desde limit greatest(coalesce(p_limite, 1000), 1) loop
    v_itens := v_itens + 1;
    begin
      if v_par_t is distinct from r.tenant_id then v_par := public._cr_parametros(r.tenant_id); v_par_t := r.tenant_id; end if;
      v_res := public._ca_avaliar(r.tenant_id, r.loja_id, r.insumo_id, v_par);
      if v_res->>'nivel' = 'nao_avaliado'
         and not exists (select 1 from public.custo_alerta a where a.tenant_id = r.tenant_id and a.loja_id = r.loja_id and a.insumo_id = r.insumo_id) then
        null;                                       -- processado / sem custo e nunca avaliado: não cria linha
      elsif public._ca_gravar(r.tenant_id, r.loja_id, r.insumo_id, v_res, r.motivo) then
        v_alt := v_alt + 1;
      end if;
      delete from public.custo_alerta_fila where id = r.id and geracao = r.geracao;
    exception when others then
      v_falhas := v_falhas + 1;
      update public.custo_alerta_fila
         set tentativas = tentativas + 1, ultimo_erro = left(sqlerrm, 500),
             proxima_tentativa = now() + least(interval '6 hours', interval '5 minutes' * power(2, tentativas))
       where id = r.id;
      if jsonb_array_length(v_det) < 50 then
        v_det := v_det || jsonb_build_array(jsonb_build_object('tenant_id', r.tenant_id, 'loja_id', r.loja_id,
                                                               'insumo_id', r.insumo_id, 'erro', left(sqlerrm, 300)));
      end if;
    end;
  end loop;
  if v_itens > 0 then
    insert into public.custo_alerta_execucoes (modo, tenant_id, inicio, fim, duracao_ms, itens, alterados, falhas, detalhe)
    values ('fila', p_tenant, v_ini, clock_timestamp(), (extract(epoch from clock_timestamp() - v_ini) * 1000)::int,
            v_itens, v_alt, v_falhas, case when jsonb_array_length(v_det) > 0 then jsonb_build_object('falhas', v_det) end);
  end if;
  return jsonb_build_object('status', 'ok', 'itens', v_itens, 'alterados', v_alt, 'falhas', v_falhas,
                            'ms', (extract(epoch from clock_timestamp() - v_ini) * 1000)::int);
end $$;

-- conferência: reavalia TODOS os insumos com custo (o período de 120 dias "anda" todo dia)
create or replace function public.verificar_custo_alertas(p_tenant uuid default null, p_modo text default 'verificacao')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_ini timestamptz := clock_timestamp(); r record; v_res jsonb; v_par jsonb; v_par_t uuid;
  v_itens int := 0; v_alt int := 0; v_falhas int := 0; v_det jsonb := '[]'::jsonb;
begin
  if p_modo not in ('verificacao', 'instalacao') then raise exception 'Modo inválido: %', p_modo; end if;
  perform pg_advisory_xact_lock(hashtext('aiko_custo_alerta'));
  for r in select s.tenant_id, s.loja_id, s.insumo_id from public.saldo_estoque s
            where (p_tenant is null or s.tenant_id = p_tenant) and s.loja_id is not null and s.custo_medio > 0
              and not exists (select 1 from public.fichas_tecnicas f where f.tenant_id = s.tenant_id and f.insumo_vinculado_id = s.insumo_id)
           union
           select a.tenant_id, a.loja_id, a.insumo_id from public.custo_alerta a
            where (p_tenant is null or a.tenant_id = p_tenant)
           order by 1 loop
    v_itens := v_itens + 1;
    begin
      if v_par_t is distinct from r.tenant_id then v_par := public._cr_parametros(r.tenant_id); v_par_t := r.tenant_id; end if;
      v_res := public._ca_avaliar(r.tenant_id, r.loja_id, r.insumo_id, v_par);
      if public._ca_gravar(r.tenant_id, r.loja_id, r.insumo_id, v_res,
                           case when p_modo = 'instalacao' then 'instalacao' else 'conferencia_noturna' end) then
        v_alt := v_alt + 1;
      end if;
    exception when others then
      v_falhas := v_falhas + 1;
      if jsonb_array_length(v_det) < 50 then
        v_det := v_det || jsonb_build_array(jsonb_build_object('tenant_id', r.tenant_id, 'loja_id', r.loja_id,
                                                               'insumo_id', r.insumo_id, 'erro', left(sqlerrm, 300)));
      end if;
    end;
  end loop;
  delete from public.custo_alerta_execucoes where inicio < now() - interval '90 days';
  insert into public.custo_alerta_execucoes (modo, tenant_id, inicio, fim, duracao_ms, itens, alterados, falhas, detalhe)
  values (p_modo, p_tenant, v_ini, clock_timestamp(), (extract(epoch from clock_timestamp() - v_ini) * 1000)::int,
          v_itens, v_alt, v_falhas, jsonb_build_object('falhas', v_det,
            'fila_com_falha', (select count(*) from public.custo_alerta_fila where tentativas > 0 and (p_tenant is null or tenant_id = p_tenant))));
  return jsonb_build_object('status', 'ok', 'itens', v_itens, 'alterados', v_alt, 'falhas', v_falhas,
                            'ms', (extract(epoch from clock_timestamp() - v_ini) * 1000)::int);
end $$;

-- ── G) Propagação: alertas dos ingredientes de cada processado × loja (as telas só leem) ────
-- Usa o consumo explodido até o insumo cru (consumo_por_kg do custo teórico) → pega também o que
-- está dentro de receitas intermediárias; "via" = a receita intermediária onde o ingrediente está.
create or replace view public.custo_teorico_alertas
with (security_invoker = true) as
select c.tenant_id, c.loja_id, c.ficha_id, c.insumo_id,
       case when bool_or(a.nivel = 'elevado') then 'elevado'
            when bool_or(a.nivel = 'moderado') then 'moderado'
            else 'sem_alerta' end                                                       as nivel_alerta,
       count(*) filter (where a.nivel in ('elevado', 'moderado'))::int                  as qtd_alertas,
       coalesce(jsonb_agg(jsonb_build_object(
                  'insumo_id', a.insumo_id, 'insumo', i.nome, 'nivel', a.nivel, 'desvio', a.desvio,
                  'custo_avaliado', a.custo_avaliado, 'mediana', a.mediana, 'faixa_min', a.faixa_min,
                  'faixa_max', a.faixa_max, 'n_compras', a.n_compras, 'situacao_referencia', a.situacao_referencia,
                  'validacao_referencia', a.validacao_referencia, 'motivos', to_jsonb(a.motivos),
                  'avaliado_em', a.avaliado_em, 'via', v.via)
                order by case a.nivel when 'elevado' then 1 when 'moderado' then 2 else 3 end, i.nome)
         filter (where a.nivel in ('elevado', 'moderado', 'explicado')), '[]'::jsonb)   as alertas,
       max(a.avaliado_em)                                                               as avaliado_em
  from public.custo_teorico c
  cross join lateral jsonb_object_keys(c.consumo_por_kg) k(insumo_txt)
  join public.custo_alerta a on a.tenant_id = c.tenant_id and a.loja_id = c.loja_id and a.insumo_id = k.insumo_txt::uuid
  join public.insumos i on i.id = a.insumo_id
  left join lateral (
    select case
             when exists (select 1 from jsonb_array_elements(c.composicao) x
                           where x->>'insumo_id' = k.insumo_txt and x->>'origem' = 'custo_medio_loja') then null
             else (select string_agg(distinct x->>'nome', ', ')
                     from jsonb_array_elements(c.composicao) x
                     join public.custo_teorico s on s.tenant_id = c.tenant_id and s.loja_id = c.loja_id
                                                and s.ficha_id = (x->>'sub_ficha_id')::uuid
                    where x->>'sub_ficha_id' is not null and s.consumo_por_kg ? k.insumo_txt)
           end as via) v on true
 group by c.tenant_id, c.loja_id, c.ficha_id, c.insumo_id;

-- ── Permissões: rotinas internas fechadas; app só lê ────────────────────────────────────────
revoke all on function public._cr_parametros(uuid)                                     from public, anon, authenticated;
revoke all on function public.referencia_custo(uuid, uuid, uuid, timestamptz, jsonb)   from public, anon, authenticated;
revoke all on function public._ca_avaliar(uuid, uuid, uuid, jsonb)                     from public, anon, authenticated;
revoke all on function public._ca_gravar(uuid, uuid, uuid, jsonb, text)                from public, anon, authenticated;
revoke all on function public.trg_ca_saldo()                                           from public, anon, authenticated;
revoke all on function public.processar_custo_alertas(uuid, int)                       from public, anon, authenticated;
revoke all on function public.verificar_custo_alertas(uuid, text)                      from public, anon, authenticated;
revoke all on public.custo_teorico_alertas from public, anon, authenticated;
grant select on public.custo_teorico_alertas to authenticated;

-- ── H) Primeira avaliação + agendamentos (não mexe nos existentes) ──────────────────────────
-- prova técnica de que a avaliação NÃO mexe no estoque: "impressão digital" de todas as quantidades
-- e custos médios antes e depois. Se mudar 1 centavo, a instalação INTEIRA é desfeita.
-- (o gatilho criado acima trava gravações concorrentes em saldo_estoque até o fim desta transação)
do $$
declare v_antes text; v_depois text; v_res jsonb;
begin
  select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s', s.tenant_id, s.loja_id, s.insumo_id, s.quantidade, s.custo_medio),
                                 ',' order by s.tenant_id, s.loja_id, s.insumo_id), '')) into v_antes from public.saldo_estoque s;
  v_res := public.verificar_custo_alertas(null, 'instalacao');
  select md5(coalesce(string_agg(format('%s|%s|%s|%s|%s', s.tenant_id, s.loja_id, s.insumo_id, s.quantidade, s.custo_medio),
                                 ',' order by s.tenant_id, s.loja_id, s.insumo_id), '')) into v_depois from public.saldo_estoque s;
  if v_antes is distinct from v_depois then
    raise exception 'E2.6b parte 1 NÃO instalada — a avaliação alteraria quantidades/custos do estoque (não deveria). Nada foi gravado.';
  end if;
  raise notice 'Primeira avaliação: % · estoque idêntico antes/depois (impressão digital %)', v_res, v_antes;
end $$;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('custo-alerta-fila', 'custo-alerta-conferencia');
  perform cron.schedule('custo-alerta-fila',        '2-59/5 * * * *', 'select public.processar_custo_alertas()');
  perform cron.schedule('custo-alerta-conferencia', '15 7 * * *',     'select public.verificar_custo_alertas()');
end $$;

-- registro da implantação: instalada, AINDA NÃO validada (a validação é registrada depois, à parte)
insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
values ('e2_6b_p1', now(), null, jsonb_build_object('arquivo', 'supabase/e2_etapa6b_p1_referencia_alertas.sql'))
on conflict (etapa) do update set instalada_em = now(), validada_em = null, detalhe = excluded.detalhe;

commit;

-- ── Conferência (somente leitura) ──────────────────────────────────────────────────────────
select 'registro de implantação' as item,
       (select format('instalada %s · validada %s', to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'),
                      coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'ainda não'))
          from public.implantacao_etapas where etapa = 'e2_6b_p1') as valor
union all
select 'tabelas novas',
       (select count(*) from pg_tables where schemaname = 'public' and tablename in
         ('custo_alerta', 'custo_alerta_historico', 'custo_alerta_fila', 'custo_alerta_execucoes',
          'custo_referencia_parametros'))::text || ' de 5' as valor
union all
select 'gatilhos de pendência (esperado 2)', (select count(*) from pg_trigger where tgname in ('trg_ca_saldo_ins', 'trg_ca_saldo_upd'))::text
union all
select 'tarefas agendadas', (select string_agg(jobname || ' [' || schedule || ']', ' | ' order by jobname) from cron.job where jobname like 'custo-alerta%')
union all
select 'rotinas existentes intactas', (select string_agg(jobname || ' [' || schedule || '] ativo=' || active, ' | ' order by jobname)
                                         from cron.job where jobname in ('recalc-custo-medio', 'custo-teorico-fila', 'custo-teorico-conferencia'))
union all
select 'primeira avaliação', (select format('%s ms · %s itens · %s falhas', duracao_ms, itens, falhas)
                                from public.custo_alerta_execucoes where modo = 'instalacao' order by id desc limit 1)
union all
select 'alertas · ' || case left(a.tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' when '33e81daf' then 'Mori'
                                                       when 'a9b68882' then 'Joya' else left(a.tenant_id::text, 8) end,
       string_agg(a.nivel || ' ' || a.n, ' · ' order by a.nivel)
  from (select tenant_id, nivel, count(*) as n from public.custo_alerta group by 1, 2) a
 group by a.tenant_id
union all
select 'app executa as rotinas internas? (esperado false)',
       (has_function_privilege('authenticated', 'public.referencia_custo(uuid, uuid, uuid, timestamptz, jsonb)', 'execute')
        or has_function_privilege('authenticated', 'public.processar_custo_alertas(uuid, integer)', 'execute'))::text;
