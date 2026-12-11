-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da R1 · rastreabilidade do recebimento (rodar DEPOIS de supabase/r1_rastreabilidade_recebimento.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, cada teste desfaz o que fez ("ROLLBACK_TESTE").
-- ════════════════════════════════════════════════════════════════════════════════════════════
create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function pg_temp.sem_conferencia(p_t uuid) returns void language sql as $f$
  update public.estoque_validacao_config set ativo = false where tenant_id = p_t;
$f$;

-- cria nota de teste (fornecedor + 2 vínculos + nota + 2 itens) e devolve os ids
create or replace function pg_temp.nota_teste(T uuid, p_loja uuid, p_ins1 uuid, p_ins2 uuid, MARCA text)
returns jsonb language plpgsql as $$
declare v_forn uuid; v_v1 uuid; v_v2 uuid; v_nfe uuid; v_i1 uuid; v_i2 uuid;
        v_cnpj text := '99' || lpad((floor(random() * 1e12))::bigint::text, 12, '0');
        v_chave text := lpad((floor(random() * 1e15))::bigint::text, 44, '9');
begin
  insert into public.fornecedores (tenant_id, nome, cnpj) values (T, MARCA, v_cnpj) returning id into v_forn;
  insert into public.insumo_fornecedores (tenant_id, fornecedor_id, insumo_id, codigo_fornecedor, embalagem_descricao, qtd_por_embalagem)
  values (T, v_forn, p_ins1, 'R1COD1', 'CX 12', 12) returning id into v_v1;
  insert into public.insumo_fornecedores (tenant_id, fornecedor_id, insumo_id, codigo_fornecedor, embalagem_descricao, qtd_por_embalagem)
  values (T, v_forn, p_ins2, 'R1COD2', 'PCT 5', 5) returning id into v_v2;
  insert into public.nfe_recebidas (tenant_id, loja_id, numero, serie, chave_acesso, cnpj_emitente, nome_emitente, data_emissao, valor_total, status)
  values (T, p_loja, '991', '1', v_chave, v_cnpj, MARCA, now(), 300, 'pronta') returning id into v_nfe;
  -- item 1: vínculo gravado no item · item 2: sem vínculo gravado (o recebimento acha por fornecedor + código)
  insert into public.nfe_itens (nfe_id, tenant_id, n_item, descricao_nfe, codigo_item_fornecedor, quantidade, unidade_nfe, valor_unitario, valor_total, vinculacao_id)
  values (v_nfe, T, 1, MARCA || ' ITEM 1', 'R1COD1', 2, 'CX', 120, 240, v_v1) returning id into v_i1;
  insert into public.nfe_itens (nfe_id, tenant_id, n_item, descricao_nfe, codigo_item_fornecedor, quantidade, unidade_nfe, valor_unitario, valor_total, vinculacao_id)
  values (v_nfe, T, 2, MARCA || ' ITEM 2', 'R1COD2', 3, 'PCT', 20, 60, null) returning id into v_i2;
  return jsonb_build_object('forn', v_forn, 'v1', v_v1, 'v2', v_v2, 'nfe', v_nfe, 'i1', v_i1, 'i2', v_i2);
end $$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_R1_RASTREIO';
  v_loja uuid; v_ins uuid; v_ins2 uuid; v_adm uuid; v_outro uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_x jsonb; v_n int; v_n2 int; v_n3 int;
  v_q0 numeric; v_cm0 numeric; v_q numeric; v_cm numeric; v_qB numeric; v_cmB numeric; v_ent uuid;
  c public.nfe_item_conversoes;
  v_snap_antes jsonb; v_snap_depois jsonb;
  v_acc  jsonb := '[]'::jsonb;   -- resultados de R05–R09 (variável não é desfeita pelo ROLLBACK_TESTE)
begin
  select s.loja_id, s.insumo_id into v_loja, v_ins
    from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_ins2 from public.insumos where tenant_id = T and id <> v_ins order by id limit 1;
  select id into v_adm from public.usuarios
   where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro from public.usuarios where tenant_id <> T and ativo limit 1;
  if v_loja is null or v_adm is null or v_ins2 is null then
    insert into pg_temp.resultado values ('R00 preparação', false, 'tenant de testes sem saldo, sem 2º insumo ou sem admin');
    return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('R00 preparação', true, format('loja %s · insumos %s / %s', v_loja, v_ins, v_ins2));

  -- R01 · SEM 'rastreio' a entrada é EXATAMENTE como antes e não cria registro de conversão
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 10, custo_medio = 5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.nfe_item_conversoes;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', 4, 'custo_unitario', 8, 'tipo', 'manual', 'responsavel', MARCA, 'observacao', MARCA));
    perform set_config('role', 'postgres', true);
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n2 from public.nfe_item_conversoes;
    v_ok := v_q = 14 and abs(v_cm - 5.857143) < 0.0001 and v_n2 = v_n;
    v_msg := format('saldo %s (esp. 14) · custo %s (esp. 5,857143) · registros novos %s (esp. 0)', v_q, round(v_cm, 6), v_n2 - v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R01 entrada sem rastreio = comportamento anterior', v_ok, v_msg);

  -- R02 · COM 'rastreio' (Monitor): mesmo saldo/custo do R01 + 1 registro idêntico à entrada
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 10, custo_medio = 5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_x := pg_temp.nota_teste(T, v_loja, v_ins, v_ins2, MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', 4, 'custo_unitario', 8, 'tipo', 'nfe', 'origem', 'nfe', 'fator_conversao', 2,
             'fornecedor_id', v_x->>'forn', 'responsavel', MARCA, 'observacao', MARCA,
             'rastreio', jsonb_build_object('nfe_id', v_x->>'nfe', 'nfe_item_id', v_x->>'i1', 'vinculo_id', v_x->>'v1',
               'regra_vinculo', 'vinculo_do_item', 'embalagem_descricao', 'CX 12', 'codigo_fornecedor', 'R1COD1',
               'descricao_nfe', MARCA, 'unidade_nfe', 'CX', 'qtd_nota', 2, 'valor_unitario_nota', 16,
               'fator', 2, 'fator_custo_nota', 1.0125, 'origem', 'monitor')));
    perform set_config('role', 'postgres', true);
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select * into c from public.nfe_item_conversoes where entrada_id = (v_r->>'entrada_id')::uuid;
    v_ok := v_q = 14 and abs(v_cm - 5.857143) < 0.0001 and c.id is not null
            and c.qtd_estoque = 4 and c.custo_unitario = 8 and c.fator = 2 and c.fator_custo_nota = 1.0125
            and c.origem = 'monitor' and c.usuario_id = v_adm and c.nfe_item_id = (v_x->>'i1')::uuid
            and c.vinculo_id = (v_x->>'v1')::uuid and c.estornado_em is null
            and exists (select 1 from public.entradas_estoque e where e.id = c.entrada_id and e.quantidade = c.qtd_estoque and e.custo_unitario = c.custo_unitario);
    v_msg := format('saldo %s · custo %s · registro: qtd %s custo %s fator %s rateio %s origem %s', v_q, round(v_cm, 6),
                    c.qtd_estoque, c.custo_unitario, c.fator, c.fator_custo_nota, c.origem);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R02 entrada com rastreio: mesmo saldo/custo + registro fiel', v_ok, v_msg);

  -- R03 · repetição (mesma chave de operação) não duplica entrada nem registro
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota_teste(T, v_loja, v_ins, v_ins2, MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', 1, 'custo_unitario', 3, 'tipo', 'nfe', 'responsavel', MARCA, 'chave', MARCA || '-R03',
             'rastreio', jsonb_build_object('nfe_id', v_x->>'nfe', 'nfe_item_id', v_x->>'i1', 'codigo_fornecedor', 'R1COD1', 'fator', 1, 'origem', 'monitor')));
    v_r2 := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', 1, 'custo_unitario', 3, 'tipo', 'nfe', 'responsavel', MARCA, 'chave', MARCA || '-R03',
             'rastreio', jsonb_build_object('nfe_id', v_x->>'nfe', 'nfe_item_id', v_x->>'i1', 'codigo_fornecedor', 'R1COD1', 'fator', 1, 'origem', 'monitor')));
    perform set_config('role', 'postgres', true);
    select count(*) into v_n from public.nfe_item_conversoes where nfe_item_id = (v_x->>'i1')::uuid;
    select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and responsavel = MARCA;
    v_ok := v_n = 1 and v_n2 = 1 and coalesce((v_r2->>'duplicada')::boolean, false);
    v_msg := format('registros %s (esp. 1) · entradas %s (esp. 1) · 2ª chamada duplicada=%s', v_n, v_n2, v_r2->>'duplicada');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R03 repetição não duplica', v_ok, v_msg);

  -- R04 · rastreio apontando item de OUTRA empresa é recusado e nada é gravado
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    select count(*) into v_n from public.entradas_estoque where tenant_id = T and responsavel = MARCA;
    select id into v_ent from public.nfe_itens where tenant_id <> T limit 1;   -- buscado ANTES de trocar de usuário (a segurança por empresa esconderia)
    perform pg_temp.como(v_adm);
    begin
      v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
               'quantidade', 1, 'custo_unitario', 3, 'tipo', 'nfe', 'responsavel', MARCA,
               'rastreio', jsonb_build_object('nfe_item_id', v_ent, 'origem', 'monitor')));
      v_msg := 'NÃO recusou';
    exception when others then v_ok := sqlerrm like 'Rastreio: item da nota não pertence%'; v_msg := sqlerrm;
    end;
    perform set_config('role', 'postgres', true);
    select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and responsavel = MARCA;
    v_ok := v_ok and v_n2 = v_n;
    v_msg := v_msg || format(' · entradas gravadas: %s (esp. 0)', v_n2 - v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('R04 item de outra empresa recusado', v_ok, v_msg);

  -- R05 · PORTAL: recebe a nota → 1 registro por item, regra certa, sem rateio, igual às entradas
  -- R06 · ESTORNO: entradas saem, registros FICAM com a marca de estorno
  -- R07 · somente-anexar: não se edita nem apaga registro
  -- R08 · exclusão definitiva da nota/itens: registros ficam (só perdem a ligação)
  -- R09 · outra empresa não enxerga os registros
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota_teste(T, v_loja, v_ins, v_ins2, MARCA);
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select count(*) into v_n from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid;
    select count(*) into v_n2 from public.nfe_item_conversoes cv
     where cv.nfe_id = (v_x->>'nfe')::uuid and cv.origem = 'portal' and cv.fator_custo_nota = 1
       and ((cv.nfe_item_id = (v_x->>'i1')::uuid and cv.regra_vinculo = 'vinculo_do_item'   and cv.fator = 12 and cv.qtd_estoque = 24 and cv.custo_unitario = 10)
         or (cv.nfe_item_id = (v_x->>'i2')::uuid and cv.regra_vinculo = 'fornecedor_codigo' and cv.fator = 5  and cv.qtd_estoque = 15 and cv.custo_unitario = 4))
       and exists (select 1 from public.entradas_estoque e where e.id = cv.entrada_id and e.quantidade = cv.qtd_estoque and e.custo_unitario = cv.custo_unitario);
    v_ok := v_n = 2 and v_n2 = 2;
    v_msg := format('registros %s (esp. 2) · corretos %s (esp. 2)', v_n, v_n2);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('R05 Portal registra cada item', v_ok, v_msg));

    -- R06
    perform pg_temp.como(v_adm);
    v_r2 := public.estornar_nfe((v_x->>'nfe')::uuid);
    perform set_config('role', 'postgres', true);
    select count(*) into v_n from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid and estornado_em is not null;
    select count(*) into v_n2 from public.entradas_estoque e
     where e.tenant_id = T and e.id in (select entrada_id from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('R06 estorno mantém registro com marca', v_n = 2 and v_n2 = 0,
      format('registros marcados %s (esp. 2) · entradas restantes %s (esp. 0)', v_n, v_n2)));

    -- R07
    v_ok := false; v_msg := '';
    begin
      update public.nfe_item_conversoes set fator = 99 where nfe_id = (v_x->>'nfe')::uuid;
      v_msg := 'edição NÃO recusada';
    exception when others then v_ok := sqlerrm like '%somente-anexar%'; v_msg := sqlerrm;
    end;
    begin
      delete from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid;
      v_ok := false; v_msg := v_msg || ' · exclusão NÃO recusada';
    exception when others then v_ok := v_ok and sqlerrm like '%não pode ser apagado%'; v_msg := v_msg || ' · ' || sqlerrm;
    end;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('R07 somente-anexar (sem edição/exclusão)', v_ok, v_msg));

    -- R08
    select jsonb_agg(id) into v_r from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid;
    delete from public.nfe_itens where nfe_id = (v_x->>'nfe')::uuid;
    delete from public.nfe_recebidas where id = (v_x->>'nfe')::uuid;
    select count(*) into v_n from public.nfe_item_conversoes
     where id in (select (jsonb_array_elements_text(v_r))::uuid) and nfe_id is null and nfe_item_id is null and estornado_em is not null;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('R08 exclusão da nota não apaga o histórico', v_n = 2, format('registros preservados %s (esp. 2)', v_n)));

    -- R09
    if v_outro is not null then
      perform pg_temp.como(v_outro);
      select count(*) into v_n from public.nfe_item_conversoes where tenant_id = T;
      perform set_config('role', 'postgres', true);
      v_acc := v_acc || jsonb_build_array(jsonb_build_array('R09 outra empresa não enxerga', v_n = 0, format('linhas visíveis %s (esp. 0)', v_n)));
    else
      v_acc := v_acc || jsonb_build_array(jsonb_build_array('R09 outra empresa não enxerga', true, 'sem usuário de outra empresa para testar (pulado)'));
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TESTE' then
      perform set_config('role', 'postgres', true);
      insert into pg_temp.resultado values ('R05–R09 Portal/estorno/histórico', false, sqlerrm);
    end if;
  end;
  -- grava os resultados de R05–R09 DEPOIS do desfazer (senão o próprio desfazer os apagaria)
  insert into pg_temp.resultado select e->>0, (e->>1)::boolean, e->>2 from jsonb_array_elements(v_acc) e;

  -- R10 · permissões: anon não lê; app não grava direto; anon não executa o recebimento
  perform set_config('role', 'postgres', true);
  v_ok := not has_table_privilege('anon', 'public.nfe_item_conversoes', 'select')
      and not has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'insert')
      and not has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'update')
      and not has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'delete')
      and has_table_privilege('authenticated', 'public.nfe_item_conversoes', 'select')
      and not has_function_privilege('anon', 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)', 'execute');
  insert into pg_temp.resultado values ('R10 permissões', v_ok, 'anon sem acesso · app só lê');

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes is not distinct from v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n  from public.entradas_estoque where tenant_id = T and (responsavel = MARCA or observacao like '%' || MARCA || '%');
  select count(*) into v_n2 from public.nfe_recebidas where tenant_id = T and nome_emitente = MARCA;
  select count(*) into v_n3 from public.nfe_item_conversoes
   where tenant_id = T and (descricao_nfe like MARCA || '%' or codigo_fornecedor like 'R1COD%');
  insert into pg_temp.resultado values ('Z02 nenhum lançamento de teste sobrou', v_n = 0 and v_n2 = 0 and v_n3 = 0,
    format('entradas %s · notas %s · registros de conversão %s', v_n, v_n2, v_n3));
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
