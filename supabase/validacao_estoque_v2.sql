-- ════════════════════════════════════════════════════════════════════════════════════════════
-- VALIDAÇÃO DE ESTOQUE — v2 (ajustes pedidos em 09/12/2026, antes da ativação na Sushi PN)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Pré-requisito: supabase/validacao_estoque_emergencial.sql já aplicada (09/12).
--
-- O que muda
--   1) Ativação POR LOJA (lojas_ativas na configuração; vazio = todas as lojas do tenant).
--   2) Mensagens claras: quantidade e unidade no padrão brasileiro, motivo do bloqueio e como corrigir.
--   3) Brechas fechadas:
--      • saída do tipo "ajuste" só é aceita quando vem do Inventário (encerrar_inventario) ou do
--        Ajuste de Estoque (ajustar_estoque_loja). Lançada direto pela API → bloqueada.
--      • motivo "Distribuição #…" só fica fora da regra quando vem da Distribuição do CD
--        (atender_requisicao). Digitado à mão → passa pela regra normal.
--      • saída já gravada: não é permitido trocar tipo, loja, insumo ou motivo (estornar e lançar de novo).
--      A origem é verificada pela pilha de chamadas do banco (PG_CONTEXT) — NENHUMA função existente é alterada.
--   4) Revisão das exceções: classificação legítima / irregular / pendente de investigação,
--      com histórico só-anexar. A revisão NÃO mexe no estoque.
--   5) Exceção passa a guardar saldo resultante e unidade.
--
-- O que NÃO muda: nenhuma função existente, nenhum dado de saída/saldo/custo, nenhum outro tenant
-- (a configuração continua só com o tenant de testes ativo).
-- Reversão: sql_avulso/validacao_estoque_reversao.sql (os níveis continuam valendo; o nível 3 inclui o histórico).
-- ════════════════════════════════════════════════════════════════════════════════════════════

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Ativação por loja
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.estoque_validacao_config
  add column if not exists lojas_ativas uuid[];          -- null ou vazio = todas as lojas do tenant

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Exceções: classificação, saldo resultante, unidade, novo status
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.estoque_excecoes
  add column if not exists classificacao   text,
  add column if not exists saldo_resultante numeric,
  add column if not exists unidade          text;

alter table public.estoque_excecoes drop constraint if exists estoque_excecoes_classificacao_check;
alter table public.estoque_excecoes add constraint estoque_excecoes_classificacao_check
  check (classificacao is null or classificacao in ('legitima','irregular','pendente_investigacao'));

alter table public.estoque_excecoes drop constraint if exists estoque_excecoes_status_check;
alter table public.estoque_excecoes add constraint estoque_excecoes_status_check
  check (status in ('pendente_revisao','aprovada','silencioso','em_investigacao','revisada'));

create index if not exists ix_est_exc_loja_data on public.estoque_excecoes (tenant_id, loja_id, criado_em desc);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Histórico da ocorrência (só-anexar: ninguém edita nem apaga)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.estoque_excecoes_historico (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  excecao_id    uuid not null references public.estoque_excecoes(id) on delete cascade,
  evento        text not null check (evento in ('criada','classificada')),
  status        text,
  classificacao text,
  observacao    text,
  usuario_id    uuid,
  usuario_nome  text,
  criado_em     timestamptz not null default now()
);
create index if not exists ix_est_exc_hist on public.estoque_excecoes_historico (excecao_id, criado_em);

alter table public.estoque_excecoes_historico enable row level security;
drop policy if exists tenant_select on public.estoque_excecoes_historico;
create policy tenant_select on public.estoque_excecoes_historico
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.estoque_excecoes_historico from anon, authenticated;
grant select on public.estoque_excecoes_historico to authenticated;

create or replace function public.trg_bloqueia_alteracao_historico()
returns trigger language plpgsql as $$
begin
  raise exception 'O histórico das exceções de estoque não pode ser alterado nem apagado.';
end $$;
drop trigger if exists trg_hist_somente_anexar on public.estoque_excecoes_historico;
create trigger trg_hist_somente_anexar
  before update or delete on public.estoque_excecoes_historico
  for each row execute function public.trg_bloqueia_alteracao_historico();

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Número no padrão brasileiro para as mensagens: 4800 → "4.800" · 4.8 → "4,8" · com unidade
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._fmt_qtd_br(p numeric, p_un text default null)
returns text language sql immutable as $$
  select case when p is null then '—' else
    regexp_replace(
      translate(to_char(round(p, 3), 'FM999,999,999,990.000'), ',.', '.,'),
      ',?0+$', '')
    || coalesce(' ' || nullif(btrim(p_un), ''), '')
  end
$$;

