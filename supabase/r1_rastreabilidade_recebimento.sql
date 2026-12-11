-- ════════════════════════════════════════════════════════════════════════════════════════════
-- RECEBIMENTO · R1 — RASTREABILIDADE E CAPTURA DE DADOS (proposta; NÃO executar sem autorização)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Objetivo: preservar o comportamento atual do recebimento e passar a REGISTRAR:
--   (a) os dados da nota que hoje são descartados (unidade/quantidade tributável, código de barras,
--       NCM, CFOP, CEST e o item original) — base para identificar embalagens nas próximas fases;
--   (b) a CONVERSÃO EFETIVAMENTE USADA em cada entrada de NF-e (vínculo, embalagem, fator, custo,
--       quantidades, origem Monitor/Portal, quem fez) — preservada mesmo se o cadastro mudar depois.
-- NÃO muda: quantidades, custos, saldos, custo médio, vínculos, telas, regras de recebimento.
-- Sem correção retroativa: nada existente é recalculado, regravado ou apagado.
-- Pré-requisito: sql_avulso/r1_precheck.sql com 1a e 1b = true (funções idênticas às do banco em 11/12/2026).
-- Reversão: sql_avulso/r1_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 0) Trava de segurança: só instala se as 2 funções do banco ainda forem as conferidas em 11/12/2026 ──
--      (se alguém tiver mudado qualquer uma delas, nada é instalado e a mensagem explica o motivo)
do $$
begin
  if (select md5(replace(prosrc, E'\r', '')) from pg_proc
       where oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure) <> '1e6d29b43753384de34916c3c42e0c38' then
    raise exception 'R1 NÃO instalada: registrar_entrada_estoque mudou no banco desde a conferência. Nada foi alterado.';
  end if;
  if (select md5(replace(prosrc, E'\r', '')) from pg_proc
       where oid = 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)'::regprocedure) <> '5a75241345f8930ffd02e536abf5024a' then
    raise exception 'R1 NÃO instalada: processar_recebimento_nfe mudou no banco desde a conferência. Nada foi alterado.';
  end if;
end $$;

-- ── 1) Campos da nota que hoje não guardamos (todos opcionais; notas antigas ficam vazias) ──
alter table public.nfe_itens add column if not exists unidade_tributavel        text;
alter table public.nfe_itens add column if not exists quantidade_tributavel     numeric;
alter table public.nfe_itens add column if not exists valor_unitario_tributavel numeric;
alter table public.nfe_itens add column if not exists gtin_comercial            text;
alter table public.nfe_itens add column if not exists gtin_tributavel           text;
alter table public.nfe_itens add column if not exists ncm                       text;
alter table public.nfe_itens add column if not exists cfop                      text;
alter table public.nfe_itens add column if not exists cest                      text;
alter table public.nfe_itens add column if not exists dados_origem              jsonb;   -- item como veio (Focus/XML)

-- ── 2) Registro da conversão usada em cada entrada de NF-e (somente-anexar) ──
create table if not exists public.nfe_item_conversoes (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null,
  nfe_id              uuid references public.nfe_recebidas(id) on delete set null,
  nfe_item_id         uuid references public.nfe_itens(id) on delete set null,
  entrada_id          uuid not null,          -- sem FK de propósito: a entrada pode ser estornada; o registro fica
  loja_id             uuid not null,
  insumo_id           uuid not null,
  fornecedor_id       uuid,
  vinculo_id          uuid,                   -- sem FK: o vínculo pode ser editado/excluído; o histórico fica
  regra_vinculo       text,                   -- 'vinculo_do_item' | 'fornecedor_codigo' (como o vínculo foi achado)
  embalagem_descricao text,
  codigo_fornecedor   text,
  descricao_nfe       text,
  unidade_nfe         text,
  qtd_nota            numeric,                -- quantidade da nota (unidade do fornecedor)
  qtd_recebida        numeric,                -- quantidade conferida pela loja (se houve)
  valor_unitario_nota numeric,
  fator               numeric not null,       -- conversão usada (qtd. na embalagem)
  fator_custo_nota    numeric,                -- rateio de impostos/frete aplicado (Monitor) | 1 = sem rateio (Portal)
  qtd_estoque         numeric not null,       -- = quantidade lançada na entrada
  custo_unitario      numeric not null,       -- = custo unitário lançado na entrada
  origem              text not null,          -- 'monitor' | 'portal'
  usuario_id          uuid,
  data_movimento      timestamptz,
  criado_em           timestamptz not null default now(),
  estornado_em        timestamptz             -- preenchido quando a entrada é estornada (o registro NUNCA é apagado)
);
create index if not exists nfe_item_conv_item_idx    on public.nfe_item_conversoes (tenant_id, nfe_item_id);
create index if not exists nfe_item_conv_nfe_idx     on public.nfe_item_conversoes (tenant_id, nfe_id);
create index if not exists nfe_item_conv_entrada_idx on public.nfe_item_conversoes (entrada_id);
create index if not exists nfe_item_conv_insumo_idx  on public.nfe_item_conversoes (tenant_id, insumo_id, data_movimento);
create index if not exists nfe_item_conv_vinc_idx    on public.nfe_item_conversoes (tenant_id, vinculo_id);

