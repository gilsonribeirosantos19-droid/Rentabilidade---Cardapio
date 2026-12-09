-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ENTRADA, SAÍDA e PERDAS passam pelo MOTOR central de estoque
-- (rodar DEPOIS da E1 — supabase/e1_razao_motor_observacao.sql — que já está instalada)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que esta migration faz (e SÓ isto):
--  1) Motor (estoque_movimentar): passa a arredondar igual às rotinas de hoje
--     (quantidade 4 casas, custo médio 6 casas) → o resultado fica idêntico ao atual.
--  2) registrar_saida_estoque: mesma assinatura, mesmas regras (permite_negativo / clamp_zero /
--     bloqueio), mesma ordem (grava a saída ANTES de baixar o saldo — a validação de saldo/aprovação
--     continua vendo o saldo de antes). Diferenças: o saldo é baixado PELO MOTOR (fica no razão como
--     "motor"); exige login; a empresa precisa ser a do usuário; anon perde o acesso.
--  3) registrar_entrada_estoque: idem — custo médio calculado pelo motor (mesma fórmula), histórico
--     de custo e preço do vínculo continuam. Novo opcional: "atualizar_vinculo": false (Portal).
--  4) Chave anti-duplicidade OPCIONAL ("chave" no JSON): o mesmo pedido 2x (duplo clique) grava 1x.
--     Quem não manda chave funciona exatamente como hoje.
--  5) PERDAS: nova rotina registrar_perda (tudo-ou-nada): grava a perda + itens + uma SAÍDA tipo
--     "perda" por insumo + baixa no saldo pelo motor. perdas_itens ganha 2 colunas:
--     saida_id (a saída gerada) e movimentou_estoque (true nas novas; as antigas ficam false).
--     As perdas ANTIGAS não são tocadas (sem retroativo).
-- NÃO altera nenhum saldo, custo ou movimentação existente ao rodar.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) MOTOR com o mesmo arredondamento das rotinas atuais ─────────────────────────────────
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
  v_cm_bruto numeric;   -- custo como está gravado (pode ser vazio): saída não troca vazio por 0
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
  select quantidade, custo_medio into v_q, v_cm_bruto
    from public.saldo_estoque
   where tenant_id = p_tenant and loja_id = p_loja and insumo_id = p_insumo
   for update;
  v_q  := coalesce(v_q, 0);
  v_cm := coalesce(v_cm_bruto, 0);

  -- regra única de quantidade e custo médio
  if p_delta_qtd = 0 then
    v_q2 := v_q; v_cm2 := round(p_custo_novo, 6);
  elsif p_delta_qtd > 0 then
    v_q2 := round(v_q + p_delta_qtd, 4);
    if p_valor_total is null then
      v_cm2 := v_cm_bruto;                         -- entra pelo custo atual
    else
      v_base := greatest(v_q, 0);                  -- saldo negativo não "puxa" o custo
      v_cm2  := round((v_base * v_cm + p_valor_total) / (v_base + p_delta_qtd), 6);
    end if;
  else
    v_q2 := round(v_q + p_delta_qtd, 4); v_cm2 := v_cm_bruto;  -- saída não muda custo médio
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


