-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 5 — ENCERRAMENTO DE INVENTÁRIO PELO MOTOR CENTRAL
--   1) Ajustes do inventário passam pelo motor (livro-razão, trava de duplicidade, mês fechado,
--      acesso por loja). A conta é a MESMA de hoje: reconcilia NA DATA da contagem e preserva o que
--      entrou/saiu depois. Só itens CONTADOS são ajustados (em branco = não contado; 0 = contado zero).
--   2) Simulação (mesmo botão): contados, não contados, faltas, sobras, saldos negativos e
--      divergências — revalidada na confirmação (assinatura).
--   3) Saldo negativo NÃO é mais zerado: fica visível e vira OCORRÊNCIA registrada (não some com
--      entrada posterior).
--   4) Divergência estrutural (saldo guardado ≠ histórico de movimentações) NÃO é corrigida pelo
--      inventário: fica como está e vira OCORRÊNCIA registrada.
--   5) Conflitos bloqueados: inventário mais novo já encerrado com itens em comum, inventário mais
--      antigo ainda aberto com itens em comum, duplicado na mesma data, item duplicado, data futura,
--      mês fechado, nenhum item contado.
--   6) Custo médio preservado (falta não mexe; sobra entra pelo custo atual; item sem custo usa o
--      preço de compra do cadastro — igual a hoje). Falta continua "Ajuste de inventário" (NÃO perda).
--   7) Reabrir: permissão especial 'reabrir_inventario' por loja + justificativa + registro. O novo
--      encerramento acerta só a diferença (não duplica ajustes nem mexe no que veio depois).
--   8) Encerrar/reabrir só pelas funções; contagem de inventário encerrado não muda pela API.
--
-- Sem correção retroativa: nenhum inventário é encerrado/alterado por este script.
-- Reversão: sql_avulso/e2_etapa5_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) PERMISSÃO ESPECIAL NOVA: reabrir_inventario ──────────────────────────────────────────
do $$
declare v_con text; v_def text;
begin
  select c.conname, pg_get_constraintdef(c.oid) into v_con, v_def
    from pg_constraint c
   where c.conrelid = 'public.permissoes_especiais'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%reabrir_competencia%'
   limit 1;
  if v_con is null then
    raise exception 'Regra de permissões especiais não encontrada.';
  end if;
  if v_def not like '%''reabrir_inventario''%' then
    if position('ARRAY[' in v_def) = 0 then
      raise exception 'Formato inesperado da regra de permissões especiais: %', v_def;
    end if;
    execute format('alter table public.permissoes_especiais drop constraint %I', v_con);
    execute format('alter table public.permissoes_especiais add constraint %I %s', v_con,
                   replace(v_def, 'ARRAY[', 'ARRAY[''reabrir_inventario''::text, '));
  end if;
end $$;

