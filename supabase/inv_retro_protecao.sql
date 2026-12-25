-- ════════════════════════════════════════════════════════════════════════════════════════════
-- R1d · COMPRA COM DATA ANTERIOR A INVENTÁRIO JÁ ENCERRADO — proteção pela fila de conferência
-- ALTERA: funções do banco. NÃO altera saldo, custo, entradas, saídas nem Kardex de nenhuma empresa.
-- Ligada SÓ no tenant de Testes. Sushi PN, Mori e Joya continuam exatamente como hoje até a ativação autorizada.
--
-- O problema: uma compra com data ANTES (ou no dia) de uma contagem já encerrada, lançada DEPOIS do encerramento,
-- soma de novo no estoque — a contagem já tinha a mercadoria (ou o consumo dela).
-- Com a proteção ligada, a entrada (manual ou NF-e) fica RETIDA na mesma fila "Conferências pendentes" da R1c,
-- marcada como "data anterior ao inventário" (não é suspeita de duplicidade). Nada entra no estoque.
-- Quem tem a permissão de liberar informa a DATA REAL DO RECEBIMENTO e vê a simulação antes de confirmar:
--   • recebida até o dia da contagem → a entrada é gravada na data e COMPENSADA no ajuste daquele inventário:
--     o estoque de hoje não muda de quantidade, a compra conta no mês dela (CMV), o custo médio segue o motor;
--   • recebida depois da contagem → a entrada é gravada na data real do recebimento (soma no estoque);
--   • se mexer em mês fechado ou no marco inicial aprovado → continua retida (procedimento de retificação).
-- Tudo numa transação, registrado na fila (r1c_conferencias), no Kardex e na auditoria; a mesma pendência
-- não pode ser liberada duas vezes.
-- Rodar UMA vez. Se algo não bater, PARA e não altera nada.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $instalar$
declare
  v_falta text[] := '{}';
  v_def text; v_con text; v_n int;
  v_val_antes text; v_val_novo text;
  v_s0 text; v_s1 text;
  c_reg  constant text := 'f3d8fc40c798da6cba4976b17c7acdad';
  c_conf constant text := '111054c513505ed26cf61695eb7a6c49';
  c_dec  constant text := '3221ef5edb3d9d91a2dfa7ffd3a73dc5';
  c_rx_antigo constant text := $rx$v_ctx ~ 'function (public\.)?(encerrar_inventario|ajustar_estoque_loja)\('$rx$;
  c_rx_novo   constant text := $rx$v_ctx ~ 'function (public\.)?(encerrar_inventario|ajustar_estoque_loja|_inv_retro_compensar)\('$rx$;
