-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 2 (rodar DEPOIS de supabase/e2_etapa2_edicao_ajuste.sql)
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

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2_ETAPA2';
  v_loja uuid; v_ins uuid; v_adm uuid; v_outro_tenant uuid; v_motivo uuid; v_sai uuid; v_ent uuid; v_nfe uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_j jsonb; v_n int; v_n2 int;
  v_qA numeric; v_cmA numeric; v_q numeric; v_cm numeric;
  v_snap_antes jsonb; v_snap_depois jsonb; v_parc jsonb := '[]'::jsonb;
begin
  select s.loja_id, s.insumo_id into v_loja, v_ins
    from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios
   where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro_tenant from public.tenants where id <> T limit 1;
  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('P00 preparação', false, 'tenant de testes sem saldo ou sem admin');
    return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('P00 preparação', true, format('loja %s · insumo %s', v_loja, v_ins));

  -- P01 · editar saída MANUAL (aumentar) pelo motor — mesma regra de hoje
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 20 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 3, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));      -- saldo 17
    v_sai := (v_r->>'saida_id')::uuid;
    v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'saida_id', v_sai, 'nova_qtd', 5));
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (select canal, origem_tipo, delta_qtd from public.estoque_razao
      where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_q = 15 and (select quantidade from public.saidas_estoque where id = v_sai) = 5
            and v_j->>'canal' = 'motor' and v_j->>'origem_tipo' = 'saida_edicao' and (v_j->>'delta_qtd')::numeric = -2;
    v_msg := format('saldo 20 → saída 3 → editada p/ 5 → saldo %s (esperado 15) · razão %s', v_q, v_j);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P01 editar saída manual pelo motor', v_ok, v_msg);

  -- P02 · editar para 0 = apagar; saldo volta
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 20 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 3, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
    v_sai := (v_r->>'saida_id')::uuid;
    v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'saida_id', v_sai, 'nova_qtd', 0));
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 20 and not exists (select 1 from public.saidas_estoque where id = v_sai);
    v_msg := format('saldo voltou p/ %s (esperado 20) · saída apagada: %s', v_q, not exists (select 1 from public.saidas_estoque where id = v_sai));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P02 editar para 0 apaga e devolve o saldo', v_ok, v_msg);

  -- P03 · saída gerada por PERDA não se edita
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    insert into public.motivos_perda (tenant_id, nome, ativo) values (T, MARCA, true) returning id into v_motivo;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_perda(jsonb_build_object('loja_id', v_loja, 'motivo_id', v_motivo, 'observacao', MARCA,
             'itens', jsonb_build_array(jsonb_build_object('insumo_id', v_ins, 'quantidade', 1))));
    select pi.saida_id into v_sai from public.perdas_itens pi where pi.perda_id = (v_r->>'perda_id')::uuid limit 1;
    begin
      v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_sai, 'nova_qtd', 0));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Esta saída foi gerada automaticamente (perda%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P03 saída de perda não se edita', v_ok, v_msg);

  -- P04 · saída de AJUSTE não se edita
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 20 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'nova', 18, 'motivo', MARCA));
    begin
      v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', (v_r->>'movimento_id')::uuid, 'nova_qtd', 1));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Esta saída foi gerada automaticamente (ajuste%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P04 saída de ajuste não se edita', v_ok, v_msg);

  -- P05 · BANCO: alterar direto (SQL) a quantidade de uma saída de perda → recusa
  -- P06 · exceção AUTORIZADA (motivo) → passa e fica registrada
  -- P07 · motivo curto → recusa
  -- P08 · mudar só coluna administrativa (observação) → livre
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    insert into public.motivos_perda (tenant_id, nome, ativo) values (T, MARCA, true) returning id into v_motivo;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_perda(jsonb_build_object('loja_id', v_loja, 'motivo_id', v_motivo, 'observacao', MARCA,
             'itens', jsonb_build_array(jsonb_build_object('insumo_id', v_ins, 'quantidade', 1))));
    perform set_config('role', 'postgres', true);
    select pi.saida_id into v_sai from public.perdas_itens pi where pi.perda_id = (v_r->>'perda_id')::uuid limit 1;

    -- (resultados guardados em variável: a tabela temporária também é desfeita pelo ROLLBACK_TESTE)
    begin
      update public.saidas_estoque set quantidade = 9 where id = v_sai;
      v_parc := v_parc || jsonb_build_object('t', 'P05 banco recusa alterar saída de perda', 'ok', false, 'd', 'NÃO recusou');
    exception when others then
      v_parc := v_parc || jsonb_build_object('t', 'P05 banco recusa alterar saída de perda', 'ok', sqlerrm like 'Este lançamento foi gerado automaticamente%', 'd', sqlerrm);
    end;

    begin
      perform set_config('aiko.excecao_autorizada', 'curto', true);
      update public.saidas_estoque set quantidade = 9 where id = v_sai;
      v_parc := v_parc || jsonb_build_object('t', 'P07 exceção sem motivo suficiente é recusada', 'ok', false, 'd', 'NÃO recusou');
    exception when others then
      v_parc := v_parc || jsonb_build_object('t', 'P07 exceção sem motivo suficiente é recusada', 'ok', sqlerrm like 'Este lançamento foi gerado automaticamente%', 'd', sqlerrm);
    end;

    begin
      perform set_config('aiko.excecao_autorizada', 'Teste E2 etapa 2: exceção autorizada pelo dono', true);
      update public.saidas_estoque set quantidade = 9 where id = v_sai;
      select count(*) into v_n from public.estoque_correcoes_excecao
       where registro_id = v_sai and operacao = 'UPDATE' and origem like 'perda%' and (antes->>'quantidade')::numeric = 1 and (depois->>'quantidade')::numeric = 9;
      v_parc := v_parc || jsonb_build_object('t', 'P06 exceção autorizada passa e fica registrada', 'ok', v_n = 1, 'd', format('registros de exceção: %s', v_n));
      perform set_config('aiko.excecao_autorizada', '', true);
    exception when others then
      v_parc := v_parc || jsonb_build_object('t', 'P06 exceção autorizada passa e fica registrada', 'ok', false, 'd', sqlerrm);
    end;

    begin
      update public.saidas_estoque set observacao = 'obs alterada ' || MARCA where id = v_sai;
      v_parc := v_parc || jsonb_build_object('t', 'P08 coluna administrativa continua livre', 'ok', true, 'd', 'observação alterada sem bloqueio');
    exception when others then
      v_parc := v_parc || jsonb_build_object('t', 'P08 coluna administrativa continua livre', 'ok', false, 'd', sqlerrm);
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TESTE' then v_parc := v_parc || jsonb_build_object('t', 'P05-P08 preparação', 'ok', false, 'd', sqlerrm); end if;
  end;
  insert into pg_temp.resultado select x->>'t', (x->>'ok')::boolean, x->>'d' from jsonb_array_elements(v_parc) x;

  -- P09 · BANCO: excluir direto uma entrada de NOTA FISCAL → recusa
  v_ok := false; v_msg := '';
  begin
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, criado_em, nfe_numero)
    values (T, v_ins, v_loja, 1, 1, 'nfe', MARCA, now(), 'TESTE/1') returning id into v_ent;
    begin
      delete from public.entradas_estoque where id = v_ent;
      v_msg := 'NÃO recusou';
    exception when others then v_ok := sqlerrm like 'Este lançamento foi gerado automaticamente (nota fiscal%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P09 banco recusa excluir entrada de NF-e', v_ok, v_msg);

  -- P10 · o ESTORNO DE NF-e (processo de origem) continua conseguindo apagar as entradas da nota
  select n.id into v_nfe from public.nfe_recebidas n
   where n.tenant_id = T and n.status = 'processada'
     and exists (select 1 from public.entradas_estoque e where e.tenant_id = T and e.tipo = 'nfe'
                   and (e.chave_acesso = n.chave_acesso or e.nfe_numero = n.numero || '/' || n.serie))
   limit 1;
  if v_nfe is null then
    insert into pg_temp.resultado values ('P10 estorno de NF-e continua funcionando', true, 'PULADO: nenhuma NF-e processada no tenant de testes — testar na prática');
  else
    v_ok := false; v_msg := '';
    begin
      perform pg_temp.como(v_adm);
      v_r := public.estornar_nfe(v_nfe);
      perform set_config('role', 'postgres', true);
      select count(*) into v_n from public.entradas_estoque e join public.nfe_recebidas n on n.id = v_nfe
       where e.tenant_id = T and e.tipo = 'nfe' and (e.chave_acesso = n.chave_acesso or e.nfe_numero = n.numero || '/' || n.serie);
      v_ok := v_n = 0; v_msg := format('entradas da nota que sobraram: %s (esperado 0) · retorno %s', v_n, v_r);
      raise exception 'ROLLBACK_TESTE';
    exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
    end;
    insert into pg_temp.resultado values ('P10 estorno de NF-e continua funcionando', v_ok, v_msg);
  end if;

  -- P11 · AJUSTE para cima: saldo = nova, custo NÃO muda, entrada tipo ajuste, razão pelo motor
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 10, custo_medio = 4.5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'nova', 12.5, 'motivo', MARCA));
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (select canal, origem_tipo, delta_qtd from public.estoque_razao
      where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_q = 12.5 and v_cm = 4.5 and (v_r->>'dif')::numeric = 2.5
            and exists (select 1 from public.entradas_estoque where id = (v_r->>'movimento_id')::uuid and tipo = 'ajuste' and custo_unitario = 4.5)
            and v_j->>'canal' = 'motor' and v_j->>'origem_tipo' = 'ajuste';
    v_msg := format('saldo 10 → %s (esperado 12,5) · custo %s (esperado 4,5) · razão %s', v_q, v_cm, v_j);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P11 ajuste para cima pelo motor', v_ok, v_msg);

  -- P12 · AJUSTE para baixo
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 10, custo_medio = 4.5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'nova', 7, 'motivo', MARCA));
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 7 and v_cm = 4.5
            and exists (select 1 from public.saidas_estoque where id = (v_r->>'movimento_id')::uuid and tipo = 'ajuste' and quantidade = 3);
    v_msg := format('saldo 10 → %s (esperado 7) · custo %s', v_q, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P12 ajuste para baixo pelo motor', v_ok, v_msg);

  -- P13 · AJUSTE sem diferença: não grava nada
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 10 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'nova', 10, 'motivo', MARCA));
    v_ok := (v_r->>'sem_mudanca')::boolean; v_msg := v_r::text;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P13 ajuste sem diferença não grava', v_ok, v_msg);

  -- P14 · sem login e outra empresa: recusa (edição e ajuste)
  v_ok := true; v_msg := '';
  begin
    perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
    perform set_config('role', 'authenticated', true);
    perform public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins, 'nova', 1));
    v_ok := false; v_msg := 'ajuste sem login NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Login obrigatório.'; v_msg := sqlerrm;
  end;
  begin
    perform pg_temp.como(v_adm);
    perform public.editar_saida_estoque(jsonb_build_object('tenant_id', v_outro_tenant, 'saida_id', gen_random_uuid(), 'nova_qtd', 1));
    v_ok := false; v_msg := v_msg || ' · edição em outra empresa NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Acesso negado (outro tenant)'; v_msg := v_msg || ' · ' || sqlerrm;
  end;
  insert into pg_temp.resultado values ('P14 sem login / outra empresa recusados', v_ok, v_msg);

  -- P15 · loja/insumo da tela diferentes dos da saída → recusa
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 1, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
    begin
      perform public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', gen_random_uuid(),
                'saida_id', (v_r->>'saida_id')::uuid, 'nova_qtd', 2));
      v_msg := 'NÃO recusou';
    exception when others then v_ok := sqlerrm like 'A saída não corresponde%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('P15 saída de outro insumo/loja recusada', v_ok, v_msg);

  -- P16 · permissões
  v_ok := not has_function_privilege('anon', 'public.editar_saida_estoque(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.ajustar_estoque_loja(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.editar_saida_estoque(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.ajustar_estoque_loja(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public.estoque_mov_origem(text, uuid, text, text, text)', 'execute');
  insert into pg_temp.resultado values ('P16 permissões', v_ok, 'anon sem acesso · app com acesso · classificação interna');

  -- Z · nada sobrou
  perform set_config('role', 'postgres', true);
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes = v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n  from public.saidas_estoque   where tenant_id = T and (responsavel = MARCA or motivo = MARCA);
  select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and (responsavel = MARCA or observacao = MARCA);
  insert into pg_temp.resultado values ('Z02 nenhum lançamento de teste sobrou', v_n = 0 and v_n2 = 0, format('saídas %s · entradas %s', v_n, v_n2));
  select count(*) into v_n  from public.perdas where tenant_id = T and observacao = MARCA;
  select count(*) into v_n2 from public.estoque_correcoes_excecao where motivo like 'Teste E2 etapa 2%';
  insert into pg_temp.resultado values ('Z03 nenhuma perda/exceção de teste sobrou', v_n = 0 and v_n2 = 0, format('perdas %s · exceções %s', v_n, v_n2));
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