-- a tela de usuários passa a gerenciar também 'reabrir_inventario' (resto igual à 4B)
create or replace function public.salvar_permissoes_especiais(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u       public.usuarios;
  v_alvo  public.usuarios;
  it      jsonb;
  v_perm  text;
  v_lojas uuid[];
  v_keep  text[] := '{}';
  v_mot   text := nullif(btrim(p->>'motivo'), '');
  c_geridas constant text[] := array['excluir_entrada_com_dependencias', 'estornar_nfe_com_dependencias', 'reabrir_inventario'];
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
  if lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' then
    raise exception 'Somente administradores podem conceder ou retirar permissões especiais.';
  end if;

  select * into v_alvo from public.usuarios where id = (p->>'usuario_id')::uuid and tenant_id = u.tenant_id;
  if not found then raise exception 'Usuário não encontrado.'; end if;

  for it in select * from jsonb_array_elements(coalesce(p->'permissoes', '[]'::jsonb)) loop
    v_perm := it->>'permissao';
    if v_perm is null or not (v_perm = any (c_geridas)) then
      raise exception 'Permissão especial desconhecida: %', coalesce(v_perm, '(vazia)');
    end if;
    v_lojas := case when jsonb_typeof(it->'lojas') = 'array' and jsonb_array_length(it->'lojas') > 0
                    then array(select x::uuid from jsonb_array_elements_text(it->'lojas') x)
                    else null end;
    if v_lojas is not null and exists (
         select 1 from unnest(v_lojas) l where not public._usuario_acessa_loja(v_alvo.id, l)) then
      raise exception 'Uma das lojas escolhidas não está entre as lojas que % acessa. Ajuste o acesso do usuário primeiro.', coalesce(v_alvo.nome, 'o usuário');
    end if;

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
end $$;
revoke all on function public.salvar_permissoes_especiais(jsonb) from public, anon;
grant execute on function public.salvar_permissoes_especiais(jsonb) to authenticated;

-- ── 2) REGISTROS: ocorrências (por item) e eventos (encerramento/reabertura) ────────────────
create table if not exists public.inventario_ocorrencias (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  loja_id        uuid not null,
  inventario_id  uuid not null references public.inventarios(id),
  insumo_id      uuid not null,
  tipo           text not null check (tipo in ('saldo_negativo', 'divergencia_estrutural')),
  quantidade     numeric not null,          -- saldo negativo resultante · ou (saldo guardado − histórico)
  detalhes       jsonb,
  situacao       text not null default 'aberta' check (situacao in ('aberta', 'analisada')),
  analise        text,
  analisada_por  uuid,
  analisada_em   timestamptz,
  usuario_id     uuid,
  registrado_em  timestamptz not null default now()
);
create index if not exists ix_inv_ocorr_inv on public.inventario_ocorrencias (tenant_id, inventario_id);
create index if not exists ix_inv_ocorr_sit on public.inventario_ocorrencias (tenant_id, situacao);
alter table public.inventario_ocorrencias enable row level security;
drop policy if exists tenant_select on public.inventario_ocorrencias;
create policy tenant_select on public.inventario_ocorrencias
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.inventario_ocorrencias from public, anon, authenticated;
grant select on public.inventario_ocorrencias to authenticated;

create table if not exists public.inventario_eventos (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  loja_id        uuid,
  inventario_id  uuid not null,
  evento         text not null check (evento in ('encerramento', 'reabertura')),
  motivo         text,
  resumo         jsonb,
  usuario_id     uuid,
  usuario_nome   text,
  registrado_em  timestamptz not null default now()
);
create index if not exists ix_inv_eventos_inv on public.inventario_eventos (tenant_id, inventario_id);
alter table public.inventario_eventos enable row level security;
drop policy if exists tenant_select on public.inventario_eventos;
create policy tenant_select on public.inventario_eventos
  for select using (tenant_id = (select get_my_tenant_id()));
revoke all on public.inventario_eventos from public, anon, authenticated;
grant select on public.inventario_eventos to authenticated;
drop trigger if exists trg_inventario_eventos_imutavel on public.inventario_eventos;
create trigger trg_inventario_eventos_imutavel
  before update or delete on public.inventario_eventos
  for each row execute function public.trg_razao_somente_anexar();