-- ── 2) Reserva da chave anti-duplicidade (interna) ─────────────────────────────────────────
-- 1ª chamada reserva; a 2ª (mesma chave) ESPERA a 1ª terminar e recebe "duplicada" — não grava de novo.
create or replace function public._estoque_reservar_chave(p_tenant uuid, p_chave text, p_origem text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_res jsonb;
begin
  if p_chave is null then return null; end if;
  insert into public.estoque_operacoes (tenant_id, chave, origem_tipo, usuario_id)
  values (p_tenant, p_chave, p_origem, auth.uid())
  on conflict (tenant_id, chave) do nothing
  returning id into v_id;
  if v_id is not null then return jsonb_build_object('reservada', v_id); end if;
  select resultado into v_res from public.estoque_operacoes where tenant_id = p_tenant and chave = p_chave;
  return jsonb_build_object('duplicada', true, 'resultado_original', v_res);
end $$;
revoke all on function public._estoque_reservar_chave(uuid, text, text) from public, anon, authenticated;

-- ── 3) SAÍDA pelo motor ────────────────────────────────────────────────────────────────────
create or replace function public.registrar_saida_estoque(p_saida jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p_saida->>'tenant_id')::uuid;
  v_insumo uuid := (p_saida->>'insumo_id')::uuid;
  v_loja   uuid := (p_saida->>'loja_id')::uuid;
  v_qtd    numeric := coalesce((p_saida->>'quantidade')::numeric, 0);
  v_neg    boolean := coalesce((p_saida->>'permite_negativo')::boolean, false);
  v_clamp  boolean := coalesce((p_saida->>'clamp_zero')::boolean, false);
  v_data   timestamptz := coalesce((p_saida->>'criado_em')::timestamptz, now());
  v_chave  text := nullif(btrim(p_saida->>'chave'), '');
  v_qA numeric; v_qN numeric; v_delta numeric;
  v_sai_id uuid; v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_qtd <= 0 then raise exception 'quantidade deve ser maior que zero'; end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'saida:' || v_chave end, 'saida');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  -- trava a linha do saldo e decide a regra (igual a hoje)
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade into v_qA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA := coalesce(v_qA, 0);
  v_qN := round(v_qA - v_qtd, 4);
  if v_clamp then
    v_qN := greatest(0, v_qN);
  elsif v_qN < 0 and not v_neg then
    raise exception 'Saldo insuficiente: saída de % supera o saldo disponível (%).', v_qtd, v_qA;
  end if;
  v_delta := v_qN - v_qA;

  -- grava a saída ANTES de baixar (a validação de saldo/aprovação vê o saldo de antes — igual a hoje)
  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, responsavel, criado_em)
  values (v_tenant, v_insumo, v_loja, v_qtd, p_saida->>'tipo', p_saida->>'motivo', p_saida->>'responsavel', v_data)
  returning id into v_sai_id;

  -- baixa pelo MOTOR (a regra de negativo já foi decidida acima)
  if v_delta <> 0 then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => v_delta,
      p_origem_tipo => 'saida_' || coalesce(nullif(p_saida->>'tipo', ''), 'sem_tipo'),
      p_origem_id => v_sai_id::text, p_documento => 'saidas_estoque',
      p_motivo => p_saida->>'motivo', p_data_movimento => v_data, p_permite_negativo => true);
  end if;

  v_res := jsonb_build_object('ok', true, 'saida_id', v_sai_id, 'saldo', v_qN);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 4) ENTRADA pelo motor ──────────────────────────────────────────────────────────────────
