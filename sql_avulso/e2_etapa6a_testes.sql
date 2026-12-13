-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 6a — custo teórico em paralelo (rodar DEPOIS de supabase/e2_etapa6a_custo_teorico.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES; cada teste desfaz o que criou.
-- Resultado: uma linha por teste (ok = true/false + detalhe).
-- ════════════════════════════════════════════════════════════════════════════════════════════
create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function pg_temp.root() returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
end $$;

-- insumo de teste (cópia de um existente COM categoria), com unidade/aproveitamento/preço de referência
create or replace function pg_temp.ins(p_t uuid, p_nome text, p_um text, p_rend numeric, p_preco numeric) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid(); v_j jsonb;
begin
  select to_jsonb(i) into v_j from public.insumos i where i.tenant_id = p_t and i.categoria is not null order by i.id limit 1;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true, 'unidade_medida', p_um,
                              'unidade_compra', p_um, 'rendimento_pct', p_rend, 'preco_compra', p_preco));
  return v;
end $f$;

-- custo médio na loja (gravação direta, só para o teste)
create or replace function pg_temp.cm(p_t uuid, p_l uuid, p_i uuid, p_cm numeric, p_q numeric default 0) returns void language sql as $f$
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, p_i, p_l, p_q, p_cm, now())
  on conflict (tenant_id, insumo_id, loja_id) do update set custo_medio = excluded.custo_medio;
$f$;

create or replace function pg_temp.ficha(p_t uuid, p_nome text, p_vinc uuid, p_rend_g numeric, p_produto uuid default null) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.fichas_tecnicas (tenant_id, nome, categoria, rendimento_porcoes, status, insumo_vinculado_id, rendimento_receita_g, produto_id)
  values (p_t, p_nome, 'outros', 1, 'ativa', p_vinc, p_rend_g, p_produto) returning id into v;
  return v;
end $f$;

create or replace function pg_temp.item(p_f uuid, p_i uuid, p_q numeric, p_prod uuid default null) returns void language sql as $f$
  insert into public.itens_ficha (ficha_id, insumo_id, produto_id, quantidade_g, ordem)
  values (p_f, p_i, p_prod, p_q, (select count(*) from public.itens_ficha where ficha_id = p_f)::int);
$f$;

-- base: A (kg, 100%, R$20) + B (kg, 50%, R$10) → processado P (estoque 5 a R$99 = "legado") rende 2000 g
-- conta da tela: A 20/1/1000×1000 = 20 · B 10/0,5/1000×500 = 10 → lote 30 → R$ 15/kg
create or replace function pg_temp.base(p_t uuid, p_l uuid, p_m text) returns jsonb language plpgsql as $f$
declare v_a uuid; v_b uuid; v_p uuid; v_fp uuid;
begin
  v_a := pg_temp.ins(p_t, p_m || ' A', 'kg', 100, 0);
  v_b := pg_temp.ins(p_t, p_m || ' B', 'kg', 50, 0);
  v_p := pg_temp.ins(p_t, p_m || ' P', 'kg', 100, 0);
  perform pg_temp.cm(p_t, p_l, v_a, 20);
  perform pg_temp.cm(p_t, p_l, v_b, 10);
  perform pg_temp.cm(p_t, p_l, v_p, 99, 5);
  v_fp := pg_temp.ficha(p_t, p_m || ' FP', v_p, 2000);
  perform pg_temp.item(v_fp, v_a, 1000);
  perform pg_temp.item(v_fp, v_b, 500);
  return jsonb_build_object('a', v_a, 'b', v_b, 'p', v_p, 'fp', v_fp);
end $f$;

-- roda a fila do tenant (se a rotina real estiver rodando no mesmo instante, espera e tenta de novo)
create or replace function pg_temp.roda(p_t uuid) returns jsonb language plpgsql as $f$
declare v jsonb; n int := 0;
begin
  loop
    v := public.processar_custo_teorico(p_t, 5000);
    exit when v->>'status' <> 'ocupado' or n >= 50;
    n := n + 1; perform pg_sleep(0.1);
  end loop;
  return v;
