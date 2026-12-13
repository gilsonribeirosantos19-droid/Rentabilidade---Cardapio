-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 6b — referência central, alerta de custo suspeito e trava do custo oficial
-- Rodar DEPOIS de supabase/e2_etapa6b_p1_referencia_alertas.sql (série A).
-- A série B (B01–B09, trava) só roda se supabase/e2_etapa6b_p2_trava_custo_oficial.sql estiver instalada;
-- senão aparece "B00 · trava ainda não instalada" (normal antes da parte 2).
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES; cada teste desfaz o que criou (ROLLBACK_TESTE).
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
  perform set_config('request.path', '', true);
  perform set_config('aiko.excecao_autorizada', '', true);
end $$;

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

-- custo médio/quantidade na loja (gravação de teste, via função = "rotina")
create or replace function pg_temp.cm(p_t uuid, p_l uuid, p_i uuid, p_cm numeric, p_q numeric default 0) returns void language sql as $f$
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, p_i, p_l, p_q, p_cm, now())
  on conflict (tenant_id, insumo_id, loja_id) do update set custo_medio = excluded.custo_medio, quantidade = excluded.quantidade;
$f$;

-- compras (NF-e) com datas crescentes: o ÚLTIMO preço da lista é a compra mais recente (ontem)
create or replace function pg_temp.compras(p_t uuid, p_l uuid, p_i uuid, p_precos numeric[], p_qtd numeric default 1) returns void language plpgsql as $f$
declare k int; n int := array_length(p_precos, 1);
begin
  for k in 1..n loop
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (p_t, p_i, p_l, p_qtd, p_precos[k], 'nfe', 'TESTE_E2_6B', now() - make_interval(days => n - k + 1));
  end loop;
end $f$;

create or replace function pg_temp.ficha(p_t uuid, p_nome text, p_vinc uuid, p_rend_g numeric) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.fichas_tecnicas (tenant_id, nome, categoria, rendimento_porcoes, status, insumo_vinculado_id, rendimento_receita_g)
  values (p_t, p_nome, 'outros', 1, 'ativa', p_vinc, p_rend_g) returning id into v;
  return v;
end $f$;
create or replace function pg_temp.item(p_f uuid, p_i uuid, p_q numeric) returns void language sql as $f$
  insert into public.itens_ficha (ficha_id, insumo_id, quantidade_g, ordem)
  values (p_f, p_i, p_q, (select count(*) from public.itens_ficha where ficha_id = p_f)::int);
$f$;

create or replace function pg_temp.roda_ct(p_t uuid) returns jsonb language plpgsql as $f$
declare v jsonb; n int := 0;
begin
  loop
    v := public.processar_custo_teorico(p_t, 5000);
    exit when v->>'status' <> 'ocupado' or n >= 50;
    n := n + 1; perform pg_sleep(0.1);
  end loop;
  return v;
end $f$;
create or replace function pg_temp.roda_ca(p_t uuid) returns jsonb language plpgsql as $f$
declare v jsonb; n int := 0;
begin
  loop
    v := public.processar_custo_alertas(p_t, 5000);
    exit when v->>'status' <> 'ocupado' or n >= 50;
    n := n + 1; perform pg_sleep(0.1);
  end loop;
  return v;
end $f$;

-- cenário de alerta: insumo novo com compras + custo médio/estoque → avaliação
create or replace function pg_temp.cenario(p_t uuid, p_l uuid, p_nome text, p_precos numeric[], p_qtd_compra numeric,
                                           p_cm numeric, p_estoque numeric) returns jsonb language plpgsql as $f$
declare v_i uuid;
begin
  v_i := pg_temp.ins(p_t, p_nome, 'kg', 100, 0);
  perform pg_temp.compras(p_t, p_l, v_i, p_precos, p_qtd_compra);
  perform pg_temp.cm(p_t, p_l, v_i, p_cm, p_estoque);
  return public._ca_avaliar(p_t, p_l, v_i) || jsonb_build_object('insumo_id', v_i);
end $f$;

