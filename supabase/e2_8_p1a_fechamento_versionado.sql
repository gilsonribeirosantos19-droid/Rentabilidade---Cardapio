-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2.8 · PARTE 1A — FECHAMENTO VERSIONADO (preparado 17/12/2026 · NÃO INSTALADO)
-- Instala em MODO OBSERVAÇÃO: as telas atuais continuam iguais (a tela Fechamento só passa a usar
-- estas funções no passo 2, preview). Nada aqui altera saldo, custo, movimento ou inventário.
--
--   • marco_estoque_inicial ........ inventário-base de cada loja (1º estoque inicial); 1 vigente por loja
--   • fechamento_versoes / _itens .. fotografia de cada fechamento (totais + insumo a insumo), só-anexar
--   • fechamento_prevalidar ........ SÓ LEITURA: BLOQUEIOS e ALERTAS antes de fechar
--   • fechamento_fechar ............ REFAZ a pré-validação na confirmação → calcula → grava versão +
--                                    itens + cabeçalho (fechamento_custo) na mesma transação → concilia
--   • fechamento_reabrir ........... não apaga: versão vira "em revisão" (próximo fechamento = nova versão)
--   • fechamento_desistir_revisao .. sem movimento novo no mês → volta a versão anterior a vigente
--   • fechamento_marco_avaliar / _registrar .. avalia e registra o marco (só com avaliação sem bloqueio)
--   • permissões especiais 'fechar_competencia' e 'reabrir_competencia' (por usuário e loja; sem autoconcessão)
--
-- Regras de cálculo = as da tela Fechamento (conferidas centavo a centavo no passo 0, 16/12), com 2
-- diferenças APROVADAS (16/12): (1) estoque inicial = estoque final da versão vigente do mês anterior
-- (ou o marco, no 1º mês); (2) inventário final precisa ser do próprio mês — contagem antes do último dia
-- é completada com os movimentos até o fim do mês (ALERTA).
-- Mês pelo horário de Manaus (igual à tela). Tudo-ou-nada: qualquer falha → nada é gravado.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $instalacao$
declare
  v_falta text[] := '{}';
  v_con text; v_def text;
  v_s0 text; v_s1 text;
  v_m0 text; v_m1 text;