-- ── 3) ANÁLISE (simulação e revalidação usam a MESMA conta) ─────────────────────────────────
create or replace function public._inventario_analisar(p_inv uuid, p_travar boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v        public.inventarios;
  v_ref    date;
  v_data   timestamptz;
  v_hoje   date := (now() at time zone 'America/Sao_Paulo')::date;
  v_comp   text;
  v_lnome  text;
  v_bloq   text[] := '{}';
  v_ori    text[] := '{}';
  v_av     text[] := '{}';
  v_itens  jsonb := '[]'::jsonb;
  r        record;
  v_d      date;
  v_dup    text;
  v_cont int := 0; v_nao int := 0; v_zero int := 0; v_sem int := 0; v_f int := 0; v_s int := 0;
  v_neg  int := 0; v_div int := 0;
  v_fv numeric := 0; v_sv numeric := 0;
  v_diff numeric; v_saldo numeric; v_dv numeric; v_final numeric; v_custo numeric; v_val numeric;
begin
  select * into v from public.inventarios where id = p_inv;
  if not found then raise exception 'Inventário não encontrado.'; end if;

  -- referência = data da contagem ao meio-dia (mesma regra de hoje)
  v_ref  := coalesce(v.data_final, v.data_inicial, (v.criado_em at time zone 'America/Sao_Paulo')::date);
  v_data := (v_ref + time '12:00') at time zone 'UTC';
  v_comp := to_char(v_data at time zone 'America/Sao_Paulo', 'YYYY-MM');
  select nome into v_lnome from public.lojas where id = v.loja_id;

  if v.status is distinct from 'ativo' then
    v_bloq := v_bloq || format('o inventário está %s', coalesce(v.status, 'sem situação'));
    v_ori  := v_ori  || 'Só inventário ativo pode ser encerrado.'::text;
  end if;
  if v.loja_id is null then
    v_bloq := v_bloq || 'inventário sem loja'::text;
    v_ori  := v_ori  || 'Cancele este inventário e crie outro escolhendo a loja.'::text;
  end if;
  if v_ref > v_hoje then
    v_bloq := v_bloq || format('a data da contagem (%s) ainda não chegou', to_char(v_ref, 'DD/MM/YYYY'));
    v_ori  := v_ori  || 'Encerre a partir do dia da contagem.'::text;
  end if;
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = v.tenant_id and f.loja_id = v.loja_id
                and f.competencia = v_comp and f.situacao = 'fechado') then
    v_bloq := v_bloq || format('o mês %s está fechado para esta loja', v_comp);
    v_ori  := v_ori  || 'Para encerrar, a diretoria precisa reabrir o Fechamento de Custo desse mês.'::text;
  end if;

  -- conflitos com outros inventários da MESMA loja que têm itens CONTADOS em comum
  select coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) into v_d
    from public.inventarios o
   where o.tenant_id = v.tenant_id and o.loja_id = v.loja_id and o.id <> v.id
     and o.status in ('encerrado', 'fechado')
     and coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) >= v_ref
     and exists (select 1 from public.inventario_itens a
                   join public.inventario_itens b on b.insumo_id = a.insumo_id
                  where a.inventario_id = v.id and a.qtd_contada is not null
                    and b.inventario_id = o.id and b.qtd_contada is not null)
   order by 1 desc limit 1;
  if v_d is not null then
    v_bloq := v_bloq || format('já existe inventário encerrado em %s com itens em comum — encerrar este mudaria aquela contagem', to_char(v_d, 'DD/MM/YYYY'));
    v_ori  := v_ori  || 'Cancele este inventário (o estoque não é alterado) ou faça um novo com a data de hoje.'::text;
  end if;

  v_d := null;
  select coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) into v_d
    from public.inventarios o
   where o.tenant_id = v.tenant_id and o.loja_id = v.loja_id and o.id <> v.id
     and o.status = 'ativo'
     and coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) < v_ref
     and exists (select 1 from public.inventario_itens a
                   join public.inventario_itens b on b.insumo_id = a.insumo_id
                  where a.inventario_id = v.id and a.qtd_contada is not null
                    and b.inventario_id = o.id and b.qtd_contada is not null)
   order by 1 limit 1;
  if v_d is not null then
    v_bloq := v_bloq || format('há um inventário mais antigo desta loja ainda aberto (%s) com itens em comum', to_char(v_d, 'DD/MM/YYYY'));
    v_ori  := v_ori  || format('Encerre ou cancele primeiro o inventário de %s.', to_char(v_d, 'DD/MM/YYYY'));
  end if;

  if exists (select 1 from public.inventarios o
              where o.tenant_id = v.tenant_id and o.loja_id = v.loja_id and o.id <> v.id
                and o.status = 'ativo'
                and coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) = v_ref
                and exists (select 1 from public.inventario_itens a
                              join public.inventario_itens b on b.insumo_id = a.insumo_id
                             where a.inventario_id = v.id and a.qtd_contada is not null
                               and b.inventario_id = o.id and b.qtd_contada is not null)) then
    v_bloq := v_bloq || 'há outro inventário ativo desta loja na mesma data com itens em comum'::text;
    v_ori  := v_ori  || 'Cancele o inventário duplicado antes de encerrar.'::text;
  end if;

  select string_agg(nome, ', ') into v_dup from (
    select i.nome from public.inventario_itens ii join public.insumos i on i.id = ii.insumo_id
     where ii.inventario_id = p_inv and ii.qtd_contada is not null
     group by i.nome, ii.insumo_id having count(*) > 1 order by i.nome limit 5) x;
  if v_dup is not null then
    v_bloq := v_bloq || format('item contado em duplicidade: %s', v_dup);
    v_ori  := v_ori  || 'Deixe só uma linha com contagem para cada item.'::text;
  end if;

  -- trava os saldos dos itens contados (na confirmação), em ordem fixa
  if p_travar and v.loja_id is not null then
    perform 1 from public.saldo_estoque s
     where s.tenant_id = v.tenant_id and s.loja_id = v.loja_id
       and s.insumo_id in (select insumo_id from public.inventario_itens where inventario_id = p_inv and qtd_contada is not null)
     order by s.insumo_id
     for update;
  end if;

  select count(*) into v_nao from public.inventario_itens where inventario_id = p_inv and qtd_contada is null;

  for r in
    select ii.insumo_id, ii.qtd_contada, i.nome, i.preco_compra,
           coalesce(en.ate, 0) - coalesce(sa.ate, 0) as pos,
           coalesce(en.dep, 0) - coalesce(sa.dep, 0) as dep,
           s.quantidade as saldo, s.custo_medio as cm
      from public.inventario_itens ii
      join public.insumos i on i.id = ii.insumo_id
      left join public.saldo_estoque s
             on s.tenant_id = v.tenant_id and s.loja_id = v.loja_id and s.insumo_id = ii.insumo_id
      left join lateral (
        select sum(e.quantidade) filter (where e.criado_em <= v_data) as ate,
               sum(e.quantidade) filter (where e.criado_em >  v_data) as dep
          from public.entradas_estoque e
         where e.insumo_id = ii.insumo_id and coalesce(e.loja_id, v.loja_id) = v.loja_id) en on true
      left join lateral (
        select sum(x.quantidade) filter (where x.criado_em <= v_data) as ate,
               sum(x.quantidade) filter (where x.criado_em >  v_data) as dep
          from public.saidas_estoque x
         where x.insumo_id = ii.insumo_id and coalesce(x.loja_id, v.loja_id) = v.loja_id) sa on true
     where ii.inventario_id = p_inv and ii.qtd_contada is not null
     order by i.nome, ii.insumo_id
  loop
    v_cont  := v_cont + 1;
    if r.qtd_contada = 0 then v_zero := v_zero + 1; end if;
    if r.qtd_contada < 0 then
      v_bloq := v_bloq || format('contagem negativa em %s', r.nome);
      v_ori  := v_ori  || 'Corrija a contagem (não existe quantidade física negativa).'::text;
    end if;
    v_diff  := round(r.qtd_contada - r.pos, 4);                    -- ajuste na data da contagem
    v_saldo := round(coalesce(r.saldo, 0), 4);
    v_dv    := round(v_saldo - (r.pos + r.dep), 4);                 -- saldo guardado − histórico
    v_final := round(v_saldo + v_diff, 4);                          -- saldo depois (sem corrigir v_dv)
    v_custo := case when coalesce(r.cm, 0) > 0 then r.cm else coalesce(r.preco_compra, 0) end;
    v_val   := round(abs(v_diff) * v_custo, 2);
    if v_diff = 0 then v_sem := v_sem + 1;
    elsif v_diff < 0 then v_f := v_f + 1; v_fv := v_fv + v_val;
    else v_s := v_s + 1; v_sv := v_sv + v_val;
    end if;
    if v_final < 0 then v_neg := v_neg + 1; end if;
    if abs(v_dv) > 0.001 then v_div := v_div + 1; end if;

    v_itens := v_itens || jsonb_build_object(
      'insumo_id', r.insumo_id, 'insumo', r.nome, 'contada', r.qtd_contada,
      'posicao_na_data', round(r.pos, 4), 'mov_depois', round(r.dep, 4), 'ajuste', v_diff,
      'saldo_atual', v_saldo, 'saldo_final', v_final, 'divergencia', v_dv,
      'custo_medio_atual', round(coalesce(r.cm, 0), 6), 'custo', round(v_custo, 6), 'valor', v_val,
      'negativo', v_final < 0);
  end loop;

  if v_cont = 0 then
    v_bloq := v_bloq || 'nenhum item foi contado'::text;
    v_ori  := v_ori  || 'Digite a contagem dos itens (em branco = não contado) ou cancele o inventário.'::text;
  end if;
  if v_nao > 0 then
    v_av := v_av || format('%s item(ns) não foram contados e ficarão como estão (não são zerados). Se este é um inventário geral, confira antes de encerrar.', v_nao);
  end if;
  if v_neg > 0 then
    v_av := v_av || format('%s item(ns) ficarão com saldo negativo (saídas lançadas depois da contagem maiores que o contado). Ficam visíveis e registrados para análise.', v_neg);
  end if;
  if v_div > 0 then
    v_av := v_av || format('%s item(ns) têm saldo guardado diferente do histórico de movimentações. O inventário não corrige isso; fica registrado para análise.', v_div);
  end if;

  return jsonb_build_object(
    'inventario_id', v.id, 'loja_id', v.loja_id, 'loja', v_lnome,
    'data_contagem', v_ref, 'referencia', v_data, 'status', v.status,
    'nivel', case when cardinality(v_bloq) > 0 then 'bloqueado' else 'ok' end,
    'bloqueios', to_jsonb(v_bloq), 'orientacoes', to_jsonb(v_ori), 'avisos', to_jsonb(v_av),
    'totais', jsonb_build_object(
      'contados', v_cont, 'nao_contados', v_nao, 'contados_zero', v_zero, 'sem_mudanca', v_sem,
      'faltas', v_f, 'faltas_valor', round(v_fv, 2), 'sobras', v_s, 'sobras_valor', round(v_sv, 2),
      'negativos', v_neg, 'divergencias', v_div),
    'itens', v_itens,
    'assinatura', md5(jsonb_build_object('b', to_jsonb(v_bloq), 'i', v_itens, 'n', v_nao)::text));
