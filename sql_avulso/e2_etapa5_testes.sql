-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 5 — inventário pelo motor (rodar DEPOIS de supabase/e2_etapa5_inventario_motor.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, com insumos e inventários de teste desfeitos em cada teste.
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

create or replace function pg_temp.sem_conferencia(p_t uuid) returns void language sql as $f$
  update public.estoque_validacao_config set ativo = false where tenant_id = p_t;
$f$;

create or replace function pg_temp.fechar(p_t uuid, p_l uuid, p_comp text) returns void language plpgsql as $f$
begin
  update public.fechamento_custo set situacao = 'fechado' where tenant_id = p_t and loja_id = p_l and competencia = p_comp;
  if not found then
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao) values (p_t, p_l, p_comp, 'fechado');
  end if;
end $f$;

-- insumo de teste (cópia de um existente COM categoria), saldo zerado e sem histórico
create or replace function pg_temp.novo_insumo(p_t uuid, p_l uuid, p_nome text) returns uuid language plpgsql as $f$
declare v uuid; v_j jsonb;
begin
  v := gen_random_uuid();
  select to_jsonb(i) into v_j from public.insumos i
   where i.tenant_id = p_t and i.categoria is not null order by i.id limit 1;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true));
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, v, p_l, 0, 0, now());
  return v;
end $f$;

-- entrada pelo MOTOR (histórico coerente com o saldo) — chamar já "como" o usuário
create or replace function pg_temp.ent(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_c numeric, p_em timestamptz) returns void language plpgsql as $f$
begin
  perform public.registrar_entrada_estoque(jsonb_build_object(
    'tenant_id', p_t, 'insumo_id', p_i, 'loja_id', p_l, 'quantidade', p_q, 'custo_unitario', p_c,
    'tipo', 'compra', 'observacao', 'TESTE_E2_5', 'responsavel', 'TESTE_E2_5', 'criado_em', p_em));
end $f$;

-- saída comum: registra a linha e desconta o saldo (histórico coerente) — como root
create or replace function pg_temp.sai(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_em timestamptz) returns void language plpgsql as $f$
begin
  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, responsavel, motivo, criado_em)
  values (p_t, p_i, p_l, p_q, 'consumo', 'TESTE_E2_5', 'TESTE_E2_5', p_em);
  update public.saldo_estoque set quantidade = quantidade - p_q where tenant_id = p_t and loja_id = p_l and insumo_id = p_i;
end $f$;

create or replace function pg_temp.novo_inv(p_t uuid, p_l uuid, p_ref date) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final, criado_em)
  values (p_t, p_l, 'TESTE_E2_5', 'ativo', p_ref, p_ref, now()) returning id into v;
  return v;
end $f$;

create or replace function pg_temp.item(p_t uuid, p_inv uuid, p_i uuid, p_q numeric) returns void language sql as $f$
  insert into public.inventario_itens (inventario_id, insumo_id, qtd_contada, tenant_id) values (p_inv, p_i, p_q, p_t);
$f$;

create or replace function pg_temp.saldo(p_t uuid, p_l uuid, p_i uuid) returns numeric language sql as $f$
  select quantidade from public.saldo_estoque where tenant_id = p_t and loja_id = p_l and insumo_id = p_i;
$f$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2_5';
  JUST   constant text := 'Contagem da câmara fria refeita - TESTE_E2_5';
  v_ref  date := (now() at time zone 'America/Sao_Paulo')::date - 3;
  v_data timestamptz;
  v_comp text;
  v_loja uuid; v_adm uuid; v_ins uuid; v_ins2 uuid; v_inv uuid; v_inv2 uuid;
  v_ok boolean; v_msg text; v_sim jsonb; v_r jsonb; v_r2 jsonb;
  v_n int; v_n2 int; v_q numeric; v_q2 numeric; v_cm numeric; v_st text; v_k text;
  v_snap_antes jsonb; v_snap_depois jsonb;