end $f$;

create or replace function pg_temp.kg(p_t uuid, p_l uuid, p_f uuid) returns numeric language sql as $f$
  select custo_kg from public.custo_teorico where tenant_id = p_t and loja_id = p_l and ficha_id = p_f;
$f$;
create or replace function pg_temp.sit(p_t uuid, p_l uuid, p_f uuid) returns text language sql as $f$
  select situacao from public.custo_teorico where tenant_id = p_t and loja_id = p_l and ficha_id = p_f;
$f$;

create or replace function pg_temp.fechar(p_t uuid, p_l uuid, p_comp text) returns void language plpgsql as $f$
begin
  update public.fechamento_custo set situacao = 'fechado' where tenant_id = p_t and loja_id = p_l and competencia = p_comp;
  if not found then
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao) values (p_t, p_l, p_comp, 'fechado');
  end if;
end $f$;

create or replace function pg_temp.loja(p_t uuid, p_nome text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid(); v_j jsonb;
begin
  select to_jsonb(l) into v_j from public.lojas l where l.tenant_id = p_t order by l.id limit 1;
  insert into public.lojas
  select * from jsonb_populate_record(null::public.lojas,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'ativo', true, 'cnpj', null, 'painel_chave', null, 'is_cd', false));
  return v;
end $f$;

create or replace function pg_temp.produto(p_t uuid, p_nome text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid(); v_j jsonb;
begin
  select to_jsonb(p) into v_j from public.produtos p where p.tenant_id = p_t order by p.id limit 1;
  if v_j is null then raise exception 'tenant de testes sem produto para copiar'; end if;
  insert into public.produtos
  select * from jsonb_populate_record(null::public.produtos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'codigo_pdv', null, 'ativo', true));
  return v;
end $f$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2_6A';
  v_l1 uuid; v_l2 uuid; v_adm uuid; v_ot uuid; v_ol uuid;
  b jsonb; v_a uuid; v_b uuid; v_p uuid; v_fp uuid; v_c uuid; v_q uuid; v_fq uuid; v_x uuid; v_y uuid; v_fx uuid; v_fy uuid;
  v_z uuid; v_s uuid; v_fs uuid; v_fd uuid; v_pr uuid; v_d uuid; v_u uuid; v_fu uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_r3 jsonb;
  v_n int; v_n2 int; v_k1 numeric; v_k2 numeric; v_k3 numeric; v_k4 numeric; v_qt numeric; v_cm numeric;
  v_t text; v_t2 text; v_ts timestamptz; v_bloq1 boolean; v_bloq2 boolean; v_exec0 bigint;
  v_snap1 jsonb; v_snap2 jsonb; v_snap_antes jsonb; v_snap_depois jsonb; v_comp text;
  t0 timestamptz; v_ms1 numeric; v_ms2 numeric; v_ms3 numeric; v_ms4 numeric;