do $$
declare
  T     constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA constant text := 'TESTE_E2_6B';
  v_l1 uuid; v_adm uuid; v_ot uuid;
  v_ok boolean; v_msg text; r jsonb; r2 jsonb; v_ref jsonb; v_i uuid; v_a uuid; v_b uuid; v_c uuid; v_d uuid;
  v_p uuid; v_q uuid; v_fp uuid; v_fq uuid; v_fr uuid; v_rr uuid;
  v_n int; v_n2 int; v_t text; v_t2 text; v_cm numeric; v_pc numeric; v_qt numeric; v_bloq boolean;
  v_snap_a jsonb; v_snap_b jsonb; v_ct_a jsonb; v_ct_b jsonb; v_pc_a jsonb; v_pc_b jsonb;
  t0 timestamptz; v_ms numeric; v_trava boolean;
begin
  select id into v_l1 from public.lojas where tenant_id = T and ativo is true order by nome limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select l.tenant_id into v_ot from public.lojas l where l.tenant_id <> T order by l.id limit 1;
  if v_l1 is null or v_adm is null or v_ot is null then
    insert into pg_temp.resultado values ('A00 preparação', false, 'tenant de testes sem loja ativa/admin, ou sem outra empresa'); return;
  end if;
  insert into pg_temp.resultado values ('A00 preparação', true, format('loja %s · admin %s', v_l1, v_adm));

  -- A01 · referência central: mediana, faixa, últimas compras, origem, legada
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' A01', 'kg', 100, 0);
    perform pg_temp.compras(T, v_l1, v_i, array[10, 10, 12, 10, 10]::numeric[], 2);
    v_ref := public.referencia_custo(T, v_l1, v_i);
    v_ok := v_ref->>'situacao' = 'valida' and (v_ref->>'n_compras')::int = 5 and (v_ref->>'mediana')::numeric = 10
            and (v_ref->>'faixa_min')::numeric = 10 and (v_ref->>'faixa_max')::numeric = 12
            and (v_ref->>'recentes_min')::numeric = 10 and (v_ref->>'recentes_max')::numeric = 12
            and (v_ref->'origem'->>'nfe')::int = 5 and v_ref->>'validacao' = 'legada_nao_validada'
            and (v_ref->>'qtd_comprada')::numeric = 10 and (v_ref->>'periodo_dias')::int = 120;
    v_msg := format('situação %s (valida) · %s compras (5) · mediana %s (10) · faixa %s–%s (10–12) · últimas 3 %s–%s (10–12) · origem %s · %s',
                    v_ref->>'situacao', v_ref->>'n_compras', v_ref->>'mediana', v_ref->>'faixa_min', v_ref->>'faixa_max',
                    v_ref->>'recentes_min', v_ref->>'recentes_max', v_ref->'origem', v_ref->>'validacao');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A01 referência central (mediana, faixa, origem, legada)', v_ok, v_msg);

  -- A02 · sem referência (2 compras) = estado próprio, não é alerta
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A02', array[10, 10]::numeric[], 5, 30, 2);
    v_ok := r->>'nivel' = 'sem_referencia' and r->'referencia'->>'situacao' = 'sem_referencia';
    v_msg := format('nível %s (sem_referencia) · motivo: %s', r->>'nivel', r->'motivos'->>0);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A02 sem referência = estado próprio', v_ok, v_msg);

  -- A03 · diferença pequena (10%) = sem alerta
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A03', array[10, 10, 10, 10, 10]::numeric[], 5, 11, 2);
    v_ok := r->>'nivel' = 'sem_alerta';
    v_msg := format('nível %s (sem_alerta) · desvio %s', r->>'nivel', r->>'desvio');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A03 diferença pequena = sem alerta', v_ok, v_msg);

  -- A04 · Regra B: +40%, estoque coberto, não acompanha as últimas compras = MODERADO
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A04', array[10, 10, 10, 10, 10]::numeric[], 10, 14, 20);
    v_ok := r->>'nivel' = 'moderado' and (r->>'estoque_coberto')::boolean and not (r->>'acompanha_recentes')::boolean;
    v_msg := format('nível %s (moderado) · desvio %s · coberto %s · acompanha últimas %s · %s',
                    r->>'nivel', r->>'desvio', r->>'estoque_coberto', r->>'acompanha_recentes', r->'motivos'->>0);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A04 Regra B: diferença ≥30% sem explicação = moderado', v_ok, v_msg);

  -- A05 · +72%, mas acompanha as 3 últimas compras (aumento recente) = EXPLICADO (sem alerta visual, consultável)
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A05', array[8, 8, 8, 8, 14, 14, 14]::numeric[], 2, 13.8, 5);
    v_ok := r->>'nivel' = 'explicado' and (r->>'acompanha_recentes')::boolean and r->'referencia'->>'situacao' = 'valida';
    v_msg := format('nível %s (explicado) · desvio %s · acompanha últimas %s · motivos %s', r->>'nivel', r->>'desvio',
                    r->>'acompanha_recentes', r->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A05 aumento recente de preço = explicado (consultável)', v_ok, v_msg);

  -- A06 · +40%, mas estoque comprado antes do período = EXPLICADO por estoque anterior
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A06', array[10, 10, 10, 10]::numeric[], 1, 14, 20);
    v_ok := r->>'nivel' = 'explicado' and not (r->>'estoque_coberto')::boolean
            and exists (select 1 from jsonb_array_elements_text(r->'motivos') m where m like 'Parte do estoque atual%');
    v_msg := format('nível %s (explicado) · coberto %s (false) · motivos %s', r->>'nivel', r->>'estoque_coberto', r->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A06 estoque anterior explica diferença moderada', v_ok, v_msg);

  -- A07 · RESSALVA DO DONO: acima de 3× = ELEVADO mesmo com estoque anterior
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A07', array[10, 10, 10, 10]::numeric[], 1, 35, 20);
    v_ok := r->>'nivel' = 'elevado' and not (r->>'estoque_coberto')::boolean;
    v_msg := format('nível %s (elevado) · coberto %s (false — mesmo assim elevado) · motivos %s', r->>'nivel', r->>'estoque_coberto', r->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A07 ressalva: fora de 3× com estoque anterior = elevado', v_ok, v_msg);

  -- A08 · RESSALVA DO DONO: acima de 3× = ELEVADO mesmo acompanhando as últimas compras
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A08', array[10, 10, 10, 10, 10, 29, 29, 29]::numeric[], 2, 31, 4);
    v_ok := r->>'nivel' = 'elevado' and (r->>'acompanha_recentes')::boolean;
    v_msg := format('nível %s (elevado) · acompanha últimas %s (true — mesmo assim elevado) · motivos %s',
                    r->>'nivel', r->>'acompanha_recentes', r->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A08 ressalva: fora de 3× acompanhando últimas = elevado', v_ok, v_msg);

  -- A09 · abaixo de 1/3 = ELEVADO
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A09', array[10, 10, 10, 10, 10]::numeric[], 5, 3, 2);
    v_ok := r->>'nivel' = 'elevado';
    v_msg := format('nível %s (elevado) · desvio %s', r->>'nivel', r->>'desvio');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A09 abaixo de 1/3 = elevado', v_ok, v_msg);

  -- A10 · histórico instável: dispara MODERADO mesmo acompanhando as últimas compras (Regra B)
  v_ok := false; v_msg := '';
  begin
    r := pg_temp.cenario(T, v_l1, MARCA || ' A10', array[10, 10, 10, 10, 10, 4, 13, 13, 13]::numeric[], 2, 14, 2);
    v_ok := r->>'nivel' = 'moderado' and r->'referencia'->>'situacao' = 'instavel' and (r->>'acompanha_recentes')::boolean
            and exists (select 1 from jsonb_array_elements_text(r->'motivos') m where m like 'Histórico instável%');
    v_msg := format('nível %s (moderado) · referência %s (instavel) · acompanha últimas %s · motivos %s',
                    r->>'nivel', r->'referencia'->>'situacao', r->>'acompanha_recentes', r->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A10 histórico instável é motivo de alerta', v_ok, v_msg);

  -- A11 · fila: mudar o custo médio marca pendência; a rotina avalia, grava e registra histórico
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' A11', 'kg', 100, 0);
    perform pg_temp.compras(T, v_l1, v_i, array[10, 10, 10, 10, 10]::numeric[], 10);
    perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    select count(*) into v_n from public.custo_alerta_fila where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    perform pg_temp.roda_ca(T);
    select nivel into v_t from public.custo_alerta where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    perform pg_temp.cm(T, v_l1, v_i, 14, 5);
    perform pg_temp.roda_ca(T);
    select nivel into v_t2 from public.custo_alerta where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    select count(*) into v_n2 from public.custo_alerta_historico where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    v_ok := v_n = 1 and v_t = 'sem_alerta' and v_t2 = 'moderado' and v_n2 = 2
            and not exists (select 1 from public.custo_alerta_fila where tenant_id = T and insumo_id = v_i);
    v_msg := format('pendência %s (1) · antes %s (sem_alerta) · depois %s (moderado) · histórico %s (2) · fila vazia',
                    v_n, v_t, v_t2, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A11 fila + histórico de mudança de nível', v_ok, v_msg);

  -- A12 · propagação: ingrediente com alerta → processado P → processado Q (com "via" = P)
  --       + estados simultâneos: R parcial (ingrediente sem custo) E com ingrediente suspeito
  v_ok := false; v_msg := '';
  begin
    v_a := pg_temp.ins(T, MARCA || ' A12 A', 'kg', 100, 0);
    perform pg_temp.compras(T, v_l1, v_a, array[10, 10, 10, 10, 10]::numeric[], 10);
    perform pg_temp.cm(T, v_l1, v_a, 35, 5);                      -- elevado
    v_b := pg_temp.ins(T, MARCA || ' A12 B', 'kg', 100, 0);
    perform pg_temp.cm(T, v_l1, v_b, 8, 5);                       -- sem referência
    v_d := pg_temp.ins(T, MARCA || ' A12 D sem custo', 'kg', 100, 0);
    v_p := pg_temp.ins(T, MARCA || ' A12 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' A12 FP', v_p, 1000);
    perform pg_temp.item(v_fp, v_a, 1000); perform pg_temp.item(v_fp, v_b, 500);
    v_q := pg_temp.ins(T, MARCA || ' A12 Q', 'kg', 100, 0);
    v_fq := pg_temp.ficha(T, MARCA || ' A12 FQ', v_q, 1000);
    perform pg_temp.item(v_fq, v_p, 500); perform pg_temp.item(v_fq, v_b, 500);
    v_rr := pg_temp.ins(T, MARCA || ' A12 R', 'kg', 100, 0);
    v_fr := pg_temp.ficha(T, MARCA || ' A12 FR', v_rr, 1000);
    perform pg_temp.item(v_fr, v_a, 500); perform pg_temp.item(v_fr, v_d, 500);
    perform pg_temp.roda_ct(T);
    perform pg_temp.roda_ca(T);
    select nivel_alerta, alertas->0->>'via' into v_t, v_t2 from public.custo_teorico_alertas where loja_id = v_l1 and ficha_id = v_fq;
    select nivel_alerta into r2 from (select to_jsonb(nivel_alerta) as nivel_alerta from public.custo_teorico_alertas
                                       where loja_id = v_l1 and ficha_id = v_fp) x;
    select situacao into v_msg from public.custo_teorico where loja_id = v_l1 and ficha_id = v_fr;
    select nivel_alerta into r from (select to_jsonb(nivel_alerta) as nivel_alerta from public.custo_teorico_alertas
                                      where loja_id = v_l1 and ficha_id = v_fr) x;
    v_ok := v_t = 'elevado' and v_t2 = MARCA || ' A12 P'
            and r2 #>> '{}' = 'elevado' and v_msg = 'parcial' and r #>> '{}' = 'elevado';
    v_msg := format('Q: %s via "%s" (elevado via receita P) · P: %s (elevado, direto) · R: teórico %s + alerta %s (parcial + elevado juntos)',
                    v_t, v_t2, r2 #>> '{}', v_msg, r #>> '{}');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A12 propagação (via receita intermediária) + estados simultâneos', v_ok, v_msg);

  -- A13 · o alerta NÃO altera nada: saldo, custo médio, preço de cadastro e custo teórico idênticos
  v_ok := false; v_msg := '';
  begin
    select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_a
      from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
    select jsonb_agg(to_jsonb(i) order by i.id) into v_pc_a from (select id, preco_compra from public.insumos where tenant_id = T) i;
    select jsonb_agg(to_jsonb(c) order by c.loja_id, c.ficha_id) into v_ct_a
      from (select loja_id, ficha_id, custo_kg, custo_kg_parcial, situacao from public.custo_teorico where tenant_id = T) c;
    r := public.verificar_custo_alertas(T, 'verificacao');
    perform pg_temp.roda_ca(T);
    select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_b
      from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
    select jsonb_agg(to_jsonb(i) order by i.id) into v_pc_b from (select id, preco_compra from public.insumos where tenant_id = T) i;
    select jsonb_agg(to_jsonb(c) order by c.loja_id, c.ficha_id) into v_ct_b
      from (select loja_id, ficha_id, custo_kg, custo_kg_parcial, situacao from public.custo_teorico where tenant_id = T) c;
    v_ok := v_snap_a is not distinct from v_snap_b and v_pc_a is not distinct from v_pc_b and v_ct_a is not distinct from v_ct_b
            and (r->>'falhas')::int = 0;
    v_msg := format('avaliados %s · falhas %s · saldo/custo médio iguais %s · preço cadastro igual %s · custo teórico igual %s',
                    r->>'itens', r->>'falhas', v_snap_a is not distinct from v_snap_b, v_pc_a is not distinct from v_pc_b,
                    v_ct_a is not distinct from v_ct_b);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A13 alerta só informa: nada muda no estoque/custos', v_ok, v_msg);

  -- A14 · parâmetros configuráveis por empresa (mínimo 2 compras → passa a ter referência)
  v_ok := false; v_msg := '';
  begin
    insert into public.custo_referencia_parametros (tenant_id, parametros) values (T, '{"minimo_compras": 2}')
    on conflict (tenant_id) do update set parametros = excluded.parametros;
    r := pg_temp.cenario(T, v_l1, MARCA || ' A14', array[10, 10]::numeric[], 5, 14, 2);
    v_ok := r->'referencia'->>'situacao' = 'valida' and r->>'nivel' = 'moderado'
            and (r->'referencia'->'parametros'->>'minimo_compras')::int = 2 and (r->'referencia'->'parametros'->>'dias')::int = 120;
    v_msg := format('referência %s (valida com 2 compras) · nível %s · parâmetros usados %s', r->'referencia'->>'situacao', r->>'nivel',
                    r->'referencia'->'parametros');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A14 parâmetros configuráveis por empresa', v_ok, v_msg);

  -- A15 · histórico do alerta é só-anexar
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' A15', 'kg', 100, 0);
    perform pg_temp.compras(T, v_l1, v_i, array[10, 10, 10]::numeric[], 10);
    perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.roda_ca(T);
    v_bloq := false;
    begin
      update public.custo_alerta_historico set nivel = 'elevado' where tenant_id = T and insumo_id = v_i;
    exception when others then v_bloq := true; end;
    v_ok := v_bloq;
    v_msg := format('alteração do histórico bloqueada: %s', v_bloq);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A15 histórico do alerta só-anexar', v_ok, v_msg);

  -- A16 · segurança: app não executa rotinas, não grava alerta, não vê outra empresa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_n := 0;
    begin perform public.referencia_custo(T, v_l1, v_l1); exception when others then v_n := v_n + 1; end;
    begin perform public.processar_custo_alertas(T); exception when others then v_n := v_n + 1; end;
    begin insert into public.custo_alerta (tenant_id, loja_id, insumo_id, nivel) values (T, v_l1, v_l1, 'elevado');
    exception when others then v_n := v_n + 1; end;
    begin update public.custo_alerta set nivel = 'sem_alerta' where tenant_id = T;
          get diagnostics v_n2 = row_count; if v_n2 = 0 then v_n := v_n + 1; end if;
    exception when others then v_n := v_n + 1; end;
    select count(*) into v_n2 from public.custo_alerta where tenant_id = v_ot;
    perform pg_temp.root();
    v_ok := v_n = 4 and v_n2 = 0;
    v_msg := format('bloqueios %s de 4 (executar referência, executar rotina, inserir, alterar) · linhas de outra empresa visíveis %s (0)', v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A16 segurança (permissões e isolamento)', v_ok, v_msg);

  -- A17 · desempenho: conferência completa (todas as empresas) e custo por item
  v_ok := false; v_msg := '';
  begin
    t0 := clock_timestamp();
    r := public.verificar_custo_alertas(null, 'verificacao');
    v_ms := extract(epoch from clock_timestamp() - t0) * 1000;
    v_ok := (r->>'falhas')::int = 0 and v_ms < 60000;
    v_msg := format('%s itens em %s ms (%s ms/item) · falhas %s · limite aceitável 60 s',
                    r->>'itens', round(v_ms), round(v_ms / greatest((r->>'itens')::int, 1), 2), r->>'falhas');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('A17 desempenho da conferência noturna', v_ok, v_msg);

  -- ═══ SÉRIE B · TRAVA DO CUSTO OFICIAL (parte 2) ═══════════════════════════════════════════
  v_trava := exists (select 1 from pg_trigger where tgname = 'trg_protege_custo_processado');
  if not v_trava then
    insert into pg_temp.resultado values ('B00 · trava ainda não instalada', true, 'normal antes da parte 2 — rode de novo depois de instalá-la');
    return;
  end if;

  -- B01 · versão ANTIGA da tela (gravação direta do app) no custo médio do processado = recusada
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B01 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B01 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    perform pg_temp.como(v_adm);
    perform set_config('request.path', '/saldo_estoque', true);
    v_t := null;
    begin
      insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, custo_medio, atualizado_em)
      values (T, v_p, v_l1, 99, now())
      on conflict (tenant_id, insumo_id, loja_id) do update set custo_medio = excluded.custo_medio;
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select custo_medio, quantidade into v_cm, v_qt from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_t like 'O custo deste processado%' and v_cm = 20 and v_qt = 3;
    v_msg := format('recusado: %s · custo médio %s (20) · quantidade %s (3)', coalesce(left(v_t, 70), 'NÃO'), v_cm, v_qt);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B01 tela antiga não grava custo médio do processado', v_ok, v_msg);

  -- B02 · gravação direta do preço de cadastro do processado = recusada
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B02 P', 'kg', 100, 7);
    v_fp := pg_temp.ficha(T, MARCA || ' B02 FP', v_p, 1000);
    perform pg_temp.como(v_adm);
    perform set_config('request.path', '/insumos', true);
    v_t := null;
    begin update public.insumos set preco_compra = 55 where id = v_p; exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select preco_compra into v_pc from public.insumos where id = v_p;
    v_ok := v_t like 'O custo deste processado%' and v_pc = 7;
    v_msg := format('recusado: %s · preço %s (7)', coalesce(left(v_t, 70), 'NÃO'), v_pc);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B02 preço de cadastro do processado protegido', v_ok, v_msg);

  -- B03 · MOTOR (entrada de produção) continua formando o custo oficial do processado
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B03 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B03 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 10, 2);
    r := public.estoque_movimentar(T, v_l1, v_p, 2, 'producao', 60, null, null, null, 'teste E2.6b');
    select custo_medio, quantidade into v_cm, v_qt from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := r->>'status' = 'ok' and v_cm = 20 and v_qt = 4;
    v_msg := format('motor %s · custo médio %s (20 = (2×10+60)÷4) · quantidade %s (4)', r->>'status', v_cm, v_qt);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B03 motor de estoque continua permitido', v_ok, v_msg);

  -- B04 · rotina do banco (função) continua permitida — ex.: transferência, recalc oficial
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B04 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B04 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 10, 2);
    perform pg_temp.cm(T, v_l1, v_p, 12, 2);
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_cm = 12;
    v_msg := format('custo gravado por rotina: %s (12)', v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B04 rotinas do banco continuam permitidas', v_ok, v_msg);

  -- B05 · exceção autorizada e rastreável (SQL Editor com motivo)
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B05 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B05 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 10, 2);
    perform set_config('aiko.excecao_autorizada', 'teste de exceção autorizada E2.6b', true);
    update public.saldo_estoque set custo_medio = 11 where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    perform set_config('aiko.excecao_autorizada', '', true);
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    select count(*) into v_n from public.auditoria where tenant_id = T and registro_id = v_p::text
       and entidade = 'saldo_estoque.custo_processado.excecao_autorizada';
    v_bloq := false;
    begin update public.saldo_estoque set custo_medio = 12 where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    exception when others then v_bloq := true; end;
    v_ok := v_cm = 11 and v_n = 1 and v_bloq;
    v_msg := format('com motivo: custo %s (11) · auditoria %s (1) · sem motivo bloqueado %s', v_cm, v_n, v_bloq);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B05 exceção autorizada registrada; sem motivo bloqueia', v_ok, v_msg);

  -- B06 · insumo COMPRADO (não processado) não é afetado + linha vazia do motor permitida
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' B06 comprado', 'kg', 100, 0);
    perform pg_temp.cm(T, v_l1, v_i, 10, 2);
    update public.saldo_estoque set custo_medio = 13 where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    v_p := pg_temp.ins(T, MARCA || ' B06 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B06 FP', v_p, 1000);
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_p, v_l1, 0, 0, now());
    v_ok := v_cm = 13;
    v_msg := format('comprado alterado direto: %s (13) · linha vazia de processado criada: ok', v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B06 insumo comprado e linha vazia não afetados', v_ok, v_msg);

  -- B07 · gravação direta pelo app: INSERIR linha com custo em outra loja e APAGAR a linha com custo = recusadas
  v_ok := false; v_msg := '';
  declare v_l2 uuid; v_tins text; v_tdel text; v_existe boolean;
  begin
    select id into v_l2 from public.lojas where tenant_id = T and id <> v_l1 order by nome limit 1;
    v_p := pg_temp.ins(T, MARCA || ' B07 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B07 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    perform pg_temp.como(v_adm);
    v_tins := null; v_tdel := null;
    begin insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em) values (T, v_p, v_l2, 0, 33, now());
    exception when others then v_tins := sqlerrm; end;
    begin delete from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    exception when others then v_tdel := sqlerrm; end;
    perform pg_temp.root();
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_existe := exists (select 1 from public.saldo_estoque where tenant_id = T and loja_id = v_l2 and insumo_id = v_p);
    v_ok := v_tins like 'O custo deste processado%' and v_tdel like 'O custo deste processado%' and v_cm = 20 and not v_existe;
    v_msg := format('inserir com custo recusado: %s · apagar recusado: %s · custo %s (20) · linha nova criada: %s (não)',
                    v_tins is not null, v_tdel is not null, v_cm, v_existe);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B07 app não insere nem apaga custo do processado', v_ok, v_msg);

  -- B08 · trocar o insumo de uma linha COM custo para um processado (moveria o custo) = recusado
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' B08 comprado', 'kg', 100, 0);
    v_p := pg_temp.ins(T, MARCA || ' B08 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B08 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_i, 50, 1);
    perform pg_temp.como(v_adm);
    v_t := null;
    begin update public.saldo_estoque set insumo_id = v_p where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_i;
    v_ok := v_t like 'O custo deste processado%' and v_cm = 50
            and not exists (select 1 from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p);
    v_msg := format('troca recusada: %s · linha original intacta (custo %s = 50)', v_t is not null, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B08 troca de insumo/loja da linha protegida', v_ok, v_msg);

  -- B09 · cadastro do processado continua editável pelo app (nome, ativo, preço SEM mudar) + quantidade pelo motor
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B09 P', 'kg', 100, 7);
    v_fp := pg_temp.ficha(T, MARCA || ' B09 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    perform pg_temp.como(v_adm);
    update public.insumos set nome = MARCA || ' B09 P renomeado' where id = v_p;
    update public.insumos set preco_compra = 7 where id = v_p;                       -- mesmo valor: não é alteração
    perform pg_temp.root();
    r := public.estoque_movimentar(T, v_l1, v_p, -1, 'saida', null, null, null, null, 'teste E2.6b B09');
    select nome, preco_compra into v_t, v_pc from public.insumos where id = v_p;
    select custo_medio, quantidade into v_cm, v_qt from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_t like '%renomeado' and v_pc = 7 and v_cm = 20 and v_qt = 2 and r->>'status' = 'ok';
    v_msg := format('nome alterado: %s · preço %s (7) · saída pelo motor %s · quantidade %s (2) · custo %s (20)', v_t like '%renomeado', v_pc, r->>'status', v_qt, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B09 cadastro e saída do processado seguem normais', v_ok, v_msg);
end $$;

-- registra o resultado no controle de implantação (é o que a validação da parte 1 confere depois)
do $$
begin
  if to_regclass('public.implantacao_etapas') is not null then
    update public.implantacao_etapas
       set detalhe = detalhe || jsonb_build_object(
             'testes_em', now(),
             'testes_total', (select count(*) from pg_temp.resultado where teste like 'A%'),
             'testes_ok',    (select count(*) from pg_temp.resultado where teste like 'A%' and ok),
             'testes_falhos', (select coalesce(jsonb_agg(teste order by teste), '[]'::jsonb) from pg_temp.resultado where not ok))
     where etapa = 'e2_6b_p1';
  end if;
end $$;

select teste, ok, detalhe from pg_temp.resultado order by teste;
