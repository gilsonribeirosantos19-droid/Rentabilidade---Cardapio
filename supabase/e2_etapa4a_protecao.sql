-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 4A — PROTEÇÃO DO BANCO
--   1) Mês fechado: horário de Brasília + confere a data ORIGINAL e a NOVA ao alterar
--   2) Permissões especiais por USUÁRIO (não vão automaticamente para admin/gerente)
--   3) Análise de dependências (movimentos posteriores, inventário, ajuste, transferência, produção)
--   4) Exclusão de entrada manual: livre / exceção autorizada / bloqueada
--   5) Edição de saída: chave de repetição antes da busca + bloqueio se inventário/ajuste posterior
--
-- Rotina comum NÃO muda. Sem correção retroativa. Reversão: sql_avulso/e2_etapa4a_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) MÊS FECHADO ─────────────────────────────────────────────────────────────────────────
create or replace function public.bloqueia_mov_mes_fechado()
returns trigger language plpgsql as $$
declare v_comp text;
begin
  -- data NOVA (inclusão e alteração) — mês pelo horário de Brasília (igual ao motor)
  if new.criado_em is not null and new.loja_id is not null then
    v_comp := to_char(new.criado_em at time zone 'America/Sao_Paulo', 'YYYY-MM');
    if exists (select 1 from public.fechamento_custo f
                where f.tenant_id = new.tenant_id and f.loja_id = new.loja_id
                  and f.competencia = v_comp and f.situacao = 'fechado') then
      raise exception 'Mês % já fechado para esta loja — reabra o Fechamento de Custo para lançar/editar nessa data.', v_comp;
    end if;
  end if;
  -- data ORIGINAL (alteração): não deixa tirar um lançamento de dentro de um mês fechado
  if tg_op = 'UPDATE' and old.criado_em is not null and old.loja_id is not null then
    v_comp := to_char(old.criado_em at time zone 'America/Sao_Paulo', 'YYYY-MM');
    if exists (select 1 from public.fechamento_custo f
                where f.tenant_id = old.tenant_id and f.loja_id = old.loja_id
                  and f.competencia = v_comp and f.situacao = 'fechado') then
      raise exception 'Mês % já fechado para esta loja — não é possível alterar movimentação dessa data. Reabra o Fechamento de Custo.', v_comp;
    end if;
  end if;
  return new;
end $$;

create or replace function public.bloqueia_exclusao_mes_fechado()
returns trigger language plpgsql as $$
declare v_comp text;
begin
  if old.criado_em is null or old.loja_id is null then return old; end if;
  v_comp := to_char(old.criado_em at time zone 'America/Sao_Paulo', 'YYYY-MM');
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = old.tenant_id and f.loja_id = old.loja_id
                and f.competencia = v_comp and f.situacao = 'fechado') then
    raise exception 'Mês % já fechado para esta loja — não é possível excluir/estornar movimentação dessa data. Reabra o Fechamento de Custo.', v_comp;
  end if;
  return old;
end $$;
revoke all on function public.bloqueia_exclusao_mes_fechado() from public, anon, authenticated;

-- ── 2) PERMISSÕES ESPECIAIS (por usuário, concedidas nominalmente) ──────────────────────────
create table if not exists public.permissoes_especiais (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  usuario_id   uuid not null references public.usuarios(id) on delete cascade,
  permissao    text not null check (permissao in (
                 'excluir_entrada_com_dependencias',
                 'estornar_nfe_com_dependencias',
                 'reabrir_competencia')),
  motivo       text,
  concedida_por text not null default current_user,
  concedida_em timestamptz not null default now(),
  unique (tenant_id, usuario_id, permissao)
);
alter table public.permissoes_especiais enable row level security;
drop policy if exists tenant_select on public.permissoes_especiais;
create policy tenant_select on public.permissoes_especiais
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.permissoes_especiais from public, anon, authenticated;
grant select on public.permissoes_especiais to authenticated;
drop trigger if exists trg_aud_permissoes_especiais on public.permissoes_especiais;
create trigger trg_aud_permissoes_especiais after insert or update or delete on public.permissoes_especiais
  for each row execute function public.fn_auditoria();

