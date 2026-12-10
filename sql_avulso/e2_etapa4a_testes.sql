-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 4A (rodar DEPOIS de supabase/e2_etapa4a_protecao.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, com um INSUMO DE TESTE criado e desfeito em cada teste.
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

-- fecha / abre um mês (só dentro do teste — é desfeito)
create or replace function pg_temp.fechar(p_t uuid, p_l uuid, p_comp text) returns void language plpgsql as $f$
begin
  update public.fechamento_custo set situacao = 'fechado' where tenant_id = p_t and loja_id = p_l and competencia = p_comp;
  if not found then
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao) values (p_t, p_l, p_comp, 'fechado');
  end if;
end $f$;
create or replace function pg_temp.abrir(p_t uuid, p_l uuid, p_comp text) returns void language sql as $f$
  delete from public.fechamento_custo where tenant_id = p_t and loja_id = p_l and competencia = p_comp;
$f$;

-- insumo de teste (cópia de um existente) + saldo inicial
create or replace function pg_temp.novo_insumo(p_t uuid, p_l uuid, p_nome text, p_q numeric, p_cm numeric) returns uuid language plpgsql as $f$
declare v uuid; v_j jsonb;
begin
  -- cópia de um insumo existente do tenant COM categoria (herda todos os campos obrigatórios), com outro id/nome
  v := gen_random_uuid();
  select to_jsonb(i) into v_j from public.insumos i
   where i.tenant_id = p_t and i.categoria is not null order by i.created_at limit 1;
  if v_j is null then
    select to_jsonb(i) into v_j from public.insumos i where i.tenant_id = p_t order by i.created_at limit 1;
    v_j := v_j || jsonb_build_object('categoria', (select categoria from public.insumos where categoria is not null limit 1));
  end if;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true));
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, v, p_l, p_q, p_cm, now());
  return v;
end $f$;

create or replace function pg_temp.ent(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_c numeric, p_tipo text, p_em timestamptz, p_marca text) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, observacao, criado_em)
  values (p_t, p_i, p_l, p_q, p_c, p_tipo, p_marca, p_marca, p_em) returning id into v;
  return v;
end $f$;

create or replace function pg_temp.sai(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_tipo text, p_em timestamptz, p_marca text) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, responsavel, motivo, criado_em)
  values (p_t, p_i, p_l, p_q, p_tipo, p_marca, p_marca, p_em) returning id into v;
  return v;
end $f$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2_4A';
  v_loja uuid; v_adm uuid; v_ins uuid; v_e uuid; v_e0 uuid; v_s uuid; v_inv uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_n int; v_q numeric; v_cm numeric;
  v_comp_hoje text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM');
  v_snap_antes jsonb; v_snap_depois jsonb;
