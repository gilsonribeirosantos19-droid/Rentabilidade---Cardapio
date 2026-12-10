-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 4B (rodar DEPOIS de supabase/e2_etapa4b_estorno_excepcional.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, com insumo e NF-e de teste criados e desfeitos em cada teste.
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

-- insumo de teste (cópia de um existente COM categoria) + saldo inicial
create or replace function pg_temp.novo_insumo(p_t uuid, p_l uuid, p_nome text, p_q numeric, p_cm numeric) returns uuid language plpgsql as $f$
declare v uuid; v_j jsonb;
begin
  v := gen_random_uuid();
  select to_jsonb(i) into v_j from public.insumos i
   where i.tenant_id = p_t and i.categoria is not null order by i.id limit 1;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true));
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, v, p_l, p_q, p_cm, now());
  return v;
end $f$;

-- NF-e de teste
create or replace function pg_temp.nova_nfe(p_t uuid, p_l uuid, p_status text) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.nfe_recebidas (tenant_id, loja_id, numero, serie, chave_acesso, cnpj_emitente, nome_emitente,
                                    data_emissao, valor_total, status, fonte)
  values (p_t, p_l, (floor(random() * 900000) + 100000)::int, 1, 'TESTE4B' || replace(gen_random_uuid()::text, '-', ''),
          '00000000000000', 'TESTE_E2_4B', now() - interval '10 days', 100, p_status, 'upload')
  returning id into v;
  return v;
end $f$;

-- entrada da NF-e PELO MOTOR (como o Monitor faz) — chamar já "como" o usuário
create or replace function pg_temp.ent_nfe(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_c numeric, p_nfe uuid, p_em timestamptz) returns void language plpgsql as $f$
declare n public.nfe_recebidas;
begin
  select * into n from public.nfe_recebidas where id = p_nfe;
  perform public.registrar_entrada_estoque(jsonb_build_object(
    'tenant_id', p_t, 'insumo_id', p_i, 'loja_id', p_l, 'quantidade', p_q, 'custo_unitario', p_c,
    'tipo', 'nfe', 'origem', 'nfe', 'nfe_numero', n.numero || '/' || n.serie, 'chave_acesso', n.chave_acesso,
    'documento_ref', n.numero || '/' || n.serie, 'observacao', 'TESTE_E2_4B', 'responsavel', 'TESTE_E2_4B',
    'criado_em', p_em));
end $f$;

-- entrada de NF-e ANTIGA (gravada direto, sem livro-razão — como as notas de antes do motor)
create or replace function pg_temp.ent_nfe_antiga(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_c numeric, p_nfe uuid, p_em timestamptz) returns void language plpgsql as $f$
declare n public.nfe_recebidas;
begin
  select * into n from public.nfe_recebidas where id = p_nfe;
  insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, nfe_numero, chave_acesso, responsavel, observacao, criado_em)
  values (p_t, p_i, p_l, p_q, p_c, 'nfe', n.numero || '/' || n.serie, n.chave_acesso, 'TESTE_E2_4B', 'TESTE_E2_4B', p_em);
end $f$;

-- saída comum: registra a linha e desconta o saldo (só para montar o cenário)
create or replace function pg_temp.sai(p_t uuid, p_l uuid, p_i uuid, p_q numeric, p_tipo text, p_em timestamptz) returns void language plpgsql as $f$
begin
  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, responsavel, motivo, criado_em)
  values (p_t, p_i, p_l, p_q, p_tipo, 'TESTE_E2_4B', 'TESTE_E2_4B', p_em);
  update public.saldo_estoque set quantidade = quantidade - p_q where tenant_id = p_t and loja_id = p_l and insumo_id = p_i;
end $f$;

create or replace function pg_temp.inventario(p_t uuid, p_l uuid, p_i uuid, p_q numeric) returns void language plpgsql as $f$
declare v uuid;
begin
  insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final, criado_em)
  values (p_t, p_l, 'TESTE_E2_4B', 'encerrado', current_date - 1, current_date - 1, now()) returning id into v;
  insert into public.inventario_itens (inventario_id, insumo_id, qtd_contada, tenant_id) values (v, p_i, p_q, p_t);
end $f$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2_4B';
  JUST   constant text := 'Nota lançada com conversão errada - TESTE_E2_4B';
  v_loja uuid; v_adm uuid; v_outro uuid; v_ins uuid; v_nfe uuid; v_e uuid;
  v_ok boolean; v_msg text; v_an jsonb; v_r jsonb; v_r2 jsonb; v_n int; v_n2 int; v_q numeric; v_cm numeric; v_st text;
  v_comp_hoje text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM');
  v_snap_antes jsonb; v_snap_depois jsonb; v_ok10 boolean; v_msg10 text;