create or replace function public.tem_permissao_especial(p_permissao text)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.permissoes_especiais pe
      join public.usuarios u on u.id = pe.usuario_id
     where pe.usuario_id = auth.uid()
       and pe.tenant_id = u.tenant_id
       and pe.permissao = p_permissao
       and u.ativo is not false)
$$;
revoke all on function public.tem_permissao_especial(text) from public, anon;
grant execute on function public.tem_permissao_especial(text) to authenticated;

-- ── 3) DEPENDÊNCIAS de um lançamento (o que aconteceu DEPOIS dele no mesmo insumo/loja) ─────
create or replace function public._estoque_dependencias(p_tenant uuid, p_loja uuid, p_insumo uuid, p_desde timestamptz, p_ignorar uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s_cons int; s_aj int; s_tr int; s_prod int;
  e_out int; e_aj_qtd int; e_aj_custo int; e_tr int; e_prod int;
  v_inv int;
begin
  select count(*) filter (where coalesce(tipo, '') not in ('ajuste', 'transferencia', 'producao')),
         count(*) filter (where tipo = 'ajuste'),
         count(*) filter (where tipo = 'transferencia'),
         count(*) filter (where tipo = 'producao')
    into s_cons, s_aj, s_tr, s_prod
    from public.saidas_estoque
   where tenant_id = p_tenant and loja_id = p_loja and insumo_id = p_insumo
     and criado_em > p_desde and id is distinct from p_ignorar;

  select count(*) filter (where coalesce(tipo, '') not in ('ajuste', 'transferencia', 'producao')),
         count(*) filter (where tipo = 'ajuste' and coalesce(quantidade, 0) <> 0),
         count(*) filter (where tipo = 'ajuste' and coalesce(quantidade, 0) = 0),
         count(*) filter (where tipo = 'transferencia'),
         count(*) filter (where tipo = 'producao')
    into e_out, e_aj_qtd, e_aj_custo, e_tr, e_prod
    from public.entradas_estoque
   where tenant_id = p_tenant and loja_id = p_loja and insumo_id = p_insumo
     and criado_em > p_desde and id is distinct from p_ignorar;

  -- inventário ENCERRADO com data de contagem igual/depois do lançamento, que contou este insumo
  select count(*) into v_inv
    from public.inventarios iv
   where iv.tenant_id = p_tenant and iv.loja_id = p_loja and iv.status = 'encerrado'
     and (coalesce(iv.data_final, iv.data_inicial, iv.data_inventario, iv.fechado_em::date, iv.criado_em::date) + time '12:00')::timestamptz >= p_desde
     and (exists (select 1 from public.inventario_itens ii
                   where ii.inventario_id = iv.id and ii.insumo_id = p_insumo and ii.qtd_contada is not null)
          or exists (select 1 from public.itens_inventario it
                   where it.inventario_id = iv.id and it.insumo_id = p_insumo and it.qtd_contada is not null));

  return jsonb_build_object(
    'saidas_consumo', s_cons, 'saidas_ajuste', s_aj, 'saidas_transferencia', s_tr, 'saidas_producao', s_prod,
    'entradas_outras', e_out, 'entradas_ajuste_qtd', e_aj_qtd, 'entradas_ajuste_custo', e_aj_custo,
    'entradas_transferencia', e_tr, 'entradas_producao', e_prod, 'inventarios', v_inv);
end $$;
revoke all on function public._estoque_dependencias(uuid, uuid, uuid, timestamptz, uuid) from public, anon, authenticated;

-- ── 4) EXCLUSÃO DE ENTRADA MANUAL — livre / exceção autorizada / bloqueada ──────────────────
--  livre    : nada depois dela, ou só outras entradas comuns (a conta de custo é exata)
--  exceção  : houve SAÍDAS comuns depois (consumo/perda) e o saldo ainda cobre a entrada
--             → só com a permissão especial + justificativa (≥ 15 letras); custo = PROVISÓRIO
--  bloqueada: inventário, ajuste, transferência ou produção depois dela, ou saldo menor que a entrada
--             (impacto não determinável com segurança) — nem a exceção libera
create or replace function public.excluir_entrada_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_id     uuid := (p->>'entrada_id')::uuid;
  v_chave  text := nullif(btrim(p->>'chave'), '');
  v_exc    text := nullif(btrim(p->>'excecao_motivo'), '');
  e public.entradas_estoque;
  v_origem text; v_q numeric; v_cm numeric; v_qtd numeric; v_valor numeric; v_nq numeric; v_ncm numeric;
  v_dep jsonb; v_nivel text; v_porque text;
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

  -- dependências
  v_dep := public._estoque_dependencias(v_tenant, e.loja_id, e.insumo_id, e.criado_em, e.id);
  v_porque := concat_ws(', ',
    case when (v_dep->>'inventarios')::int > 0 then 'inventário posterior' end,
    case when (v_dep->>'saidas_ajuste')::int + (v_dep->>'entradas_ajuste_qtd')::int > 0 then 'ajuste de estoque posterior' end,
    case when (v_dep->>'entradas_ajuste_custo')::int > 0 then 'ajuste de custo médio posterior' end,
    case when (v_dep->>'saidas_transferencia')::int + (v_dep->>'entradas_transferencia')::int > 0 then 'transferência posterior' end,
    case when (v_dep->>'saidas_producao')::int + (v_dep->>'entradas_producao')::int > 0 then 'produção posterior' end,
    case when v_qtd > 0 and v_q < v_qtd then 'saldo atual menor que a entrada (mercadoria já usada)' end);
  if v_porque <> '' then
    v_nivel := 'bloqueado';
  elsif (v_dep->>'saidas_consumo')::int > 0 then
    v_nivel := 'excecao';
  else
    v_nivel := 'livre';
  end if;

  if v_nivel = 'bloqueado' then
    raise exception 'Não é possível excluir esta entrada: %. O impacto no estoque e no custo não pode ser determinado com segurança — a correção deve ser feita pelo estorno rastreável (em desenvolvimento).', v_porque;
  end if;
  if v_nivel = 'excecao' then
    if not public.tem_permissao_especial('excluir_entrada_com_dependencias') then
      raise exception 'Esta entrada já teve % saída(s) depois dela. A exclusão exige a permissão especial "excluir entrada com dependências".', (v_dep->>'saidas_consumo')::int;
    end if;
    if v_exc is null or length(v_exc) < 15 then
      raise exception 'Esta entrada já teve saídas depois dela. Informe a justificativa da exclusão (mínimo 15 caracteres).';
    end if;
  end if;

  -- conta (custo: tira o valor da entrada da média só se o saldo ainda contém a entrada inteira)
  v_valor := v_qtd * coalesce(e.custo_unitario, 0);
  v_nq  := round(v_q - v_qtd, 4);
  v_ncm := v_cm;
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

  -- exceção: documento original + motivo + responsável + impactos (custo marcado como provisório)
  if v_nivel = 'excecao' then
    insert into public.estoque_correcoes_excecao (tenant_id, tabela, registro_id, operacao, origem, antes, depois, motivo, usuario_id)
    values (v_tenant, 'entradas_estoque', v_id, 'DELETE', 'entrada manual com dependências', to_jsonb(e),
            jsonb_build_object('saldo_antes', v_q, 'saldo_depois', v_nq, 'custo_antes', round(v_cm, 6), 'custo_depois', v_ncm,
                               'custo_provisorio', true, 'dependencias', v_dep),
            v_exc, auth.uid());
  end if;

  v_res := jsonb_build_object('ok', true, 'saldo', v_nq, 'custo', v_ncm, 'nivel', v_nivel, 'custo_provisorio', v_nivel = 'excecao');
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 5) EDIÇÃO DE SAÍDA — chave antes da busca + bloqueio por inventário/ajuste posterior ─────
create or replace function public.editar_saida_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_saida  uuid := (p->>'saida_id')::uuid;
  v_nova   numeric := coalesce((p->>'nova_qtd')::numeric, 0);
  v_chave  text := nullif(btrim(p->>'chave'), '');
  s public.saidas_estoque;
  v_origem text; v_qA numeric; v_qN numeric; v_old numeric; v_dep jsonb; v_porque text;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_saida is null then raise exception 'tenant/loja/insumo/saida são obrigatórios'; end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_nova < 0 then raise exception 'quantidade inválida'; end if;

  -- trava contra repetição ANTES de procurar a saída (a 2ª chamada com a mesma chave responde 'já feita')
  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'editar_saida:' || v_chave end, 'editar_saida');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  select * into s from public.saidas_estoque where id = v_saida and tenant_id = v_tenant for update;
  if not found then raise exception 'saída não encontrada'; end if;
  if (nullif(p->>'loja_id', '') is not null and (p->>'loja_id')::uuid is distinct from s.loja_id)
     or (nullif(p->>'insumo_id', '') is not null and (p->>'insumo_id')::uuid is distinct from s.insumo_id) then
    raise exception 'A saída não corresponde à loja/insumo informados.';
  end if;
  v_origem := public.estoque_mov_origem('saidas_estoque', s.id, s.tipo, s.motivo, null);
  if v_origem is not null then
    raise exception 'Esta saída foi gerada automaticamente (%). Ela não pode ser editada pela tela de saídas.', v_origem;
  end if;

  -- inventário/ajuste/transferência DEPOIS desta saída já "fixou" o saldo: mexer nela distorceria a contagem
  v_dep := public._estoque_dependencias(v_tenant, s.loja_id, s.insumo_id, s.criado_em, s.id);
  v_porque := concat_ws(', ',
    case when (v_dep->>'inventarios')::int > 0 then 'inventário posterior' end,
    case when (v_dep->>'saidas_ajuste')::int + (v_dep->>'entradas_ajuste_qtd')::int > 0 then 'ajuste de estoque posterior' end,
    case when (v_dep->>'saidas_transferencia')::int + (v_dep->>'entradas_transferencia')::int > 0 then 'transferência posterior' end);
  if v_porque <> '' then
    raise exception 'Não é possível editar esta saída: % já considerou o saldo depois dela. Corrija com um novo lançamento.', v_porque;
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
  v_qN  := greatest(0, round(v_qA + v_old - v_nova, 4));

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