create or replace function public.registrar_entrada_estoque(p_entrada jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p_entrada->>'tenant_id')::uuid;
  v_insumo uuid := (p_entrada->>'insumo_id')::uuid;
  v_loja   uuid := (p_entrada->>'loja_id')::uuid;
  v_qtd    numeric := coalesce((p_entrada->>'quantidade')::numeric, 0);
  v_custo  numeric := coalesce((p_entrada->>'custo_unitario')::numeric, 0);
  v_data   timestamptz := coalesce((p_entrada->>'criado_em')::timestamptz, now());
  v_chave  text := nullif(btrim(p_entrada->>'chave'), '');
  v_qA numeric; v_cmA numeric; v_qN numeric; v_cmN numeric;
  v_ent_id uuid; v_mot jsonb; v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_insumo is null or v_loja is null then
    raise exception 'tenant/insumo/loja são obrigatórios';
  end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
  if v_qtd <= 0 then raise exception 'quantidade deve ser maior que zero'; end if;
  if v_custo <= 0 then raise exception 'custo unitário deve ser maior que zero'; end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'entrada:' || v_chave end, 'entrada');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  -- trava a linha e guarda o "antes" (para o histórico de custo)
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, custo_medio into v_qA, v_cmA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA  := coalesce(v_qA, 0);
  v_cmA := coalesce(v_cmA, 0);

  insert into public.entradas_estoque (
    tenant_id, insumo_id, loja_id, fornecedor_id, fornecedor_nome,
    quantidade, quantidade_fornecedor, unidade_compra, fator_conversao,
    custo_unitario, lote, validade, tipo, observacao, responsavel, criado_em,
    nfe_numero, chave_acesso
  ) values (
    v_tenant, v_insumo, v_loja,
    nullif(p_entrada->>'fornecedor_id','')::uuid, p_entrada->>'fornecedor_nome',
    v_qtd, (p_entrada->>'quantidade_fornecedor')::numeric, p_entrada->>'unidade_compra',
    (p_entrada->>'fator_conversao')::numeric,
    v_custo, p_entrada->>'lote', nullif(p_entrada->>'validade','')::date,
    coalesce(p_entrada->>'tipo','manual'), p_entrada->>'observacao', p_entrada->>'responsavel',
    v_data, p_entrada->>'nfe_numero', p_entrada->>'chave_acesso'
  ) returning id into v_ent_id;

  -- quantidade + custo médio pelo MOTOR (mesma fórmula: saldo negativo não pesa no custo)
  v_mot := public.estoque_movimentar(
    p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => v_qtd,
    p_origem_tipo => 'entrada_' || coalesce(nullif(p_entrada->>'origem', ''), nullif(p_entrada->>'tipo', ''), 'manual'),
    p_valor_total => v_qtd * v_custo,
    p_origem_id => v_ent_id::text,
    p_documento => coalesce(p_entrada->>'documento_ref', p_entrada->>'nfe_numero'),
    p_motivo => p_entrada->>'observacao', p_data_movimento => v_data);
  v_qN  := (v_mot->>'qtd_depois')::numeric;
  v_cmN := (v_mot->>'custo_depois')::numeric;

  begin
    insert into public.historico_custo (
      tenant_id, insumo_id, loja_id, saldo_anterior, custo_medio_anterior,
      qtd_entrada, custo_entrada, novo_custo_medio, impacto_pct, origem, documento_ref
    ) values (
      v_tenant, v_insumo, v_loja, round(v_qA,4), round(v_cmA,4),
      round(v_qtd,4), round(v_custo,4), round(v_cmN,4),
      case when v_cmA > 0 then round(((v_cmN - v_cmA)/v_cmA)*100, 4) else null end,
      coalesce(p_entrada->>'origem','manual'), p_entrada->>'documento_ref'
    );
  exception when others then null;
  end;

  begin
    if nullif(p_entrada->>'fornecedor_id','') is not null
       and coalesce((p_entrada->>'atualizar_vinculo')::boolean, true) then
      update public.insumo_fornecedores set preco_unitario = round(v_custo,6)
       where insumo_id = v_insumo and fornecedor_id = (p_entrada->>'fornecedor_id')::uuid;
    end if;
  exception when others then null;
  end;

  v_res := jsonb_build_object('ok', true, 'entrada_id', v_ent_id, 'saldo', v_qN, 'custo_medio', v_cmN);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 5) PERDAS: ligação perda ↔ saída (perdas antigas ficam como estão: movimentou_estoque = false)
alter table public.perdas_itens add column if not exists saida_id uuid
  references public.saidas_estoque(id) on delete set null;
alter table public.perdas_itens add column if not exists movimentou_estoque boolean not null default false;
create index if not exists perdas_itens_saida_idx on public.perdas_itens (saida_id) where saida_id is not null;