end $$;
revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;

-- ── 4) ENCERRAR (simular = p_dry_run true · confirmar = assinatura + chave) ─────────────────
drop function if exists public.encerrar_inventario(uuid, boolean);
create or replace function public.encerrar_inventario(
  p_inventario_id uuid,
  p_dry_run       boolean default false,
  p_assinatura    text    default null,
  p_chave         text    default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v       public.inventarios;
  u       public.usuarios;
  v_an    jsonb;
  it      jsonb;
  v_q     numeric; v_custo numeric; v_cm numeric;
  v_mov   uuid;
  v_ref   date; v_data timestamptz;
  v_mot   text;
  v_nocc  int := 0;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;

  select * into v from public.inventarios where id = p_inventario_id;
  if not found or v.tenant_id is distinct from u.tenant_id then raise exception 'Inventário não encontrado.'; end if;
  if v.loja_id is not null and not public._usuario_acessa_loja(u.id, v.loja_id) then
    raise exception 'Você não tem acesso à loja deste inventário.';
  end if;

  if p_dry_run then
    return public._inventario_analisar(p_inventario_id, false);
  end if;

  v_reserva := public._estoque_reservar_chave(v.tenant_id,
                 case when nullif(btrim(p_chave), '') is not null then 'encerrar_inventario:' || btrim(p_chave) end,
                 'encerrar_inventario');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  -- trava o inventário (2º clique / 2ª aba espera e depois vê "encerrado")
  select * into v from public.inventarios where id = p_inventario_id for update;
  v_an := public._inventario_analisar(p_inventario_id, true);

  if v_an->>'nivel' = 'bloqueado' then
    raise exception 'Não é possível encerrar o inventário: %. %',
      (select string_agg(x, '; ') from jsonb_array_elements_text(v_an->'bloqueios') x),
      coalesce((select string_agg(x, ' ') from jsonb_array_elements_text(v_an->'orientacoes') x), '');
  end if;
  if p_assinatura is not null and p_assinatura is distinct from v_an->>'assinatura' then
    raise exception 'A contagem ou o estoque mudou desde a simulação. Simule de novo antes de encerrar.';
  end if;

  v_ref  := (v_an->>'data_contagem')::date;
  v_data := (v_an->>'referencia')::timestamptz;
  v_mot  := format('Ajuste de inventário de %s (%s)', to_char(v_ref, 'DD/MM/YYYY'), v.id);

  for it in select * from jsonb_array_elements(v_an->'itens') loop
    v_q     := (it->>'ajuste')::numeric;
    v_custo := (it->>'custo')::numeric;
    v_cm    := (it->>'custo_medio_atual')::numeric;
    if v_q > 0 then
      insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
      values (v.tenant_id, (it->>'insumo_id')::uuid, v.loja_id, v_q, round(v_custo, 6), 'ajuste', 'Ajuste de inventário', v_data)
      returning id into v_mov;
      perform public.estoque_movimentar(
        p_tenant => v.tenant_id, p_loja => v.loja_id, p_insumo => (it->>'insumo_id')::uuid, p_delta_qtd => v_q,
        p_origem_tipo => 'inventario', p_origem_id => v_mov::text, p_documento => 'entradas_estoque',
        p_motivo => v_mot, p_data_movimento => v_data,
        -- custo médio preservado; item SEM custo entra pelo preço de compra do cadastro (igual a hoje)
        p_valor_total => case when coalesce(v_cm, 0) <= 0 and v_custo > 0 then round(v_q * v_custo, 6) end,
        p_permite_negativo => true);
    elsif v_q < 0 then
      insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
      values (v.tenant_id, (it->>'insumo_id')::uuid, v.loja_id, abs(v_q), 'ajuste', 'Ajuste de inventário', v_data)
      returning id into v_mov;
      perform public.estoque_movimentar(
        p_tenant => v.tenant_id, p_loja => v.loja_id, p_insumo => (it->>'insumo_id')::uuid, p_delta_qtd => v_q,
        p_origem_tipo => 'inventario', p_origem_id => v_mov::text, p_documento => 'saidas_estoque',
        p_motivo => v_mot, p_data_movimento => v_data, p_permite_negativo => true);
    end if;

    if (it->>'negativo')::boolean then
      insert into public.inventario_ocorrencias (tenant_id, loja_id, inventario_id, insumo_id, tipo, quantidade, detalhes, usuario_id)
      values (v.tenant_id, v.loja_id, v.id, (it->>'insumo_id')::uuid, 'saldo_negativo', (it->>'saldo_final')::numeric,
              jsonb_build_object('contada', it->'contada', 'ajuste', it->'ajuste', 'mov_depois', it->'mov_depois',
                                 'saldo_antes', it->'saldo_atual', 'saldo_final', it->'saldo_final',
                                 'data_contagem', v_ref), u.id);
      v_nocc := v_nocc + 1;
    end if;
    if abs((it->>'divergencia')::numeric) > 0.001 then
      insert into public.inventario_ocorrencias (tenant_id, loja_id, inventario_id, insumo_id, tipo, quantidade, detalhes, usuario_id)
      values (v.tenant_id, v.loja_id, v.id, (it->>'insumo_id')::uuid, 'divergencia_estrutural', (it->>'divergencia')::numeric,
              jsonb_build_object('saldo_guardado', it->'saldo_atual',
                                 'saldo_historico', round((it->>'saldo_atual')::numeric - (it->>'divergencia')::numeric, 4),
                                 'data_contagem', v_ref), u.id);
      v_nocc := v_nocc + 1;
    end if;
  end loop;

  update public.inventarios set status = 'encerrado' where id = v.id;

  insert into public.inventario_eventos (tenant_id, loja_id, inventario_id, evento, resumo, usuario_id, usuario_nome)
  values (v.tenant_id, v.loja_id, v.id, 'encerramento',
          jsonb_build_object('totais', v_an->'totais', 'referencia', v_data, 'avisos', v_an->'avisos', 'ocorrencias', v_nocc),
          u.id, coalesce(u.nome, u.email));

  v_res := jsonb_build_object('ok', true, 'inventario_id', v.id, 'totais', v_an->'totais', 'ocorrencias', v_nocc);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;
revoke all on function public.encerrar_inventario(uuid, boolean, text, text) from public, anon;
grant execute on function public.encerrar_inventario(uuid, boolean, text, text) to authenticated;

-- ── 5) REABRIR (permissão especial por loja + justificativa + registro) ─────────────────────
create or replace function public.reabrir_inventario(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v       public.inventarios;
  u       public.usuarios;
  v_id    uuid := (p->>'inventario_id')::uuid;
  v_just  text := btrim(coalesce(p->>'justificativa', ''));
  v_chave text := nullif(btrim(p->>'chave'), '');
  v_ref   date; v_comp text; v_d date;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;

  select * into v from public.inventarios where id = v_id for update;
  if not found or v.tenant_id is distinct from u.tenant_id then raise exception 'Inventário não encontrado.'; end if;
  if v.loja_id is null or not public._usuario_acessa_loja(u.id, v.loja_id) then
    raise exception 'Você não tem acesso à loja deste inventário.';
  end if;
  if not public.tem_permissao_especial('reabrir_inventario', v.loja_id) then
    raise exception 'Você não tem permissão para reabrir inventário nesta loja. A permissão é concedida pela diretoria no cadastro de usuários.';
  end if;
  if length(v_just) < 15 then
    raise exception 'Escreva a justificativa da reabertura (pelo menos 15 letras).';
  end if;

  v_reserva := public._estoque_reservar_chave(v.tenant_id, case when v_chave is not null then 'reabrir_inventario:' || v_chave end, 'reabrir_inventario');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  if v.status not in ('encerrado', 'fechado') then
    raise exception 'Este inventário não está encerrado.';
  end if;

  v_ref  := coalesce(v.data_final, v.data_inicial, (v.criado_em at time zone 'America/Sao_Paulo')::date);
  v_comp := to_char(((v_ref + time '12:00') at time zone 'UTC') at time zone 'America/Sao_Paulo', 'YYYY-MM');
  if exists (select 1 from public.fechamento_custo f
              where f.tenant_id = v.tenant_id and f.loja_id = v.loja_id
                and f.competencia = v_comp and f.situacao = 'fechado') then
    raise exception 'O mês % está fechado para esta loja. Para reabrir o inventário, a diretoria precisa reabrir antes o Fechamento de Custo desse mês.', v_comp;
  end if;

  select coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) into v_d
    from public.inventarios o
   where o.tenant_id = v.tenant_id and o.loja_id = v.loja_id and o.id <> v.id
     and o.status in ('encerrado', 'fechado')
     and coalesce(o.data_final, o.data_inicial, (o.criado_em at time zone 'America/Sao_Paulo')::date) >= v_ref
     and exists (select 1 from public.inventario_itens a
                   join public.inventario_itens b on b.insumo_id = a.insumo_id
                  where a.inventario_id = v.id and a.qtd_contada is not null
                    and b.inventario_id = o.id and b.qtd_contada is not null)
   order by 1 desc limit 1;
  if v_d is not null then
    raise exception 'Já existe inventário encerrado em % com itens em comum. Reabrir este mudaria aquela contagem — faça um novo inventário.', to_char(v_d, 'DD/MM/YYYY');
  end if;

  -- os ajustes já lançados FICAM; o novo encerramento acerta só a diferença (não duplica)
  update public.inventarios set status = 'ativo' where id = v.id;
  insert into public.inventario_eventos (tenant_id, loja_id, inventario_id, evento, motivo, usuario_id, usuario_nome)
  values (v.tenant_id, v.loja_id, v.id, 'reabertura', v_just, u.id, coalesce(u.nome, u.email));

  v_res := jsonb_build_object('ok', true, 'inventario_id', v.id);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;
