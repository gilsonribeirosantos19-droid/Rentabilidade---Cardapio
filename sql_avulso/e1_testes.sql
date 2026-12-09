-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E1 (rodar DEPOIS de supabase/e1_razao_motor_observacao.sql)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- NADA FICA GRAVADO: cada teste mexe só no TENANT DE TESTES e termina com um erro proposital
-- ("ROLLBACK_TESTE") que desfaz tudo (saldo, razão, operações). Os Z conferem que não sobrou nada.
-- Resultado: uma linha por teste com OK / FALHOU / PULADO e o detalhe.
-- ════════════════════════════════════════════════════════════════════════════════════════════

create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- "rotina" de mentira p/ testar se o gatilho identifica quem gravou
create or replace function pg_temp.rotina_teste_e1(p_t uuid, p_l uuid, p_i uuid) returns void language plpgsql as $$
begin
  update public.saldo_estoque set quantidade = quantidade + 3
   where tenant_id = p_t and loja_id = p_l and insumo_id = p_i;
end $$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  SIG    constant text := 'public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)';
  v_loja uuid; v_ins uuid; v_adm uuid; v_loja_outra uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_j jsonb; v_n int; v_n2 int;
  v_q numeric; v_cm numeric;
begin
  select s.loja_id, s.insumo_id into v_loja, v_ins
    from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select id into v_adm from public.usuarios
   where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_loja_outra from public.lojas where tenant_id <> T limit 1;

  if v_loja is null or v_adm is null then
    insert into pg_temp.resultado values ('E00 preparação', false, 'sem saldo ou sem admin no tenant de testes');
    return;
  end if;
  insert into pg_temp.resultado values ('E00 preparação', true, format('loja %s · insumo %s', v_loja, v_ins));

  -------------------------------------------------------------------------------------------
  -- E01 · gravação direta pela API (como o app faria) → registrada como api_direta, com usuário
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform set_config('request.path', '/saldo_estoque', true);
    perform set_config('request.method', 'PATCH', true);
    perform pg_temp.como(v_adm);
    update public.saldo_estoque set quantidade = quantidade + 1
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (
      select canal, via_motor, usuario_id, delta_qtd, rotina from public.estoque_razao
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_j->>'canal' = 'api_direta' and not (v_j->>'via_motor')::boolean
            and (v_j->>'usuario_id')::uuid = v_adm and (v_j->>'delta_qtd')::numeric = 1;
    v_msg := coalesce(v_j::text, 'nada registrado');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E01 API direta registrada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E02 · SQL manual (SQL Editor) → canal sql_manual
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = quantidade + 2
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (
      select canal, delta_qtd from public.estoque_razao
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_j->>'canal' = 'sql_manual' and (v_j->>'delta_qtd')::numeric = 2;
    v_msg := coalesce(v_j::text, 'nada registrado');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E02 SQL manual registrado', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E03 · gravação por uma rotina do banco → canal rotina + nome da rotina
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.rotina_teste_e1(T, v_loja, v_ins);
    select to_jsonb(x) into v_j from (
      select canal, rotina, cadeia, delta_qtd from public.estoque_razao
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_j->>'canal' = 'rotina' and v_j->>'rotina' like '%rotina_teste_e1' and (v_j->>'delta_qtd')::numeric = 3;
    v_msg := coalesce(v_j::text, 'nada registrado');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E03 rotina identificada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E04 · motor: entrada 10 un por R$70 sobre saldo 10 a R$5 → 20 a R$6, razão completo
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 10, custo_medio = 5
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_r := public.estoque_movimentar(T, v_loja, v_ins, 10, 'teste_e1', p_valor_total => 70,
             p_documento => 'DOC-E1', p_motivo => 'E1 TESTE entrada', p_chave => 'E1-TESTE-1');
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (
      select canal, via_motor, origem_tipo, documento, motivo, qtd_antes, qtd_depois, custo_antes, custo_depois,
             operacao_id is not null as tem_operacao
        from public.estoque_razao
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_q = 20 and v_cm = 6 and v_j->>'canal' = 'motor' and (v_j->>'via_motor')::boolean
            and v_j->>'documento' = 'DOC-E1' and (v_j->>'qtd_antes')::numeric = 10
            and (v_j->>'custo_depois')::numeric = 6 and (v_j->>'tem_operacao')::boolean;
    v_msg := format('saldo %s a %s · razão %s', v_q, v_cm, v_j);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E04 motor entrada + custo médio', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E05 · duplicidade: mesma chave 2x → 2ª não movimenta
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 10, custo_medio = 5
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_r  := public.estoque_movimentar(T, v_loja, v_ins, 10, 'teste_e1', p_valor_total => 70, p_chave => 'E1-TESTE-2');
    v_r2 := public.estoque_movimentar(T, v_loja, v_ins, 10, 'teste_e1', p_valor_total => 70, p_chave => 'E1-TESTE-2');
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.estoque_razao r join public.estoque_operacoes o on o.id = r.operacao_id
     where o.tenant_id = T and o.chave = 'E1-TESTE-2';
    v_ok := v_q = 20 and v_r2->>'status' = 'duplicada' and v_n = 1;
    v_msg := format('saldo %s · 2ª chamada %s · linhas no razão %s', v_q, v_r2->>'status', v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E05 anti-duplicidade', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E06 · saída não muda custo médio
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 20, custo_medio = 6
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_r := public.estoque_movimentar(T, v_loja, v_ins, -5, 'teste_e1');
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 15 and v_cm = 6 and (v_r->>'valor_movimento')::numeric = 30;
    v_msg := format('saldo %s a %s · valor %s', v_q, v_cm, v_r->>'valor_movimento');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E06 saída preserva custo', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E07 · saída maior que o saldo com "não permite negativo" → recusa e nada muda
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 15, custo_medio = 6
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    begin
      v_r := public.estoque_movimentar(T, v_loja, v_ins, -50, 'teste_e1', p_permite_negativo => false);
      v_msg := 'aceitou (não deveria)';
    exception when others then v_msg := sqlerrm;
    end;
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_msg like 'Saldo insuficiente%' and v_q = 15;
    v_msg := v_msg || format(' · saldo %s', v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E07 saldo insuficiente', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E08 · ajuste só de custo → quantidade intacta
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 15, custo_medio = 6
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_r := public.estoque_movimentar(T, v_loja, v_ins, 0, 'teste_e1', p_custo_novo => 7.5, p_motivo => 'E1 TESTE custo');
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 15 and v_cm = 7.5;
    v_msg := format('saldo %s a %s', v_q, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E08 ajuste de custo', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E09 · permissões: ninguém de fora executa o motor nem grava no razão
  -------------------------------------------------------------------------------------------
  v_ok := not has_function_privilege('anon', SIG, 'execute')
      and not has_function_privilege('authenticated', SIG, 'execute')
      and not has_table_privilege('anon', 'public.estoque_razao', 'select')
      and not has_table_privilege('authenticated', 'public.estoque_razao', 'insert')
      and not has_table_privilege('authenticated', 'public.estoque_razao', 'update')
      and not has_table_privilege('authenticated', 'public.estoque_razao', 'delete')
      and not has_table_privilege('authenticated', 'public.estoque_razao', 'truncate')
      and not has_table_privilege('authenticated', 'public.estoque_operacoes', 'insert');
  insert into pg_temp.resultado values ('E09 permissões fechadas', v_ok, case when v_ok then 'anon nada; app só lê' else 'ALGUMA PERMISSÃO ABERTA' end);

  -------------------------------------------------------------------------------------------
  -- E10 · app tentando gravar no razão / chamar o motor → recusado
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    begin
      insert into public.estoque_razao (tenant_id, loja_id, insumo_id, operacao_sql, canal) values (T, v_loja, v_ins, 'X', 'falso');
      v_msg := 'gravou no razão (não deveria)';
    exception when others then v_msg := 'razão: ' || sqlerrm;
    end;
    begin
      v_r := public.estoque_movimentar(T, v_loja, v_ins, 1, 'teste_e1');
      v_msg := v_msg || ' · motor executou (não deveria)';
    exception when others then v_msg := v_msg || ' · motor: ' || sqlerrm;
    end;
    v_ok := v_msg like '%razão: permission denied%' and v_msg like '%motor: permission denied%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E10 app não grava no razão nem chama motor', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E11 · razão imutável (nem o dono do banco altera)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = quantidade + 1
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    begin
      update public.estoque_razao set motivo = 'adulterado'
       where seq = (select max(seq) from public.estoque_razao where tenant_id = T);
      v_msg := 'alterou (não deveria)';
    exception when others then v_msg := sqlerrm;
    end;
    v_ok := v_msg like 'Livro-razão do estoque%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E11 razão imutável', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E12 · à prova de falha: se o registro quebrar, a operação de estoque SEGUE
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform set_config('aiko.motor', '{isto-nao-e-json', true);     -- força erro dentro do gatilho
    update public.saldo_estoque set quantidade = quantidade + 4
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform set_config('aiko.motor', '', true);
    select quantidade into v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_cm = v_q + 4;
    v_msg := format('saldo %s → %s (operação seguiu, só aviso)', v_q, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'operação QUEBROU: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E12 observação não derruba estoque', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E13 · update sem mudança (só data) não vira movimento
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    select count(*) into v_n from public.estoque_razao where tenant_id = T;
    update public.saldo_estoque set atualizado_em = now()
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n2 from public.estoque_razao where tenant_id = T;
    v_ok := v_n = v_n2;
    v_msg := format('linhas antes %s · depois %s', v_n, v_n2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E13 sem mudança não registra', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E14 · isolamento: usuário do tenant de testes não vê razão de outra empresa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    if v_loja_outra is null then
      v_msg := 'PULADO: não há loja de outra empresa';
    else
      -- linha fictícia de outra empresa (só no razão, desfeita no fim) — não toca saldo real de ninguém
      insert into public.estoque_razao (tenant_id, loja_id, insumo_id, operacao_sql, canal, origem_tipo)
      select l.tenant_id, l.id, gen_random_uuid(), 'UPDATE', 'sql_manual', 'teste_e1'
        from public.lojas l where l.id = v_loja_outra;
      perform pg_temp.como(v_adm);
      select count(*) into v_n from public.estoque_razao where tenant_id <> T;
      select count(*) into v_n2 from public.estoque_operacoes where tenant_id <> T;
      v_ok := v_n = 0 and v_n2 = 0;
      v_msg := format('linhas de outra empresa visíveis: razão %s · operações %s', v_n, v_n2);
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E14 isolamento entre empresas', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E15 · motor recusa loja de outra empresa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    if v_loja_outra is null then
      v_msg := 'PULADO';
    else
      begin
        v_r := public.estoque_movimentar(T, v_loja_outra, v_ins, 1, 'teste_e1');
        v_msg := 'aceitou (não deveria)';
      exception when others then v_msg := sqlerrm;
      end;
      v_ok := v_msg like '%loja não pertence à empresa%';
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E15 motor valida empresa/loja', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E16 · mês fechado → motor recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    begin
      insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao)
      values (T, v_loja, to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM'), 'fechado');
    exception when others then
      v_msg := 'PULADO (não consegui simular mês fechado: ' || sqlerrm || ')';
    end;
    if v_msg = '' then
      begin
        v_r := public.estoque_movimentar(T, v_loja, v_ins, 1, 'teste_e1');
        v_msg := 'aceitou (não deveria)';
      exception when others then v_msg := sqlerrm;
      end;
      v_ok := v_msg like '%competência%fechada%';
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E16 respeita mês fechado', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E17 · reconciliação: após movimentos, saldo = último registro do razão
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    update public.saldo_estoque set quantidade = 10, custo_medio = 5
     where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_r := public.estoque_movimentar(T, v_loja, v_ins, 10, 'teste_e1', p_valor_total => 70);
    v_r := public.estoque_movimentar(T, v_loja, v_ins, -3, 'teste_e1');
    select to_jsonb(x) into v_j from (
      select situacao, qtd_saldo, qtd_razao, custo_saldo, custo_razao from public.estoque_reconciliacao
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins) x;
    v_ok := v_j->>'situacao' = 'ok' and (v_j->>'qtd_saldo')::numeric = 17;
    v_msg := coalesce(v_j::text, 'sem linha');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E17 reconciliação', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- E18 · lote (como um inventário): todos os itens da loja num comando só → 1 linha por item
  --        no razão + tempo medido (desempenho)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  declare v_t0 timestamptz; v_ms numeric; v_itens int;
  begin
    select count(*) into v_itens from public.saldo_estoque where tenant_id = T and loja_id = v_loja;
    select count(*) into v_n from public.estoque_razao where tenant_id = T;
    v_t0 := clock_timestamp();
    update public.saldo_estoque set quantidade = coalesce(quantidade, 0) + 1
     where tenant_id = T and loja_id = v_loja;
    v_ms := round(extract(epoch from clock_timestamp() - v_t0) * 1000, 1);
    select count(*) into v_n2 from public.estoque_razao where tenant_id = T;
    v_ok := v_n2 - v_n = v_itens;
    v_msg := format('%s itens alterados → %s linhas no razão · %s ms no total', v_itens, v_n2 - v_n, v_ms);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('E18 lote (inventário) + desempenho', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- Z · nada sobrou dos testes
  -------------------------------------------------------------------------------------------
  select count(*) into v_n from public.estoque_razao
   where tenant_id = T and (origem_tipo = 'teste_e1' or documento = 'DOC-E1' or rotina like '%rotina_teste_e1');
  insert into pg_temp.resultado values ('Z01 razão sem resíduo de teste', v_n = 0, format('%s linhas', v_n));
  select count(*) into v_n from public.estoque_operacoes where tenant_id = T and chave like 'E1-TESTE%';
  insert into pg_temp.resultado values ('Z02 operações sem resíduo', v_n = 0, format('%s linhas', v_n));
  select count(*) into v_n from public.fechamento_custo where tenant_id = T;
  insert into pg_temp.resultado values ('Z03 nenhum mês ficou fechado', v_n = 0, format('%s fechamentos', v_n));
end $$;

select teste,
       case when detalhe like 'PULADO%' then 'PULADO' when ok then 'OK' else 'FALHOU' end as status,
       detalhe
  from pg_temp.resultado order by teste;
