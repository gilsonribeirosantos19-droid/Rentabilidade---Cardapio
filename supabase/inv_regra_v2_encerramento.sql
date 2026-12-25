-- ════════════════════════════════════════════════════════════════════════════════════════════
-- INVENTÁRIO · REGRA V2 DO ENCERRAMENTO (ALTERA — instala a regra nova; inventários antigos NÃO mudam)
--   Saldo final = quantidade contada + entradas posteriores − saídas posteriores.
--   "Posterior" = data EFETIVA do movimento (o dia do fato, horário de Manaus) DEPOIS do dia da contagem.
--   Tudo que tem a data do dia da contagem (ou antes) já está na contagem — não soma de novo, mesmo se
--   foi digitado depois. Transferência, perda, estorno e edição entram pela data efetiva da linha.
--   O ajuste da contagem continua lançado na data da contagem (entradas/saídas tipo ajuste, pelo motor).
--   Se o saldo guardado estava diferente do histórico, o motor acerta só o saldo (livro-razão
--   'inventario_acerto') e a ocorrência fica registrada como corrigida — antes ela passava adiante.
--   Custo médio: mesmas regras do motor (falta não mexe; sobra pelo custo atual; acerto não mexe no custo).
--   Nova trava: unidade do item convertida depois do dia da contagem → recontar antes de encerrar.
--   LIBERAÇÃO GRADUAL: ao instalar, a regra v2 vale SÓ no tenant de Testes. Sushi PN, Mori e Joya seguem
--   com a regra de hoje até o passo de liberação (sql_avulso/inv_regra_v2_liberar.sql), depois dos testes.
-- Só instala se as 3 funções no banco forem EXATAMENTE as da E2.5/5B (impressão digital conferida).
-- Guarda as versões de hoje em implantacao_etapas (inv_regra_v2) → a reversão volta exatamente a elas.
-- Reversão: supabase/inv_regra_v2_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $instalar$
declare
  v_fa text; v_fe text; v_fp text;
  v_esp_a constant text := '1be01bf2e9a00a66db67f7ce671694e6';
  v_esp_e constant text := '4fc99f3ffe49a638f776630f1313aab3';
  v_esp_p constant text := '8153ce6492300ad17c1f8a2352ecf442';
  v_oa oid := to_regprocedure('public._inventario_analisar(uuid,boolean)');
  v_oe oid := to_regprocedure('public.encerrar_inventario(uuid,boolean,text,text)');
  v_op oid := to_regprocedure('public.inventario_posicoes(uuid)');
begin
  -- 0) PRÉ-REQUISITOS
  if exists (select 1 from public.implantacao_etapas where etapa = 'inv_regra_v2') then
    raise exception 'PARADO, nada alterado: a regra v2 do inventário já foi instalada.';
  end if;
  if v_oa is null or v_oe is null or v_op is null then
    raise exception 'PARADO, nada alterado: falta função da E2.5/5B (análise %, encerrar %, posições %).', v_oa, v_oe, v_op;
  end if;
  if not exists (select 1 from pg_proc where proname = 'estoque_movimentar' and pronamespace = 'public'::regnamespace) then
    raise exception 'PARADO, nada alterado: motor estoque_movimentar não encontrado com a assinatura esperada.';
  end if;
  select md5(regexp_replace(prosrc, '\s', '', 'g')) into v_fa from pg_proc where oid = v_oa;
  select md5(regexp_replace(prosrc, '\s', '', 'g')) into v_fe from pg_proc where oid = v_oe;
  select md5(regexp_replace(prosrc, '\s', '', 'g')) into v_fp from pg_proc where oid = v_op;
  if v_fa <> v_esp_a or v_fe <> v_esp_e or v_fp <> v_esp_p then
    raise exception 'PARADO, nada alterado: as funções no banco não são as esperadas (análise %, encerrar %, posições %). Alguém mudou desde a E2.5 — me mande este erro.',
      v_fa = v_esp_a, v_fe = v_esp_e, v_fp = v_esp_p;
  end if;

  -- 1) GUARDA as versões de hoje (para a reversão exata)
  insert into public.implantacao_etapas (etapa, instalada_em, detalhe)
  values ('inv_regra_v2', now(), jsonb_build_object(
    'descricao', 'Encerramento de inventário: saldo final = contagem + entradas − saídas posteriores (data efetiva)',
    'liberada_todas', false,
    'anterior_analisar', pg_get_functiondef(v_oa),
    'anterior_encerrar', pg_get_functiondef(v_oe),
    'anterior_posicoes', pg_get_functiondef(v_op),
    'impressao_anterior', jsonb_build_object('analisar', v_fa, 'encerrar', v_fe, 'posicoes', v_fp)));

  -- 2) INTERRUPTOR por empresa: só o tenant de Testes usa a regra v2 até a liberação (passo separado)
  execute $novog$create or replace function public._inv_regra_v2(p_tenant uuid) returns boolean
    language sql stable security definer set search_path = public as $g$
      select p_tenant = '00000000-0000-0000-0000-000000000001'::uuid
          or coalesce((select (e.detalhe->>'liberada_todas')::boolean from public.implantacao_etapas e where e.etapa = 'inv_regra_v2'), false)
    $g$$novog$;
  revoke all on function public._inv_regra_v2(uuid) from public, anon;
  grant execute on function public._inv_regra_v2(uuid) to authenticated;

  -- 3) FUNÇÕES NOVAS (tudo neste bloco: se algo falhar, nada fica instalado)
  execute $novoa$create or replace function public._inventario_analisar(p_inv uuid, p_travar boolean)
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
  v_conv text;
  v_v2   boolean;