begin
  select s.loja_id into v_loja from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('R00 preparação', false, 'tenant de testes sem loja ou sem admin'); return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('R00 preparação', true, format('loja %s · mês atual %s', v_loja, v_comp_hoje));

  -- R01 · mês pelo horário de BRASÍLIA: 01/10 01:00 UTC = 30/09 22:00 em Brasília → pertence a setembro (fechado)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R01', 10, 1);
    perform pg_temp.fechar(T, v_loja, '2025-09'); perform pg_temp.abrir(T, v_loja, '2025-10');
    begin
      perform pg_temp.sai(T, v_loja, v_ins, 1, 'consumo', '2025-10-01 01:00+00', MARCA);
      v_msg := 'NÃO recusou (lançamento das 22h do último dia caiu no mês seguinte)';
    exception when others then v_ok := sqlerrm like 'Mês 2025-09 já fechado%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R01 mês fechado pelo horário de Brasília', v_ok, v_msg);

  -- R02 · alterar a DATA tirando um lançamento de dentro de um mês fechado → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R02', 10, 1);
    perform pg_temp.abrir(T, v_loja, '2025-10'); perform pg_temp.abrir(T, v_loja, '2025-11');
    v_s := pg_temp.sai(T, v_loja, v_ins, 1, 'consumo', '2025-10-15 12:00+00', MARCA);
    perform pg_temp.fechar(T, v_loja, '2025-10');
    begin
      update public.saidas_estoque set criado_em = '2025-11-15 12:00+00' where id = v_s;
      v_msg := 'NÃO recusou';
    exception when others then v_ok := sqlerrm like 'Mês 2025-10 já fechado%não é possível alterar%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R02 alteração confere a data original', v_ok, v_msg);

  -- R03 · excluir lançamento de mês fechado → recusa (data original)
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R03', 10, 1);
    perform pg_temp.abrir(T, v_loja, '2025-10');
    v_e := pg_temp.ent(T, v_loja, v_ins, 2, 1, 'manual', '2025-10-15 12:00+00', MARCA);
    perform pg_temp.fechar(T, v_loja, '2025-10');
    begin
      delete from public.entradas_estoque where id = v_e;
      v_msg := 'NÃO recusou';
    exception when others then v_ok := sqlerrm like 'Mês 2025-10 já fechado%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R03 exclusão em mês fechado recusada', v_ok, v_msg);

  -- R04 · data da CORREÇÃO: mês atual fechado → recusa mesmo com o lançamento em mês aberto
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R04', 5, 2);
    perform pg_temp.abrir(T, v_loja, '2025-10');
    v_e := pg_temp.ent(T, v_loja, v_ins, 5, 2, 'manual', '2025-10-15 12:00+00', MARCA);
    perform pg_temp.fechar(T, v_loja, v_comp_hoje);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Motor de estoque: competência % fechada%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R04 mês da correção fechado recusa', v_ok, v_msg);

  -- R05 · LIVRE: só outra entrada depois → exclui normal, custo exato (rotina igual a hoje)
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R05', 10, 3);         -- 5 a R$2 + 5 a R$4 = 10 a R$3
    v_e := pg_temp.ent(T, v_loja, v_ins, 5, 2, 'manual', now() - interval '2 days', MARCA);
    perform pg_temp.ent(T, v_loja, v_ins, 5, 4, 'manual', now() - interval '1 day', MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e));
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 5 and v_cm = 4 and v_r->>'nivel' = 'livre';
    v_msg := format('saldo 10 → %s (esperado 5) · custo 3 → %s (esperado 4) · nível %s', v_q, v_cm, v_r->>'nivel');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R05 exclusão sem dependência segue livre', v_ok, v_msg);

  -- R06/R07/R08 · EXCEÇÃO: saída depois da entrada (saldo ainda cobre)
  --   cenário: 10 a R$2 (antes) + ENTRADA 10 a R$4 + saída 3 → saldo 17 a R$3
  -- R06 · admin SEM a permissão especial → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R06', 17, 3);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 4, 'manual', now() - interval '2 days', MARCA);
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day', MARCA);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e, 'excecao_motivo', 'motivo bem detalhado aqui'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%exige a permissão especial%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R06 admin sem permissão especial é recusado', v_ok, v_msg);

  -- R07 · com a permissão mas justificativa curta → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R07', 17, 3);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 4, 'manual', now() - interval '2 days', MARCA);
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day', MARCA);
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'excluir_entrada_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e, 'excecao_motivo', 'curto'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%Informe a justificativa%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R07 justificativa curta é recusada', v_ok, v_msg);

  -- R08 · com a permissão + justificativa → exclui, registra documento, motivo, responsável e impactos
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R08', 17, 3);
    perform pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 4, 'manual', now() - interval '2 days', MARCA);
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day', MARCA);
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'excluir_entrada_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e,
             'excecao_motivo', 'Entrada lançada em duplicidade - teste ' || MARCA));
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.estoque_correcoes_excecao
     where registro_id = v_e and operacao = 'DELETE' and usuario_id = v_adm
       and (antes->>'quantidade')::numeric = 10 and (depois->>'saldo_depois')::numeric = 7
       and (depois->>'custo_provisorio')::boolean and motivo like 'Entrada lançada em duplicidade%';
    v_ok := v_q = 7 and v_r->>'nivel' = 'excecao' and (v_r->>'custo_provisorio')::boolean and v_n = 1;
    v_msg := format('saldo 17 → %s (esperado 7) · custo %s (provisório) · registro da exceção: %s', v_q, round(v_cm, 4), v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R08 exceção autorizada registra tudo', v_ok, v_msg);

  -- R09 · BLOQUEADA por inventário posterior (nem a exceção libera)
  v_ok := false; v_msg := '';
  begin
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R09', 20, 2);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final, criado_em)
    values (T, v_loja, MARCA, 'encerrado', current_date - 1, current_date - 1, now()) returning id into v_inv;
    insert into public.inventario_itens (inventario_id, insumo_id, qtd_contada, tenant_id) values (v_inv, v_ins, 20, T);
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'excluir_entrada_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e, 'excecao_motivo', 'motivo bem detalhado aqui'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Não é possível excluir esta entrada: inventário posterior%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R09 inventário posterior bloqueia (sem exceção)', v_ok, v_msg);

  -- R10 · BLOQUEADA por ajuste posterior
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R10', 18, 2);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    perform pg_temp.sai(T, v_loja, v_ins, 2, 'ajuste', now() - interval '1 day', MARCA);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Não é possível excluir esta entrada: ajuste de estoque posterior%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R10 ajuste posterior bloqueia', v_ok, v_msg);

  -- R11 · BLOQUEADA: saldo menor que a entrada (mercadoria já usada)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R11', 2, 2);
    v_e := pg_temp.ent(T, v_loja, v_ins, 10, 2, 'manual', now() - interval '3 days', MARCA);
    perform pg_temp.sai(T, v_loja, v_ins, 8, 'consumo', now() - interval '1 day', MARCA);
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'excluir_entrada_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e, 'excecao_motivo', 'motivo bem detalhado aqui'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%saldo atual menor que a entrada%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R11 mercadoria já usada bloqueia', v_ok, v_msg);

  -- R12 · edição de saída repetida (mesma chave) depois de zerar → "já feita", sem erro
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R12', 7, 2);
    v_s := pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now(), MARCA);
    perform pg_temp.como(v_adm);
    v_r  := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_s, 'nova_qtd', 0, 'chave', MARCA || '-R12'));
    v_r2 := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_s, 'nova_qtd', 0, 'chave', MARCA || '-R12'));
    perform pg_temp.root();
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 10 and (v_r2->>'duplicada')::boolean;
    v_msg := format('saldo 7 → %s (esperado 10, devolvido 1 vez) · 2ª chamada: %s', v_q, v_r2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R12 edição repetida responde "já feita"', v_ok, v_msg);

  -- R13 · edição de saída com inventário posterior → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R13', 7, 2);
    v_s := pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '3 days', MARCA);
    insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final, criado_em)
    values (T, v_loja, MARCA, 'encerrado', current_date - 1, current_date - 1, now()) returning id into v_inv;
    insert into public.inventario_itens (inventario_id, insumo_id, qtd_contada, tenant_id) values (v_inv, v_ins, 7, T);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_s, 'nova_qtd', 5));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Não é possível editar esta saída: inventário posterior%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R13 edição com inventário posterior recusada', v_ok, v_msg);

  -- R14 · edição de saída comum continua igual (rotina)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' R14', 17, 2);
    v_s := pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now(), MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_s, 'nova_qtd', 5));
    perform pg_temp.root();
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 15;
    v_msg := format('saldo 17 → %s (esperado 15)', v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R14 edição de saída comum igual a hoje', v_ok, v_msg);

  -- R15 · permissão especial NÃO é automática para admin e o app não consegue se autoconceder
  v_ok := true; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_ok := not public.tem_permissao_especial('excluir_entrada_com_dependencias');
    v_msg := 'admin sem permissão especial: ' || v_ok::text;
    begin
      insert into public.permissoes_especiais (tenant_id, usuario_id, permissao) values (T, v_adm, 'excluir_entrada_com_dependencias');
      v_ok := false; v_msg := v_msg || ' · app conseguiu se autoconceder (FALHA)';
    exception when others then v_msg := v_msg || ' · autoconcessão recusada: ' || sqlerrm;
    end;
    perform pg_temp.root();
  exception when others then v_ok := false; v_msg := sqlerrm;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('R15 permissão especial não é automática', v_ok, v_msg);

  -- R16 · permissões das rotinas
  v_ok := not has_function_privilege('anon', 'public.excluir_entrada_estoque(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.editar_saida_estoque(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public._estoque_dependencias(uuid, uuid, uuid, timestamptz, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.excluir_entrada_estoque(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.editar_saida_estoque(jsonb)', 'execute');
  insert into pg_temp.resultado values ('R16 permissões', v_ok, 'anon sem acesso · app com acesso · análise de dependências interna');

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes = v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n from public.insumos where tenant_id = T and nome like MARCA || '%';
  insert into pg_temp.resultado values ('Z02 nenhum insumo/lançamento de teste sobrou', v_n = 0
      and not exists (select 1 from public.entradas_estoque where tenant_id = T and responsavel = MARCA)
      and not exists (select 1 from public.saidas_estoque where tenant_id = T and responsavel = MARCA), format('insumos de teste: %s', v_n));
  insert into pg_temp.resultado values ('Z03 nenhuma permissão/exceção de teste sobrou',
      not exists (select 1 from public.permissoes_especiais where motivo = MARCA)
      and not exists (select 1 from public.estoque_correcoes_excecao where motivo like '%' || MARCA)
      and not exists (select 1 from public.inventarios where tenant_id = T and descricao = MARCA), 'permissões, exceções e inventários de teste');
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
