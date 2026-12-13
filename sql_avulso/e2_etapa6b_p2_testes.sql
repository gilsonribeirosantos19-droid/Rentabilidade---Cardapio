-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 6b · PARTE 2 (trava do custo oficial do processado) — série B (B01–B09)
-- Rodar DEPOIS de instalar supabase/e2_etapa6b_p2_trava_custo_oficial.sql.
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES; cada teste desfaz o que criou (ROLLBACK_TESTE).
-- Resultado: uma linha por teste (ok = true/false + detalhe). Esperado: B01–B11 = true.
-- B10/B11 provam que um usuário do app NÃO consegue fingir ser o motor nem ativar a exceção.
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
  perform set_config('aiko.motor', '', true);
  perform set_config('request.jwt.claims', '', true);           -- volta a ser "SQL Editor" (sem login de app)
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
do $$
declare
  T     constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA constant text := 'TESTE_E2_6B_P2';
  v_l1 uuid; v_adm uuid;
  v_ok boolean; v_msg text; r jsonb; v_i uuid; v_p uuid; v_fp uuid;
  v_n int; v_t text; v_cm numeric; v_pc numeric; v_qt numeric; v_bloq boolean; v_trava boolean;
begin
  select id into v_l1 from public.lojas where tenant_id = T and ativo is true order by nome limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  if v_l1 is null or v_adm is null then
    insert into pg_temp.resultado values ('B00 preparação', false, 'tenant de testes sem loja ativa/admin'); return;
  end if;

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
  -- B10 · usuário do app tenta FINGIR SER O MOTOR (marca aiko.motor na sessão) = recusado
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B10 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B10 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    perform pg_temp.como(v_adm);
    perform set_config('aiko.motor', '{"origem_tipo":"producao"}', true);
    v_t := null;
    begin update public.saldo_estoque set custo_medio = 77 where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    v_ok := v_t like 'O custo deste processado%' and v_cm = 20;
    v_msg := format('marca de motor falsa recusada: %s · custo %s (20)', v_t is not null, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B10 usuário não consegue fingir ser o motor', v_ok, v_msg);

  -- B11 · usuário do app (com login) tenta ATIVAR A EXCEÇÃO autorizada = recusado e nada vai para a auditoria
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' B11 P', 'kg', 100, 0);
    v_fp := pg_temp.ficha(T, MARCA || ' B11 FP', v_p, 1000);
    perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    perform pg_temp.como(v_adm);
    perform set_config('aiko.excecao_autorizada', 'motivo forjado pelo usuário do app', true);
    v_t := null;
    begin update public.saldo_estoque set custo_medio = 88 where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select custo_medio into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_p;
    select count(*) into v_n from public.auditoria where tenant_id = T and registro_id = v_p::text and entidade like '%excecao_autorizada';
    v_ok := v_t like 'O custo deste processado%' and v_cm = 20 and v_n = 0;
    v_msg := format('exceção pelo app recusada: %s · custo %s (20) · auditoria de exceção %s (0)', v_t is not null, v_cm, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('B11 usuário não consegue ativar a exceção autorizada', v_ok, v_msg);
end $$;

select teste, ok, detalhe from pg_temp.resultado order by teste;