begin
  select * into v from public.inventarios where id = p_inv;
  if not found then raise exception 'Inventário não encontrado.'; end if;

  -- referência = data da contagem ao meio-dia (mesma regra de hoje)
  v_ref  := coalesce(v.data_final, v.data_inicial, (v.criado_em at time zone 'America/Sao_Paulo')::date);
  v_data := (v_ref + time '12:00') at time zone 'UTC';
  v_comp := to_char(v_data at time zone 'America/Sao_Paulo', 'YYYY-MM');
  select nome into v_lnome from public.lojas where id = v.loja_id;
  v_v2 := public._inv_regra_v2(v.tenant_id);     -- regra v2 liberada para esta empresa?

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

  -- REGRA V2: unidade do item convertida DEPOIS do dia da contagem → a contagem está na unidade antiga
  select string_agg(distinct i.nome, ', ') into v_conv
    from public.estoque_razao rz join public.insumos i on i.id = rz.insumo_id
   where rz.tenant_id = v.tenant_id and rz.loja_id = v.loja_id and rz.origem_tipo = 'conversao_unidade'
     and (rz.registrado_em at time zone 'America/Manaus')::date > v_ref
     and rz.insumo_id in (select insumo_id from public.inventario_itens where inventario_id = p_inv and qtd_contada is not null);
  if v_conv is not null and v_v2 then
    v_bloq := v_bloq || format('a unidade de estoque mudou depois da contagem: %s', v_conv);
    v_ori  := v_ori  || 'Esses itens foram contados na unidade antiga. Corrija a contagem para a unidade nova antes de encerrar.'::text;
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
           coalesce(en.dep, 0) as ent_dep, coalesce(sa.dep, 0) as sai_dep,
           s.quantidade as saldo, s.custo_medio as cm
      from public.inventario_itens ii
      join public.insumos i on i.id = ii.insumo_id
      left join public.saldo_estoque s
             on s.tenant_id = v.tenant_id and s.loja_id = v.loja_id and s.insumo_id = ii.insumo_id
      left join lateral (
        select sum(e.quantidade) filter (where case when v_v2 then (e.criado_em at time zone 'America/Manaus')::date <= v_ref else e.criado_em <= v_data end) as ate,
               sum(e.quantidade) filter (where case when v_v2 then (e.criado_em at time zone 'America/Manaus')::date >  v_ref else e.criado_em >  v_data end) as dep
          from public.entradas_estoque e
         where e.insumo_id = ii.insumo_id and coalesce(e.loja_id, v.loja_id) = v.loja_id) en on true
      left join lateral (
        select sum(x.quantidade) filter (where case when v_v2 then (x.criado_em at time zone 'America/Manaus')::date <= v_ref else x.criado_em <= v_data end) as ate,
               sum(x.quantidade) filter (where case when v_v2 then (x.criado_em at time zone 'America/Manaus')::date >  v_ref else x.criado_em >  v_data end) as dep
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
    v_final := case when v_v2 then round(r.qtd_contada + r.dep, 4)  -- REGRA V2: contagem + entradas − saídas posteriores
                    else round(v_saldo + v_diff, 4) end;            -- regra E2.5 (empresas ainda não liberadas)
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
      'entradas_depois', round(r.ent_dep, 4), 'saidas_depois', round(r.sai_dep, 4),
      'acerto_saldo', round(v_final - v_saldo - v_diff, 4),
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
    v_av := v_av || case when v_v2
      then format('%s item(ns) têm saldo guardado diferente do histórico de movimentações. O encerramento acerta o saldo pela contagem (contagem + movimentos posteriores) e registra a diferença para análise.', v_div)
      else format('%s item(ns) têm saldo guardado diferente do histórico de movimentações. O inventário não corrige isso; fica registrado para análise.', v_div) end;
  end if;

  return jsonb_build_object(
    'inventario_id', v.id, 'loja_id', v.loja_id, 'loja', v_lnome,
    'data_contagem', v_ref, 'referencia', v_data, 'status', v.status, 'regra', case when v_v2 then 'contagem_mais_posteriores' else 'e2_5' end,
    'nivel', case when cardinality(v_bloq) > 0 then 'bloqueado' else 'ok' end,
    'bloqueios', to_jsonb(v_bloq), 'orientacoes', to_jsonb(v_ori), 'avisos', to_jsonb(v_av),
    'totais', jsonb_build_object(
      'contados', v_cont, 'nao_contados', v_nao, 'contados_zero', v_zero, 'sem_mudanca', v_sem,
      'faltas', v_f, 'faltas_valor', round(v_fv, 2), 'sobras', v_s, 'sobras_valor', round(v_sv, 2),
      'negativos', v_neg, 'divergencias', v_div),
    'itens', v_itens,
    'assinatura', md5(jsonb_build_object('b', to_jsonb(v_bloq), 'i', v_itens, 'n', v_nao)::text));
end $$;$novoa$;
  execute $novoe$create or replace function public.encerrar_inventario(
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
  v_nac   int := 0;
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

    -- REGRA V2: saldo guardado diferente do histórico → acerto pelo motor (só saldo + livro-razão; as tabelas
    -- de entradas/saídas já ficam iguais à contagem + posteriores com o ajuste acima)
    v_q := (it->>'acerto_saldo')::numeric;
    if abs(v_q) > 0.0001 then
      perform public.estoque_movimentar(
        p_tenant => v.tenant_id, p_loja => v.loja_id, p_insumo => (it->>'insumo_id')::uuid, p_delta_qtd => v_q,
        p_origem_tipo => 'inventario_acerto', p_origem_id => v.id::text, p_documento => 'inventarios',
        p_motivo => format('Acerto do saldo guardado pela contagem de %s (%s)', to_char(v_ref, 'DD/MM/YYYY'), v.id),
        p_data_movimento => v_data, p_permite_negativo => true);
      v_nac := v_nac + 1;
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
                                 'data_contagem', v_ref, 'corrigida_pelo_inventario', abs(coalesce((it->>'acerto_saldo')::numeric, 0)) > 0.0001,
                                 'acerto', it->'acerto_saldo', 'saldo_final', it->'saldo_final'), u.id);
      v_nocc := v_nocc + 1;
    end if;
  end loop;

  update public.inventarios set status = 'encerrado' where id = v.id;

  insert into public.inventario_eventos (tenant_id, loja_id, inventario_id, evento, resumo, usuario_id, usuario_nome)
  values (v.tenant_id, v.loja_id, v.id, 'encerramento',
          jsonb_build_object('totais', v_an->'totais', 'referencia', v_data, 'avisos', v_an->'avisos', 'ocorrencias', v_nocc,
                             'regra', v_an->>'regra', 'acertos_saldo', v_nac),
          u.id, coalesce(u.nome, u.email));

  v_res := jsonb_build_object('ok', true, 'inventario_id', v.id, 'totais', v_an->'totais', 'ocorrencias', v_nocc, 'acertos_saldo', v_nac);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;$novoe$;
  execute $novop$create or replace function public.inventario_posicoes(p_inventario_id uuid)