begin
  v_data := (v_ref + time '12:00') at time zone 'UTC';
  v_comp := to_char(v_data at time zone 'America/Sao_Paulo', 'YYYY-MM');
  select s.loja_id into v_loja from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('T00 preparação', false, 'tenant de testes sem loja ou sem admin'); return;
  end if;
  if exists (select 1 from public.fechamento_custo where tenant_id = T and loja_id = v_loja and competencia = v_comp and situacao = 'fechado') then
    insert into pg_temp.resultado values ('T00 preparação', false, format('mês %s já está fechado na loja de teste — os testes precisam dele aberto', v_comp)); return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('T00 preparação', true, format('loja %s · contagem em %s · mês %s', v_loja, v_ref, v_comp));

  -- T01 · FALTA: ajuste pelo motor na data da contagem, movimento posterior preservado, não vira perda
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T01');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 1, now() - interval '1 day');          -- depois da contagem
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 7);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    v_r   := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', gen_random_uuid()::text);
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.saidas_estoque
     where insumo_id = v_ins and tipo = 'ajuste' and motivo = 'Ajuste de inventário' and quantidade = 3 and criado_em = v_data;
    select count(*) into v_n2 from public.estoque_razao where insumo_id = v_ins and origem_tipo = 'inventario' and delta_qtd = -3 and via_motor;
    select status into v_st from public.inventarios where id = v_inv;
    v_ok := v_q = 6 and abs(v_cm - 2) < 0.0001 and v_n = 1 and v_n2 = 1 and v_st = 'encerrado'
            and (v_sim->'totais'->>'faltas')::int = 1
            and (select count(*) from public.inventario_eventos where inventario_id = v_inv and evento = 'encerramento') = 1
            and not exists (select 1 from public.inventario_ocorrencias where inventario_id = v_inv);
    v_msg := format('saldo 9 → %s (esperado 6) · custo %s (2) · ajuste na data: %s · razão: %s · situação %s', v_q, round(v_cm, 4), v_n, v_n2, v_st);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T01 falta pelo motor, posterior preservado', v_ok, v_msg);

  -- T02 · SOBRA: entra pelo custo atual, custo médio não muda
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T02');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 12);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv);
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.entradas_estoque
     where insumo_id = v_ins and tipo = 'ajuste' and observacao = 'Ajuste de inventário' and quantidade = 2 and custo_unitario = 2;
    v_ok := v_q = 12 and abs(v_cm - 2) < 0.0001 and v_n = 1;
    v_msg := format('saldo 10 → %s (12) · custo %s (2) · entrada de ajuste a R$2: %s', v_q, round(v_cm, 4), v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T02 sobra preserva custo médio', v_ok, v_msg);

  -- T03 · SOBRA de item SEM custo: usa o preço de compra do cadastro (igual a hoje)
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T03');
    update public.insumos set preco_compra = 5 where id = v_ins;
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 4);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv);
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 4 and abs(v_cm - 5) < 0.0001;
    v_msg := format('saldo %s (4) · custo %s (5)', v_q, round(v_cm, 4));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T03 item sem custo usa preço de compra', v_ok, v_msg);

  -- T04 · NÃO CONTADO fica como está; CONTADO ZERO zera
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins  := pg_temp.novo_insumo(T, v_loja, MARCA || ' T04a');
    v_ins2 := pg_temp.novo_insumo(T, v_loja, MARCA || ' T04b');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.ent(T, v_loja, v_ins2, 8, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, null);
    perform pg_temp.item(T, v_inv, v_ins2, 0);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    v_r   := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', null);
    perform pg_temp.root();
    v_q  := pg_temp.saldo(T, v_loja, v_ins);
    v_q2 := pg_temp.saldo(T, v_loja, v_ins2);
    v_ok := v_q = 10 and v_q2 = 0 and (v_sim->'totais'->>'nao_contados')::int = 1
            and (v_sim->'totais'->>'contados_zero')::int = 1 and (v_sim->'avisos')::text like '%não foram contados%';
    v_msg := format('não contado %s (10) · contado zero %s (0) · totais %s', v_q, v_q2, v_sim->'totais');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T04 não contado ≠ contado zero', v_ok, v_msg);

  -- T05 · SALDO NEGATIVO: fica negativo (não zera), vira ocorrência, entrada depois NÃO encerra a ocorrência
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T05');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 5, 2, now() - interval '10 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 4, now() - interval '1 day');          -- depois da contagem
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 2);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    v_r   := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', null);
    v_q   := pg_temp.saldo(T, v_loja, v_ins);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now());                          -- entrada depois
    perform pg_temp.root();
    v_q2 := pg_temp.saldo(T, v_loja, v_ins);
    select count(*) into v_n from public.inventario_ocorrencias
     where inventario_id = v_inv and insumo_id = v_ins and tipo = 'saldo_negativo' and quantidade = -2 and situacao = 'aberta';
    v_ok := v_q = -2 and v_q2 = 8 and v_n = 1 and (v_sim->'totais'->>'negativos')::int = 1;
    v_msg := format('saldo após encerrar %s (−2, não zerado) · após entrada %s (8) · ocorrência aberta: %s', v_q, v_q2, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T05 negativo visível + ocorrência permanece', v_ok, v_msg);

  -- T06 · DIVERGÊNCIA ESTRUTURAL: inventário NÃO corrige; registra ocorrência
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T06');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    update public.saldo_estoque set quantidade = 13 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;  -- saldo ≠ histórico
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 10);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    v_r   := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', null);
    perform pg_temp.root();
    v_q := pg_temp.saldo(T, v_loja, v_ins);
    select count(*) into v_n from public.inventario_ocorrencias
     where inventario_id = v_inv and tipo = 'divergencia_estrutural' and quantidade = 3;
    select count(*) into v_n2 from public.entradas_estoque where insumo_id = v_ins and tipo = 'ajuste';
    v_n2 := v_n2 + (select count(*) from public.saidas_estoque where insumo_id = v_ins and tipo = 'ajuste');
    v_ok := v_q = 13 and v_n = 1 and v_n2 = 0 and (v_sim->'totais'->>'divergencias')::int = 1;
    v_msg := format('saldo %s (13, não corrigido) · ocorrência: %s · ajustes lançados: %s (0)', v_q, v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T06 divergência estrutural só registrada', v_ok, v_msg);

  -- T07 · MÊS FECHADO bloqueia (nada gravado)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T07');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 8);
    perform pg_temp.fechar(T, v_loja, v_comp);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    begin
      v_r := public.encerrar_inventario(v_inv);
      v_msg := 'NÃO bloqueou';
    exception when others then v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    v_q := pg_temp.saldo(T, v_loja, v_ins);
    select status into v_st from public.inventarios where id = v_inv;
    v_ok := v_sim->>'nivel' = 'bloqueado' and (v_sim->'bloqueios')::text like '%fechado%'
            and v_msg like 'Não é possível encerrar%' and v_q = 10 and v_st = 'ativo';
    v_msg := format('%s · saldo %s (10) · situação %s', v_msg, v_q, v_st);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T07 mês fechado bloqueia', v_ok, v_msg);

  -- T08 · CONFLITO: já existe inventário MAIS NOVO encerrado com o mesmo item
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T08');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv2 := pg_temp.novo_inv(T, v_loja, v_ref + 1);
    perform pg_temp.item(T, v_inv2, v_ins, 9);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv2);
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 8);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    perform pg_temp.root();
    v_ok := v_sim->>'nivel' = 'bloqueado' and (v_sim->'bloqueios')::text like '%já existe inventário encerrado%';
    v_msg := format('%s · %s', v_sim->>'nivel', v_sim->'bloqueios');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T08 conflito com inventário mais novo', v_ok, v_msg);

  -- T09 · CONFLITO: inventário MAIS ANTIGO ainda aberto com o mesmo item; cancelado → libera
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T09');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv2 := pg_temp.novo_inv(T, v_loja, v_ref - 1);
    perform pg_temp.item(T, v_inv2, v_ins, 9);
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 8);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    update public.inventarios set status = 'cancelado' where id = v_inv2;       -- cancelar pela tela continua livre
    v_r := public.encerrar_inventario(v_inv, true);
    perform pg_temp.root();
    v_ok := v_sim->>'nivel' = 'bloqueado' and (v_sim->'bloqueios')::text like '%mais antigo%' and v_r->>'nivel' = 'ok';
    v_msg := format('antes: %s %s · depois de cancelar o antigo: %s', v_sim->>'nivel', v_sim->'orientacoes', v_r->>'nivel');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T09 conflito com inventário mais antigo aberto', v_ok, v_msg);

  -- T10 · DATA FUTURA bloqueia
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T10');
    v_inv := pg_temp.novo_inv(T, v_loja, (now() at time zone 'America/Sao_Paulo')::date + 2);
    perform pg_temp.item(T, v_inv, v_ins, 1);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    perform pg_temp.root();
    v_ok := v_sim->>'nivel' = 'bloqueado' and (v_sim->'bloqueios')::text like '%ainda não chegou%';
    v_msg := format('%s · %s', v_sim->>'nivel', v_sim->'bloqueios');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T10 data futura bloqueia', v_ok, v_msg);

  -- T11 · REVALIDAÇÃO: estoque mudou depois da simulação → recusa e nada é gravado
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T11');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 8);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 1, now() - interval '1 day');          -- alguém lançou uma saída
    perform pg_temp.como(v_adm);
    begin
      v_r := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', null);
      v_msg := 'NÃO recusou';
    exception when others then v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    v_q := pg_temp.saldo(T, v_loja, v_ins);
    select status into v_st from public.inventarios where id = v_inv;
    v_ok := v_msg like '%mudou desde a simulação%' and v_q = 9 and v_st = 'ativo';
    v_msg := format('%s · saldo %s (9) · situação %s', v_msg, v_q, v_st);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T11 simulação revalidada na confirmação', v_ok, v_msg);

  -- T12 · DUPLICIDADE: mesmo clique 2x não duplica; 2º encerramento recusado
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T12');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 7);
    perform pg_temp.como(v_adm);
    v_k   := gen_random_uuid()::text;
    v_sim := public.encerrar_inventario(v_inv, true);
    v_r   := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', v_k);
    v_r2  := public.encerrar_inventario(v_inv, false, v_sim->>'assinatura', v_k);
    begin
      perform public.encerrar_inventario(v_inv);
      v_msg := 'NÃO recusou o 2º encerramento';
    exception when others then v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    v_q := pg_temp.saldo(T, v_loja, v_ins);
    select count(*) into v_n from public.saidas_estoque where insumo_id = v_ins and tipo = 'ajuste';
    v_ok := (v_r2->>'duplicada')::boolean and v_n = 1 and v_q = 7 and v_msg like '%está encerrado%';
    v_msg := format('2º clique duplicada=%s · ajustes %s (1) · saldo %s (7) · 3ª chamada: %s', v_r2->>'duplicada', v_n, v_q, v_msg);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T12 sem encerramento duplicado', v_ok, v_msg);

  -- T13 · REABRIR: exige permissão + justificativa; reencerrar não duplica e acerta só a diferença
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T13');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    delete from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'reabrir_inventario';
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 7);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv);
    begin
      perform public.reabrir_inventario(jsonb_build_object('inventario_id', v_inv, 'justificativa', JUST));
      v_msg := 'sem permissão: NÃO recusou';
    exception when others then v_msg := 'sem permissão: ' || sqlerrm;
    end;
    perform pg_temp.root();
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo)
    values (T, v_adm, 'reabrir_inventario', MARCA);
    perform pg_temp.como(v_adm);
    begin
      perform public.reabrir_inventario(jsonb_build_object('inventario_id', v_inv, 'justificativa', 'curta'));
      v_msg := v_msg || ' | justificativa curta: NÃO recusou';
    exception when others then v_msg := v_msg || ' | curta: ' || sqlerrm;
    end;
    v_r := public.reabrir_inventario(jsonb_build_object('inventario_id', v_inv, 'justificativa', JUST, 'chave', gen_random_uuid()));
    v_r := public.encerrar_inventario(v_inv);                                    -- reencerra sem mudar nada
    v_q := pg_temp.saldo(T, v_loja, v_ins);
    perform public.reabrir_inventario(jsonb_build_object('inventario_id', v_inv, 'justificativa', JUST));
    update public.inventario_itens set qtd_contada = 8 where inventario_id = v_inv and insumo_id = v_ins;  -- corrige a contagem
    v_r := public.encerrar_inventario(v_inv);
    perform pg_temp.root();
    v_q2 := pg_temp.saldo(T, v_loja, v_ins);
    select count(*) into v_n from public.saidas_estoque where insumo_id = v_ins and tipo = 'ajuste';
    select count(*) into v_n2 from public.entradas_estoque where insumo_id = v_ins and tipo = 'ajuste' and quantidade = 1;
    v_ok := v_msg like 'sem permissão: Você não tem permissão%' and v_msg like '%15 letras%'
            and v_q = 7 and v_q2 = 8 and v_n = 1 and v_n2 = 1
            and (select count(*) from public.inventario_eventos where inventario_id = v_inv and evento = 'reabertura' and motivo = JUST) = 2;
    v_msg := format('reencerrar igual: saldo %s (7) · contagem 7→8: saldo %s (8) · saídas de ajuste %s (1) · entrada +1: %s · %s', v_q, v_q2, v_n, v_n2, v_msg);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T13 reabrir controlado, sem duplicar', v_ok, v_msg);

  -- T14 · REABRIR em mês fechado é bloqueado (mesmo com permissão)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T14');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, now() - interval '10 days');
    perform pg_temp.root();
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo)
    values (T, v_adm, 'reabrir_inventario', MARCA) on conflict do nothing;
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 7);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv);
    perform pg_temp.root();
    perform pg_temp.fechar(T, v_loja, v_comp);
    perform pg_temp.como(v_adm);
    begin
      perform public.reabrir_inventario(jsonb_build_object('inventario_id', v_inv, 'justificativa', JUST));
      v_msg := 'NÃO bloqueou';
    exception when others then v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    select status into v_st from public.inventarios where id = v_inv;
    v_ok := v_msg like '%está fechado%' and v_st = 'encerrado';
    v_msg := format('%s · situação %s', v_msg, v_st);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T14 reabrir em mês fechado bloqueia', v_ok, v_msg);

  -- T15 · PROTEÇÃO pela API: não troca status direto, não mexe em contagem encerrada; cancelar segue livre
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T15');
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 0);
    perform pg_temp.como(v_adm);
    v_r := public.encerrar_inventario(v_inv);
    v_n := 0;
    begin update public.inventarios set status = 'ativo' where id = v_inv; exception when others then v_n := v_n + 1; end;
    begin update public.inventario_itens set qtd_contada = 5 where inventario_id = v_inv; exception when others then v_n := v_n + 1; end;
    begin delete from public.inventario_itens where inventario_id = v_inv; exception when others then v_n := v_n + 1; end;
    begin
      insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final)
      values (T, v_loja, MARCA, 'encerrado', v_ref, v_ref);
    exception when others then v_n := v_n + 1; end;
    begin delete from public.inventarios where id = v_inv; exception when others then v_n := v_n + 1; end;
    perform pg_temp.root();
    v_inv2 := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.como(v_adm);
    update public.inventarios set status = 'cancelado' where id = v_inv2;
    perform pg_temp.root();
    select status into v_st from public.inventarios where id = v_inv2;
    v_ok := v_n = 5 and v_st = 'cancelado';
    v_msg := format('tentativas barradas %s de 5 · cancelar ativo: %s', v_n, v_st);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T15 proteção pela API', v_ok, v_msg);

  -- T16 · ITEM contado em DUPLICIDADE bloqueia
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' T16');
    v_inv := pg_temp.novo_inv(T, v_loja, v_ref);
    perform pg_temp.item(T, v_inv, v_ins, 1);
    perform pg_temp.item(T, v_inv, v_ins, 2);
    perform pg_temp.como(v_adm);
    v_sim := public.encerrar_inventario(v_inv, true);
    perform pg_temp.root();
    v_ok := v_sim->>'nivel' = 'bloqueado' and (v_sim->'bloqueios')::text like '%duplicidade%';
    v_msg := format('%s · %s', v_sim->>'nivel', v_sim->'bloqueios');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('T16 item duplicado bloqueia', v_ok, v_msg);

  -- T17 · PRIVILÉGIOS
  v_ok := not has_function_privilege('anon', 'public.encerrar_inventario(uuid, boolean, text, text)', 'execute')
      and not has_function_privilege('anon', 'public.reabrir_inventario(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public._inventario_analisar(uuid, boolean)', 'execute')
      and has_function_privilege('authenticated', 'public.encerrar_inventario(uuid, boolean, text, text)', 'execute');
  insert into pg_temp.resultado values ('T17 privilégios', v_ok, 'anon não executa; app não chama a análise interna');

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos do tenant de testes intactos', v_snap_antes is not distinct from v_snap_depois, '');
  insert into pg_temp.resultado values ('Z02 nenhum insumo/inventário de teste sobrou',
    not exists (select 1 from public.insumos where tenant_id = T and nome like MARCA || '%')
    and not exists (select 1 from public.inventarios where tenant_id = T and descricao = MARCA), '');
end $$;

select * from pg_temp.resultado order by teste;