begin
  select s.loja_id into v_loja from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro from public.usuarios where tenant_id = T and ativo and lower(coalesce(nullif(role, ''), perfil, '')) not like 'admin%' limit 1;
  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('S00 preparação', false, 'tenant de testes sem loja ou sem admin'); return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('S00 preparação', true, format('loja %s · mês %s · usuário não-admin: %s', v_loja, v_comp_hoje, coalesce(v_outro::text, 'nenhum')));

  -- S01 · LIVRE: nota processada ontem, nada depois → estorno comum igual a hoje + log da NF-e registra
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S01', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '1 day');
    v_an := public.simular_estorno_nfe(v_nfe);
    v_r  := public.estornar_nfe(v_nfe);
    perform pg_temp.root();
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select status into v_st from public.nfe_recebidas where id = v_nfe;
    select count(*) into v_n from public.nfe_log where nfe_id = v_nfe and acao = 'estorno';
    v_ok := v_an->>'nivel' = 'livre' and v_r->>'nivel' = 'livre' and v_q = 10 and abs(v_cm - 2) < 0.0001 and v_st = 'pronta' and v_n = 1;
    v_msg := format('simulação %s · saldo 15 → %s (esperado 10) · custo %s (esperado 2) · nota %s · log do estorno: %s', v_an->>'nivel', v_q, round(v_cm, 4), v_st, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S01 estorno livre igual a hoje', v_ok, v_msg);

  -- S02 · DESFAZER: Monitor desfazendo processamento que falhou (nota ainda "pronta", lançada agora)
  --       mesmo com saída e inventário depois da DATA da nota → não pode travar
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S02', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'pronta');
    perform pg_temp.sai(T, v_loja, v_ins, 2, 'consumo', now() - interval '2 days');
    perform pg_temp.inventario(T, v_loja, v_ins, 8);
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '5 days');
    v_r := public.estornar_nfe(v_nfe);
    perform pg_temp.root();
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_r->>'nivel' = 'desfazer' and v_q = 8;
    v_msg := format('nível %s · saldo 13 → %s (esperado 8)', v_r->>'nivel', v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S02 desfazer do Monitor nunca trava', v_ok, v_msg);

  -- S03 · EXCEÇÃO por saída depois: estorno comum recusa e orienta
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S03', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe(v_nfe);
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then
      v_ok := sqlerrm like 'A NF-e % precisa de estorno excepcional%' and v_an->>'nivel' = 'excecao'
              and not (v_an->>'pode_excecao')::boolean and (v_an->>'custo_provisorio')::boolean;
      v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S03 saída depois exige exceção', v_ok, v_msg);

  -- S04 · EXCEÇÃO por tempo: nota há 10 dias, sem saída registrada (pode ter sido consumida)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S04', 15, 2.6667);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.ent_nfe_antiga(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '10 days');
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    perform pg_temp.root();
    v_ok := v_an->>'nivel' = 'excecao' and (v_an->'motivos')::text like '%dias%consumida%';
    v_msg := format('nível %s · motivos %s', v_an->>'nivel', v_an->'motivos');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S04 nota antiga sem saída exige exceção', v_ok, v_msg);

  -- S05 · exceção SEM a permissão especial → recusa (mesmo sendo admin)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S05', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%exige a permissão especial%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S05 sem permissão especial é recusado', v_ok, v_msg);

  -- S06 · permissão concedida para OUTRA loja → recusa nesta
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S06', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo, lojas)
    values (T, v_adm, 'estornar_nfe_com_dependencias', MARCA, array[gen_random_uuid()]);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%exige a permissão especial%' and not (v_an->>'pode_excecao')::boolean; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S06 permissão de outra loja não vale', v_ok, v_msg);

  -- S07 · situação mudou depois da simulação (nova saída) → recusa e pede nova conferência
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S07', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'estornar_nfe_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 1, 'consumo', now());      -- alguém lançou uma saída enquanto a tela estava aberta
    perform pg_temp.como(v_adm);
    begin
      v_r := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%mudou desde a simulação%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S07 simulação é revalidada na confirmação', v_ok, v_msg);

  -- S08 · justificativa curta → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S08', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'estornar_nfe_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', 'curta', 'assinatura', v_an->>'assinatura'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%Informe a justificativa%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S08 justificativa curta é recusada', v_ok, v_msg);

  -- S09 · EXCEÇÃO AUTORIZADA: estorna, preserva documento, registra motivo, responsável e impactos
  -- S10 · mesma confirmação repetida (mesma chave) → "já feita", sem estornar de novo
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S09', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo, lojas) values (T, v_adm, 'estornar_nfe_com_dependencias', MARCA, array[v_loja]);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    v_r  := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura', 'chave', MARCA || '-S09'));
    v_r2 := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura', 'chave', MARCA || '-S09'));
    perform pg_temp.root();
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select status into v_st from public.nfe_recebidas where id = v_nfe;
    select count(*) into v_n from public.estoque_correcoes_excecao
     where tabela = 'nfe_recebidas' and registro_id = v_nfe and operacao = 'ESTORNO' and usuario_id = v_adm
       and motivo = JUST and jsonb_array_length(antes->'entradas') = 1 and (depois->>'custo_provisorio')::boolean;
    select count(*) into v_n2 from public.estoque_correcoes_excecao
     where tabela = 'entradas_estoque' and motivo like 'Estorno excepcional NF-e %' || MARCA;
    v_ok := v_q = 7 and v_st = 'pronta' and v_n = 1 and v_n2 = 1 and (v_r->>'custo_provisorio')::boolean
            and exists (select 1 from public.nfe_log where nfe_id = v_nfe and acao = 'estorno' and descricao like '%EXCEPCIONAL%');
    v_msg := format('saldo 12 → %s (esperado 7) · nota %s · registro da nota: %s · registro por entrada: %s · custo provisório: %s',
                    v_q, v_st, v_n, v_n2, v_r->>'custo_provisorio');
    v_ok10 := (v_r2->>'duplicada')::boolean and v_q = 7;
    v_msg10 := format('2ª chamada: %s · saldo continua %s', v_r2->>'duplicada', v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S09 exceção autorizada registra tudo', v_ok, v_msg);
  insert into pg_temp.resultado values ('S10 confirmação repetida responde "já feita"', coalesce(v_ok10, false), coalesce(v_msg10, 'não chegou a rodar'));

  -- S11 · BLOQUEADO por inventário posterior — nem com a permissão especial
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S11', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '3 days');
    perform pg_temp.root();
    perform pg_temp.inventario(T, v_loja, v_ins, 15);
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo) values (T, v_adm, 'estornar_nfe_com_dependencias', MARCA);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe_excecao(jsonb_build_object('nfe_id', v_nfe, 'justificativa', JUST, 'assinatura', v_an->>'assinatura'));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then
      v_ok := sqlerrm like 'Não é possível estornar a NF-e %inventário posterior%' and v_an->>'nivel' = 'bloqueado'
              and jsonb_array_length(v_an->'orientacoes') > 0;
      v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S11 inventário posterior bloqueia (com orientação)', v_ok, v_msg);

  -- S12 · BLOQUEADO: saldo menor que a nota (mercadoria já saiu)
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S12', 0, 0);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'processada');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now() - interval '2 days');
    perform pg_temp.root();
    perform pg_temp.sai(T, v_loja, v_ins, 4, 'consumo', now() - interval '1 day');
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe(v_nfe);
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%saldo atual menor que a quantidade da nota%' and v_an->>'nivel' = 'bloqueado'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S12 mercadoria já saída bloqueia', v_ok, v_msg);

  -- S13 · BLOQUEADO: competência fechada (mês atual) — vale até para o desfazer
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S13', 10, 2);
    v_nfe := pg_temp.nova_nfe(T, v_loja, 'pronta');
    perform pg_temp.como(v_adm);
    perform pg_temp.ent_nfe(T, v_loja, v_ins, 5, 4, v_nfe, now());
    perform pg_temp.root();
    perform pg_temp.fechar(T, v_loja, v_comp_hoje);
    perform pg_temp.como(v_adm);
    v_an := public.simular_estorno_nfe(v_nfe);
    begin
      v_r := public.estornar_nfe(v_nfe);
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%competência fechada%' and v_an->>'nivel' = 'bloqueado'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S13 competência fechada bloqueia tudo', v_ok, v_msg);

  -- S14 · cadastro de permissões: admin concede por loja, recusa loja fora do acesso, retira
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_r := public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm, 'motivo', MARCA,
             'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'estornar_nfe_com_dependencias', 'lojas', jsonb_build_array(v_loja)))));
    v_ok := public.tem_permissao_especial('estornar_nfe_com_dependencias', v_loja)
            and not public.tem_permissao_especial('excluir_entrada_com_dependencias', v_loja);
    v_msg := 'concedida na loja: ' || v_ok::text;
    begin
      perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm,
        'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'estornar_nfe_com_dependencias', 'lojas', jsonb_build_array(gen_random_uuid())))));
      v_ok := false; v_msg := v_msg || ' · loja fora do acesso ACEITA (falha)';
    exception when others then v_msg := v_msg || ' · loja fora do acesso recusada';
    end;
    perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm, 'permissoes', '[]'::jsonb));
    v_ok := v_ok and not public.tem_permissao_especial('estornar_nfe_com_dependencias', v_loja);
    v_msg := v_msg || ' · retirada: ' || (not public.tem_permissao_especial('estornar_nfe_com_dependencias', v_loja))::text;
    perform pg_temp.root();
    select count(*) into v_n from public.auditoria where entidade = 'permissoes_especiais' and criado_em >= now() - interval '1 minute';
    v_ok := v_ok and v_n >= 2;
    v_msg := v_msg || format(' · auditoria: %s registro(s)', v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S14 permissões configuráveis por loja (admin)', v_ok, v_msg);

  -- S15 · usuário que NÃO é admin não concede permissão
  v_ok := false; v_msg := '';
  if v_outro is null then
    v_ok := true; v_msg := 'pulado: não há usuário não-admin ativo no tenant de testes';
  else
    begin
      perform pg_temp.como(v_outro);
      begin
        perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_outro,
          'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'estornar_nfe_com_dependencias'))));
        v_msg := 'NÃO recusou';
      exception when others then v_ok := sqlerrm like 'Somente administradores%'; v_msg := sqlerrm;
      end;
      perform pg_temp.root();
      raise exception 'ROLLBACK_TESTE';
    exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
    end;
  end if;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S15 só administrador concede', v_ok, v_msg);

  -- S16 · exclusão de entrada manual: permissão de OUTRA loja não vale
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_ins := pg_temp.novo_insumo(T, v_loja, MARCA || ' S16', 17, 3);
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, observacao, criado_em)
    values (T, v_ins, v_loja, 10, 4, 'manual', MARCA, MARCA, now() - interval '2 days') returning id into v_e;
    perform pg_temp.sai(T, v_loja, v_ins, 3, 'consumo', now() - interval '1 day');
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, motivo, lojas)
    values (T, v_adm, 'excluir_entrada_com_dependencias', MARCA, array[gen_random_uuid()]);
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_e, 'excecao_motivo', JUST));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like '%exige a permissão especial%'; v_msg := sqlerrm;
    end;
    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('S16 exclusão de entrada respeita a loja', v_ok, v_msg);

  -- S17 · permissões das rotinas
  v_ok := not has_function_privilege('anon', 'public.estornar_nfe(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.estornar_nfe_excecao(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.simular_estorno_nfe(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.salvar_permissoes_especiais(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public._estorno_nfe_analisar(uuid, boolean)', 'execute')
      and not has_function_privilege('authenticated', 'public._estornar_nfe_aplicar(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public._usuario_acessa_loja(uuid, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.estornar_nfe_excecao(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.simular_estorno_nfe(uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.salvar_permissoes_especiais(jsonb)', 'execute')
      and not has_table_privilege('authenticated', 'public.permissoes_especiais', 'insert');
  insert into pg_temp.resultado values ('S17 permissões', v_ok, 'anon sem acesso · app só pelas rotinas · tabela sem gravação direta');

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes = v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n from public.insumos where tenant_id = T and nome like MARCA || '%';
  insert into pg_temp.resultado values ('Z02 nenhum insumo/nota/lançamento de teste sobrou', v_n = 0
      and not exists (select 1 from public.nfe_recebidas where tenant_id = T and nome_emitente = MARCA)
      and not exists (select 1 from public.entradas_estoque where tenant_id = T and responsavel = MARCA)
      and not exists (select 1 from public.saidas_estoque where tenant_id = T and responsavel = MARCA), format('insumos de teste: %s', v_n));
  insert into pg_temp.resultado values ('Z03 nenhuma permissão/exceção de teste sobrou',
      not exists (select 1 from public.permissoes_especiais where motivo = MARCA)
      and not exists (select 1 from public.estoque_correcoes_excecao where motivo like '%' || MARCA || '%')
      and not exists (select 1 from public.inventarios where tenant_id = T and descricao = MARCA), 'permissões, exceções e inventários de teste');
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