returns table (insumo_id uuid, posicao_na_data numeric, mov_depois numeric, custo numeric,
               ajuste_lancado numeric, encerrado_motor boolean)
language sql stable security invoker set search_path = public as $$
  with v as (
    select i.id, i.tenant_id, i.loja_id,
           coalesce(i.data_final, i.data_inicial, (i.criado_em at time zone 'America/Sao_Paulo')::date) as ref,
           ((coalesce(i.data_final, i.data_inicial, (i.criado_em at time zone 'America/Sao_Paulo')::date)
             + time '12:00') at time zone 'UTC') as ref_hora,
           public._inv_regra_v2(i.tenant_id) as v2,
           exists (select 1 from public.inventario_eventos ev
                    where ev.inventario_id = i.id and ev.evento = 'encerramento') as pelo_motor
      from public.inventarios i
     where i.id = p_inventario_id
  ),
  aj as (
    select r.insumo_id, sum(r.delta_qtd) as q
      from public.estoque_razao r, v
     where r.tenant_id = v.tenant_id and r.loja_id = v.loja_id
       and r.origem_tipo = 'inventario'
       and r.motivo like '%(' || v.id::text || ')'
     group by r.insumo_id
  )
  select distinct on (ii.insumo_id)
         ii.insumo_id,
         round(coalesce(en.ate, 0) - coalesce(sa.ate, 0), 4),
         round(coalesce(en.dep, 0) - coalesce(sa.dep, 0), 4),
         round(case when coalesce(s.custo_medio, 0) > 0 then s.custo_medio else coalesce(ins.preco_compra, 0) end, 6),
         case when v.pelo_motor then round(coalesce(aj.q, 0), 4) end,
         v.pelo_motor
    from v
    join public.inventario_itens ii on ii.inventario_id = v.id
    join public.insumos ins on ins.id = ii.insumo_id
    left join public.saldo_estoque s on s.tenant_id = v.tenant_id and s.loja_id = v.loja_id and s.insumo_id = ii.insumo_id
    left join aj on aj.insumo_id = ii.insumo_id
    left join lateral (
      select sum(e.quantidade) filter (where case when v.v2 then (e.criado_em at time zone 'America/Manaus')::date <= v.ref else e.criado_em <= v.ref_hora end) as ate,
             sum(e.quantidade) filter (where case when v.v2 then (e.criado_em at time zone 'America/Manaus')::date >  v.ref else e.criado_em >  v.ref_hora end) as dep
        from public.entradas_estoque e
       where e.insumo_id = ii.insumo_id and coalesce(e.loja_id, v.loja_id) = v.loja_id) en on true
    left join lateral (
      select sum(x.quantidade) filter (where case when v.v2 then (x.criado_em at time zone 'America/Manaus')::date <= v.ref else x.criado_em <= v.ref_hora end) as ate,
             sum(x.quantidade) filter (where case when v.v2 then (x.criado_em at time zone 'America/Manaus')::date >  v.ref else x.criado_em >  v.ref_hora end) as dep
        from public.saidas_estoque x
       where x.insumo_id = ii.insumo_id and coalesce(x.loja_id, v.loja_id) = v.loja_id) sa on true
   order by ii.insumo_id
$$;$novop$;

  -- 4) privilégios iguais aos de antes
  revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;
  revoke all on function public.encerrar_inventario(uuid, boolean, text, text) from public, anon;
  grant execute on function public.encerrar_inventario(uuid, boolean, text, text) to authenticated;
  revoke all on function public.inventario_posicoes(uuid) from public, anon;
  grant execute on function public.inventario_posicoes(uuid) to authenticated;

  update public.implantacao_etapas
     set detalhe = detalhe || jsonb_build_object('impressao_nova', jsonb_build_object(
           'analisar', (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = v_oa),
           'encerrar', (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = v_oe),
           'posicoes', (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = v_op)))
   where etapa = 'inv_regra_v2';
end $instalar$;