-- loja está no escopo da regra?
create or replace function public._estoque_loja_ativa(p_cfg public.estoque_validacao_config, p_loja uuid)
returns boolean language sql immutable as $$
  select p_cfg.lojas_ativas is null or cardinality(p_cfg.lojas_ativas) = 0 or p_loja = any (p_cfg.lojas_ativas)
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) GATILHO (substitui o da v1)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.trg_validar_saida_estoque()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cfg   public.estoque_validacao_config;
  av    jsonb;
  v_aut public.estoque_autorizacoes;
  v_uid uuid := auth.uid();
  v_nome text; v_un text; v_ins text; v_ctx text;
  v_exige boolean; v_acima boolean;
  v_ant numeric; v_delta numeric; v_fonte text; v_exc uuid; v_status text;
  v_de_inventario boolean; v_de_distribuicao boolean;
begin
  -- Tenant sem a regra ligada (ex.: Sushi PN hoje): sai aqui e NADA muda.
  select * into cfg from public.estoque_validacao_config where tenant_id = new.tenant_id and ativo;
  if not found then return new; end if;
  if not public._estoque_loja_ativa(cfg, new.loja_id) then return new; end if;

  -- De onde veio o lançamento (pilha de chamadas do banco; não dá para forjar pela API).
  get diagnostics v_ctx = pg_context;
  v_de_inventario   := v_ctx ~ 'function (public\.)?(encerrar_inventario|ajustar_estoque_loja)\(';
  v_de_distribuicao := v_ctx ~ 'function (public\.)?atender_requisicao\(';

  if tg_op = 'UPDATE' then
    -- Saída já gravada: só a quantidade pode mudar (editar_saida_estoque). Trocar tipo/loja/insumo/motivo = estornar e relançar.
    if (new.tipo is distinct from old.tipo or new.loja_id is distinct from old.loja_id
        or new.insumo_id is distinct from old.insumo_id or new.motivo is distinct from old.motivo)
       and not (v_de_inventario or v_de_distribuicao) then
      raise exception 'AIKO_VALIDACAO:BLOQUEADO|Não é permitido trocar o tipo, a loja, o insumo ou o motivo de uma saída já gravada. Para corrigir, edite a saída para 0 (estorno) e lance de novo com os dados certos.';
    end if;
    if new.quantidade <= old.quantidade then return new; end if;                          -- reduzir nunca é bloqueado
    v_ant := old.quantidade;
  end if;

  -- Ajuste: só pelo Inventário ou pelo Ajuste de Estoque.
  if coalesce(new.tipo, '') = 'ajuste' then
    if v_de_inventario then return new; end if;
    raise exception 'AIKO_VALIDACAO:BLOQUEADO|Saída do tipo "ajuste" só pode ser lançada pelo Inventário ou pela tela de Ajuste de Estoque. Para baixar consumo, perda ou descarte, use a tela de Saídas.';
  end if;
  -- Distribuição do CD: fora da regra só quando vem da Distribuição.
  if v_de_distribuicao and coalesce(new.motivo, '') like 'Distribuição #%' then return new; end if;

  if not (coalesce(new.tipo, '') = any (cfg.tipos_validados)) then return new; end if;

  av := public._estoque_avaliar_saida(cfg, new.loja_id, new.insumo_id, new.tipo, new.quantidade,
                                      case when tg_op = 'UPDATE' then old.id end, v_ant);
  v_exige := (av->>'exige_aprovacao')::boolean;
  v_acima := (av->>'acima_saldo')::boolean;
  v_delta := (av->>'delta')::numeric;
  v_fonte := case av->>'fonte_mediana' when 'loja' then 'mediana da loja' when 'rede' then 'mediana da rede (loja sem histórico suficiente)' else 'sem histórico' end;
  select nome into v_nome from public.usuarios where id = v_uid;
  select nome, coalesce(nullif(unidade_medida, ''), unidade_compra) into v_ins, v_un from public.insumos where id = new.insumo_id;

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
        raise exception 'AIKO_VALIDACAO:APROVACAO|Saída de % de % é %× a % (% em % lançamentos dos últimos % dias). Quantidade muito acima do normal: precisa de aprovação de um administrador ou supervisor, com o login dele. Se foi erro de digitação, corrija a quantidade.',
          public._fmt_qtd_br(new.quantidade, v_un), coalesce(v_ins, 'insumo'), public._fmt_qtd_br((av->>'razao')::numeric),
          v_fonte, public._fmt_qtd_br((av->>'mediana')::numeric, v_un), av->>'amostras', cfg.janela_dias
          using detail = av::text;
      else
        raise exception 'AIKO_VALIDACAO:JUSTIFICATIVA|Saída de % de % é maior que o saldo registrado (%). Para gravar, informe a justificativa (ex.: nota do fornecedor ainda não lançada). Se foi erro de digitação, corrija a quantidade.',
          public._fmt_qtd_br(coalesce(v_delta, new.quantidade), v_un), coalesce(v_ins, 'insumo'), public._fmt_qtd_br((av->>'saldo')::numeric, v_un)
          using detail = av::text;
      end if;
    end if;

    update public.estoque_autorizacoes set usado_em = now(), saida_id = new.id where id = v_aut.id;
    v_status := case when v_aut.aprovador_id is not null then 'aprovada' else 'pendente_revisao' end;

    insert into public.estoque_excecoes (
      tenant_id, loja_id, insumo_id, saida_id, operacao, tipo_mov, regra, quantidade, quantidade_anterior,
      saldo_disponivel, saldo_resultante, unidade, mediana_ref, fonte_mediana, amostras, razao, justificativa,
      responsavel_id, responsavel_nome, aprovacao_id, aprovador_nome, status, data_movimento)
    values (
      new.tenant_id, new.loja_id, new.insumo_id, new.id, lower(tg_op), new.tipo,
      case when v_exige and v_acima then 'acima_saldo_e_fator' when v_exige then 'acima_fator' else 'acima_saldo' end,
      new.quantidade, v_ant, (av->>'saldo')::numeric, (av->>'saldo')::numeric - coalesce(v_delta, new.quantidade), v_un,
      (av->>'mediana')::numeric, av->>'fonte_mediana',
      (av->>'amostras')::int, (av->>'razao')::numeric, v_aut.justificativa,
      coalesce(v_uid, v_aut.operador_id), coalesce(v_nome, v_aut.operador_nome), v_aut.id, v_aut.aprovador_nome,
      v_status, new.criado_em)
    returning id into v_exc;

    insert into public.estoque_excecoes_historico (tenant_id, excecao_id, evento, status, observacao, usuario_id, usuario_nome)
    values (new.tenant_id, v_exc, 'criada', v_status,
            case when v_aut.aprovador_id is not null
                 then 'Aprovada na hora por ' || coalesce(v_aut.aprovador_nome, '?') || case when v_aut.autoaprovacao then ' (autoaprovação)' else '' end || ': ' || v_aut.justificativa
                 else 'Justificativa do lançamento: ' || v_aut.justificativa end,
            coalesce(v_uid, v_aut.operador_id), coalesce(v_nome, v_aut.operador_nome));
  end if;

  -- Modo silencioso (3× / 5×): só registra, não avisa nem bloqueia.
  if av->>'faixa_silenciosa' is not null then
    insert into public.estoque_excecoes (
      tenant_id, loja_id, insumo_id, saida_id, operacao, tipo_mov, regra, faixa, quantidade, quantidade_anterior,
      saldo_disponivel, saldo_resultante, unidade, mediana_ref, fonte_mediana, amostras, razao, responsavel_id, responsavel_nome, status, data_movimento)
    values (
      new.tenant_id, new.loja_id, new.insumo_id, new.id, lower(tg_op), new.tipo, 'alerta_silencioso',
      (av->>'faixa_silenciosa')::numeric, new.quantidade, v_ant, (av->>'saldo')::numeric,
      (av->>'saldo')::numeric - coalesce(v_delta, new.quantidade), v_un, (av->>'mediana')::numeric,
      av->>'fonte_mediana', (av->>'amostras')::int, (av->>'razao')::numeric, v_uid, v_nome, 'silencioso', new.criado_em);
  end if;

  return new;
