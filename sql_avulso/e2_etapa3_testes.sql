-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 3 (rodar DEPOIS de supabase/e2_etapa3_entrada_nfe_custo.sql)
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
  MARCA  constant text := 'TESTE_E2_ETAPA3';
  v_loja uuid; v_ins uuid; v_adm uuid; v_outro_tenant uuid; v_ent uuid; v_sai uuid; v_nfe uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_n int; v_n2 int; v_n3 int; v_n4 int; v_seq bigint; v_ids text[];
  v_q numeric; v_cm numeric;
  v_snap_antes jsonb; v_snap_depois jsonb;
begin
  select s.loja_id, s.insumo_id into v_loja, v_ins
    from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios
   where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro_tenant from public.tenants where id <> T limit 1;
  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('Q00 preparação', false, 'tenant de testes sem saldo ou sem admin');
    return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Q00 preparação', true, format('loja %s · insumo %s', v_loja, v_ins));

  -- Q01 · excluir ENTRADA MANUAL pelo motor: desconta só ela, custo volta, auditoria guarda a linha inteira
  v_ok := false; v_msg := '';
  begin
    -- cenário: saldo 10 a R$ 5,00 + entrada manual de 4 a R$ 8,00 → saldo 14 a R$ 5,857143
    update public.saldo_estoque set quantidade = 14, custo_medio = 5.857143 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, observacao, criado_em)
    values (T, v_ins, v_loja, 4, 8, 'manual', MARCA, MARCA, now()) returning id into v_ent;
    select max(seq) into v_seq from public.estoque_razao where tenant_id = T;
    perform pg_temp.como(v_adm);
    v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_ent));
    perform set_config('role', 'postgres', true);
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.estoque_razao
     where tenant_id = T and seq > coalesce(v_seq, 0) and canal = 'motor' and origem_tipo = 'entrada_exclusao';
    select count(*) into v_n2 from public.auditoria
     where entidade = 'entradas_estoque' and acao = 'DELETE' and registro_id = v_ent::text
       and (dados->'old'->>'quantidade')::numeric = 4 and dados->'old'->>'responsavel' = MARCA;
    v_ok := v_q = 10 and abs(v_cm - 5) < 0.0001 and not exists (select 1 from public.entradas_estoque where id = v_ent)
            and v_n >= 1 and v_n2 = 1;
    v_msg := format('saldo 14 → %s (esperado 10) · custo %s (esperado 5) · razão pelo motor: %s · auditoria com a linha inteira: %s', v_q, round(v_cm, 4), v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q01 excluir entrada manual pelo motor', v_ok, v_msg);

  -- Q02 · entrada de NF-e não se exclui pela tela de entradas
  v_ok := false; v_msg := '';
  begin
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, criado_em, nfe_numero)
    values (T, v_ins, v_loja, 1, 1, 'nfe', MARCA, now(), 'TESTE/3') returning id into v_ent;
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_ent));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Esta entrada foi gerada automaticamente (nota fiscal%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q02 entrada de NF-e não se exclui', v_ok, v_msg);

  -- Q03 · entrada de AJUSTE não se exclui
  v_ok := false; v_msg := '';
  begin
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, criado_em)
    values (T, v_ins, v_loja, 0, 3, 'ajuste', MARCA, now()) returning id into v_ent;
    perform pg_temp.como(v_adm);
    begin
      v_r := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_ent));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_ok := sqlerrm like 'Esta entrada foi gerada automaticamente (ajuste%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q03 entrada de ajuste não se exclui', v_ok, v_msg);

  -- Q04 · mesma chave 2x: a 2ª não desconta de novo
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 14, custo_medio = 5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, responsavel, criado_em)
    values (T, v_ins, v_loja, 4, 5, 'manual', MARCA, now()) returning id into v_ent;
    perform pg_temp.como(v_adm);
    v_r  := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_ent, 'chave', MARCA || '-Q04'));
    v_r2 := public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', v_ent, 'chave', MARCA || '-Q04'));
    perform set_config('role', 'postgres', true);
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 10 and (v_r2->>'duplicada')::boolean;
    v_msg := format('saldo 14 → %s (esperado 10, só 1 desconto) · 2ª chamada: %s', v_q, v_r2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q04 exclusão repetida não desconta 2x', v_ok, v_msg);

  -- Q05 · AJUSTE DE CUSTO MÉDIO: só o custo muda; quantidade preservada; registro tipo ajuste qtd 0
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 10, custo_medio = 5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select max(seq) into v_seq from public.estoque_razao where tenant_id = T;
    perform pg_temp.como(v_adm);
    v_r := public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'lojas', jsonb_build_array(v_loja),
             'custo_novo', 7.25, 'motivo', MARCA));
    perform set_config('role', 'postgres', true);
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.entradas_estoque
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins and tipo = 'ajuste' and quantidade = 0
       and custo_unitario = 7.25 and observacao = 'Ajuste de custo médio — ' || MARCA;
    select count(*) into v_n2 from public.estoque_razao
     where tenant_id = T and seq > coalesce(v_seq, 0) and canal = 'motor' and origem_tipo = 'ajuste_custo';
    v_ok := v_q = 10 and v_cm = 7.25 and v_n = 1 and v_n2 = 1;
    v_msg := format('quantidade 10 → %s (esperado 10) · custo 5 → %s (esperado 7,25) · registro: %s · razão: %s', v_q, v_cm, v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q05 ajuste de custo médio pelo motor', v_ok, v_msg);

  -- Q06 · ajuste de custo inválido: sem loja / custo zero → recusa
  v_ok := true; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    perform public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'lojas', '[]'::jsonb, 'custo_novo', 5));
    v_ok := false; v_msg := 'sem loja NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Selecione ao menos uma loja.'; v_msg := sqlerrm;
  end;
  begin
    perform pg_temp.como(v_adm);
    perform public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'lojas', jsonb_build_array(v_loja), 'custo_novo', 0));
    v_ok := false; v_msg := v_msg || ' · custo zero NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Informe o novo custo médio.'; v_msg := v_msg || ' · ' || sqlerrm;
  end;
  insert into pg_temp.resultado values ('Q06 ajuste de custo inválido recusado', v_ok, v_msg);

  -- Q07 · ESTORNO DE NF-e real pelo motor (nota processada do tenant de testes)
  perform set_config('role', 'postgres', true);
  select n.id into v_nfe from public.nfe_recebidas n
   where n.tenant_id = T and n.status = 'processada'
     and exists (select 1 from public.entradas_estoque e where e.tenant_id = T and e.tipo = 'nfe'
                   and (e.chave_acesso = n.chave_acesso or e.nfe_numero = n.numero || '/' || n.serie))
   limit 1;
  if v_nfe is null then
    insert into pg_temp.resultado values ('Q07 estorno de NF-e pelo motor', true, 'PULADO: nenhuma NF-e processada no tenant de testes');
  else
    v_ok := false; v_msg := '';
    begin
      select array_agg(e.id::text) into v_ids from public.entradas_estoque e join public.nfe_recebidas n on n.id = v_nfe
       where e.tenant_id = T and e.tipo = 'nfe' and (e.chave_acesso = n.chave_acesso or e.nfe_numero = n.numero || '/' || n.serie);
      select max(seq) into v_seq from public.estoque_razao where tenant_id = T;
      perform pg_temp.como(v_adm);
      v_r := public.estornar_nfe(v_nfe);
      perform set_config('role', 'postgres', true);
      select count(*) into v_n from public.entradas_estoque where id::text = any(v_ids);
      select count(*) filter (where canal = 'motor' and origem_tipo = 'estorno_nfe'),
             count(*) filter (where canal is distinct from 'motor')
        into v_n2, v_n3
        from public.estoque_razao where tenant_id = T and seq > coalesce(v_seq, 0);
      select count(*) into v_n4 from public.auditoria
       where entidade = 'entradas_estoque' and acao = 'DELETE' and registro_id = any(v_ids);
      v_ok := v_n = 0 and v_n2 >= 1 and v_n3 = 0 and v_n4 = coalesce(array_length(v_ids, 1), 0)
              and (select status from public.nfe_recebidas where id = v_nfe) = 'pronta';
      v_msg := format('entradas da nota que sobraram: %s (esperado 0) · razão pelo motor: %s · gravação fora do motor: %s (esperado 0) · cópias na auditoria: %s de %s · retorno %s',
                      v_n, v_n2, v_n3, v_n4, coalesce(array_length(v_ids, 1), 0), v_r);
      raise exception 'ROLLBACK_TESTE';
    exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
    end;
    insert into pg_temp.resultado values ('Q07 estorno de NF-e pelo motor', v_ok, v_msg);
  end if;

  -- Q08 · AUDITORIA de alteração: editar quantidade registra antes/depois; mudar só observação não registra
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 20 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 3, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
    v_sai := (v_r->>'saida_id')::uuid;
    v_r := public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'saida_id', v_sai, 'nova_qtd', 5));
    perform set_config('role', 'postgres', true);
    update public.saidas_estoque set observacao = 'só observação ' || MARCA where id = v_sai;
    select count(*) filter (where (dados->'old'->>'quantidade')::numeric = 3 and (dados->'new'->>'quantidade')::numeric = 5),
           count(*)
      into v_n, v_n2
      from public.auditoria where entidade = 'saidas_estoque' and acao = 'UPDATE' and registro_id = v_sai::text;
    v_ok := v_n = 1 and v_n2 = 1;
    v_msg := format('alteração 3 → 5 registrada: %s · total de registros de alteração: %s (esperado 1: observação não gera registro)', v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('Q08 auditoria guarda antes/depois das alterações', v_ok, v_msg);

  -- Q09 · sem login / outra empresa → recusa
  v_ok := true; v_msg := '';
  begin
    perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
    perform set_config('role', 'authenticated', true);
    perform public.excluir_entrada_estoque(jsonb_build_object('tenant_id', T, 'entrada_id', gen_random_uuid()));
    v_ok := false; v_msg := 'exclusão sem login NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Login obrigatório.'; v_msg := sqlerrm;
  end;
  begin
    perform pg_temp.como(v_adm);
    perform public.ajustar_custo_medio(jsonb_build_object('tenant_id', v_outro_tenant, 'insumo_id', v_ins, 'lojas', jsonb_build_array(v_loja), 'custo_novo', 5));
    v_ok := false; v_msg := v_msg || ' · custo em outra empresa NÃO recusou';
  exception when others then v_ok := v_ok and sqlerrm = 'Acesso negado (outro tenant)'; v_msg := v_msg || ' · ' || sqlerrm;
  end;
  insert into pg_temp.resultado values ('Q09 sem login / outra empresa recusados', v_ok, v_msg);

  -- Q10 · permissões
  perform set_config('role', 'postgres', true);
  v_ok := not has_function_privilege('anon', 'public.excluir_entrada_estoque(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.ajustar_custo_medio(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.estornar_nfe(uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.excluir_entrada_estoque(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.ajustar_custo_medio(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.estornar_nfe(uuid)', 'execute');
  insert into pg_temp.resultado values ('Q10 permissões', v_ok, 'anon sem acesso · app com acesso');

  -- Z · nada sobrou
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes = v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n  from public.saidas_estoque   where tenant_id = T and (responsavel = MARCA or observacao like '%' || MARCA);
  select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and (responsavel = MARCA or observacao like '%' || MARCA);
  insert into pg_temp.resultado values ('Z02 nenhum lançamento de teste sobrou', v_n = 0 and v_n2 = 0, format('saídas %s · entradas %s', v_n, v_n2));
  select count(*) into v_n from public.auditoria where tenant_id = T and dados::text like '%' || MARCA || '%';
  insert into pg_temp.resultado values ('Z03 nenhum registro de teste sobrou na auditoria', v_n = 0, format('registros %s', v_n));
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