-- segurança: cada empresa só LÊ o que é seu; ninguém grava/edita/apaga pela API (só as funções do banco)
alter table public.nfe_item_conversoes enable row level security;
drop policy if exists nfe_item_conv_select on public.nfe_item_conversoes;
create policy nfe_item_conv_select on public.nfe_item_conversoes
  for select to authenticated using (tenant_id = (select public.get_my_tenant_id()));
revoke all on public.nfe_item_conversoes from public, anon, authenticated;
grant select on public.nfe_item_conversoes to authenticated;

-- somente-anexar: não se apaga; só pode receber a marca de estorno (e perder a ligação se a nota/item for excluída)
create or replace function public._nfe_item_conversoes_guarda()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Registro de conversão do recebimento não pode ser apagado (histórico).';
  end if;
  if (to_jsonb(new) - array['estornado_em', 'nfe_id', 'nfe_item_id'])
       is distinct from (to_jsonb(old) - array['estornado_em', 'nfe_id', 'nfe_item_id'])
     or (new.nfe_id is not null and new.nfe_id is distinct from old.nfe_id)
     or (new.nfe_item_id is not null and new.nfe_item_id is distinct from old.nfe_item_id)
     or (old.estornado_em is not null and new.estornado_em is distinct from old.estornado_em) then
    raise exception 'Registro de conversão do recebimento é somente-anexar: só a marca de estorno pode ser gravada.';
  end if;
  return new;
end $$;
drop trigger if exists trg_nfe_item_conv_guarda on public.nfe_item_conversoes;
create trigger trg_nfe_item_conv_guarda before update or delete on public.nfe_item_conversoes
  for each row execute function public._nfe_item_conversoes_guarda();

-- quando uma entrada de NF-e é estornada (apagada pelo estorno), o registro ganha a marca de estorno
create or replace function public._nfe_item_conversoes_marca_estorno()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.nfe_item_conversoes set estornado_em = now()
   where entrada_id = old.id and estornado_em is null;
  return old;
end $$;
revoke execute on function public._nfe_item_conversoes_marca_estorno() from public, anon, authenticated;
drop trigger if exists trg_entradas_marca_conversao_estornada on public.entradas_estoque;
create trigger trg_entradas_marca_conversao_estornada after delete on public.entradas_estoque
  for each row when (old.tipo = 'nfe') execute function public._nfe_item_conversoes_marca_estorno();

-- ── 3) registrar_entrada_estoque: IDÊNTICA à atual + bloco "R1 · RASTREABILIDADE" ──
--      (só age quando recebe 'rastreio'; entradas manuais/transferências/ajustes seguem iguais)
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
      qtd_estoque, custo_unitario, origem, usuario_id, data_movimento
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
      v_qtd, v_custo, coalesce(nullif(v_rast->>'origem', ''), 'desconhecida'), auth.uid(), v_data
    );
  end if;

  v_res := jsonb_build_object('ok', true, 'entrada_id', v_ent_id, 'saldo', v_qN, 'custo_medio', v_cmN);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;