revoke all on function public.reabrir_inventario(jsonb) from public, anon;
grant execute on function public.reabrir_inventario(jsonb) to authenticated;

-- ── 6) PROTEÇÃO: encerrar/reabrir só pelas funções; contagem encerrada não muda pela API ────
--    (vale para o app/API; o SQL Editor do administrador segue livre, como hoje)
create or replace function public.trg_inventario_protege()
returns trigger
language plpgsql as $$
declare v_st text;
begin
  if current_user not in ('authenticated', 'anon') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_table_name = 'inventarios' then
    if tg_op = 'DELETE' then
      if old.status in ('encerrado', 'fechado') then
        raise exception 'Inventário encerrado não pode ser excluído.';
      end if;
      return old;
    elsif tg_op = 'INSERT' then
      if new.status in ('encerrado', 'fechado') then
        raise exception 'Inventário novo começa ativo; o encerramento é feito pelo botão Encerrar.';
      end if;
      return new;
    end if;
    if new.status is distinct from old.status
       and (old.status in ('encerrado', 'fechado') or new.status in ('encerrado', 'fechado')) then
      raise exception 'Para encerrar ou reabrir o inventário use os botões da tela (atualize a página se precisar).';
    end if;
    if old.status in ('encerrado', 'fechado')
       and (new.loja_id is distinct from old.loja_id
            or new.data_inicial is distinct from old.data_inicial
            or new.data_final is distinct from old.data_final) then
      raise exception 'Inventário encerrado: loja e datas não podem ser alteradas.';
    end if;
    return new;
  end if;

  -- inventario_itens
  select status into v_st from public.inventarios
   where id = case when tg_op = 'DELETE' then old.inventario_id else new.inventario_id end;
  if v_st in ('encerrado', 'fechado') then
    raise exception 'Inventário encerrado: para alterar a contagem, reabra o inventário.';
  end if;
  if tg_op = 'UPDATE' and new.inventario_id is distinct from old.inventario_id then
    select status into v_st from public.inventarios where id = old.inventario_id;
    if v_st in ('encerrado', 'fechado') then
      raise exception 'Inventário encerrado: para alterar a contagem, reabra o inventário.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.trg_inventario_protege() from public, anon, authenticated;