-- registrar_perda: perda + itens + saída "perda" por insumo + baixa pelo motor — TUDO ou NADA.
-- Entrada (JSON): loja_id, motivo_id, data_perda (AAAA-MM-DD), observacao, solicitante_id,
--   responsavel, chave (opcional), itens: [{insumo_id, quantidade, origem ('insumo'|'produto')}]
create or replace function public.registrar_perda(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.get_my_tenant_id();
  v_loja   uuid := nullif(p->>'loja_id', '')::uuid;
  v_motivo uuid := nullif(p->>'motivo_id', '')::uuid;
  v_data   date := coalesce(nullif(p->>'data_perda', '')::date, (now() at time zone 'America/Sao_Paulo')::date);
  v_mov    timestamptz;
  v_chave  text := nullif(btrim(p->>'chave'), '');
  v_motivo_nome text; v_perda uuid; it jsonb;
  v_ins uuid; v_q numeric; v_cm numeric; v_sai uuid; v_n int := 0;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null then raise exception 'Usuário sem empresa.'; end if;
  if v_loja is null or not exists (select 1 from public.lojas where id = v_loja and tenant_id = v_tenant) then
    raise exception 'Sua conta não está ligada a uma loja válida.';
  end if;
  select nome into v_motivo_nome from public.motivos_perda
   where id = v_motivo and (tenant_id = v_tenant or tenant_id is null);
  if not found then raise exception 'Selecione o motivo.'; end if;
  if jsonb_typeof(p->'itens') is distinct from 'array' or jsonb_array_length(p->'itens') = 0 then
    raise exception 'Nenhum insumo na perda (o produto não tem ficha com insumos?).';
  end if;

  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'perda:' || v_chave end, 'perda');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  v_mov := (v_data::text || 'T12:00:00.000Z')::timestamptz;   -- mesmo padrão de data das outras saídas

  insert into public.perdas (tenant_id, loja_id, motivo_id, data_perda, observacao, solicitante_id)
  values (v_tenant, v_loja, v_motivo, v_data, nullif(btrim(p->>'observacao'), ''), nullif(p->>'solicitante_id', '')::uuid)
  returning id into v_perda;

  for it in select value from jsonb_array_elements(p->'itens') loop
    v_ins := nullif(it->>'insumo_id', '')::uuid;
    v_q   := (it->>'quantidade')::numeric;
    if v_ins is null or v_q is null or v_q <= 0 then
      raise exception 'Item da perda com insumo ou quantidade inválida.';
    end if;
    if not exists (select 1 from public.insumos where id = v_ins and tenant_id = v_tenant) then
      raise exception 'Insumo da perda não pertence à empresa.';
    end if;

    -- trava o saldo e pega o custo do momento (vai na saída, para o relatório saber quanto custou)
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (v_tenant, v_ins, v_loja, 0, 0, now())
    on conflict (tenant_id, insumo_id, loja_id) do nothing;
    select coalesce(custo_medio, 0) into v_cm
      from public.saldo_estoque
     where tenant_id = v_tenant and insumo_id = v_ins and loja_id = v_loja
     for update;

    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, custo_unitario,
                                       responsavel, observacao, criado_em)
    values (v_tenant, v_ins, v_loja, v_q, 'perda', v_motivo_nome, v_cm,
            p->>'responsavel', 'Perda do Portal', v_mov)
    returning id into v_sai;

    -- Portal é "cego" (gerente não vê saldo): registra a perda real mesmo sem saldo, igual ao consumo do Portal
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_ins, p_delta_qtd => -v_q,
      p_origem_tipo => 'perda', p_origem_id => v_perda::text, p_documento => 'perdas',
      p_motivo => v_motivo_nome, p_data_movimento => v_mov, p_permite_negativo => true);

    insert into public.perdas_itens (perda_id, insumo_id, quantidade, origem, saida_id, movimentou_estoque)
    values (v_perda, v_ins, v_q, coalesce(nullif(it->>'origem', ''), 'insumo'), v_sai, true);
    v_n := v_n + 1;
  end loop;

  v_res := jsonb_build_object('ok', true, 'perda_id', v_perda, 'itens', v_n);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 6) PERMISSÕES ──────────────────────────────────────────────────────────────────────────
revoke all on function public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)
  from public, anon, authenticated;                                  -- motor continua interno
revoke execute on function public.registrar_saida_estoque(jsonb)   from public, anon;
revoke execute on function public.registrar_entrada_estoque(jsonb) from public, anon;
revoke execute on function public.registrar_perda(jsonb)           from public, anon;
grant  execute on function public.registrar_saida_estoque(jsonb)   to authenticated;
grant  execute on function public.registrar_entrada_estoque(jsonb) to authenticated;
grant  execute on function public.registrar_perda(jsonb)           to authenticated;

commit;

-- Conferência (1 linha por rotina): anon = false · app logado = true · motor fechado para o app
select r.rotina,
       has_function_privilege('anon', r.assinatura, 'execute')          as anon_executa,
       has_function_privilege('authenticated', r.assinatura, 'execute') as app_executa,
       p.prosecdef                                                         as roda_como_dono
  from (values
    ('registrar_saida_estoque',   'public.registrar_saida_estoque(jsonb)'),
    ('registrar_entrada_estoque', 'public.registrar_entrada_estoque(jsonb)'),
    ('registrar_perda',           'public.registrar_perda(jsonb)'),
    ('estoque_movimentar (motor)','public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)')
  ) as r(rotina, assinatura)
  join pg_proc p on p.oid = r.assinatura::regprocedure;