-- ── 6) PERMISSÕES ──────────────────────────────────────────────────────────────────────────
revoke all     on function public.excluir_entrada_estoque(jsonb) from public, anon;
revoke all     on function public.editar_saida_estoque(jsonb)    from public, anon;
grant  execute on function public.excluir_entrada_estoque(jsonb) to authenticated;
grant  execute on function public.editar_saida_estoque(jsonb)    to authenticated;

commit;

-- Conferência
select r.item, r.valor
  from (
    select 1 as o, 'mês fechado pelo horário de Brasília' as item,
           ((select prosrc from pg_proc where oid = 'public.bloqueia_mov_mes_fechado()'::regprocedure) like '%America/Sao_Paulo%'
            and (select prosrc from pg_proc where oid = 'public.bloqueia_exclusao_mes_fechado()'::regprocedure) like '%America/Sao_Paulo%')::text as valor
    union all select 2, 'alteração confere a data original',
           ((select prosrc from pg_proc where oid = 'public.bloqueia_mov_mes_fechado()'::regprocedure) like '%data ORIGINAL%')::text
    union all select 3, 'permissões especiais concedidas (esperado 0)',
           (select count(*) from public.permissoes_especiais)::text
    union all select 4, 'app pode gravar permissão especial (esperado false)',
           has_table_privilege('authenticated', 'public.permissoes_especiais', 'insert')::text
    union all select 5, 'exclusão de entrada com dependências',
           ((select prosrc from pg_proc where oid = 'public.excluir_entrada_estoque(jsonb)'::regprocedure) like '%_estoque_dependencias%')::text
    union all select 6, 'edição de saída: chave antes da busca',
           ((select prosrc from pg_proc where oid = 'public.editar_saida_estoque(jsonb)'::regprocedure) like '%ANTES de procurar a saída%')::text
    union all select 7, 'anon executa exclusão/edição (esperado false)',
           (has_function_privilege('anon', 'public.excluir_entrada_estoque(jsonb)', 'execute')
            or has_function_privilege('anon', 'public.editar_saida_estoque(jsonb)', 'execute'))::text
  ) r order by r.o;