begin
  -- ── 0) PRÉ-REQUISITOS ────────────────────────────────────────────────────────────────────
  if exists (select 1 from public.implantacao_etapas where etapa = 'e2_8_p1a') then
    raise exception 'PARADO: E2.8 Parte 1A já registrada. Nada foi alterado.';
  end if;
  if to_regclass('public.fechamento_custo') is null then v_falta := v_falta || 'fechamento_custo'::text; end if;
  if to_regclass('public.permissoes_especiais') is null then v_falta := v_falta || 'permissoes_especiais'::text; end if;
  if to_regclass('public.inventario_eventos') is null or to_regclass('public.inventario_ocorrencias') is null then
    v_falta := v_falta || 'inventário pelo motor (E2.5)'::text; end if;
  if to_regprocedure('public.custo_medio_ate(uuid, date, uuid, boolean)') is null then v_falta := v_falta || 'custo_medio_ate (4 parâmetros)'::text; end if;
  if to_regprocedure('public.tem_permissao_especial(text, uuid)') is null
     or to_regprocedure('public._usuario_acessa_loja(uuid, uuid)') is null then v_falta := v_falta || 'permissão especial por loja'::text; end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_s3') then v_falta := v_falta || 'E2.6b S3'::text; end if;
  if not exists (select 1 from pg_proc where proname = 'salvar_permissoes_especiais'
                    and prosrc like '%''ajustar_custo_medio''];%') then
    v_falta := v_falta || 'salvar_permissoes_especiais na versão S3'::text; end if;
  if not exists (select 1 from pg_index x join pg_class c on c.oid = x.indrelid
                  where c.relname = 'fechamento_custo' and x.indisunique
                    and (select array_agg(a.attname::text order by a.attname) from pg_attribute a
                          where a.attrelid = c.oid and a.attnum = any (x.indkey)) = array['competencia', 'loja_id', 'tenant_id']) then
    v_falta := v_falta || 'chave única de fechamento_custo (tenant, loja, competência)'::text; end if;
  if cardinality(v_falta) > 0 then
    raise exception 'PARADO, nada alterado — falta: %', array_to_string(v_falta, ', ');
  end if;
  -- fotografia de saldos/custos para provar que a instalação não mexe em estoque
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_s0 from public.saldo_estoque;
  -- movimentos, inventários, cabeçalhos de fechamento e permissões concedidas: contagem antes
  select concat_ws('|', (select count(*) from public.entradas_estoque), (select count(*) from public.saidas_estoque),
                        (select count(*) from public.inventario_itens), (select count(*) from public.fechamento_custo),
                        (select count(*) from public.permissoes_especiais))
    into v_m0;

  -- ── 1) PERMISSÕES ESPECIAIS: 'fechar_competencia' (nova) + 'reabrir_competencia' (já existia na lista) ──
  select c.conname, pg_get_constraintdef(c.oid) into v_con, v_def
    from pg_constraint c
   where c.conrelid = 'public.permissoes_especiais'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%reabrir_competencia%'
   limit 1;
  if v_con is null then raise exception 'Regra de permissões especiais não encontrada.'; end if;
  if v_def not like '%''fechar_competencia''%' then
    if position('ARRAY[' in v_def) = 0 then raise exception 'Formato inesperado da regra de permissões especiais: %', v_def; end if;
    execute format('alter table public.permissoes_especiais drop constraint %I', v_con);
    execute format('alter table public.permissoes_especiais add constraint %I %s', v_con,
                   replace(v_def, 'ARRAY[', 'ARRAY[''fechar_competencia''::text, '));
  end if;

  -- tela de Usuários passa a gerenciar também fechar/reabrir competência (mesma função da S3, só a lista muda)
  create or replace function public.salvar_permissoes_especiais(p jsonb)
  returns jsonb
  language plpgsql security definer set search_path = public as $fn$
  declare
    u       public.usuarios;
    v_alvo  public.usuarios;
    it      jsonb;
    v_perm  text;
    v_lojas uuid[];
    v_keep  text[] := '{}';
    v_pedido jsonb := '{}'::jsonb;
    v_atual  jsonb;
    v_mot   text := nullif(btrim(p->>'motivo'), '');
    c_geridas constant text[] := array['excluir_entrada_com_dependencias', 'estornar_nfe_com_dependencias', 'reabrir_inventario', 'ajustar_custo_medio', 'fechar_competencia', 'reabrir_competencia'];
  begin
    if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
    select * into u from public.usuarios where id = auth.uid();
    if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
    if lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' then
      raise exception 'Somente administradores podem conceder ou retirar permissões especiais.';
    end if;

    select * into v_alvo from public.usuarios where id = (p->>'usuario_id')::uuid and tenant_id = u.tenant_id;
    if not found then raise exception 'Usuário não encontrado.'; end if;

    -- monta o pedido (permissão → lojas) e confere a lista fechada e as lojas do usuário
    for it in select * from jsonb_array_elements(coalesce(p->'permissoes', '[]'::jsonb)) loop
      v_perm := it->>'permissao';
      if v_perm is null or not (v_perm = any (c_geridas)) then
        raise exception 'Permissão especial desconhecida: %', coalesce(v_perm, '(vazia)');
      end if;
      v_lojas := case when jsonb_typeof(it->'lojas') = 'array' and jsonb_array_length(it->'lojas') > 0
                      then array(select distinct x::uuid from jsonb_array_elements_text(it->'lojas') x order by 1)
                      else null end;
      if v_lojas is not null and exists (
           select 1 from unnest(v_lojas) l where not public._usuario_acessa_loja(v_alvo.id, l)) then
        raise exception 'Uma das lojas escolhidas não está entre as lojas que % acessa. Ajuste o acesso do usuário primeiro.', coalesce(v_alvo.nome, 'o usuário');
      end if;
      v_pedido := v_pedido || jsonb_build_object(v_perm, to_jsonb(v_lojas));
    end loop;

    -- AUTOCONCESSÃO: ninguém altera as próprias permissões especiais (nem administrador)
    if v_alvo.id = u.id then
      select coalesce(jsonb_object_agg(pe.permissao,
                        to_jsonb(case when pe.lojas is null then null else array(select x from unnest(pe.lojas) x order by 1) end)), '{}'::jsonb)
        into v_atual
        from public.permissoes_especiais pe
       where pe.tenant_id = u.tenant_id and pe.usuario_id = u.id and pe.permissao = any (c_geridas);
      if v_atual is distinct from v_pedido then
        raise exception 'Você não pode alterar as suas próprias permissões especiais. Peça a outro administrador. Nada foi alterado.';
      end if;
      return jsonb_build_object('ok', true, 'sem_alteracao', true);
    end if;

    for v_perm in select jsonb_object_keys(v_pedido) loop
      v_lojas := case when jsonb_typeof(v_pedido->v_perm) = 'array'
                      then array(select x::uuid from jsonb_array_elements_text(v_pedido->v_perm) x) end;
      insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, lojas, motivo, concedida_por, concedida_por_id, concedida_em)
      values (u.tenant_id, v_alvo.id, v_perm, v_lojas, v_mot, coalesce(u.nome, u.email, u.id::text), u.id, now())
      on conflict (tenant_id, usuario_id, permissao) do update
         set lojas = excluded.lojas,
             motivo = coalesce(excluded.motivo, public.permissoes_especiais.motivo),
             concedida_por = excluded.concedida_por,
             concedida_por_id = excluded.concedida_por_id,
             concedida_em = now()
       where public.permissoes_especiais.lojas is distinct from excluded.lojas;
      v_keep := v_keep || v_perm;
    end loop;

    delete from public.permissoes_especiais
     where tenant_id = u.tenant_id and usuario_id = v_alvo.id
       and permissao = any (c_geridas) and not (permissao = any (v_keep));

    return jsonb_build_object('ok', true, 'permissoes', to_jsonb(v_keep));
  end $fn$;
  revoke all on function public.salvar_permissoes_especiais(jsonb) from public, anon;
  grant execute on function public.salvar_permissoes_especiais(jsonb) to authenticated;

  -- ── 2) TABELAS ───────────────────────────────────────────────────────────────────────────
  create table if not exists public.estoque_marco_inicial (
    id                   uuid primary key default gen_random_uuid(),
    tenant_id            uuid not null,
    loja_id              uuid not null,
    inventario_id        uuid not null references public.inventarios(id),
    data_marco           date not null,                 -- data de contagem do inventário-base
    primeira_competencia text not null check (primeira_competencia ~ '^\d{4}-\d{2}$'),
    valor                numeric not null,
    itens                int not null,
    avaliacao            jsonb not null,                -- resultado de fechamento_marco_avaliar no registro
    motivo               text not null check (length(btrim(motivo)) >= 10),
    evidencia            text,
    situacao             text not null default 'vigente' check (situacao in ('vigente', 'substituido')),
    registrado_por       text not null,
    registrado_por_id    uuid,
    canal                text not null check (canal in ('app', 'sql_manual')),
    registrado_em        timestamptz not null default now()
  );
  create unique index if not exists estoque_marco_inicial_vigente on public.estoque_marco_inicial (tenant_id, loja_id) where situacao = 'vigente';

  create table if not exists public.fechamento_versoes (
    id                     uuid primary key default gen_random_uuid(),
    tenant_id              uuid not null,
    loja_id                uuid not null,
    competencia            text not null check (competencia ~ '^\d{4}-\d{2}$'),
    numero                 int not null check (numero >= 1),
    status                 text not null check (status in ('vigente', 'em_revisao', 'substituida')),
    origem                 text not null default 'versionado' check (origem in ('versionado', 'legado')),
    metodologia            text not null,
    base_ei                text not null check (base_ei in ('marco', 'versao_anterior')),
    base_ei_ref            uuid not null,                -- marco ou versão do mês anterior
    inventario_final_id    uuid not null,
    data_contagem          date not null,
    estoque_inicial        numeric not null,
    compras                numeric not null,
    entradas_transferencia numeric not null,
    saidas_transferencia   numeric not null,
    consumo                numeric not null,
    perdas                 numeric not null,
    estoque_final          numeric not null,
    cmv                    numeric not null,
    faturamento            numeric not null,
    itens                  int not null,
    prevalidacao           jsonb not null,               -- o que a confirmação encontrou (bloqueios = 0)
    ciencia_alertas        boolean not null,
    motivo                 text,
    versao_anterior_id     uuid references public.fechamento_versoes(id),
    fechado_por            text not null,
    fechado_por_id         uuid,
    fechado_em             timestamptz not null default now(),
    reaberto_por           text,
    reaberto_por_id        uuid,
    reaberto_em            timestamptz,
    motivo_reabertura      text,
    unique (tenant_id, loja_id, competencia, numero)
  );
  create unique index if not exists fechamento_versoes_aberta on public.fechamento_versoes (tenant_id, loja_id, competencia)
    where status in ('vigente', 'em_revisao');

  create table if not exists public.fechamento_versao_itens (
    versao_id     uuid not null references public.fechamento_versoes(id),
    tenant_id     uuid not null,
    loja_id       uuid not null,
    insumo_id     uuid not null,
    ei_qtd numeric not null, ei_valor numeric not null,
    compras_qtd numeric not null, compras_valor numeric not null,
    entt_qtd numeric not null, entt_valor numeric not null,
    sait_qtd numeric not null, sait_valor numeric not null,
    consumo_qtd numeric not null, consumo_valor numeric not null,
    perdas_qtd numeric not null, perdas_valor numeric not null,
    ef_qtd numeric not null, ef_custo numeric not null, ef_valor numeric not null,
    ef_pos_contagem_qtd numeric not null,               -- movimentos entre a contagem e o fim do mês
    cmv_valor numeric not null,
    primary key (versao_id, insumo_id)
  );

  -- leitura por empresa; gravação SÓ pelas funções (nenhum usuário grava direto)
  alter table public.estoque_marco_inicial enable row level security;
  alter table public.fechamento_versoes enable row level security;
  alter table public.fechamento_versao_itens enable row level security;
  drop policy if exists tenant_select on public.estoque_marco_inicial;
  create policy tenant_select on public.estoque_marco_inicial for select using (tenant_id = (select get_my_tenant_id()));
  drop policy if exists tenant_select on public.fechamento_versoes;
  create policy tenant_select on public.fechamento_versoes for select using (tenant_id = (select get_my_tenant_id()));
  drop policy if exists tenant_select on public.fechamento_versao_itens;
  create policy tenant_select on public.fechamento_versao_itens for select using (tenant_id = (select get_my_tenant_id()));
  revoke all on public.estoque_marco_inicial, public.fechamento_versoes, public.fechamento_versao_itens from public, anon, authenticated;
  grant select on public.estoque_marco_inicial, public.fechamento_versoes, public.fechamento_versao_itens to authenticated;

  -- imutabilidade: itens nunca mudam; versões e marcos só mudam pelas funções deste pacote
  create or replace function public._fechamento_protege() returns trigger
  language plpgsql as $fn$
  begin
    if tg_table_name = 'fechamento_versao_itens' then
      raise exception 'Itens de um fechamento não podem ser alterados nem apagados (fotografia do mês).';
    end if;
    if tg_op = 'DELETE' then
      raise exception 'Registro de fechamento/marco não pode ser apagado — reabra ou substitua pelo procedimento próprio.';
    end if;
    if coalesce(current_setting('aiko.fechamento', true), '') <> '1' then
      raise exception 'Alteração direta bloqueada — use as funções de fechamento (fechar, reabrir, desistir da revisão).';
    end if;
    return new;
  end $fn$;
  revoke all on function public._fechamento_protege() from public, anon, authenticated;
  drop trigger if exists trg_fechamento_itens_imutavel on public.fechamento_versao_itens;
  create trigger trg_fechamento_itens_imutavel before update or delete on public.fechamento_versao_itens
    for each row execute function public._fechamento_protege();
  drop trigger if exists trg_fechamento_versoes_protege on public.fechamento_versoes;
  create trigger trg_fechamento_versoes_protege before update or delete on public.fechamento_versoes
    for each row execute function public._fechamento_protege();
  drop trigger if exists trg_marco_protege on public.estoque_marco_inicial;
  create trigger trg_marco_protege before update or delete on public.estoque_marco_inicial
    for each row execute function public._fechamento_protege();

  -- ── 3) QUEM ESTÁ CHAMANDO (app = usuário logado · sql_manual = SQL Editor do dono) ─────────
  create or replace function public._fechamento_executor()
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare u public.usuarios;
  begin
    if auth.uid() is not null then
      select * into u from public.usuarios where id = auth.uid();
      if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
      return jsonb_build_object('canal', 'app', 'id', u.id, 'tenant_id', u.tenant_id,
                                'nome', coalesce(u.nome, u.email, u.id::text),
                                'admin', lower(coalesce(nullif(u.role, ''), u.perfil, '')) like 'admin%');
    end if;
    if session_user in ('postgres', 'supabase_admin') then
      return jsonb_build_object('canal', 'sql_manual', 'id', null, 'tenant_id', null, 'nome', 'SQL Editor (' || session_user || ')', 'admin', true);
    end if;
    raise exception 'Login obrigatório.';
  end $fn$;
  revoke all on function public._fechamento_executor() from public, anon, authenticated;

  -- ── 4) CÁLCULO insumo a insumo (mesma regra da tela; EI = versão anterior ou marco) ─────────
  create or replace function public._fechamento_calcular(p_tenant uuid, p_loja uuid, p_comp text, p_inv_final uuid)
  returns table (insumo_id uuid,
                 ei_qtd numeric, ei_valor numeric, compras_qtd numeric, compras_valor numeric,
                 entt_qtd numeric, entt_valor numeric, sait_qtd numeric, sait_valor numeric,
                 consumo_qtd numeric, consumo_valor numeric, perdas_qtd numeric, perdas_valor numeric,
                 ef_qtd numeric, ef_custo numeric, ef_valor numeric, ef_pos_contagem_qtd numeric, cmv_valor numeric)
  language plpgsql stable security definer set search_path = public as $fn$
  #variable_conflict use_column
  declare
    v_de date := to_date(p_comp || '-01', 'YYYY-MM-DD');
    v_ate date := (to_date(p_comp || '-01', 'YYYY-MM-DD') + interval '1 month' - interval '1 day')::date;
    v_prev text := to_char(to_date(p_comp || '-01', 'YYYY-MM-DD') - interval '1 month', 'YYYY-MM');
    v_base uuid; v_marco_inv uuid; v_cont date;
  begin
    select v.id into v_base from public.fechamento_versoes v
     where v.tenant_id = p_tenant and v.loja_id = p_loja and v.competencia = v_prev and v.status = 'vigente';
    if v_base is null then
      select m.inventario_id into v_marco_inv from public.estoque_marco_inicial m
       where m.tenant_id = p_tenant and m.loja_id = p_loja and m.situacao = 'vigente' and m.primeira_competencia = p_comp;
    end if;
    select i.data_final::date into v_cont from public.inventarios i where i.id = p_inv_final;

    return query
    with cmv_ins as (select s.id from public.insumos s where s.tenant_id = p_tenant and coalesce(s.participa_cmv, '') <> 'nao'),
    cm as (select c.insumo_id, nullif(c.custo_medio, 0)::numeric as custo from public.custo_medio_ate(p_tenant, v_ate, p_loja, false) c),
    custo_fim as (   -- custo do fim do mês: custo médio até a data → saldo da loja → saldo de outra loja → preço de compra
      select s.id as insumo_id,
             coalesce((select cm.custo from cm where cm.insumo_id = s.id),
                      (select se.custo_medio from public.saldo_estoque se where se.tenant_id = p_tenant and se.insumo_id = s.id
                          and se.loja_id = p_loja and se.custo_medio > 0 limit 1),
                      (select se.custo_medio from public.saldo_estoque se where se.tenant_id = p_tenant and se.insumo_id = s.id
                          and se.custo_medio > 0 order by se.id limit 1),
                      nullif(s.preco_compra, 0), 0)::numeric as custo
        from public.insumos s where s.tenant_id = p_tenant and coalesce(s.participa_cmv, '') <> 'nao'),
    ei as (
      select x.insumo_id, x.ef_qtd as q, x.ef_valor as v from public.fechamento_versao_itens x where v_base is not null and x.versao_id = v_base
      union all
      select it.insumo_id, coalesce(it.qtd_contada, 0), coalesce(it.qtd_contada, 0) * coalesce(it.custo_medio, 0)
        from public.inventario_itens it
       where v_base is null and it.inventario_id = v_marco_inv and it.insumo_id in (select id from cmv_ins)),
    ent as (
      select e.insumo_id,
             sum(coalesce(e.quantidade, 0)) filter (where coalesce(e.tipo, '') not in ('transferencia', 'ajuste')) as cq,
             sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where coalesce(e.tipo, '') not in ('transferencia', 'ajuste')) as cv,
             sum(coalesce(e.quantidade, 0)) filter (where e.tipo = 'transferencia') as tq,
             sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where e.tipo = 'transferencia') as tv
        from public.entradas_estoque e
       where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id in (select id from cmv_ins)
         and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate
       group by e.insumo_id),
    sai as (
      select s.insumo_id,
             sum(coalesce(s.quantidade, 0)) filter (where s.tipo = 'consumo') as cq,
             sum(coalesce(s.quantidade, 0)) filter (where s.tipo = 'transferencia') as tq,
             sum(coalesce(s.quantidade, 0)) filter (where s.tipo in ('perda', 'vencimento', 'descarte')) as pq
        from public.saidas_estoque s
       where s.tenant_id = p_tenant and s.loja_id = p_loja and s.insumo_id in (select id from cmv_ins)
         and (s.criado_em at time zone 'America/Manaus')::date between v_de and v_ate
       group by s.insumo_id),
    pos as (   -- contagem antes do último dia: movimentos (fora ajustes de inventário) entre a contagem e o fim do mês
      select m.insumo_id, sum(m.q) as q from (
        select e.insumo_id, coalesce(e.quantidade, 0) as q from public.entradas_estoque e
         where v_cont < v_ate and e.tenant_id = p_tenant and e.loja_id = p_loja and coalesce(e.tipo, '') <> 'ajuste'
           and (e.criado_em at time zone 'America/Manaus')::date > v_cont and (e.criado_em at time zone 'America/Manaus')::date <= v_ate
        union all
        select s.insumo_id, -coalesce(s.quantidade, 0) from public.saidas_estoque s
         where v_cont < v_ate and s.tenant_id = p_tenant and s.loja_id = p_loja and coalesce(s.tipo, '') <> 'ajuste'
           and (s.criado_em at time zone 'America/Manaus')::date > v_cont and (s.criado_em at time zone 'America/Manaus')::date <= v_ate) m
       group by m.insumo_id),
    inv as (
      select it.insumo_id, coalesce(it.qtd_contada, 0) as q, coalesce(it.custo_medio, 0) as c
        from public.inventario_itens it
       where it.inventario_id = p_inv_final and it.qtd_contada is not null and it.insumo_id in (select id from cmv_ins)),
    todos as (
      select x.insumo_id from ei x union select insumo_id from ent union select insumo_id from sai
      union select insumo_id from pos union select insumo_id from inv),
    linha as (
      select t.insumo_id,
             coalesce((select sum(q) from ei where ei.insumo_id = t.insumo_id), 0) as ei_q,
             coalesce((select sum(v) from ei where ei.insumo_id = t.insumo_id), 0) as ei_v,
             coalesce(ent.cq, 0) as c_q, coalesce(ent.cv, 0) as c_v,
             coalesce(ent.tq, 0) as t_q, coalesce(ent.tv, 0) as t_v,
             coalesce(sai.cq, 0) as co_q, coalesce(sai.tq, 0) as st_q, coalesce(sai.pq, 0) as pe_q,
             coalesce(inv.q, 0) as inv_q, inv.c as inv_c, coalesce(pos.q, 0) as pos_q,
             coalesce(cf.custo, 0) as c_fim
        from todos t
        left join ent on ent.insumo_id = t.insumo_id
        left join sai on sai.insumo_id = t.insumo_id
        left join inv on inv.insumo_id = t.insumo_id
        left join pos on pos.insumo_id = t.insumo_id
        left join custo_fim cf on cf.insumo_id = t.insumo_id)
    select l.insumo_id,
           l.ei_q, l.ei_v, l.c_q, l.c_v, l.t_q, l.t_v,
           l.st_q, l.st_q * l.c_fim,
           l.co_q, l.co_q * l.c_fim,
           l.pe_q, l.pe_q * l.c_fim,
           l.inv_q + l.pos_q,
           case when l.pos_q = 0 then coalesce(l.inv_c, 0) else l.c_fim end,
           l.inv_q * coalesce(l.inv_c, 0) + l.pos_q * l.c_fim,
           l.pos_q,
           l.ei_v + l.c_v + l.t_v - l.st_q * l.c_fim - (l.inv_q * coalesce(l.inv_c, 0) + l.pos_q * l.c_fim)
      from linha l;
  end $fn$;
  revoke all on function public._fechamento_calcular(uuid, uuid, text, uuid) from public, anon, authenticated;

  -- ── 5) PRÉ-VALIDAÇÃO (só leitura) ─────────────────────────────────────────────────────────
  create or replace function public._fechamento_prevalidar(p_tenant uuid, p_loja uuid, p_comp text)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare
    r jsonb := '[]'::jsonb;
    v_de date; v_ate date; v_prev text; v_hoje date := (now() at time zone 'America/Manaus')::date;
    v_base uuid; v_marco public.estoque_marco_inicial; v_inv public.inventarios; v_n int; v_v numeric; v_txt text;
    v_ult_evento text;
  begin
    if p_comp !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      return jsonb_build_array(jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B01', 'mensagem', 'Competência inválida (use AAAA-MM).'));
    end if;
    v_de := to_date(p_comp || '-01', 'YYYY-MM-DD');
    v_ate := (v_de + interval '1 month' - interval '1 day')::date;
    v_prev := to_char(v_de - interval '1 month', 'YYYY-MM');

    if v_ate >= v_hoje then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B01', 'mensagem', 'O mês ainda não terminou.');
    end if;
    if exists (select 1 from public.fechamento_versoes v where v.tenant_id = p_tenant and v.loja_id = p_loja
                  and v.competencia = p_comp and v.status = 'vigente') then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B02', 'mensagem', 'Mês já fechado (há versão vigente). Para refazer, reabra com motivo.');
    end if;

    -- base do estoque inicial: versão vigente do mês anterior, ou o marco (1º mês)
    select v.id into v_base from public.fechamento_versoes v
     where v.tenant_id = p_tenant and v.loja_id = p_loja and v.competencia = v_prev and v.status = 'vigente';
    select * into v_marco from public.estoque_marco_inicial m
     where m.tenant_id = p_tenant and m.loja_id = p_loja and m.situacao = 'vigente';
    if v_base is null then
      if v_marco.id is null then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B03', 'mensagem', 'Loja sem marco inicial de estoque registrado.');
      elsif p_comp < v_marco.primeira_competencia then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B03',
                   'mensagem', format('Mês anterior ao marco desta loja (1º mês a fechar: %s).', v_marco.primeira_competencia));
      elsif p_comp > v_marco.primeira_competencia then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B03',
                   'mensagem', format('Feche antes o mês %s (fechamento é sequencial).', v_prev));
      elsif exists (select 1 from public.inventario_eventos e where e.inventario_id = v_marco.inventario_id
                       and e.evento = 'reabertura' and e.registrado_em > v_marco.registrado_em) then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B09',
                   'mensagem', 'O inventário do marco foi reaberto depois de registrado — o marco precisa ser reavaliado.');
      end if;
    end if;

    -- inventário final: encerrado, contagem dentro do mês (o mais recente)
    select * into v_inv from public.inventarios i
     where i.tenant_id = p_tenant and i.loja_id = p_loja and i.status in ('encerrado', 'fechado')
       and i.data_final is not null and i.data_final::date between v_de and v_ate
     order by i.data_final::date desc, i.id limit 1;
    if v_inv.id is null then
      select count(*) into v_n from public.inventarios i
       where i.tenant_id = p_tenant and i.loja_id = p_loja and i.data_final is not null
         and i.data_final::date > v_ate and i.data_final::date <= v_ate + 10;
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B04',
                 'mensagem', 'Sem inventário final encerrado com contagem dentro do mês.'
                   || case when v_n > 0 then ' Há inventário contado DEPOIS do fim do mês — não serve para este mês (só por exceção).' else '' end);
    else
      select e.evento into v_ult_evento from public.inventario_eventos e
       where e.inventario_id = v_inv.id order by e.registrado_em desc limit 1;
      if coalesce(v_ult_evento, '') <> 'encerramento' then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B05',
                   'mensagem', 'Inventário final não foi encerrado pelo motor de estoque (encerre pela tela de Inventário).',
                   'detalhe', jsonb_build_object('inventario_id', v_inv.id));
      end if;
      -- cobertura: insumo do CMV com estoque inicial ou movimento no mês e SEM quantidade informada
      select count(*), string_agg(x.nome, ', ' order by x.nome) filter (where x.rn <= 15) into v_n, v_txt
        from (select s.nome, row_number() over (order by s.nome) as rn
                from public.insumos s
               where s.tenant_id = p_tenant and coalesce(s.participa_cmv, '') <> 'nao'
                 and (exists (select 1 from public.entradas_estoque e where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = s.id
                                 and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate)
                   or exists (select 1 from public.saidas_estoque e where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = s.id
                                 and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate)
                   or exists (select 1 from public.fechamento_versao_itens x where x.versao_id = v_base and x.insumo_id = s.id and x.ef_qtd <> 0)
                   or exists (select 1 from public.inventario_itens x where v_base is null and x.inventario_id = v_marco.inventario_id
                                 and x.insumo_id = s.id and coalesce(x.qtd_contada, 0) <> 0))
                 and not exists (select 1 from public.inventario_itens it where it.inventario_id = v_inv.id
                                    and it.insumo_id = s.id and it.qtd_contada is not null)) x;
      if v_n > 0 then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B06',
                   'mensagem', format('%s insumo(s) com estoque ou movimento no mês sem quantidade no inventário final (em branco ≠ zero).', v_n),
                   'detalhe', jsonb_build_object('exemplos', v_txt));
      end if;
      select count(*), string_agg(s.nome, ', ' order by s.nome) into v_n, v_txt
        from public.inventario_itens it join public.insumos s on s.id = it.insumo_id and coalesce(s.participa_cmv, '') <> 'nao'
       where it.inventario_id = v_inv.id and coalesce(it.qtd_contada, 0) > 0 and coalesce(it.custo_medio, 0) <= 0;
      if v_n > 0 then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B07',
                   'mensagem', format('%s item(ns) contado(s) com quantidade e SEM custo no inventário final.', v_n),
                   'detalhe', jsonb_build_object('itens', v_txt));
      end if;
      select count(*) into v_n from public.inventario_ocorrencias o where o.inventario_id = v_inv.id and o.situacao = 'aberta';
      if v_n > 0 then
        r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'B08',
                   'mensagem', format('%s ocorrência(s) do inventário final ainda não analisada(s).', v_n));
      end if;
      if v_inv.data_final::date < v_ate then
        r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A01',
                   'mensagem', format('Contagem em %s (antes do último dia): o estoque final soma os movimentos até %s.',
                                      to_char(v_inv.data_final::date, 'DD/MM'), to_char(v_ate, 'DD/MM')));
      end if;
    end if;

    -- ALERTAS (pedem ciência, não impedem)
    select count(*), coalesce(sum(n.valor_total), 0) into v_n, v_v from public.nfe_recebidas n
     where n.tenant_id = p_tenant and n.loja_id = p_loja and n.excluida_em is null
       and n.status not in ('processada', 'cancelada', 'recusada')
       and coalesce(n.sefaz_situacao, '') not ilike '%cancel%'
       and (n.data_emissao at time zone 'America/Manaus')::date between v_de and v_ate;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A02',
                 'mensagem', format('%s NF-e do mês não processada(s) nesta loja (R$ %s).', v_n, to_char(v_v, 'FM999G999G990D00')));
    end if;
    select count(*) into v_n from public.entradas_estoque e
     where e.tenant_id = p_tenant and e.loja_id = p_loja and coalesce(e.tipo, '') not in ('transferencia', 'ajuste')
       and coalesce(e.custo_unitario, 0) <= 0
       and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A03', 'mensagem', format('%s entrada(s) do mês sem custo.', v_n));
    end if;
    if to_regclass('public.custo_alerta') is not null then
      select count(*) into v_n from public.custo_alerta a where a.tenant_id = p_tenant and a.loja_id = p_loja and a.nivel = 'elevado';
      if v_n > 0 then
        r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A04', 'mensagem', format('%s insumo(s) com alerta de custo ELEVADO nesta loja.', v_n));
      end if;
    end if;
    select (v_ate - v_de + 1) - count(distinct r2.data) into v_n from public.recebimento_vendas r2
     where r2.tenant_id = p_tenant and r2.loja_id = p_loja and r2.status = 'processado' and r2.data between v_de and v_ate;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A05', 'mensagem', format('%s dia(s) do mês sem faturamento processado.', v_n));
    end if;
    select count(*) into v_n from public.saldo_estoque s where s.tenant_id = p_tenant and s.loja_id = p_loja and s.quantidade < 0;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'A06', 'mensagem', format('%s insumo(s) com saldo negativo hoje nesta loja.', v_n));
    end if;
    return r;
  end $fn$;
  revoke all on function public._fechamento_prevalidar(uuid, uuid, text) from public, anon, authenticated;

  -- inventário final escolhido (mesma escolha da pré-validação)
  create or replace function public._fechamento_inventario_final(p_tenant uuid, p_loja uuid, p_comp text)
  returns uuid language sql stable security definer set search_path = public as $fn$
    select i.id from public.inventarios i
     where i.tenant_id = p_tenant and i.loja_id = p_loja and i.status in ('encerrado', 'fechado')
       and i.data_final is not null
       and i.data_final::date between to_date(p_comp || '-01', 'YYYY-MM-DD')
                                  and (to_date(p_comp || '-01', 'YYYY-MM-DD') + interval '1 month' - interval '1 day')::date
     order by i.data_final::date desc, i.id limit 1
  $fn$;
  revoke all on function public._fechamento_inventario_final(uuid, uuid, text) from public, anon, authenticated;

  -- acesso: tenant + loja do usuário (SQL Editor informa o tenant)
  create or replace function public._fechamento_alvo(p jsonb, p_ex jsonb)
  returns uuid language plpgsql stable security definer set search_path = public as $fn$
  declare v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid;
  begin
    if v_l is null then raise exception 'Informe a loja.'; end if;
    v_t := case when p_ex->>'canal' = 'app' then (p_ex->>'tenant_id')::uuid else nullif(p->>'tenant_id', '')::uuid end;
    if v_t is null then raise exception 'Informe a empresa (tenant_id).'; end if;
    if not exists (select 1 from public.lojas l where l.id = v_l and l.tenant_id = v_t) then
      raise exception 'Loja não pertence a esta empresa.';
    end if;
    if p_ex->>'canal' = 'app' and not public._usuario_acessa_loja((p_ex->>'id')::uuid, v_l) then
      raise exception 'Você não tem acesso a esta loja.';
    end if;
    return v_t;
  end $fn$;
  revoke all on function public._fechamento_alvo(jsonb, jsonb) from public, anon, authenticated;

  create or replace function public.fechamento_prevalidar(p jsonb)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare v_ex jsonb := public._fechamento_executor(); v_t uuid := public._fechamento_alvo(p, v_ex); v_r jsonb;
  begin
    v_r := public._fechamento_prevalidar(v_t, (p->>'loja_id')::uuid, p->>'competencia');
    return jsonb_build_object('competencia', p->>'competencia', 'loja_id', p->>'loja_id',
      'bloqueios', (select count(*) from jsonb_array_elements(v_r) x where x->>'nivel' = 'BLOQUEIO'),
      'alertas', (select count(*) from jsonb_array_elements(v_r) x where x->>'nivel' = 'ALERTA'),
      'itens', v_r);
  end $fn$;
  revoke all on function public.fechamento_prevalidar(jsonb) from public, anon;
  grant execute on function public.fechamento_prevalidar(jsonb) to authenticated;

  -- ── 6) FECHAR (refaz a pré-validação na confirmação) ─────────────────────────────────────
  create or replace function public.fechamento_fechar(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v_pre jsonb; v_nb int; v_na int; v_inv uuid; v_cont date;
    v_prev text; v_base uuid; v_marco uuid; v_rev public.fechamento_versoes; v_num int; v_id uuid;
    t record; a record; v_fat numeric; v_de date; v_ate date;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('fechar_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Fechar competência" nesta loja. Nada foi gravado.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));

    -- VALIDAÇÃO NOVAMENTE NA CONFIRMAÇÃO (o que a tela mostrou pode ter mudado)
    v_pre := public._fechamento_prevalidar(v_t, v_l, v_comp);
    select count(*) filter (where x->>'nivel' = 'BLOQUEIO'), count(*) filter (where x->>'nivel' = 'ALERTA')
      into v_nb, v_na from jsonb_array_elements(v_pre) x;
    if v_nb > 0 then
      raise exception 'Fechamento bloqueado (%): %. Nada foi gravado.', v_nb,
        (select string_agg(x->>'codigo' || ' ' || (x->>'mensagem'), ' | ') from jsonb_array_elements(v_pre) x where x->>'nivel' = 'BLOQUEIO');
    end if;
    if v_na > 0 and coalesce((p->>'ciencia_alertas')::boolean, false) is not true then
      raise exception 'Há % alerta(s) — confirme a ciência para fechar: %. Nada foi gravado.', v_na,
        (select string_agg(x->>'codigo' || ' ' || (x->>'mensagem'), ' | ') from jsonb_array_elements(v_pre) x where x->>'nivel' = 'ALERTA');
    end if;

    v_de := to_date(v_comp || '-01', 'YYYY-MM-DD');
    v_ate := (v_de + interval '1 month' - interval '1 day')::date;
    v_prev := to_char(v_de - interval '1 month', 'YYYY-MM');
    v_inv := public._fechamento_inventario_final(v_t, v_l, v_comp);
    select i.data_final::date into v_cont from public.inventarios i where i.id = v_inv;
    select v.id into v_base from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_prev and v.status = 'vigente';
    if v_base is null then
      select m.id into v_marco from public.estoque_marco_inicial m
       where m.tenant_id = v_t and m.loja_id = v_l and m.situacao = 'vigente' and m.primeira_competencia = v_comp;
    end if;
    select * into v_rev from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_comp and v.status = 'em_revisao';
    select coalesce(max(v.numero), 0) + 1 into v_num from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_comp;
    select coalesce(sum(coalesce(r.faturado, 0)), 0) into v_fat from public.recebimento_vendas r
     where r.tenant_id = v_t and r.loja_id = v_l and r.status = 'processado' and r.data between v_de and v_ate;

    perform set_config('aiko.fechamento', '1', true);
    if v_rev.id is not null then
      update public.fechamento_versoes set status = 'substituida' where id = v_rev.id;
    end if;

    insert into public.fechamento_versoes (tenant_id, loja_id, competencia, numero, status, origem, metodologia,
        base_ei, base_ei_ref, inventario_final_id, data_contagem,
        estoque_inicial, compras, entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento,
        itens, prevalidacao, ciencia_alertas, motivo, versao_anterior_id, fechado_por, fechado_por_id)
    values (v_t, v_l, v_comp, v_num, 'vigente', 'versionado', 'e2_8_p1a/2026-12-17',
        case when v_base is not null then 'versao_anterior' else 'marco' end, coalesce(v_base, v_marco), v_inv, v_cont,
        0, 0, 0, 0, 0, 0, 0, 0, v_fat, 0, v_pre, v_na > 0, nullif(btrim(p->>'motivo'), ''), v_rev.id,
        v_ex->>'nome', nullif(v_ex->>'id', '')::uuid)
    returning id into v_id;

    insert into public.fechamento_versao_itens
    select v_id, v_t, v_l, c.* from public._fechamento_calcular(v_t, v_l, v_comp, v_inv) c;

    select count(*) as n, coalesce(sum(ei_valor), 0) as ei, coalesce(sum(compras_valor), 0) as co, coalesce(sum(entt_valor), 0) as et,
           coalesce(sum(sait_valor), 0) as st, coalesce(sum(consumo_valor), 0) as cs, coalesce(sum(perdas_valor), 0) as pe,
           coalesce(sum(ef_valor), 0) as ef, coalesce(sum(cmv_valor), 0) as cmv
      into t from public.fechamento_versao_itens where versao_id = v_id;

    -- CONCILIAÇÃO independente (somas diretas nas tabelas de movimento) × soma dos itens
    select coalesce(sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where coalesce(e.tipo, '') not in ('transferencia', 'ajuste')), 0) as co,
           coalesce(sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where e.tipo = 'transferencia'), 0) as et
      into a
      from public.entradas_estoque e join public.insumos s on s.id = e.insumo_id and coalesce(s.participa_cmv, '') <> 'nao'
     where e.tenant_id = v_t and e.loja_id = v_l and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate;
    if abs(a.co - t.co) > 0.01 or abs(a.et - t.et) > 0.01
       or abs((t.ei + t.co + t.et - t.st - t.ef) - t.cmv) > 0.01 then
      raise exception 'Conciliação falhou (itens × totais): compras % × %, transf. % × %, CMV % × %. Nada foi gravado.',
        round(t.co, 2), round(a.co, 2), round(t.et, 2), round(a.et, 2), round(t.ei + t.co + t.et - t.st - t.ef, 2), round(t.cmv, 2);
    end if;

    update public.fechamento_versoes
       set estoque_inicial = t.ei, compras = t.co, entradas_transferencia = t.et, saidas_transferencia = t.st,
           consumo = t.cs, perdas = t.pe, estoque_final = t.ef, cmv = t.cmv, itens = t.n
     where id = v_id;

    -- cabeçalho VIGENTE (mantém as travas de mês fechado e a tela atual funcionando)
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao, estoque_inicial, compras,
        entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento, fechado_por)
    values (v_t, v_l, v_comp, 'fechado', t.ei, t.co, t.et, t.st, t.cs, t.pe, t.ef, t.cmv, v_fat, nullif(v_ex->>'id', '')::uuid)
    on conflict (tenant_id, loja_id, competencia) do update
       set situacao = 'fechado', estoque_inicial = excluded.estoque_inicial, compras = excluded.compras,
           entradas_transferencia = excluded.entradas_transferencia, saidas_transferencia = excluded.saidas_transferencia,
           consumo = excluded.consumo, perdas = excluded.perdas, estoque_final = excluded.estoque_final,
           cmv = excluded.cmv, faturamento = excluded.faturamento, fechado_por = excluded.fechado_por;

    return jsonb_build_object('ok', true, 'versao_id', v_id, 'numero', v_num, 'competencia', v_comp,
      'estoque_inicial', round(t.ei, 2), 'compras', round(t.co, 2), 'estoque_final', round(t.ef, 2), 'cmv', round(t.cmv, 2),
      'faturamento', round(v_fat, 2), 'itens', t.n, 'alertas', v_na, 'canal', v_ex->>'canal');
  end $fn$;
  revoke all on function public.fechamento_fechar(jsonb) from public, anon;
  grant execute on function public.fechamento_fechar(jsonb) to authenticated;

  -- ── 7) REABRIR (não apaga a fotografia) ─────────────────────────────────────────────────
  create or replace function public.fechamento_reabrir(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v_mot text := nullif(btrim(p->>'motivo'), ''); v public.fechamento_versoes; v_prox text;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('reabrir_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Reabrir competência" nesta loja. Nada foi alterado.';
    end if;
    if v_mot is null or length(v_mot) < 10 then raise exception 'Informe o motivo da reabertura (mínimo 10 caracteres).'; end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));
    select * into v from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia = v_comp and x.status = 'vigente';
    if v.id is null then raise exception 'Este mês não está fechado nesta loja.'; end if;
    select min(x.competencia) into v_prox from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia > v_comp and x.status in ('vigente', 'em_revisao');
    if v_prox is not null then
      raise exception 'Reabertura é sequencial: reabra antes o mês %.', v_prox;
    end if;
    perform set_config('aiko.fechamento', '1', true);
    update public.fechamento_versoes
       set status = 'em_revisao', reaberto_por = v_ex->>'nome', reaberto_por_id = nullif(v_ex->>'id', '')::uuid,
           reaberto_em = now(), motivo_reabertura = v_mot
     where id = v.id;
    delete from public.fechamento_custo where tenant_id = v_t and loja_id = v_l and competencia = v_comp;
    return jsonb_build_object('ok', true, 'versao_id', v.id, 'numero', v.numero, 'status', 'em_revisao');
  end $fn$;
  revoke all on function public.fechamento_reabrir(jsonb) from public, anon;
  grant execute on function public.fechamento_reabrir(jsonb) to authenticated;

  -- desistir da revisão: só se NADA do mês mudou desde a reabertura → a mesma versão volta a valer
  create or replace function public.fechamento_desistir_revisao(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v public.fechamento_versoes; v_n int;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('reabrir_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Reabrir competência" nesta loja.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));
    select * into v from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia = v_comp and x.status = 'em_revisao';
    if v.id is null then raise exception 'Não há revisão aberta neste mês.'; end if;
    -- qualquer movimento/inventário desta loja registrado depois da reabertura impede voltar a versão
    select (select count(*) from public.auditoria a where a.tenant_id = v_t and a.criado_em > v.reaberto_em
              and a.entidade in ('entradas_estoque', 'saidas_estoque', 'inventario_itens', 'inventarios')
              and coalesce(a.dados->'new'->>'loja_id', a.dados->'old'->>'loja_id') = v_l::text)
         + (select count(*) from public.estoque_razao z where z.tenant_id = v_t and z.loja_id = v_l and z.registrado_em > v.reaberto_em)
      into v_n;
    if v_n > 0 then
      raise exception 'Houve % alteração(ões) nesta loja desde a reabertura — feche novamente (gera nova versão).', v_n;
    end if;
    perform set_config('aiko.fechamento', '1', true);
    update public.fechamento_versoes set status = 'vigente' where id = v.id;
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao, estoque_inicial, compras,
        entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento, fechado_por)
    values (v_t, v_l, v_comp, 'fechado', v.estoque_inicial, v.compras, v.entradas_transferencia, v.saidas_transferencia,
        v.consumo, v.perdas, v.estoque_final, v.cmv, v.faturamento, v.fechado_por_id)
    on conflict (tenant_id, loja_id, competencia) do update
       set situacao = 'fechado', estoque_inicial = excluded.estoque_inicial, compras = excluded.compras,
           entradas_transferencia = excluded.entradas_transferencia, saidas_transferencia = excluded.saidas_transferencia,
           consumo = excluded.consumo, perdas = excluded.perdas, estoque_final = excluded.estoque_final,
           cmv = excluded.cmv, faturamento = excluded.faturamento, fechado_por = excluded.fechado_por;
    return jsonb_build_object('ok', true, 'versao_id', v.id, 'numero', v.numero, 'status', 'vigente');
  end $fn$;
  revoke all on function public.fechamento_desistir_revisao(jsonb) from public, anon;
  grant execute on function public.fechamento_desistir_revisao(jsonb) to authenticated;

  -- ── 8) MARCO INICIAL: avaliar (só leitura) e registrar ────────────────────────────────────
  create or replace function public._fechamento_marco_avaliar(p_tenant uuid, p_loja uuid, p_inv uuid)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare
    r jsonb := '[]'::jsonb; v public.inventarios; v_de date; v_ate date; v_n int; v_txt text; v_ev text; v_val numeric; v_it int;
  begin
    select * into v from public.inventarios i where i.id = p_inv and i.tenant_id = p_tenant and i.loja_id = p_loja;
    if v.id is null then
      return jsonb_build_object('bloqueios', 1, 'itens', jsonb_build_array(jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M01', 'mensagem', 'Inventário não encontrado nesta loja.')));
    end if;
    v_de := date_trunc('month', v.data_final::date)::date;
    v_ate := (v_de + interval '1 month' - interval '1 day')::date;
    if v.status not in ('encerrado', 'fechado') then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M02', 'mensagem', 'Inventário não está encerrado.');
    end if;
    if v.data_final::date < v_ate - 2 then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M03',
                 'mensagem', format('Contagem em %s — o marco precisa representar o fechamento do mês (últimos 3 dias).', to_char(v.data_final::date, 'DD/MM/YY')));
    end if;
    select count(*), string_agg(x.nome, ', ' order by x.nome) filter (where x.rn <= 15) into v_n, v_txt
      from (select s.nome, row_number() over (order by s.nome) as rn
              from public.insumos s
             where s.tenant_id = p_tenant and coalesce(s.participa_cmv, '') <> 'nao'
               and (exists (select 1 from public.entradas_estoque e where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = s.id
                               and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate)
                 or exists (select 1 from public.saidas_estoque e where e.tenant_id = p_tenant and e.loja_id = p_loja and e.insumo_id = s.id
                               and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate))
               and not exists (select 1 from public.inventario_itens it where it.inventario_id = v.id
                                  and it.insumo_id = s.id and it.qtd_contada is not null)) x;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M04',
                 'mensagem', format('%s insumo(s) com movimento no mês sem quantidade no inventário (não é fechamento completo).', v_n),
                 'detalhe', jsonb_build_object('exemplos', v_txt));
    end if;
    select count(*), string_agg(s.nome, ', ' order by s.nome) into v_n, v_txt
      from public.inventario_itens it join public.insumos s on s.id = it.insumo_id and coalesce(s.participa_cmv, '') <> 'nao'
     where it.inventario_id = v.id and coalesce(it.qtd_contada, 0) > 0 and coalesce(it.custo_medio, 0) <= 0;
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M05',
                 'mensagem', format('%s item(ns) contado(s) sem custo (custos não validados).', v_n), 'detalhe', jsonb_build_object('itens', v_txt));
    end if;
    select count(*) into v_n from public.inventario_ocorrencias o where o.inventario_id = v.id and o.situacao = 'aberta';
    if v_n > 0 then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M06', 'mensagem', format('%s ocorrência(s) do inventário não analisada(s).', v_n));
    end if;
    select e.evento into v_ev from public.inventario_eventos e where e.inventario_id = v.id order by e.registrado_em desc limit 1;
    if v_ev is null then
      r := r || jsonb_build_object('nivel', 'ALERTA', 'codigo', 'M07', 'mensagem', 'Inventário encerrado antes do motor de estoque (sem registro de encerramento).');
    elsif v_ev <> 'encerramento' then
      r := r || jsonb_build_object('nivel', 'BLOQUEIO', 'codigo', 'M08', 'mensagem', 'Inventário foi reaberto e não está encerrado pelo motor.');
    end if;
    select coalesce(sum(coalesce(it.qtd_contada, 0) * coalesce(it.custo_medio, 0)), 0), count(*) into v_val, v_it
      from public.inventario_itens it join public.insumos s on s.id = it.insumo_id and coalesce(s.participa_cmv, '') <> 'nao'
     where it.inventario_id = v.id and it.qtd_contada is not null;
    return jsonb_build_object('inventario_id', v.id, 'data_contagem', v.data_final::date,
      'primeira_competencia', to_char(v_de + interval '1 month', 'YYYY-MM'), 'valor', round(v_val, 2), 'itens', v_it,
      'bloqueios', (select count(*) from jsonb_array_elements(r) x where x->>'nivel' = 'BLOQUEIO'), 'itens_avaliacao', r);
  end $fn$;
  revoke all on function public._fechamento_marco_avaliar(uuid, uuid, uuid) from public, anon, authenticated;

  create or replace function public.fechamento_marco_avaliar(p jsonb)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare v_ex jsonb := public._fechamento_executor(); v_t uuid := public._fechamento_alvo(p, v_ex);
  begin
    return public._fechamento_marco_avaliar(v_t, (p->>'loja_id')::uuid, (p->>'inventario_id')::uuid);
  end $fn$;
  revoke all on function public.fechamento_marco_avaliar(jsonb) from public, anon;
  grant execute on function public.fechamento_marco_avaliar(jsonb) to authenticated;

  create or replace function public.fechamento_marco_registrar(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_av jsonb; v_id uuid;
    v_mot text := nullif(btrim(p->>'motivo'), '');
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not ((v_ex->>'admin')::boolean and public.tem_permissao_especial('fechar_competencia', v_l)) then
      raise exception 'Registrar marco exige administrador com a permissão "Fechar competência" nesta loja.';
    end if;
    if v_mot is null or length(v_mot) < 10 then raise exception 'Informe o motivo (mínimo 10 caracteres).'; end if;
    perform pg_advisory_xact_lock(hashtextextended('marco:' || v_t || ':' || v_l, 0));
    if exists (select 1 from public.estoque_marco_inicial m where m.tenant_id = v_t and m.loja_id = v_l and m.situacao = 'vigente') then
      raise exception 'Esta loja já tem marco inicial vigente. Nada foi gravado.';
    end if;
    v_av := public._fechamento_marco_avaliar(v_t, v_l, (p->>'inventario_id')::uuid);
    if (v_av->>'bloqueios')::int > 0 then
      raise exception 'Inventário não serve como marco: %. Nada foi gravado.',
        (select string_agg(x->>'codigo' || ' ' || (x->>'mensagem'), ' | ') from jsonb_array_elements(v_av->'itens_avaliacao') x where x->>'nivel' = 'BLOQUEIO');
    end if;
    insert into public.estoque_marco_inicial (tenant_id, loja_id, inventario_id, data_marco, primeira_competencia, valor, itens,
        avaliacao, motivo, evidencia, registrado_por, registrado_por_id, canal)
    values (v_t, v_l, (v_av->>'inventario_id')::uuid, (v_av->>'data_contagem')::date, v_av->>'primeira_competencia',
        (v_av->>'valor')::numeric, (v_av->>'itens')::int, v_av, v_mot, nullif(btrim(p->>'evidencia'), ''),
        v_ex->>'nome', nullif(v_ex->>'id', '')::uuid, v_ex->>'canal')
    returning id into v_id;
    return jsonb_build_object('ok', true, 'marco_id', v_id, 'primeira_competencia', v_av->>'primeira_competencia',
                              'valor', v_av->'valor', 'itens', v_av->'itens', 'canal', v_ex->>'canal');
  end $fn$;
  revoke all on function public.fechamento_marco_registrar(jsonb) from public, anon;
  grant execute on function public.fechamento_marco_registrar(jsonb) to authenticated;

  -- ── 9) CONFERÊNCIA + REGISTRO DA ETAPA ───────────────────────────────────────────────────
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_s1 from public.saldo_estoque;
  if v_s0 is distinct from v_s1 then raise exception 'PARADO: saldos/custos mudaram durante a instalação. Nada foi alterado.'; end if;
  select concat_ws('|', (select count(*) from public.entradas_estoque), (select count(*) from public.saidas_estoque),
                        (select count(*) from public.inventario_itens), (select count(*) from public.fechamento_custo),
                        (select count(*) from public.permissoes_especiais))
    into v_m1;
  if v_m0 is distinct from v_m1 then raise exception 'PARADO: movimentos/inventários/fechamentos/permissões mudaram durante a instalação (% → %). Nada foi alterado.', v_m0, v_m1; end if;
  if exists (select 1 from public.estoque_marco_inicial) or exists (select 1 from public.fechamento_versoes) then
    raise exception 'PARADO: a instalação não pode registrar marco nem versão de fechamento. Nada foi alterado.';
  end if;

  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('e2_8_p1a', now(), null, jsonb_build_object(
    'arquivo', 'supabase/e2_8_p1a_fechamento_versionado.sql',
    'modo', 'observacao (tela atual inalterada; tela nova = passo 2)',
    'metodologia', 'e2_8_p1a/2026-12-17',
    'marco', 'inventário de fechamento de nov/2026 (completo + custos validados) → 1º mês dez; senão 31/12 → jan; escolha por loja aprovada pelo dono antes de registrar',
    'permissoes', jsonb_build_array('fechar_competencia', 'reabrir_competencia')));
end $instalacao$;