end $$;

-- Agora o gatilho olha TODA alteração (antes: só a quantidade), para barrar troca de tipo/loja/insumo/motivo.
drop trigger if exists trg_validar_saida_estoque on public.saidas_estoque;
create trigger trg_validar_saida_estoque
  before insert or update on public.saidas_estoque
  for each row execute function public.trg_validar_saida_estoque();

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) Avaliação antes de gravar: respeita as lojas ativas e devolve a fonte da mediana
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
    if not (coalesce(it->>'tipo', '') = any (cfg.tipos_validados))
       or not public._estoque_loja_ativa(cfg, (it->>'loja_id')::uuid) then
      v_out := v_out || jsonb_build_object('insumo_id', it->>'insumo_id', 'loja_id', it->>'loja_id', 'validado', false);
      continue;
    end if;
    v_sid := nullif(it->>'saida_id', '')::uuid; v_ant := null;
    if v_sid is not null then
      select quantidade into v_ant from public.saidas_estoque where id = v_sid and tenant_id = v_tenant;
    end if;
    v_out := v_out || (public._estoque_avaliar_saida(cfg, (it->>'loja_id')::uuid, (it->>'insumo_id')::uuid,
                         it->>'tipo', (it->>'quantidade')::numeric, v_sid, v_ant)
                       || jsonb_build_object('validado', true, 'janela_dias', cfg.janela_dias));
  end loop;

  return jsonb_build_object('ativo', true, 'fator_aprovacao', cfg.fator_aprovacao, 'lojas_ativas', cfg.lojas_ativas, 'itens', v_out);
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) REVISÃO da exceção (admin/supervisor) — classifica e registra no histórico. NÃO mexe no estoque.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.revisar_excecao_estoque(p_id uuid, p_classificacao text, p_observacao text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); u jsonb; v_tenant uuid; v_papel text; v_lojas jsonb;
  cfg public.estoque_validacao_config; e public.estoque_excecoes; v_obs text; v_status text;