begin
  select id into v_l1 from public.lojas where tenant_id = T and ativo is true order by nome limit 1;
  select id into v_l2 from public.lojas where tenant_id = T and ativo is true and id <> v_l1 order by nome limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select l.tenant_id, l.id into v_ot, v_ol from public.lojas l where l.tenant_id <> T order by l.id limit 1;
  if v_l1 is null or v_adm is null or v_ot is null then
    insert into pg_temp.resultado values ('T00 preparação', false, 'tenant de testes sem loja ativa/admin, ou sem outra empresa'); return;
  end if;
  v_comp := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM');
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('T00 preparação', true,
    format('loja %s · 2ª loja %s · mês %s', v_l1, coalesce(v_l2::text, '(será criada no teste)'), v_comp));

  -- T01 · custo do ingrediente muda → pendência → recalcula; custo OFICIAL do processado intocado; mesma conta da tela
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T01');
    v_a := b->>'a'; v_p := b->>'p'; v_fp := b->>'fp';
    perform pg_temp.roda(T);
    v_k1 := pg_temp.kg(T, v_l1, v_fp);
    perform pg_temp.cm(T, v_l1, v_a, 30);
    select count(*) into v_n from public.custo_teorico_fila where ficha_id = v_fp and loja_id = v_l1;
    perform pg_temp.roda(T);
    v_k2 := pg_temp.kg(T, v_l1, v_fp);
    select count(*) into v_n2 from public.custo_teorico_historico where tenant_id = T and loja_id = v_l1 and ficha_id = v_fp;
    select quantidade, custo_medio into v_qt, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_k1 = 15 and v_n = 1 and v_k2 = 20 and v_n2 = 2 and v_qt = 5 and v_cm = 99 and pg_temp.sit(T, v_l1, v_fp) = 'completo';
    v_msg := format('antes R$%s/kg (esperado 15) · pendência %s · depois R$%s/kg (20) · histórico %s linhas (2) · oficial do processado %s un a R$%s (5 a 99)',
                    v_k1, v_n, v_k2, v_n2, v_qt, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T01 ingrediente muda, oficial intocado', v_ok, v_msg);

  -- T02 · rendimento muda → nova versão; consulta por data usa a versão/custo da época; antes = legado
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T02');
    v_fp := b->>'fp';
    update public.custo_teorico_fila set desde = now() - interval '2 days' where ficha_id = v_fp;
    perform pg_temp.roda(T);
    update public.fichas_tecnicas set rendimento_receita_g = 3000 where id = v_fp;
    update public.custo_teorico_fila set desde = now() - interval '1 day' where ficha_id = v_fp;
    perform pg_temp.roda(T);
    v_k2 := pg_temp.kg(T, v_l1, v_fp);
    v_r  := public.custo_teorico_na_data(v_l1, v_fp, now() - interval '36 hours');
    v_r2 := public.custo_teorico_na_data(v_l1, v_fp, now() - interval '3 days');
    v_r3 := public.ficha_versao_na_data(v_fp, now() - interval '36 hours');
    select count(*) into v_n from public.ficha_versoes where ficha_id = v_fp;
    v_ok := v_k2 = 10 and (v_r->>'custo_kg')::numeric = 15 and v_r2->>'fonte' = 'legado'
            and (v_r3->>'versao')::int = 1 and (v_r3->'composicao'->>'rendimento_receita_g')::numeric = 2000 and v_n = 2;
    v_msg := format('hoje R$%s/kg (10) · há 36h R$%s/kg (15) · há 3 dias: %s (legado) · versão há 36h: %s rendendo %s g (1 / 2000) · versões %s (2)',
                    v_k2, v_r->>'custo_kg', v_r2->>'fonte', v_r3->>'versao', v_r3->'composicao'->>'rendimento_receita_g', v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T02 rendimento, versões e histórico por data', v_ok, v_msg);

  -- T03 · receita composta: Q usa P (1000 g) + C (2 un a R$1,50) → R$18/kg; muda A → P e Q em cascata; consumo explodido
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T03');
    v_a := b->>'a'; v_b := b->>'b'; v_p := b->>'p'; v_fp := b->>'fp';
    v_c := pg_temp.ins(T, MARCA || ' T03 C', 'un', 100, 0);
    perform pg_temp.cm(T, v_l1, v_c, 1.5);
    v_q := pg_temp.ins(T, MARCA || ' T03 Q', 'kg', 100, 0);
    v_fq := pg_temp.ficha(T, MARCA || ' T03 FQ', v_q, 1000);
    perform pg_temp.item(v_fq, v_p, 1000);
    perform pg_temp.item(v_fq, v_c, 2);
    perform pg_temp.roda(T);
    v_k1 := pg_temp.kg(T, v_l1, v_fq);
    select consumo_por_kg into v_r from public.custo_teorico where tenant_id = T and loja_id = v_l1 and ficha_id = v_fq;
    perform pg_temp.cm(T, v_l1, v_a, 30);
    select count(*) into v_n from public.custo_teorico_fila where ficha_id in (v_fp, v_fq) and loja_id = v_l1;
    perform pg_temp.roda(T);
    v_k2 := pg_temp.kg(T, v_l1, v_fp); v_k3 := pg_temp.kg(T, v_l1, v_fq);
    v_ok := v_k1 = 18 and v_n = 2 and v_k2 = 20 and v_k3 = 23
            and (v_r->>v_a::text)::numeric = 500 and (v_r->>v_b::text)::numeric = 500 and (v_r->>v_c::text)::numeric = 2
            and not (v_r ? v_p::text);
    v_msg := format('Q R$%s/kg (18) · pendências em cascata %s (2) · depois P R$%s (20) e Q R$%s (23) · consumo por kg de Q: A %s g, B %s g, C %s un (500/500/2, sem contar P de novo)',
                    v_k1, v_n, v_k2, v_k3, v_r->>v_a::text, v_r->>v_b::text, v_r->>v_c::text);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T03 receita composta em cascata', v_ok, v_msg);

  -- T04 · lojas com custos diferentes; loja sem custo NÃO pega da outra (parcial); referência do cadastro = estimado
  v_ok := false; v_msg := '';
  begin
    if v_l2 is null then v_l2 := pg_temp.loja(T, MARCA || ' loja 2'); end if;
    b := pg_temp.base(T, v_l1, MARCA || ' T04');
    v_a := b->>'a'; v_b := b->>'b'; v_fp := b->>'fp';
    perform pg_temp.cm(T, v_l2, v_a, 40);                       -- B sem custo na loja 2
    perform pg_temp.roda(T);
    v_k1 := pg_temp.kg(T, v_l1, v_fp);
    select situacao, custo_kg, custo_kg_parcial, itens_sem_custo into v_t, v_k2, v_k3, v_n
      from public.custo_teorico where tenant_id = T and loja_id = v_l2 and ficha_id = v_fp;
    update public.insumos set preco_compra = 12 where id = v_b;   -- referência do cadastro
    perform pg_temp.roda(T);
    select situacao, custo_kg, array_to_string(motivos, ' | ') into v_t2, v_k4, v_msg
      from public.custo_teorico where tenant_id = T and loja_id = v_l2 and ficha_id = v_fp;
    v_ok := v_k1 = 15 and v_t = 'parcial' and v_k2 is null and v_k3 = 20 and v_n = 1
            and v_t2 = 'estimado' and v_k4 = 26 and v_msg like '%referência%'
            and pg_temp.kg(T, v_l1, v_fp) = 15 and pg_temp.sit(T, v_l1, v_fp) = 'completo';
    v_msg := format('loja 1 R$%s (15) · loja 2 sem custo de B: %s, custo_kg %s (vazio), parte conhecida R$%s (20), %s item sem custo · com referência: %s R$%s (26) · motivo: %s',
                    v_k1, v_t, coalesce(v_k2::text, 'vazio'), v_k3, v_n, v_t2, v_k4, v_msg);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T04 custo por loja, falta de custo e estimado', v_ok, v_msg);

  -- T05 · processado COM estoque: rotinas não mexem em NENHUM saldo; gravação antiga do preço é monitorada
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T05');
    v_p := b->>'p';
    select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap1
      from (select loja_id, insumo_id, quantidade, custo_medio, atualizado_em from public.saldo_estoque where tenant_id = T) s;
    perform pg_temp.roda(T);
    v_r := public.verificar_custo_teorico(T);
    select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap2
      from (select loja_id, insumo_id, quantidade, custo_medio, atualizado_em from public.saldo_estoque where tenant_id = T) s;
    -- gravação antiga do preço (como a ficha antiga fazia):
    --   sem a trava da E2.6b parte 2 → passa e fica REGISTRADA na auditoria (monitoramento da 6a)
    --   com a trava instalada        → é BLOQUEADA e o preço não muda (comportamento novo esperado)
    v_t := null;
    begin update public.insumos set preco_compra = 15 where id = v_p;  -- como a ficha antiga faz
    exception when others then v_t := sqlerrm; end;
    select count(*) into v_n from public.auditoria
     where tenant_id = T and entidade = 'insumos.preco_compra_processado' and registro_id = v_p::text;
    if exists (select 1 from pg_trigger where tgname = 'trg_protege_preco_processado') then
      v_ok := v_snap1 is not distinct from v_snap2 and v_t like 'O custo deste processado%'
              and (select preco_compra from public.insumos where id = v_p) is distinct from 15;
      v_msg := format('saldos do tenant iguais antes/depois das 2 rotinas: %s · gravação antiga do preço BLOQUEADA pela trava (parte 2): %s',
                      v_snap1 is not distinct from v_snap2, v_t is not null);
    else
      v_ok := v_snap1 is not distinct from v_snap2 and v_n = 1;
      v_msg := format('saldos do tenant iguais antes/depois das 2 rotinas: %s · gravação antiga do preço registrada: %s',
                      v_snap1 is not distinct from v_snap2, v_n);
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T05 estoque de processado e saldos intocados', v_ok, v_msg);

  -- T06 · mês fechado: fechamento e histórico anterior não mudam; histórico não aceita alteração/exclusão
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T06');
    v_a := b->>'a'; v_fp := b->>'fp';
    perform pg_temp.roda(T);
    perform pg_temp.fechar(T, v_l1, v_comp);
    select jsonb_agg(to_jsonb(f) order by f.loja_id, f.competencia) into v_snap1 from public.fechamento_custo f where f.tenant_id = T;
    select jsonb_agg(to_jsonb(h) order by h.seq) into v_r from public.custo_teorico_historico h where h.ficha_id = v_fp;
    perform pg_temp.cm(T, v_l1, v_a, 30);
    perform pg_temp.roda(T);
    select jsonb_agg(to_jsonb(f) order by f.loja_id, f.competencia) into v_snap2 from public.fechamento_custo f where f.tenant_id = T;
    select jsonb_agg(to_jsonb(h) order by h.seq) into v_r2 from public.custo_teorico_historico h
     where h.ficha_id = v_fp and h.seq <= (select max((e->>'seq')::bigint) from jsonb_array_elements(v_r) e);
    begin update public.custo_teorico_historico set custo_kg = 1 where ficha_id = v_fp; v_bloq1 := false;
    exception when others then v_bloq1 := sqlerrm like '%não pode ser alterado%'; end;
    begin delete from public.custo_teorico_historico where ficha_id = v_fp; v_bloq2 := false;
    exception when others then v_bloq2 := sqlerrm like '%não pode ser alterado%'; end;
    v_ok := v_snap1 is not distinct from v_snap2 and v_r is not distinct from v_r2 and v_bloq1 and v_bloq2;
    v_msg := format('fechamento igual: %s · histórico anterior igual: %s · alterar bloqueado: %s · excluir bloqueado: %s',
                    v_snap1 is not distinct from v_snap2, v_r is not distinct from v_r2, v_bloq1, v_bloq2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T06 período fechado e histórico preservados', v_ok, v_msg);

  -- T07 · proteção do recálculo: processado SEM entrada não é listado nem zerado (oficial e noturno)
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T07');
    v_p := b->>'p';
    select count(*) into v_n from public._recalc_lista(T, v_l1, array[v_p]);
    perform public.recalc_custo_medio_noturno(T);
    select count(*) into v_n2 from public.custo_medio_divergencias where insumo_id = v_p;
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_n = 0 and v_n2 = 0 and v_cm = 99;
    v_msg := format('listado no recálculo: %s (0) · divergência anotada: %s (0) · custo oficial %s (99)', v_n, v_n2, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T07 recálculo não zera processado sem histórico', v_ok, v_msg);

  -- T08 · falha: pendência fica, tentativa registrada, espera e reprocessa sozinha depois
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T08');
    v_fp := b->>'fp';
    select coalesce(max(id), 0) into v_exec0 from public.custo_teorico_execucoes;
    perform set_config('aiko.ct_falha_teste', v_fp::text, true);
    perform pg_temp.roda(T);
    perform set_config('aiko.ct_falha_teste', '', true);
    select tentativas, ultimo_erro, proxima_tentativa into v_n, v_t, v_ts
      from public.custo_teorico_fila where ficha_id = v_fp and loja_id is null;
    v_bloq1 := not exists (select 1 from public.custo_teorico where ficha_id = v_fp);
    perform pg_temp.roda(T);                                       -- ainda no intervalo de espera: não reprocessa
    v_bloq2 := exists (select 1 from public.custo_teorico_fila where ficha_id = v_fp);
    update public.custo_teorico_fila set proxima_tentativa = now() where ficha_id = v_fp;   -- "passou o tempo"
    perform pg_temp.roda(T);
    v_k1 := pg_temp.kg(T, v_l1, v_fp);
    select count(*) into v_n2 from public.custo_teorico_execucoes where id > v_exec0 and modo = 'fila' and falhas > 0;
    v_ok := v_n = 1 and v_t like '%simulada%' and v_ts > now() and v_bloq1 and v_bloq2
            and not exists (select 1 from public.custo_teorico_fila where ficha_id = v_fp) and v_k1 = 15 and v_n2 >= 1;
    v_msg := format('tentativas %s (1) · erro "%s" · nova tentativa em %s min · sem valor enquanto falha: %s · aguardou: %s · reprocessou: R$%s (15) · falha registrada na execução: %s',
                    v_n, v_t, round(extract(epoch from v_ts - now()) / 60), v_bloq1, v_bloq2, v_k1, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  perform set_config('aiko.ct_falha_teste', '', true);
  insert into pg_temp.resultado values ('T08 falha, espera e reprocessamento', v_ok, v_msg);

  -- T09 · duplicidade: duas mudanças seguidas = 1 pendência (geração 2)
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T09');
    v_a := b->>'a'; v_fp := b->>'fp';
    perform pg_temp.roda(T);
    perform pg_temp.cm(T, v_l1, v_a, 21);
    perform pg_temp.cm(T, v_l1, v_a, 22);
    select count(*), max(geracao) into v_n, v_n2 from public.custo_teorico_fila where ficha_id = v_fp and loja_id = v_l1;
    v_ok := v_n = 1 and v_n2 = 2;
    v_msg := format('pendências %s (1) · geração %s (2)', v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T09 sem pendência duplicada', v_ok, v_msg);

  -- T10 · isolamento entre empresas e lojas
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T10');
    v_fp := b->>'fp';
    begin perform public._ct_calcular(T, v_ol, v_fp); v_bloq1 := false;
    exception when others then v_bloq1 := sqlerrm like '%não pertence%'; end;
    v_r := public._ct_calcular(v_ot, v_ol, v_fp);
    select count(*) into v_n from public.custo_teorico_fila where ficha_id = v_fp and tenant_id <> T;
    perform pg_temp.roda(T);
    select count(*) into v_n2 from public.custo_teorico where ficha_id = v_fp and loja_id not in (select id from public.lojas where tenant_id = T);
    v_ok := v_bloq1 and v_r->>'situacao' = 'invalido' and v_n = 0 and v_n2 = 0;
    v_msg := format('loja de outra empresa recusada: %s · ficha vista por outra empresa: %s · pendência em outra empresa: %s · cálculo em loja alheia: %s',
                    v_bloq1, v_r->>'situacao', v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T10 isolamento empresa/loja', v_ok, v_msg);

  -- T11 · receita circular vira inválida (sem travar)
  v_ok := false; v_msg := '';
  begin
    v_x := pg_temp.ins(T, MARCA || ' T11 X', 'kg', 100, 0);
    v_y := pg_temp.ins(T, MARCA || ' T11 Y', 'kg', 100, 0);
    v_fx := pg_temp.ficha(T, MARCA || ' T11 FX', v_x, 1000);
    v_fy := pg_temp.ficha(T, MARCA || ' T11 FY', v_y, 1000);
    perform pg_temp.item(v_fx, v_y, 100);
    perform pg_temp.item(v_fy, v_x, 100);
    perform pg_temp.roda(T);
    select array_to_string(motivos, ' | ') into v_t from public.custo_teorico where loja_id = v_l1 and ficha_id = v_fy;
    v_ok := pg_temp.sit(T, v_l1, v_fx) = 'invalido' and pg_temp.sit(T, v_l1, v_fy) = 'invalido'
            and pg_temp.kg(T, v_l1, v_fx) is null and v_t like '%circular%';
    v_msg := format('FX %s · FY %s · motivo: %s', pg_temp.sit(T, v_l1, v_fx), pg_temp.sit(T, v_l1, v_fy), v_t);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T11 receita circular', v_ok, v_msg);

  -- T12 · unidade não reconhecida = inválido (não chuta conversão)
  v_ok := false; v_msg := '';
  begin
    begin
      v_d := pg_temp.ins(T, MARCA || ' T12 D', 'dz', 100, 0);
    exception when check_violation then
      v_ok := true; v_msg := 'o próprio cadastro já impede unidade desconhecida (restrição do banco)';
      raise exception 'ROLLBACK_TESTE';
    end;
    perform pg_temp.cm(T, v_l1, v_d, 5);
    v_u := pg_temp.ins(T, MARCA || ' T12 U', 'kg', 100, 0);
    v_fu := pg_temp.ficha(T, MARCA || ' T12 FU', v_u, 1000);
    perform pg_temp.item(v_fu, v_d, 2);
    perform pg_temp.roda(T);
    select array_to_string(motivos, ' | ') into v_t from public.custo_teorico where loja_id = v_l1 and ficha_id = v_fu;
    v_ok := pg_temp.sit(T, v_l1, v_fu) = 'invalido' and pg_temp.kg(T, v_l1, v_fu) is null and v_t like '%Unidade não reconhecida%';
    v_msg := format('%s · %s', pg_temp.sit(T, v_l1, v_fu), v_t);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T12 unidade desconhecida', v_ok, v_msg);

  -- T13 · conferência = fila (mesma função) e pega pendência perdida
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T13');
    v_a := b->>'a'; v_fp := b->>'fp';
    perform pg_temp.roda(T);
    select count(*) into v_n from public.custo_teorico_historico where ficha_id = v_fp and loja_id = v_l1;
    v_r := public.verificar_custo_teorico(T);
    select count(*) into v_n2 from public.custo_teorico_historico where ficha_id = v_fp and loja_id = v_l1;
    perform pg_temp.cm(T, v_l1, v_a, 30);
    delete from public.custo_teorico_fila where ficha_id = v_fp;        -- simula gatilho que falhou
    v_r2 := public.verificar_custo_teorico(T);
    v_k1 := pg_temp.kg(T, v_l1, v_fp);
    select detalhe::text into v_t from public.custo_teorico_execucoes where modo = 'verificacao' order by id desc limit 1;
    v_ok := v_n = 1 and v_n2 = 1 and (v_r2->>'pendencias_perdidas')::int >= 1 and v_k1 = 20 and v_t like '%' || v_fp::text || '%';
    v_msg := format('conferência sem mudança não gera histórico: %s → %s · pendência perdida detectada: %s · corrigido para R$%s (20) · registrado na execução: %s',
                    v_n, v_n2, v_r2->>'pendencias_perdidas', v_k1, v_t like '%' || v_fp::text || '%');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T13 conferência noturna = fila', v_ok, v_msg);

  -- T14 · semi-acabado usado como PRODUTO num prato: kg × R$/kg (sem dividir por porções) e consumo correto
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T14');
    v_a := b->>'a';
    v_pr := pg_temp.produto(T, MARCA || ' T14 PR');
    v_s  := pg_temp.ins(T, MARCA || ' T14 S', 'kg', 100, 0);
    v_fs := pg_temp.ficha(T, MARCA || ' T14 FS', v_s, 2000, v_pr);    -- semi-acabado: A 1000 g → lote R$20 → R$10/kg
    perform pg_temp.item(v_fs, v_a, 1000);
    v_fd := pg_temp.ficha(T, MARCA || ' T14 FD', null, null);          -- prato: 0,150 kg do semi-acabado
    perform pg_temp.item(v_fd, null, 0.150, v_pr);
    v_r := public._ct_calcular(T, v_l1, v_fd);
    v_ok := (v_r->>'custo_lote')::numeric = 1.5 and v_r->>'situacao' = 'completo' and (v_r->'consumo'->>v_a::text)::numeric = 75;
    v_msg := format('prato R$%s (1,50) · %s · consumo de A %s g (75)', v_r->>'custo_lote', v_r->>'situacao', v_r->'consumo'->>v_a::text);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T14 semi-acabado em prato', v_ok, v_msg);

  -- T15 · desempenho: custo extra do gatilho por gravação de saldo e tempo da fila
  v_ok := false; v_msg := '';
  begin
    b := pg_temp.base(T, v_l1, MARCA || ' T15');
    v_a := b->>'a';
    v_z := pg_temp.ins(T, MARCA || ' T15 Z', 'kg', 100, 0);
    perform pg_temp.cm(T, v_l1, v_z, 10);
    perform pg_temp.roda(T);
    t0 := clock_timestamp();
    for i in 1..200 loop update public.saldo_estoque set quantidade = quantidade + 1 where tenant_id = T and loja_id = v_l1 and insumo_id = v_z; end loop;
    v_ms1 := extract(epoch from clock_timestamp() - t0) * 1000;
    t0 := clock_timestamp();
    for i in 1..200 loop perform pg_temp.cm(T, v_l1, v_z, 10 + i * 0.01); end loop;
    v_ms2 := extract(epoch from clock_timestamp() - t0) * 1000;
    t0 := clock_timestamp();
    for i in 1..200 loop perform pg_temp.cm(T, v_l1, v_a, 20 + i * 0.01); end loop;
    v_ms3 := extract(epoch from clock_timestamp() - t0) * 1000;
    t0 := clock_timestamp();
    perform pg_temp.roda(T);
    v_ms4 := extract(epoch from clock_timestamp() - t0) * 1000;
    v_ok := (v_ms3 - v_ms1) / 200 < 5;
    v_msg := format('200 gravações · só quantidade %s ms · custo de insumo sem ficha %s ms · custo de ingrediente de processado %s ms (≈ +%s ms por gravação) · fila %s ms',
                    round(v_ms1), round(v_ms2), round(v_ms3), round((v_ms3 - v_ms1) / 200, 2), round(v_ms4));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T15 desempenho', v_ok, v_msg);

  -- T16 · permissões e leitura isolada pelo app
  v_ok := not has_function_privilege('authenticated', 'public.processar_custo_teorico(uuid, integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.verificar_custo_teorico(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public._ct_calcular(uuid, uuid, uuid, uuid[])', 'execute')
      and not has_function_privilege('authenticated', 'public._ct_enfileirar(uuid, uuid, uuid[], uuid[], uuid[], text)', 'execute')
      and not has_function_privilege('anon', 'public.custo_teorico_na_data(uuid, uuid, timestamptz)', 'execute')
      and has_table_privilege('authenticated', 'public.custo_teorico', 'select')
      and not has_table_privilege('authenticated', 'public.custo_teorico', 'insert')
      and not has_table_privilege('anon', 'public.custo_teorico', 'select')
      and not has_table_privilege('authenticated', 'public.custo_teorico_execucoes', 'select');
  begin
    perform pg_temp.como(v_adm);
    select count(*) into v_n from public.custo_teorico where tenant_id <> T;
    perform pg_temp.root();
  exception when others then perform pg_temp.root(); v_n := -1; end;
  select count(*) into v_n2 from public.custo_teorico where tenant_id <> T;
  insert into pg_temp.resultado values ('T16 permissões e isolamento na leitura', v_ok and v_n = 0,
    format('rotinas fechadas ao app/visitante: %s · linhas de outras empresas vistas pelo admin de testes: %s de %s existentes', v_ok, v_n, v_n2));

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos do tenant de testes intactos', v_snap_antes is not distinct from v_snap_depois, '');
  insert into pg_temp.resultado values ('Z02 nenhum insumo/ficha de teste sobrou',
    not exists (select 1 from public.insumos where tenant_id = T and nome like MARCA || '%')
    and not exists (select 1 from public.fichas_tecnicas where tenant_id = T and nome like MARCA || '%'), '');
end $$;

select * from pg_temp.resultado order by teste;
