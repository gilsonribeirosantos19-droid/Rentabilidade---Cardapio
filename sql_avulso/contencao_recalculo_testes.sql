-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da contenção do recálculo (rodar DEPOIS de supabase/contencao_recalculo.sql)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- NADA FICA GRAVADO: cada teste prepara dados no TENANT DE TESTES, simula o usuário e, no fim,
-- força um erro proposital ("ROLLBACK_TESTE") que DESFAZ tudo o que o teste fez (inclusive o
-- "aplicar" do C07, que roda só dentro da transação desfeita). Nenhum recálculo real fica.
-- Resultado: uma linha por teste com OK / FALHOU / PULADO e o detalhe.
-- ════════════════════════════════════════════════════════════════════════════════════════════

create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

do $$
declare
  T   constant uuid := '00000000-0000-0000-0000-000000000001';
  SPN constant uuid := 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';
  v_loja uuid; v_ins uuid; v_adm uuid; v_op uuid; v_spn_user uuid; v_nfe uuid; v_chave text;
  v_j jsonb; v_ok boolean; v_msg text; v_n int; v_q numeric; v_cm numeric; v_a text; v_b text;
begin
  select id into v_loja from public.lojas where tenant_id = T order by nome limit 1;
  select id into v_ins  from public.insumos where tenant_id = T order by nome limit 1;
  select id into v_adm  from public.usuarios u where u.tenant_id = T and coalesce(u.ativo, true)
     and lower(coalesce(nullif(u.role, ''), u.perfil, '')) like 'admin%' order by u.nome limit 1;
  select id into v_op   from public.usuarios u where u.tenant_id = T and coalesce(u.ativo, true)
     and lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' order by u.nome limit 1;
  select id into v_spn_user from public.usuarios where tenant_id = SPN limit 1;

  if v_loja is null or v_ins is null or v_adm is null then
    insert into pg_temp.resultado values ('PRE', false, format('Faltam dados no tenant de testes: loja=%s insumo=%s admin=%s', v_loja, v_ins, v_adm));
    return;
  end if;

  -------------------------------------------------------------------------------------------
  -- C01 · permissões: sem login não executa nada; logado só as rotinas novas/permitidas
  -------------------------------------------------------------------------------------------
  select string_agg(p.proname || case when has_function_privilege('anon', p.oid, 'execute') then '=anon' else '' end
                    || case when has_function_privilege('authenticated', p.oid, 'execute') then '=logado' else '' end, ', ' order by p.proname collate "C")
    into v_msg
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('recalc_custo_medio','recalc_custo_medio_noturno','simular_recalc_custo_medio','aplicar_recalc_custo_medio',
                       'estornar_nfe','custo_medio_ate','_custo_medio_historico','_recalc_contexto','_recalc_lista');
  v_ok := v_msg = '_custo_medio_historico, _recalc_contexto, _recalc_lista, aplicar_recalc_custo_medio=logado, custo_medio_ate=logado, estornar_nfe=logado, recalc_custo_medio=logado, recalc_custo_medio_noturno, simular_recalc_custo_medio=logado';
  insert into pg_temp.resultado values ('C01 permissões (sem login fechado)', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C02 · botão antigo desativado
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    select md5(coalesce(string_agg(insumo_id::text || quantidade::text || coalesce(custo_medio, 0)::text, '|' order by insumo_id), ''))
      into v_a from public.saldo_estoque where tenant_id = T and loja_id = v_loja;
    perform pg_temp.como(v_adm);
    v_n := public.recalc_custo_medio(v_loja, null);
    select md5(coalesce(string_agg(insumo_id::text || quantidade::text || coalesce(custo_medio, 0)::text, '|' order by insumo_id), ''))
      into v_b from public.saldo_estoque where tenant_id = T and loja_id = v_loja;
    v_ok := v_n = 0 and v_a = v_b;
    v_msg := format('devolveu %s itens; saldo da loja %s', v_n, case when v_a = v_b then 'intacto' else 'ALTERADO' end);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro (a tela antiga cairia no plano B): ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C02 botão antigo não grava nada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C03 · simular sem login → recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
    perform set_config('role', 'authenticated', true);
    perform public.simular_recalc_custo_medio(v_loja, null);
    v_msg := 'simulou sem login (não deveria)';
    raise exception 'ROLLBACK_TESTE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := sqlerrm like '%Login obrigatório%'; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C03 simular sem login recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C04 · simular como admin (dados reais, só leitura)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_j := public.simular_recalc_custo_medio(v_loja, null);
    v_ok := v_j ? 'token'; v_msg := format('analisados=%s divergentes=%s', v_j->>'analisados', v_j->>'divergentes');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C04 simular como admin', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C05 · usuário NÃO admin sem permissão → recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  if v_op is null then
    v_msg := 'PULADO: não há usuário não-admin no tenant de testes';
  else
    begin
      perform pg_temp.como(v_op);
      perform public.simular_recalc_custo_medio(v_loja, null);
      v_msg := 'simulou (o grupo deste usuário tem "Recalcular" = editar?)';
      raise exception 'ROLLBACK_TESTE';
    exception when others then
      if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := sqlerrm like '%Sem permissão%' or sqlerrm like '%Sem acesso%'; v_msg := sqlerrm; end if;
    end;
  end if;
  insert into pg_temp.resultado values ('C05 não-admin sem permissão recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C06 · usuário de OUTRA empresa (Sushi PN) na loja de testes → recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  if v_spn_user is null then
    v_msg := 'PULADO: sem usuário da Sushi PN';
  else
    begin
      perform pg_temp.como(v_spn_user);
      perform public.simular_recalc_custo_medio(v_loja, null);
      v_msg := 'simulou loja de outra empresa (FALHA GRAVE)';
      raise exception 'ROLLBACK_TESTE';
    exception when others then
      if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := sqlerrm like '%Loja não encontrada%'; v_msg := sqlerrm; end if;
    end;
  end if;
  insert into pg_temp.resultado values ('C06 outra empresa recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C07 · aplicar muda SÓ o custo (quantidade intocada) e registra antes/depois — desfeito no fim
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 7, 5, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 7, custo_medio = 5;
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (T, v_ins, v_loja, 0, 99.99, 'ajuste', 'TESTE contencao', now() + interval '1 minute');
    perform pg_temp.como(v_adm);
    v_j := public.simular_recalc_custo_medio(v_loja, array[v_ins]);
    if (v_j->>'divergentes')::int <> 1 then
      v_msg := 'simulação não achou a divergência: ' || v_j::text;
    else
      perform public.aplicar_recalc_custo_medio(v_loja, array[v_ins], v_j->>'token', 'Teste contencao recalculo');
      select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and insumo_id = v_ins and loja_id = v_loja;
      select count(*) into v_n from public.custo_medio_ajustes_log
       where tenant_id = T and insumo_id = v_ins and origem = 'recalculo_manual' and qtd_antes = 7 and qtd_depois = 7 and custo_depois = 99.99;
      v_ok := v_q = 7 and v_cm = 99.99 and v_n = 1;
      v_msg := format('quantidade=%s (esperado 7) custo=%s (esperado 99,99) registros=%s', v_q, v_cm, v_n);
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C07 aplicar muda só o custo', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C08 · mudou algo entre simular e aplicar → recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 7, 5, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 7, custo_medio = 5;
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (T, v_ins, v_loja, 0, 99.99, 'ajuste', 'TESTE contencao', now() + interval '1 minute');
    perform pg_temp.como(v_adm);
    v_j := public.simular_recalc_custo_medio(v_loja, array[v_ins]);
    -- outra pessoa lança um novo ajuste depois da simulação
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (T, v_ins, v_loja, 0, 50, 'ajuste', 'TESTE contencao', now() + interval '2 minutes');
    begin
      perform public.aplicar_recalc_custo_medio(v_loja, array[v_ins], v_j->>'token', 'Teste contencao recalculo');
      v_msg := 'aplicou com simulação velha (não deveria)';
    exception when others then v_ok := sqlerrm like '%mudaram desde a simulação%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C08 simulação velha recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C09 · aplicar sem motivo → recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_j := public.simular_recalc_custo_medio(v_loja, array[v_ins]);
    begin
      perform public.aplicar_recalc_custo_medio(v_loja, array[v_ins], v_j->>'token', 'curto');
      v_msg := 'aplicou sem motivo (não deveria)';
    exception when others then v_ok := sqlerrm like '%motivo%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C09 sem motivo recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C10 · competência atual FECHADA → aplicar recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao)
    values (T, v_loja, to_char(now(), 'YYYY-MM'), 'fechado');
    perform pg_temp.como(v_adm);
    v_j := public.simular_recalc_custo_medio(v_loja, array[v_ins]);
    begin
      perform public.aplicar_recalc_custo_medio(v_loja, array[v_ins], v_j->>'token', 'Teste contencao recalculo');
      v_msg := 'aplicou em competência fechada (não deveria)';
    exception when others then v_ok := sqlerrm like '%fechada%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'PULADO/erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C10 competência fechada recusa', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C11 · mês fechado barra EXCLUSÃO de entrada
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
    values (T, v_ins, v_loja, 1, 1, 'ajuste', 'TESTE contencao', now());
    insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao)
    values (T, v_loja, to_char(now(), 'YYYY-MM'), 'fechado');
    begin
      delete from public.entradas_estoque where tenant_id = T and observacao = 'TESTE contencao';
      v_msg := 'excluiu em mês fechado (não deveria)';
    exception when others then v_ok := sqlerrm like '%já fechado%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'PULADO/erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C11 mês fechado barra exclusão', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C12 · noturno NÃO altera saldo nem custo (só registra divergências)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    select md5(coalesce(string_agg(insumo_id::text || loja_id::text || quantidade::text || coalesce(custo_medio, 0)::text, '|' order by insumo_id, loja_id), ''))
      into v_a from public.saldo_estoque where tenant_id = T;
    v_n := public.recalc_custo_medio_noturno(T);
    select md5(coalesce(string_agg(insumo_id::text || loja_id::text || quantidade::text || coalesce(custo_medio, 0)::text, '|' order by insumo_id, loja_id), ''))
      into v_b from public.saldo_estoque where tenant_id = T;
    v_ok := v_a = v_b;
    v_msg := format('saldo/custo %s; divergências registradas no tenant de testes: %s', case when v_a = v_b then 'intactos' else 'ALTERADOS' end, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C12 noturno só simula', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- C13 · estorno de NF-e desconta SÓ o que a nota lançou (delta) — só se houver nota de teste
  -- C14 · usuário de outra empresa não estorna a nota
  -------------------------------------------------------------------------------------------
  select n.id, n.chave_acesso into v_nfe, v_chave
    from public.nfe_recebidas n
   where n.tenant_id = T and n.chave_acesso is not null
     and exists (select 1 from public.entradas_estoque e where e.tenant_id = T and e.chave_acesso = n.chave_acesso and e.loja_id is not null)
   limit 1;
  v_ok := false; v_msg := '';
  if v_nfe is null then
    v_msg := 'PULADO: tenant de testes sem NF-e processada (testar pela tela)';
  else
    begin
      -- foto ANTES num jsonb (tabela temporária criada como dono não seria legível como usuário)
      select jsonb_agg(jsonb_build_object('insumo_id', s.insumo_id, 'loja_id', s.loja_id, 'saldo', s.quantidade, 'nota', x.qtd))
        into v_j
        from (select insumo_id, loja_id, sum(quantidade) qtd from public.entradas_estoque
               where tenant_id = T and chave_acesso = v_chave group by insumo_id, loja_id) x
        join public.saldo_estoque s on s.tenant_id = T and s.insumo_id = x.insumo_id and s.loja_id = x.loja_id;
      perform pg_temp.como(v_adm);
      perform public.estornar_nfe(v_nfe);
      select count(*) filter (where s.quantidade = round(a.saldo - a.nota, 4)), count(*)
        into v_n, v_q
        from jsonb_to_recordset(v_j) as a(insumo_id uuid, loja_id uuid, saldo numeric, nota numeric)
        join public.saldo_estoque s on s.tenant_id = T and s.insumo_id = a.insumo_id and s.loja_id = a.loja_id;
      v_ok := v_q > 0 and v_n = v_q;
      v_msg := format('%s de %s itens com saldo = anterior − quantidade da nota', v_n, v_q);
      raise exception 'ROLLBACK_TESTE';
    exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
    end;
  end if;
  insert into pg_temp.resultado values ('C13 estorno NF-e por delta', v_ok or v_msg like 'PULADO%', v_msg);

  v_ok := false; v_msg := '';
  if v_nfe is null or v_spn_user is null then
    v_msg := 'PULADO: sem NF-e de teste ou sem usuário da Sushi PN';
  else
    begin
      perform pg_temp.como(v_spn_user);
      perform public.estornar_nfe(v_nfe);
      v_msg := 'estornou nota de outra empresa (FALHA GRAVE)';
      raise exception 'ROLLBACK_TESTE';
    exception when others then
      if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := sqlerrm like '%não encontrada%'; v_msg := sqlerrm; end if;
    end;
  end if;
  insert into pg_temp.resultado values ('C14 estorno de outra empresa recusa', v_ok or v_msg like 'PULADO%', v_msg);

  -------------------------------------------------------------------------------------------
  -- C15 · registro de custo não pode ser alterado nem apagado
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.custo_medio_ajustes_log (tenant_id, loja_id, insumo_id, origem, motivo)
    values (T, v_loja, v_ins, 'recalculo_manual', 'Teste contencao imutavel');
    begin
      update public.custo_medio_ajustes_log set motivo = 'x' where motivo = 'Teste contencao imutavel';
      v_msg := 'alterou o registro (não deveria)';
    exception when others then v_ok := sqlerrm like '%não pode ser alterado%'; v_msg := sqlerrm;
    end;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('C15 registro imutável', v_ok, v_msg);
end $$;

select teste, case when ok and detalhe like 'PULADO%' then 'PULADO' when ok then 'OK' else 'FALHOU' end as situacao, detalhe
  from pg_temp.resultado
union all
select 'Z01 resíduo: entradas de teste', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.entradas_estoque where observacao = 'TESTE contencao'
union all
select 'Z02 resíduo: registros de custo de teste', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.custo_medio_ajustes_log where motivo like 'Teste contencao%'
union all
select 'Z03 resíduo: fechamentos de teste', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.fechamento_custo where tenant_id = '00000000-0000-0000-0000-000000000001'
order by 1;