-- ── 4) processar_recebimento_nfe (Portal): IDÊNTICA à atual + envia o 'rastreio' de cada item ──
CREATE OR REPLACE FUNCTION public.processar_recebimento_nfe(p_nfe_id uuid, p_recebido jsonb DEFAULT '{}'::jsonb, p_sem_conf boolean DEFAULT false, p_usuario text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  n public.nfe_recebidas; it public.nfe_itens; v_ifv public.insumo_fornecedores;
  v_forn_id uuid; v_has boolean;
  v_fator numeric; v_qc numeric; v_qe numeric; v_custo numeric; v_motivo text;
  v_data text; v_dup int; v_tot int := 0; v_unvinc int := 0;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;                    -- (1)
  select * into n from public.nfe_recebidas where id = p_nfe_id for update;                      -- (3)
  if not found then raise exception 'NF-e não encontrada'; end if;
  if n.tenant_id is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;   -- (2)
  if n.loja_id is null then raise exception 'NF-e sem loja definida'; end if;

  if n.chave_acesso is not null then
    select count(*) into v_dup from public.entradas_estoque where tenant_id=n.tenant_id and tipo='nfe' and chave_acesso=n.chave_acesso;
  else
    select count(*) into v_dup from public.entradas_estoque where tenant_id=n.tenant_id and tipo='nfe' and nfe_numero = n.numero||'/'||n.serie;
  end if;
  if v_dup > 0 then
    update public.nfe_recebidas set status='processada', processada_em=now(), recebida_em=coalesce(recebida_em,now()) where id=p_nfe_id;
    return jsonb_build_object('ok', true, 'msg', 'ja_no_estoque');
  end if;

  select id into v_forn_id from public.fornecedores
    where tenant_id=n.tenant_id
      and regexp_replace(coalesce(cnpj,''),'\D','','g') = regexp_replace(coalesce(n.cnpj_emitente,''),'\D','','g') limit 1;

  v_data := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');   -- data da chegada = agora

  for it in select * from public.nfe_itens where nfe_id = p_nfe_id loop
    v_tot := v_tot + 1; v_has := false;
    if it.vinculacao_id is not null then
      select * into v_ifv from public.insumo_fornecedores where id = it.vinculacao_id;
      if found then v_has := true; end if;
    end if;
    if not v_has and v_forn_id is not null and coalesce(it.codigo_item_fornecedor,'') <> '' then
      select * into v_ifv from public.insumo_fornecedores
        where tenant_id=n.tenant_id and fornecedor_id=v_forn_id and coalesce(codigo_fornecedor,'')=it.codigo_item_fornecedor limit 1;
      if found then v_has := true; end if;
    end if;

    if p_sem_conf then v_qc := coalesce(it.quantidade,0);
    else v_qc := coalesce((p_recebido -> it.id::text ->> 'q')::numeric, it.quantidade, 0); end if;
    v_motivo := case when not p_sem_conf and abs(v_qc - coalesce(it.quantidade,0)) > 1e-9 then (p_recebido -> it.id::text ->> 'm') else null end;

    update public.nfe_itens set qtd_recebida=v_qc, divergencia_motivo=v_motivo, recebido_em=now(), recebido_por=p_usuario where id=it.id;

    if not v_has then v_unvinc := v_unvinc + 1; continue; end if;

    v_fator := coalesce(v_ifv.qtd_por_embalagem, 1);
    v_qe := round(v_qc * v_fator, 6);
    v_custo := round(coalesce(it.valor_unitario,0) / nullif(v_fator,0), 6);
    if v_qe > 0 and v_custo is not null and v_custo > 0 then
      perform public.registrar_entrada_estoque(jsonb_build_object(
        'tenant_id', n.tenant_id, 'insumo_id', v_ifv.insumo_id, 'loja_id', n.loja_id,
        'fornecedor_id', v_forn_id, 'fornecedor_nome', n.nome_emitente,
        'quantidade', v_qe, 'custo_unitario', v_custo, 'unidade_compra', it.unidade_nfe, 'fator_conversao', v_fator,
        'tipo', 'nfe', 'origem', 'nfe', 'documento_ref', n.numero,
        'nfe_numero', n.numero||'/'||n.serie, 'chave_acesso', n.chave_acesso,
        'observacao', 'NF-e '||n.numero||'/'||n.serie||' (recebimento)', 'criado_em', v_data||'T12:00:00.000Z',
        -- R1 · rastreabilidade: o que foi usado nesta conversão (o Portal NÃO rateia impostos/frete → fator_custo_nota = 1)
        'rastreio', jsonb_build_object(
          'nfe_id', n.id, 'nfe_item_id', it.id, 'vinculo_id', v_ifv.id,
          'regra_vinculo', case when it.vinculacao_id is not distinct from v_ifv.id then 'vinculo_do_item' else 'fornecedor_codigo' end,
          'embalagem_descricao', v_ifv.embalagem_descricao, 'codigo_fornecedor', it.codigo_item_fornecedor,
          'descricao_nfe', it.descricao_nfe, 'unidade_nfe', it.unidade_nfe,
          'qtd_nota', it.quantidade, 'qtd_recebida', v_qc, 'valor_unitario_nota', it.valor_unitario,
          'fator', v_fator, 'fator_custo_nota', 1, 'origem', 'portal')));
    end if;
  end loop;

  if v_tot = 0 then raise exception 'NF-e sem itens'; end if;
  if v_unvinc > 0 then raise exception 'Recebimento: % item(ns) sem vínculo — corrija no Monitor antes.', v_unvinc; end if;

  update public.nfe_recebidas set status='processada', processada_em=now(),
    recebida_em=now(), recebida_por=p_usuario, recebida_sem_conf=p_sem_conf where id=p_nfe_id;
  return jsonb_build_object('ok', true, 'itens', v_tot);
end $function$;
revoke execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) from public, anon;
grant  execute on function public.processar_recebimento_nfe(uuid, jsonb, boolean, text) to authenticated;

commit;

-- ── Conferência pós-instalação (somente leitura) ──
select 'colunas novas em nfe_itens' as item, count(*)::text as valor
  from information_schema.columns
 where table_schema = 'public' and table_name = 'nfe_itens'
   and column_name in ('unidade_tributavel', 'quantidade_tributavel', 'valor_unitario_tributavel', 'gtin_comercial',
                       'gtin_tributavel', 'ncm', 'cfop', 'cest', 'dados_origem')
union all select 'tabela nfe_item_conversoes', (to_regclass('public.nfe_item_conversoes') is not null)::text
union all select 'anon lê conversões?', has_table_privilege('anon', 'public.nfe_item_conversoes', 'select')::text
union all select 'app grava conversões direto?', has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'insert')::text
union all select 'anon executa recebimento do Portal?', has_function_privilege('anon', 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)', 'execute')::text;