begin
  if v_uid is null then raise exception 'login obrigatório'; end if;
  select to_jsonb(x) into u from public.usuarios x where x.id = v_uid;
  if u is null or (u->>'ativo') = 'false' then raise exception 'usuário inativo ou sem cadastro'; end if;
  v_tenant := (u->>'tenant_id')::uuid;
  v_papel  := lower(coalesce(nullif(u->>'role', ''), u->>'perfil', ''));

  select * into cfg from public.estoque_validacao_config where tenant_id = v_tenant;
  if not found then raise exception 'validação de estoque não configurada neste tenant'; end if;
  if not (v_papel = any (cfg.papeis_aprovadores)) then
    raise exception 'Somente administrador ou supervisor pode revisar exceções de estoque.';
  end if;

  if p_classificacao not in ('legitima','irregular','pendente_investigacao') then
    raise exception 'Classificação inválida (use legítima, irregular ou pendente de investigação).';
  end if;
  v_obs := btrim(coalesce(p_observacao, ''));
  if length(v_obs) < 5 then raise exception 'Escreva a observação da revisão (mínimo 5 caracteres).'; end if;

  select * into e from public.estoque_excecoes where id = p_id and tenant_id = v_tenant for update;
  if not found then raise exception 'exceção não encontrada'; end if;

  v_lojas := u->'lojas_acesso';
  if v_papel <> 'admin' and jsonb_typeof(v_lojas) = 'array' and jsonb_array_length(v_lojas) > 0
     and not (v_lojas ? e.loja_id::text) then
    raise exception 'Você não tem acesso a esta loja.';
  end if;

  v_status := case when p_classificacao = 'pendente_investigacao' then 'em_investigacao' else 'revisada' end;
  update public.estoque_excecoes
     set classificacao = p_classificacao, status = v_status,
         revisado_por = v_uid, revisado_em = now(), observacao_revisao = v_obs
   where id = e.id;

  insert into public.estoque_excecoes_historico (tenant_id, excecao_id, evento, status, classificacao, observacao, usuario_id, usuario_nome)
  values (v_tenant, e.id, 'classificada', v_status, p_classificacao, v_obs, v_uid, u->>'nome');

  return jsonb_build_object('ok', true, 'status', v_status, 'classificacao', p_classificacao);
end $$;

-- Exceções da v1 (já gravadas no tenant de testes) ganham o evento "criada" no histórico.
insert into public.estoque_excecoes_historico (tenant_id, excecao_id, evento, status, observacao, usuario_id, usuario_nome, criado_em)
select e.tenant_id, e.id, 'criada', e.status,
       case when e.aprovador_nome is not null then 'Aprovada na hora por ' || e.aprovador_nome || ': ' || coalesce(e.justificativa, '')
            else 'Justificativa do lançamento: ' || coalesce(e.justificativa, '') end,
       e.responsavel_id, e.responsavel_nome, e.criado_em
  from public.estoque_excecoes e
 where e.status <> 'silencioso'
   and not exists (select 1 from public.estoque_excecoes_historico h where h.excecao_id = e.id);

-- Permissões
revoke all on function public._fmt_qtd_br(numeric, text) from public, anon;
grant execute on function public._fmt_qtd_br(numeric, text) to authenticated;
revoke all on function public._estoque_loja_ativa(public.estoque_validacao_config, uuid) from public, anon, authenticated;
revoke all on function public.trg_bloqueia_alteracao_historico() from public, anon, authenticated;
revoke all on function public.trg_validar_saida_estoque() from public, anon, authenticated;
revoke all on function public.avaliar_movimentos_estoque(jsonb) from public, anon;
revoke all on function public.revisar_excecao_estoque(uuid, text, text) from public, anon;
grant execute on function public.avaliar_movimentos_estoque(jsonb) to authenticated;
grant execute on function public.revisar_excecao_estoque(uuid, text, text) to authenticated;

-- Conferência: continua 1 tenant ativo (testes), sem restrição de loja.
select tenant_id, ativo, lojas_ativas, fator_aprovacao, faixas_silenciosas from public.estoque_validacao_config;

commit;