begin
  -- ── 0) PRÉ-REQUISITOS ────────────────────────────────────────────────────────────────────
  if exists (select 1 from public.implantacao_etapas where etapa = 'inv_retro') then
    raise exception 'PARADO, nada alterado: a proteção já foi instalada antes.';
  end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'r1c_p2') then v_falta := v_falta || 'R1c passo 2'::text; end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'inv_regra_v2' and detalhe->>'revertida_em' is null) then
    v_falta := v_falta || 'regra v2 do inventário'::text;
  end if;
  if to_regclass('public.r1c_conferencias') is null then v_falta := v_falta || 'tabela r1c_conferencias'::text; end if;
  if to_regclass('public.estoque_marco_inicial') is null then v_falta := v_falta || 'tabela estoque_marco_inicial (E2.8)'::text; end if;
  if to_regprocedure('public.trg_validar_saida_estoque()') is null then v_falta := v_falta || 'validação de saída'::text; end if;
  if array_length(v_falta, 1) > 0 then
    raise exception 'PARADO, nada alterado. Falta: %', array_to_string(v_falta, ' · ');
  end if;
  if (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure) <> c_reg
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_conferir_entradas(jsonb)'::regprocedure) <> c_conf
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_decidir_pendencia(jsonb)'::regprocedure) <> c_dec then
    raise exception 'PARADO, nada alterado: as funções da R1c no banco não são as do passo 2 (alguém mudou depois). Me avise.';
  end if;
  v_val_antes := pg_get_functiondef('public.trg_validar_saida_estoque()'::regprocedure);
  v_n := (length(v_val_antes) - length(replace(v_val_antes, c_rx_antigo, ''))) / length(c_rx_antigo);
  if v_n <> 1 then
    raise exception 'PARADO, nada alterado: a validação de saída não está como esperado (trecho do inventário encontrado % vez(es)).', v_n;
  end if;

  select md5(coalesce(string_agg(tenant_id::text || insumo_id::text || loja_id::text || coalesce(quantidade::text, 'N') || coalesce(custo_medio::text, 'N'), '|' order by tenant_id, insumo_id, loja_id), ''))
         || (select count(*)::text from public.entradas_estoque) || '|' || (select count(*)::text from public.saidas_estoque)
         || '|' || (select count(*)::text from public.estoque_razao)
    into v_s0 from public.saldo_estoque;

  -- ── 1) versões de hoje guardadas (reversão exata) ─────────────────────────────────────────
  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('inv_retro', now(), null, jsonb_build_object(
    'arquivo', 'supabase/inv_retro_protecao.sql',
    'ativo_em', jsonb_build_array('00000000-0000-0000-0000-000000000001'),
    'empresas_reais', 'sem mudança (proteção desligada)',
    'anterior_registrar', pg_get_functiondef('public.registrar_entrada_estoque(jsonb)'::regprocedure),
    'anterior_conferir',  pg_get_functiondef('public.r1c_conferir_entradas(jsonb)'::regprocedure),
    'anterior_decidir',   pg_get_functiondef('public.r1c_decidir_pendencia(jsonb)'::regprocedure),
    'anterior_validar_saida', v_val_antes,
    'impressao_anterior', jsonb_build_object('registrar', c_reg, 'conferir', c_conf, 'decidir', c_dec,
                                             'validar_saida', md5(regexp_replace((select prosrc from pg_proc where oid = 'public.trg_validar_saida_estoque()'::regprocedure), '\s', '', 'g')))));

  -- ── 2) fila de conferência: decisões novas + registro do tratamento aplicado ──────────────
  alter table public.r1c_conferencias add column if not exists tratamento jsonb;
  select c.conname into v_con from pg_constraint c
   where c.conrelid = 'public.r1c_conferencias'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%mesma_compra%' and pg_get_constraintdef(c.oid) like '%decisao%';
  if v_con is null then raise exception 'PARADO: regra das decisões da fila não encontrada.'; end if;
  execute format('alter table public.r1c_conferencias drop constraint %I', v_con);
  alter table public.r1c_conferencias add constraint r1c_conferencias_decisao_check
    check (decisao in ('outra_compra', 'mesma_compra', 'recusar', 'estava_na_contagem', 'recebida_depois'));

  -- ── 3) ligada por empresa (instalação: só Testes) ─────────────────────────────────────────
  create or replace function public._inv_retro_ativo(p_tenant uuid)
  returns boolean language sql stable security definer set search_path = public as $fn$
    select exists (select 1 from public.implantacao_etapas e
                    where e.etapa = 'inv_retro' and e.detalhe->>'revertida_em' is null
                      and coalesce(e.detalhe->'ativo_em', '[]'::jsonb) ? p_tenant::text);
  $fn$;

  -- ── 4) o inventário que vale para a data: 1ª contagem ENCERRADA, no dia da data ou depois, que CONTOU o item ─
  --    (mesma régua da regra v2: movimento até o dia da contagem, inclusive, já está na contagem)
  create or replace function public._inv_retro_alvo(p_tenant uuid, p_loja uuid, p_insumo uuid, p_data timestamptz)
  returns jsonb language sql stable security definer set search_path = public as $fn$
    select jsonb_build_object('inventario_id', i.id, 'data_contagem', x.ref, 'contado', ii.qtd_contada,
                              'descricao', i.descricao, 'status', i.status)
      from public.inventarios i
      cross join lateral (select coalesce(i.data_final, i.data_inicial, (i.criado_em at time zone 'America/Sao_Paulo')::date) as ref) x
      join public.inventario_itens ii on ii.inventario_id = i.id and ii.insumo_id = p_insumo and ii.qtd_contada is not null
     where i.tenant_id = p_tenant and i.loja_id = p_loja and i.status in ('encerrado', 'fechado')
       and x.ref >= (p_data at time zone 'America/Manaus')::date
     order by x.ref, i.id
     limit 1;
  $fn$;

  -- ── 5) o tratamento que a data real do recebimento manda (não grava nada) ─────────────────
  --    recebida ATÉ o dia de uma contagem encerrada que contou o item → a contagem já reflete a mercadoria:
  --      a entrada entra na data e é compensada no ajuste daquele inventário (estoque de hoje não muda; compra conta no mês)
  --    recebida DEPOIS de todas as contagens encerradas → entra na data real do recebimento (soma no estoque)
  --    retificação: mexer em mês fechado ou no marco inicial aprovado → não libera (fica retida)
  create or replace function public._inv_retro_tratamento(p_tenant uuid, p_loja uuid, p_insumo uuid, p_data timestamptz,
                                                          p_dec jsonb, p_exigir_inventario boolean)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare
    v_orig date := (p_data at time zone 'America/Manaus')::date;
    v_hoje date := (now() at time zone 'America/Manaus')::date;
    v_r date; v_ent timestamptz; v_alvo jsonb; v_d date; v_aj timestamptz; v_ret jsonb := '[]'::jsonb;
    v_c text; v_mdata date;
  begin
    begin
      v_r := coalesce(nullif(btrim(p_dec->>'data_recebimento'), '')::date, v_orig);
    exception when others then
      raise exception using hint = 'INV_DECISAO_INVALIDA', message = 'Data de recebimento inválida.';
    end;
    if v_r > v_hoje then
      raise exception using hint = 'INV_DECISAO_INVALIDA', message = 'A data de recebimento não pode ser no futuro.';
    end if;
    if v_r < v_orig then
      raise exception using hint = 'INV_DECISAO_INVALIDA',
        message = 'A data de recebimento não pode ser antes da data da entrada (' || to_char(v_orig, 'DD/MM/YYYY') || ').';
    end if;
    v_ent := case when v_r = v_orig then p_data else (v_r + time '08:00') at time zone 'America/Manaus' end;
    v_alvo := public._inv_retro_alvo(p_tenant, p_loja, p_insumo, v_ent);
    if p_exigir_inventario then
      if not (p_dec ? 'inventario_id') then
        raise exception using hint = 'INV_DECISAO_INVALIDA', message = 'Simule antes de liberar: falta o inventário que a simulação mostrou.';
      end if;
      if nullif(p_dec->>'inventario_id', '') is distinct from (v_alvo->>'inventario_id') then
        raise exception using hint = 'INV_DECISAO_INVALIDA',
          message = 'O inventário que vale para esta data mudou desde a simulação. Simule de novo. Nada foi gravado.';
      end if;
    end if;
    if v_alvo is not null then
      v_d  := (v_alvo->>'data_contagem')::date;
      v_aj := (v_d + time '12:00') at time zone 'UTC';          -- mesma hora dos ajustes do encerramento
    end if;
    for v_c in select distinct to_char(x at time zone 'America/Sao_Paulo', 'YYYY-MM')
                 from unnest(array[v_ent, v_aj]) as t(x) where x is not null order by 1 loop
      if exists (select 1 from public.fechamento_custo f
                  where f.tenant_id = p_tenant and f.loja_id = p_loja and f.situacao = 'fechado' and f.competencia = v_c) then
        v_ret := v_ret || to_jsonb('o mês ' || substr(v_c, 6, 2) || '/' || substr(v_c, 1, 4) || ', que está fechado');
      end if;
    end loop;
    select m.data_marco into v_mdata from public.estoque_marco_inicial m
     where m.tenant_id = p_tenant and m.loja_id = p_loja and m.situacao = 'vigente' limit 1;
    if v_mdata is not null and least((v_ent at time zone 'America/Manaus')::date, coalesce(v_d, 'infinity'::date)) <= v_mdata then
      v_ret := v_ret || to_jsonb('o marco inicial de estoque de ' || to_char(v_mdata, 'DD/MM/YYYY') || ', já aprovado');
    end if;
    return jsonb_build_object('data_original', v_orig, 'data_recebimento', v_r, 'data_entrada', v_ent,
                              'compensar', v_alvo is not null, 'inventario', v_alvo, 'data_ajuste', v_aj, 'retificacao', v_ret);
  end $fn$;

  -- ── 6) compensação no ajuste do inventário (só pela função central, na mesma transação da entrada) ──
  create or replace function public._inv_retro_compensar(p_tenant uuid, p_loja uuid, p_insumo uuid, p_qtd numeric,
                                                         p_entrada uuid, p_trat jsonb, p_responsavel text)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare v_id uuid; v_mot jsonb; v_aj timestamptz := (p_trat->>'data_ajuste')::timestamptz;
  begin
    if not public._r1c_cadeia_tem('registrar_entrada_estoque') then
      raise exception 'Compensação de inventário só pela função central de entrada.';
    end if;
    if v_aj is null or p_qtd is null or p_qtd <= 0 then raise exception 'Compensação de inventário sem data ou quantidade.'; end if;
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, responsavel, criado_em)
    values (p_tenant, p_insumo, p_loja, p_qtd, 'ajuste', 'Ajuste de inventário', p_responsavel, v_aj)
    returning id into v_id;
    v_mot := public.estoque_movimentar(
      p_tenant => p_tenant, p_loja => p_loja, p_insumo => p_insumo, p_delta_qtd => -p_qtd,
      p_origem_tipo => 'inventario_retroativo', p_origem_id => v_id::text, p_documento => 'saidas_estoque',
      p_motivo => 'Ajuste de inventário de ' || to_char((p_trat->'inventario'->>'data_contagem')::date, 'DD/MM/YYYY')
                  || ': compra de ' || to_char((p_trat->>'data_recebimento')::date, 'DD/MM/YYYY')
                  || ' lançada depois do encerramento, já refletida na contagem (entrada ' || p_entrada::text || ')',
      p_data_movimento => v_aj, p_permite_negativo => true);
    return v_mot || jsonb_build_object('saida_id', v_id);
  end $fn$;

  -- ── 7) SIMULAÇÃO (não grava nada): executa o mesmo cálculo do motor e desfaz ──────────────
  --    p = { pendencia_id, data_recebimento (opcional; padrão = data da entrada) }
  create or replace function public.inv_retro_simular(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    r public.r1c_conferencias; v_ped jsonb; v_q numeric; v_c numeric; v_data timestamptz; v_plan jsonb;
    v_qa numeric; v_cma numeric; v_m1 jsonb; v_m2 jsonb; v_err text; v_h text; v_m text; v_qd numeric; v_cmd numeric;
  begin
    if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
    select * into r from public.r1c_conferencias
     where pendencia_id = nullif(p->>'pendencia_id', '')::uuid and evento = 'retida' and tenant_id = public.get_my_tenant_id();
    if not found then raise exception 'Entrada retida não encontrada.'; end if;
    if exists (select 1 from public.r1c_conferencias where pendencia_id = r.pendencia_id and evento in ('liberada', 'recusada')) then
      return jsonb_build_object('ok', false, 'mensagem', 'Esta entrada já foi decidida.');
    end if;
    v_ped  := r.pedido;
    v_q    := coalesce((v_ped->>'quantidade')::numeric, 0);
    v_c    := coalesce((v_ped->>'custo_unitario')::numeric, 0);
    v_data := coalesce((v_ped->>'criado_em')::timestamptz, r.criado_em);
    begin
      v_plan := public._inv_retro_tratamento(r.tenant_id, r.loja_id, r.insumo_id, v_data,
                  jsonb_build_object('data_recebimento', p->>'data_recebimento'), false);
    exception when others then
      get stacked diagnostics v_m = message_text, v_h = pg_exception_hint;
      return jsonb_build_object('ok', false, 'codigo', nullif(v_h, ''), 'mensagem', v_m);
    end;
    select quantidade, custo_medio into v_qa, v_cma from public.saldo_estoque
     where tenant_id = r.tenant_id and loja_id = r.loja_id and insumo_id = r.insumo_id;
    v_qa := coalesce(v_qa, 0); v_cma := coalesce(v_cma, 0);
    begin
      v_m1 := public.estoque_movimentar(p_tenant => r.tenant_id, p_loja => r.loja_id, p_insumo => r.insumo_id,
                p_delta_qtd => v_q, p_origem_tipo => 'simulacao', p_valor_total => v_q * v_c,
                p_data_movimento => (v_plan->>'data_entrada')::timestamptz);
      if (v_plan->>'compensar')::boolean then
        v_m2 := public.estoque_movimentar(p_tenant => r.tenant_id, p_loja => r.loja_id, p_insumo => r.insumo_id,
                  p_delta_qtd => -v_q, p_origem_tipo => 'simulacao', p_data_movimento => (v_plan->>'data_ajuste')::timestamptz,
                  p_permite_negativo => true);
      end if;
      raise exception 'INV_SIMULACAO_FIM';
    exception when others then
      if sqlerrm <> 'INV_SIMULACAO_FIM' then v_err := sqlerrm; end if;
    end;
    v_qd  := coalesce((coalesce(v_m2, v_m1)->>'qtd_depois')::numeric, v_qa);
    v_cmd := coalesce((coalesce(v_m2, v_m1)->>'custo_depois')::numeric, v_cma);
    return jsonb_build_object(
      'ok', true, 'pendencia_id', r.pendencia_id, 'plano', v_plan, 'inventario', v_plan->'inventario',
      'tratamento', case when (v_plan->>'compensar')::boolean then 'estava_na_contagem' else 'recebida_depois' end,
      'entrada', jsonb_build_object('quantidade', v_q, 'custo_unitario', v_c, 'valor', round(v_q * v_c, 2),
                                    'data', v_plan->'data_recebimento', 'data_original', v_plan->'data_original'),
      'estoque_hoje', jsonb_build_object(
        'antes',  jsonb_build_object('quantidade', round(v_qa, 4), 'custo_medio', round(v_cma, 6), 'valor', round(v_qa * v_cma, 2)),
        'depois', jsonb_build_object('quantidade', round(v_qd, 4), 'custo_medio', round(v_cmd, 6), 'valor', round(v_qd * v_cmd, 2))),
      'compras', jsonb_build_object('competencia', to_char((v_plan->>'data_entrada')::timestamptz at time zone 'America/Sao_Paulo', 'YYYY-MM'),
                                    'valor_a_mais', round(v_q * v_c, 2)),
      'ajuste_inventario', case when (v_plan->>'compensar')::boolean then jsonb_build_object(
        'data', v_plan->'inventario'->'data_contagem', 'contado', v_plan->'inventario'->'contado',
        'quantidade_a_mais_de_falta', v_q,
        'valor', round(v_q * coalesce((v_m1->>'custo_depois')::numeric, v_cma), 2)) end,
      'retificacao', v_plan->'retificacao', 'erro_motor', v_err,
      'pode_liberar', public.tem_permissao_especial('liberar_suspeita_duplicidade', r.loja_id)
                      and jsonb_array_length(v_plan->'retificacao') = 0 and v_err is null);
  end $fn$;


  -- ── 8) função central (igual à do passo 2 + trechos "R1d") ───────────────────────────────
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
  v_rast   jsonb := case when jsonb_typeof(p_entrada->'rastreio') = 'object' then p_entrada->'rastreio' end;   -- R1
  v_item   uuid;                                                                                         -- R1
  v_r1c    jsonb;                                                                                        -- R1c
  v_t0     timestamptz; v_ms numeric; v_reg_oc text := 'nao_aplica';                                        -- R1c telemetria
  v_acao   jsonb;                                                                                        -- R1c passo 2
  v_pend   uuid; v_sub jsonb; v_unome text;                                                              -- R1c passo 2
  v_hint   text; v_msg text; v_det text; v_recusa jsonb;                                                 -- R1c passo 2
  -- dentro do Receber NF-e do Portal e da função da nota a recusa continua sendo ERRO (o chamador desfaz tudo e registra)
  v_lanca_erro boolean := public._r1c_cadeia_tem('processar_recebimento_nfe') or public._r1c_cadeia_tem('r1c_processar_nota');
  v_no_decidir boolean := public._r1c_cadeia_tem('r1c_decidir_pendencia');                         -- R1d
  v_ialvo  jsonb; v_itrat jsonb; v_aj jsonb;                                                       -- R1d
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
    -- R1c · TELEMETRIA: reenvio da mesma operação (nada é gravado no estoque)
    perform public._r1c_tel_registrar(v_tenant, v_loja, v_insumo, null, 'entrada:' || v_chave, p_entrada,
                                      'reenvio', null, null, null, null, 'nao_aplica', null);
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, v_insumo, v_loja, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, custo_medio into v_qA, v_cmA
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = v_insumo and loja_id = v_loja
   for update;
  v_qA  := coalesce(v_qA, 0);
  v_cmA := coalesce(v_cmA, 0);

  -- R1d · COMPRA COM DATA ANTERIOR A INVENTÁRIO JÁ ENCERRADO (a contagem desse dia, ou de depois, contou o item).
  -- Empresa sem a proteção ligada: nada muda. Ligada: a entrada fica RETIDA na fila de conferência (não grava entrada,
  -- não movimenta estoque, custo nem Kardex) até quem tem a permissão informar a data real do recebimento.
  if public._inv_retro_ativo(v_tenant) then
    v_ialvo := public._inv_retro_alvo(v_tenant, v_loja, v_insumo, v_data);
    if v_no_decidir and jsonb_typeof(p_entrada->'inv_decisao') = 'object' then
      begin
        v_itrat := public._inv_retro_tratamento(v_tenant, v_loja, v_insumo, v_data, p_entrada->'inv_decisao', true);
        if jsonb_array_length(v_itrat->'retificacao') > 0 then
          raise exception using hint = 'INV_RETIFICACAO',
            message = 'Liberar esta entrada mexeria n' || (select string_agg(x, ' e n') from jsonb_array_elements_text(v_itrat->'retificacao') x)
                      || '. Ela continua retida para o procedimento de retificação. Nada foi gravado.';
        end if;
      exception when others then
        get stacked diagnostics v_hint = pg_exception_hint, v_msg = message_text, v_det = pg_exception_detail;
        if coalesce(v_hint, '') not like 'INV\_%' then
          v_det := sqlstate || ' ' || v_msg; v_hint := 'INV_ERRO';
          v_msg := 'Não foi possível conferir esta entrada com o inventário. Nada foi gravado. Tente de novo; se repetir, avise o suporte.';
        end if;
        v_itrat := null;
      end;
    elsif v_ialvo is not null and v_no_decidir then
      v_hint := 'INV_DECISAO_NECESSARIA';
      v_msg := 'Esta entrada tem data anterior ao inventário de ' || to_char((v_ialvo->>'data_contagem')::date, 'DD/MM/YYYY')
               || ', já encerrado, que contou este item. Informe a data real do recebimento para liberar. Nada foi gravado.';
    elsif v_ialvo is not null then
      v_pend := gen_random_uuid();
      v_msg := 'Entrada retida para conferência: a data (' || to_char(v_data at time zone 'America/Manaus', 'DD/MM/YYYY')
               || ') é anterior ao inventário de ' || to_char((v_ialvo->>'data_contagem')::date, 'DD/MM/YYYY')
               || ', já encerrado, que contou este item. Não entrou no estoque. Quem tem a permissão de liberar vai informar a data real do recebimento.';
      select coalesce(nome, email) into v_unome from public.usuarios where id = auth.uid();
      insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, classe, regra, tipo_entrada,
                                           entrada_chave, referencias, pedido, mensagem, nfe_id, usuario_nome)
      values (v_tenant, v_loja, v_insumo, v_pend, 'retida', 'inventario', 'INV1', coalesce(p_entrada->>'tipo', 'manual'),
              nullif(btrim(p_entrada->>'chave_acesso'), ''), jsonb_build_array(v_ialvo),
              (p_entrada - 'r1c_decisao' - 'r1c_esclarecimento' - 'r1c_pendencia_id' - 'chave' - 'inv_decisao')
                || jsonb_build_object('criado_em', v_data),
              v_msg, nullif(v_rast->>'nfe_id', '')::uuid, v_unome);
      perform public._r1c_tel_registrar(v_tenant, v_loja, v_insumo, null, coalesce('entrada:' || v_chave, 'pendencia:' || v_pend::text),
        p_entrada, 'avaliada', 'inventario_retida', 'INV1', null, null, 'ok', null);
      v_res := jsonb_build_object('ok', true, 'retida', true, 'pendencia_id', v_pend, 'inventario', v_ialvo, 'mensagem', v_msg);
      if v_reserva ? 'reservada' then
        update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
      end if;
      return v_res;
    end if;
    if v_hint is not null then
      if v_lanca_erro then
        raise exception using hint = v_hint, message = v_msg, detail = coalesce(v_det, '');
      end if;
      v_pend := public._r1c_registrar_recusa(v_tenant, v_loja, v_insumo, p_entrada,
                  jsonb_build_object('classe', 'inventario', 'regra', 'INV1',
                                     'pares', case when v_ialvo is null then '[]'::jsonb else jsonb_build_array(v_ialvo) end),
                  v_hint, v_msg, v_det, null, null);
      v_res := jsonb_build_object('ok', false, 'recusada', true, 'codigo', v_hint, 'mensagem', v_msg,
                                  'conferencia_id', v_pend, 'classe', 'inventario', 'regra', 'INV1');
      if v_reserva ? 'reservada' then
        update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
      end if;
      return v_res;
    end if;
    if v_itrat is not null then
      v_data := (v_itrat->>'data_entrada')::timestamptz;      -- data real do recebimento (ou a original)
    end if;
  end if;

  -- R1c · avaliação DEPOIS da trava do saldo (manual e NF-e do mesmo item na mesma loja ficam em fila).
  -- Observação: só registra; falha é registrada e ignorada.  Ativo (passo 2): decide ANTES de gravar.
  v_t0 := clock_timestamp();                                                                              -- R1c telemetria
  begin
    v_r1c := public.r1c_avaliar(jsonb_build_object(
      'tenant_id', v_tenant, 'loja_id', v_loja, 'insumo_id', v_insumo,
      'tipo', coalesce(p_entrada->>'tipo', 'manual'), 'quantidade', v_qtd, 'custo_unitario', v_custo,
      'data', v_data, 'chave_acesso', p_entrada->>'chave_acesso'));
  exception when others then
    v_r1c := jsonb_build_object('erro', sqlerrm, 'modo', coalesce((public._r1c_param(v_tenant)).modo, 'observacao'));
  end;
  v_ms := round((extract(epoch from clock_timestamp() - v_t0) * 1000)::numeric, 3);                     -- R1c telemetria

  -- R1c · PASSO 2 (MODO ATIVO): comprovada/parcial/suspeita sem decisão → recusa (nada é gravado no estoque);
  -- esclarecimento sem permissão, ou "é a mesma compra" → RETIDA (não grava entrada, não movimenta estoque,
  -- custo nem Kardex). Recusa e falha ficam REGISTRADAS e a função devolve {ok:false} (fora do Portal/nota).
  if coalesce(v_r1c->>'modo', '') = 'ativo' then
    if v_r1c ? 'erro' then
      v_hint := 'R1C_ERRO'; v_det := v_r1c->>'erro';
      v_msg := 'Não foi possível conferir duplicidade desta entrada. Nada foi gravado. Tente de novo; se repetir, avise o suporte.';
    else
      begin
        v_acao := public._r1c_resolver(v_tenant, v_loja, v_insumo, coalesce(p_entrada->>'tipo', 'manual'),
                    nullif(btrim(p_entrada->>'chave_acesso'), ''), v_r1c,
                    case when jsonb_typeof(p_entrada->'r1c_decisao') = 'object' then p_entrada->'r1c_decisao' end,
                    nullif(btrim(p_entrada->>'r1c_esclarecimento'), ''));
      exception when others then
        get stacked diagnostics v_hint = pg_exception_hint, v_msg = message_text, v_det = pg_exception_detail;
        if coalesce(v_hint, '') not like 'R1C\_%' then
          v_det := sqlstate || ' ' || v_msg; v_hint := 'R1C_ERRO';
          v_msg := 'Não foi possível conferir duplicidade desta entrada. Nada foi gravado. Tente de novo; se repetir, avise o suporte.';
        end if;
      end;
    end if;
    if v_hint is not null then
      if v_lanca_erro then
        raise exception using hint = v_hint, message = v_msg, detail = coalesce(v_det, '');
      end if;
      v_pend := public._r1c_registrar_recusa(v_tenant, v_loja, v_insumo, p_entrada, v_r1c, v_hint, v_msg, v_det, null, v_ms);
      v_res := jsonb_build_object('ok', false, 'recusada', true, 'codigo', v_hint, 'mensagem', v_msg,
                                  'conferencia_id', v_pend, 'classe', v_r1c->>'classe', 'regra', v_r1c->>'regra');
      if v_reserva ? 'reservada' then
        update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
      end if;
      return v_res;
    end if;
    select coalesce(nome, email) into v_unome from public.usuarios where id = auth.uid();

    if v_acao->>'acao' in ('reter', 'reter_conciliacao') then
      v_pend := gen_random_uuid();
      if v_acao->>'acao' = 'reter_conciliacao' then
        select to_jsonb(e) into v_sub from public.entradas_estoque e
         where e.id = (v_acao->>'manual')::uuid and e.tenant_id = v_tenant and e.loja_id = v_loja
           and e.insumo_id = v_insumo and e.tipo = 'manual';
      end if;
      insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, decisao, classe, regra, sentido,
                                           tipo_entrada, entrada_chave, referencias, manual_referencia, pedido, justificativa,
                                           nfe_id, usuario_nome)
      values (v_tenant, v_loja, v_insumo, v_pend, 'retida', v_acao->>'decisao', v_r1c->>'classe', v_r1c->>'regra', v_r1c->>'sentido',
              coalesce(p_entrada->>'tipo', 'manual'), nullif(btrim(p_entrada->>'chave_acesso'), ''), v_acao->'pares', v_sub,
              p_entrada - 'r1c_decisao' - 'r1c_esclarecimento' - 'r1c_pendencia_id' - 'chave',
              v_acao->>'justificativa', nullif(v_rast->>'nfe_id', '')::uuid, v_unome);
      insert into public.r1c_ocorrencias (tenant_id, loja_id, insumo_id, modo, evento, classe, regra, sentido, entrada_id,
                                          tipo_entrada, origem, chave_acesso, referencia_entrada_id, n_candidatos, dados)
      values (v_tenant, v_loja, v_insumo, 'ativo', 'avaliacao', v_r1c->>'classe', v_r1c->>'regra', v_r1c->>'sentido', null,
              coalesce(p_entrada->>'tipo', 'manual'), coalesce(nullif(p_entrada->>'origem', ''), p_entrada->>'tipo', 'manual'),
              nullif(btrim(p_entrada->>'chave_acesso'), ''), nullif(v_r1c->>'referencia_entrada_id', '')::uuid,
              nullif(v_r1c->>'n_candidatos', '')::int,
              v_r1c || jsonb_build_object('quantidade', v_qtd, 'custo_unitario', v_custo, 'data', v_data, 'pendencia_id', v_pend,
                                          'acao', case when v_acao->>'acao' = 'reter' then 'retida' else 'retida_conciliacao' end));
      perform public._r1c_tel_registrar(v_tenant, v_loja, v_insumo, null, coalesce('entrada:' || v_chave, 'pendencia:' || v_pend::text),
        p_entrada, 'avaliada', case when v_acao->>'acao' = 'reter' then 'suspeita_retida' else 'suspeita_retida_mesma_compra' end,
        v_r1c->>'regra', nullif(v_r1c->>'n_candidatos', '')::int, v_ms, 'ok', 'ativo');
      v_res := jsonb_build_object('ok', true, 'retida', true, 'pendencia_id', v_pend,
                 'conciliacao', v_acao->>'acao' = 'reter_conciliacao',
                 'mensagem', case when v_acao->>'acao' = 'reter'
                   then 'Entrada retida para conferência: não entrou no estoque. Quem tem a permissão de liberar vai decidir.'
                   else 'Item retido para conciliação ("é a mesma compra"): não entrou no estoque e a entrada manual continua como está.' end);
      if v_reserva ? 'reservada' then
        update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
      end if;
      return v_res;
    end if;
  end if;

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

  -- R1c · PASSO 2: decisão registrada (decisão direta, ou liberação de uma entrada retida)
  if v_acao ? 'decisao' then
    v_pend := case when public._r1c_cadeia_tem('r1c_decidir_pendencia') then nullif(p_entrada->>'r1c_pendencia_id', '')::uuid end;
    insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, decisao, classe, regra, sentido,
                                         tipo_entrada, entrada_id, entrada_chave, referencias, justificativa, nfe_id, usuario_nome)
    values (v_tenant, v_loja, v_insumo, coalesce(v_pend, gen_random_uuid()), case when v_pend is not null and v_itrat is null then 'liberada' else 'decidida' end,
            v_acao->>'decisao', v_r1c->>'classe', v_r1c->>'regra', v_r1c->>'sentido', coalesce(p_entrada->>'tipo', 'manual'),
            v_ent_id, nullif(btrim(p_entrada->>'chave_acesso'), ''), v_acao->'pares', v_acao->>'justificativa',
            nullif(v_rast->>'nfe_id', '')::uuid, v_unome);
  end if;

  -- R1c · registro da avaliação (só quando achou algo ou deu erro)
  if v_r1c ? 'erro' or (v_r1c->>'classe') is not null then
    begin
      insert into public.r1c_ocorrencias (
        tenant_id, loja_id, insumo_id, modo, evento, classe, regra, sentido, entrada_id, tipo_entrada, origem,
        chave_acesso, referencia_entrada_id, n_candidatos, dados
      ) values (
        v_tenant, v_loja, v_insumo, coalesce(v_r1c->>'modo', 'observacao'),
        case when v_r1c ? 'erro' then 'erro_avaliacao' else 'avaliacao' end,
        v_r1c->>'classe', v_r1c->>'regra', v_r1c->>'sentido', v_ent_id, coalesce(p_entrada->>'tipo', 'manual'),
        coalesce(nullif(p_entrada->>'origem', ''), p_entrada->>'tipo', 'manual'), nullif(btrim(p_entrada->>'chave_acesso'), ''),
        nullif(v_r1c->>'referencia_entrada_id', '')::uuid, nullif(v_r1c->>'n_candidatos', '')::int,
        v_r1c || jsonb_build_object('quantidade', v_qtd, 'custo_unitario', v_custo, 'data', v_data)
              || case when v_acao ? 'acao' then jsonb_build_object('acao', v_acao->>'acao', 'decisao', v_acao->>'decisao') else '{}'::jsonb end);
      v_reg_oc := 'ok';
    exception when others then v_reg_oc := 'falhou';
    end;
  end if;

  -- R1c · TELEMETRIA: 1 linha por entrada (avaliada / ignorada / falha). Nunca interrompe a entrada.
  perform public._r1c_tel_registrar(v_tenant, v_loja, v_insumo, v_ent_id,
    coalesce('entrada:' || v_chave, 'id:' || v_ent_id::text), p_entrada,
    case when v_r1c ? 'erro' then 'falha_avaliacao'
         when v_r1c ? 'motivo' or coalesce(v_r1c->>'modo', '') in ('desligado', 'sem_parametro') then 'ignorada'
         else 'avaliada' end,
    case when v_r1c ? 'erro' then 'erro'
         when v_r1c ? 'motivo' then v_r1c->>'motivo'
         when coalesce(v_r1c->>'modo', '') in ('desligado', 'sem_parametro') then v_r1c->>'modo'
         else coalesce(v_r1c->>'classe', 'sem_achado') || coalesce('_' || (v_acao->>'decisao'), '') end,
    v_r1c->>'regra', nullif(v_r1c->>'n_candidatos', '')::int, v_ms, v_reg_oc, v_r1c->>'modo');

  v_mot := public.estoque_movimentar(
    p_tenant => v_tenant, p_loja => v_loja, p_insumo => v_insumo, p_delta_qtd => v_qtd,
    p_origem_tipo => 'entrada_' || coalesce(nullif(p_entrada->>'origem', ''), nullif(p_entrada->>'tipo', ''), 'manual'),
    p_valor_total => v_qtd * v_custo,
    p_origem_id => v_ent_id::text,
    p_documento => coalesce(p_entrada->>'documento_ref', p_entrada->>'nfe_numero'),
    p_motivo => p_entrada->>'observacao', p_data_movimento => v_data);
  v_qN  := (v_mot->>'qtd_depois')::numeric;
  v_cmN := (v_mot->>'custo_depois')::numeric;

  -- R1d · liberação decidida: recebida até o dia da contagem → compensa no ajuste daquele inventário
  -- (mesma transação: entrada + compensação + registro, ou nada)
  if v_itrat is not null then
    if v_unome is null then select coalesce(nome, email) into v_unome from public.usuarios where id = auth.uid(); end if;
    if (v_itrat->>'compensar')::boolean then
      v_aj  := public._inv_retro_compensar(v_tenant, v_loja, v_insumo, v_qtd, v_ent_id, v_itrat, v_unome);
      v_qN  := (v_aj->>'qtd_depois')::numeric;
      v_cmN := (v_aj->>'custo_depois')::numeric;
    end if;
    insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, decisao, classe, regra, tipo_entrada,
                                         entrada_id, entrada_chave, referencias, justificativa, nfe_id, usuario_nome, tratamento)
    values (v_tenant, v_loja, v_insumo, coalesce(nullif(p_entrada->>'r1c_pendencia_id', '')::uuid, gen_random_uuid()), 'liberada',
            case when (v_itrat->>'compensar')::boolean then 'estava_na_contagem' else 'recebida_depois' end, 'inventario', 'INV1',
            coalesce(p_entrada->>'tipo', 'manual'), v_ent_id, nullif(btrim(p_entrada->>'chave_acesso'), ''),
            case when jsonb_typeof(v_itrat->'inventario') = 'object' then jsonb_build_array(v_itrat->'inventario') else '[]'::jsonb end,
            nullif(btrim(p_entrada->'inv_decisao'->>'justificativa'), ''), nullif(v_rast->>'nfe_id', '')::uuid, v_unome,
            v_itrat || jsonb_build_object('entrada_id', v_ent_id, 'saida_ajuste_id', v_aj->>'saida_id',
                                          'quantidade', v_qtd, 'custo_unitario', v_custo, 'valor_entrada', round(v_qtd * v_custo, 2),
                                          'saldo_antes', v_qA, 'custo_medio_antes', v_cmA, 'saldo_depois', v_qN, 'custo_medio_depois', v_cmN));
  end if;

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

  -- R1 · RASTREABILIDADE DO RECEBIMENTO: guarda a conversão EFETIVAMENTE usada nesta entrada de NF-e
  -- (só quando o chamador manda 'rastreio'; sem ele, a função se comporta exatamente como antes).
  -- Mesma transação da entrada: ou grava as duas coisas, ou nenhuma.
  if v_rast is not null then
    v_item := nullif(v_rast->>'nfe_item_id', '')::uuid;
    if v_item is not null and not exists (select 1 from public.nfe_itens where id = v_item and tenant_id = v_tenant) then
      raise exception 'Rastreio: item da nota não pertence a esta empresa.';
    end if;
    insert into public.nfe_item_conversoes (
      tenant_id, nfe_id, nfe_item_id, entrada_id, loja_id, insumo_id, fornecedor_id,
      vinculo_id, regra_vinculo, embalagem_descricao, codigo_fornecedor, descricao_nfe, unidade_nfe,
      qtd_nota, qtd_recebida, valor_unitario_nota, fator, fator_custo_nota,
      qtd_estoque, custo_unitario, origem, usuario_id, data_movimento, detalhes
    ) values (
      v_tenant, nullif(v_rast->>'nfe_id', '')::uuid, v_item, v_ent_id, v_loja, v_insumo,
      nullif(p_entrada->>'fornecedor_id', '')::uuid,
      nullif(v_rast->>'vinculo_id', '')::uuid, nullif(v_rast->>'regra_vinculo', ''),
      nullif(v_rast->>'embalagem_descricao', ''), nullif(v_rast->>'codigo_fornecedor', ''),
      nullif(v_rast->>'descricao_nfe', ''), nullif(v_rast->>'unidade_nfe', ''),
      nullif(v_rast->>'qtd_nota', '')::numeric, nullif(v_rast->>'qtd_recebida', '')::numeric,
      nullif(v_rast->>'valor_unitario_nota', '')::numeric,
      coalesce(nullif(v_rast->>'fator', '')::numeric, (p_entrada->>'fator_conversao')::numeric, 1),
      nullif(v_rast->>'fator_custo_nota', '')::numeric,
      v_qtd, v_custo, coalesce(nullif(v_rast->>'origem', ''), 'desconhecida'), auth.uid(), v_data,
      case when jsonb_typeof(v_rast->'detalhes') = 'object' then v_rast->'detalhes' end   -- R1b: produto, vínculo, composição do custo, quantidades
    );
  end if;

  v_res := jsonb_build_object('ok', true, 'entrada_id', v_ent_id, 'saldo', v_qN, 'custo_medio', v_cmN);
  if v_itrat is not null then
    v_res := v_res || jsonb_build_object('inventario_tratamento',
               case when (v_itrat->>'compensar')::boolean then 'estava_na_contagem' else 'recebida_depois' end);
  end if;
  if v_acao ? 'decisao' then
    v_res := v_res || jsonb_build_object('r1c_decisao', v_acao->>'decisao');
  end if;
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;


  -- ── 9) pré-conferência (igual + inventário que vale para a data) ─────────────────────────
  create or replace function public.r1c_conferir_entradas(p jsonb)
  returns jsonb language plpgsql stable security definer set search_path = public as $fn$
  declare
    it jsonb; i int := 0; v_res jsonb := '[]'::jsonb; v_r jsonb; v_pares jsonb; v_t uuid; v_l uuid; v_i uuid;
    v_chave text; v_par public.r1c_parametros;
  begin
    if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
    if jsonb_typeof(p->'itens') is distinct from 'array' then raise exception 'itens obrigatórios'; end if;
    if jsonb_array_length(p->'itens') > 500 then raise exception 'no máximo 500 itens por conferência'; end if;
    for it in select * from jsonb_array_elements(p->'itens') loop
      v_t := nullif(it->>'tenant_id', '')::uuid; v_l := nullif(it->>'loja_id', '')::uuid; v_i := nullif(it->>'insumo_id', '')::uuid;
      if v_t is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;
      v_chave := nullif(btrim(it->>'chave_acesso'), '');
      v_r := public.r1c_avaliar(jsonb_build_object(
        'tenant_id', v_t, 'loja_id', v_l, 'insumo_id', v_i, 'tipo', coalesce(it->>'tipo', 'manual'),
        'quantidade', it->>'quantidade', 'custo_unitario', it->>'custo_unitario',
        'data', coalesce(nullif(it->>'criado_em', ''), now()::text), 'chave_acesso', v_chave));
      v_pares := case when v_r->>'classe' = 'suspeita' then public._r1c_pares_vigentes(v_t, v_l, v_i, v_chave, v_r)
                      when v_r->>'classe' in ('comprovada', 'parcial') and v_r ? 'referencia_entrada_id'
                        then jsonb_build_array(jsonb_build_object('referencia_entrada_id', v_r->>'referencia_entrada_id',
                               'ref_tipo', v_r->>'ref_tipo', 'ref_quantidade', v_r->'ref_quantidade', 'ref_custo', v_r->'ref_custo',
                               'ref_data', v_r->'ref_data', 'regra', v_r->>'regra'))
                      else '[]'::jsonb end;
      -- informação para a decisão: o que a exclusão da E2.3 diria de cada entrada manual encontrada
      v_pares := coalesce((select jsonb_agg(x || case when x->>'ref_tipo' = 'manual' then jsonb_build_object('dependencias',
                   public._estoque_dependencias(v_t, v_l, v_i, (x->>'ref_data')::timestamptz, (x->>'referencia_entrada_id')::uuid)) else '{}'::jsonb end)
                   from jsonb_array_elements(v_pares) x), '[]'::jsonb);
      v_par := public._r1c_param(v_t);
      v_res := v_res || jsonb_build_object(
        'indice', i, 'insumo_id', v_i, 'loja_id', v_l, 'modo', v_par.modo,
        'classe', case when v_r->>'classe' = 'suspeita' and jsonb_array_length(v_pares) = 0 then null else v_r->>'classe' end,
        'regra', v_r->>'regra', 'sentido', v_r->>'sentido', 'pares', v_pares,
        'ja_decidido', v_r->>'classe' = 'suspeita' and jsonb_array_length(v_pares) = 0,
        'pode_decidir', public.tem_permissao_especial('liberar_suspeita_duplicidade', v_l),
        'inventario', case when public._inv_retro_ativo(v_t)                                          -- R1d
                           then public._inv_retro_alvo(v_t, v_l, v_i, coalesce(nullif(it->>'criado_em', '')::timestamptz, now())) end);
      i := i + 1;
    end loop;
    return v_res;
  end $fn$;


  -- ── 10) decisão da fila (igual + repassa a data real do recebimento) ─────────────────────
  create or replace function public.r1c_decidir_pendencia(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_id   uuid := nullif(p->>'pendencia_id', '')::uuid;
    v_dec  text := p->>'decisao';
    v_just text := nullif(btrim(p->>'justificativa'), '');
    r      public.r1c_conferencias;
    d      public.r1c_conferencias;
    v_prob text; v_res jsonb; v_unome text; v_hint text; v_msg text;
  begin
    if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
    if v_id is null or v_dec not in ('liberar', 'recusar') or v_dec is null then raise exception 'pendência e decisão (liberar/recusar) são obrigatórias'; end if;
    select * into r from public.r1c_conferencias
     where pendencia_id = v_id and evento = 'retida' and tenant_id = public.get_my_tenant_id()
     for update;                                                   -- duas decisões ao mesmo tempo ficam em fila
    if not found then raise exception 'Entrada retida não encontrada.'; end if;
    select coalesce(nome, email) into v_unome from public.usuarios where id = auth.uid();
    -- recusas da decisão ficam REGISTRADAS na própria pendência (evento "bloqueada") e a função devolve {ok:false}
    select * into d from public.r1c_conferencias where pendencia_id = v_id and evento in ('liberada', 'recusada');
    if found then
      v_hint := 'R1C_JA_DECIDIDA';
      v_msg := 'Esta entrada já foi ' || case when d.evento = 'liberada' then 'liberada' else 'recusada' end || ' em '
               || to_char(d.criado_em at time zone 'America/Manaus', 'DD/MM HH24:MI') || ' por ' || coalesce(d.usuario_nome, '?') || '.';
    elsif not public.tem_permissao_especial('liberar_suspeita_duplicidade', r.loja_id) then
      v_hint := 'R1C_SEM_PERMISSAO';
      v_msg := 'Liberar ou recusar exige a permissão "liberar entrada com suspeita de duplicidade" nesta loja.';
    else
      v_prob := public._ajuste_custo_problema_motivo(v_just);
      if v_prob is not null then v_hint := 'R1C_DECISAO_INVALIDA'; v_msg := replace(v_prob, 'motivo do ajuste', 'motivo'); end if;
    end if;
    if v_hint is not null then
      insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, classe, regra, sentido,
                                           tipo_entrada, referencias, justificativa, codigo, mensagem, nfe_id, usuario_nome)
      values (r.tenant_id, r.loja_id, r.insumo_id, v_id, 'bloqueada', r.classe, r.regra, r.sentido, r.tipo_entrada,
              coalesce(p->'referencias', '[]'::jsonb), v_just, v_hint, v_msg, r.nfe_id, v_unome);
      return jsonb_build_object('ok', false, 'recusada', true, 'codigo', v_hint, 'mensagem', v_msg, 'pendencia_id', v_id);
    end if;

    if v_dec = 'recusar' then
      insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, decisao, classe, regra, sentido,
                                           tipo_entrada, referencias, justificativa, usuario_nome)
      values (r.tenant_id, r.loja_id, r.insumo_id, v_id, 'recusada', 'recusar', r.classe, r.regra, r.sentido,
              r.tipo_entrada, r.referencias, v_just, v_unome);
      return jsonb_build_object('ok', true, 'recusada', true);
    end if;

    -- liberar = gravar a entrada retida pela função central, com a decisão "é outra compra" conferida de novo
    v_res := public.registrar_entrada_estoque(r.pedido || jsonb_build_object(
      'r1c_pendencia_id', v_id,
      'r1c_decisao', jsonb_build_object('tipo', 'outra_compra', 'justificativa', v_just,
                                        'referencias', coalesce(p->'referencias', '[]'::jsonb)))
      || case when jsonb_typeof(p->'inv_decisao') = 'object'                                                   -- R1d
              then jsonb_build_object('inv_decisao', (p->'inv_decisao') || jsonb_build_object('justificativa', v_just))
              else '{}'::jsonb end);
    if not coalesce((v_res->>'ok')::boolean, false) then
      -- a função central recusou de novo (ex.: a nota entrou enquanto isso): a recusa ficou registrada e a pendência
      -- continua aberta, sem nada gravado no estoque
      return v_res || jsonb_build_object('liberada', false, 'pendencia_id', v_id);
    end if;
    if coalesce((v_res->>'retida')::boolean, false) then
      raise exception 'Liberação não concluída: a entrada voltou a ficar retida.';
    end if;
    if not exists (select 1 from public.r1c_conferencias where pendencia_id = v_id and evento = 'liberada') then
      -- os lançamentos parecidos não existem mais (ex.: nota estornada): a entrada segue e a liberação fica registrada
      insert into public.r1c_conferencias (tenant_id, loja_id, insumo_id, pendencia_id, evento, decisao, classe, regra, sentido,
                                           tipo_entrada, entrada_id, referencias, justificativa, usuario_nome)
      values (r.tenant_id, r.loja_id, r.insumo_id, v_id, 'liberada', 'outra_compra', r.classe, r.regra, r.sentido,
              r.tipo_entrada, (v_res->>'entrada_id')::uuid, '[]'::jsonb, v_just, v_unome);
    end if;
    return v_res || jsonb_build_object('liberada', true);
  end $fn$;


  -- ── 11) validação de saída: aceita o ajuste de compensação (só a função interna da R1d) ───
  execute replace(v_val_antes, c_rx_antigo, c_rx_novo);

  -- ── 12) permissões: app só executa a simulação + as funções que já executava ─────────────
  revoke all on function public._inv_retro_ativo(uuid)                                         from public, anon, authenticated;
  revoke all on function public._inv_retro_alvo(uuid, uuid, uuid, timestamptz)                 from public, anon, authenticated;
  revoke all on function public._inv_retro_tratamento(uuid, uuid, uuid, timestamptz, jsonb, boolean) from public, anon, authenticated;
  revoke all on function public._inv_retro_compensar(uuid, uuid, uuid, numeric, uuid, jsonb, text)   from public, anon, authenticated;
  revoke all on function public.inv_retro_simular(jsonb)         from public, anon;
  revoke all on function public.registrar_entrada_estoque(jsonb) from public, anon;
  revoke all on function public.r1c_conferir_entradas(jsonb)     from public, anon;
  revoke all on function public.r1c_decidir_pendencia(jsonb)     from public, anon;
  grant execute on function public.inv_retro_simular(jsonb)         to authenticated;
  grant execute on function public.registrar_entrada_estoque(jsonb) to authenticated;
  grant execute on function public.r1c_conferir_entradas(jsonb)     to authenticated;
  grant execute on function public.r1c_decidir_pendencia(jsonb)     to authenticated;

  -- ── 13) conferências internas ────────────────────────────────────────────────────────────
  if not public._inv_retro_ativo('00000000-0000-0000-0000-000000000001')
     or public._inv_retro_ativo('ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5')
     or public._inv_retro_ativo('33e81daf-662f-43d1-8684-0702e959c4f9')
     or public._inv_retro_ativo('a9b68882-5e10-4999-8fa9-4cf104625c0d') then
    raise exception 'PARADO, nada alterado: a proteção deveria ficar ligada só no tenant de Testes.';
  end if;
  if has_function_privilege('anon', 'public.inv_retro_simular(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.inv_retro_simular(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._inv_retro_compensar(uuid, uuid, uuid, numeric, uuid, jsonb, text)', 'execute')
     or has_function_privilege('authenticated', 'public._inv_retro_tratamento(uuid, uuid, uuid, timestamptz, jsonb, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._inv_retro_alvo(uuid, uuid, uuid, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.registrar_entrada_estoque(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.registrar_entrada_estoque(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.r1c_decidir_pendencia(jsonb)', 'execute') then
    raise exception 'PARADO, nada alterado: permissões das funções diferentes do esperado.';
  end if;
  v_val_novo := (select prosrc from pg_proc where oid = 'public.trg_validar_saida_estoque()'::regprocedure);
  if position('_inv_retro_compensar' in v_val_novo) = 0 then
    raise exception 'PARADO, nada alterado: a validação de saída não recebeu a compensação.';
  end if;

  select md5(coalesce(string_agg(tenant_id::text || insumo_id::text || loja_id::text || coalesce(quantidade::text, 'N') || coalesce(custo_medio::text, 'N'), '|' order by tenant_id, insumo_id, loja_id), ''))
         || (select count(*)::text from public.entradas_estoque) || '|' || (select count(*)::text from public.saidas_estoque)
         || '|' || (select count(*)::text from public.estoque_razao)
    into v_s1 from public.saldo_estoque;
  if v_s0 is distinct from v_s1 then
    raise exception 'PARADO, nada alterado: houve movimento de estoque durante a instalação. Rode de novo.';
  end if;

  update public.implantacao_etapas
     set detalhe = detalhe || jsonb_build_object('impressao_nova', jsonb_build_object(
           'registrar', (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure),
           'conferir',  (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_conferir_entradas(jsonb)'::regprocedure),
           'decidir',   (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_decidir_pendencia(jsonb)'::regprocedure),
           'validar_saida', md5(regexp_replace(v_val_novo, '\s', '', 'g'))))
   where etapa = 'inv_retro';

  raise notice 'R1d instalada: proteção ligada só no tenant de Testes; Sushi PN, Mori e Joya sem mudança.';
end $instalar$;