drop trigger if exists trg_inventario_protege on public.inventarios;
create trigger trg_inventario_protege
  before insert or update or delete on public.inventarios
  for each row execute function public.trg_inventario_protege();
drop trigger if exists trg_inventario_protege on public.inventario_itens;
create trigger trg_inventario_protege
  before insert or update or delete on public.inventario_itens
  for each row execute function public.trg_inventario_protege();

commit;

-- ── CONFERÊNCIA (só leitura) ────────────────────────────────────────────────────────────────
select 'encerrar_inventario (nova)' as item,
       (select count(*) from pg_proc where proname = 'encerrar_inventario' and pronamespace = 'public'::regnamespace)::text as valor,
       'esperado 1 (só a versão nova)' as esperado
union all select 'encerrar_inventario DEFINER',
       (select prosecdef from pg_proc where oid = 'public.encerrar_inventario(uuid, boolean, text, text)'::regprocedure)::text, 'true'
union all select 'anon executa encerrar?',
       has_function_privilege('anon', 'public.encerrar_inventario(uuid, boolean, text, text)', 'execute')::text, 'false'
union all select 'reabrir_inventario existe',
       (to_regprocedure('public.reabrir_inventario(jsonb)') is not null)::text, 'true'
union all select 'app executa _inventario_analisar?',
       has_function_privilege('authenticated', 'public._inventario_analisar(uuid, boolean)', 'execute')::text, 'false'
union all select 'permissão reabrir_inventario aceita',
       (select bool_or(pg_get_constraintdef(c.oid) like '%reabrir_inventario%') from pg_constraint c
         where c.conrelid = 'public.permissoes_especiais'::regclass and c.contype = 'c')::text, 'true'
union all select 'gatilhos de proteção',
       (select count(*) from pg_trigger where tgname = 'trg_inventario_protege')::text, '2'
union all select 'tabelas novas',
       ((to_regclass('public.inventario_ocorrencias') is not null) and (to_regclass('public.inventario_eventos') is not null))::text, 'true'
union all select 'inventários ativos (não mexidos)',
       (select count(*) from public.inventarios where status = 'ativo')::text, 'igual ao antes (14 na medição)';
