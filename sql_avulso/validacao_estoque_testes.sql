-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da validação de estoque — v1 + v2 (rodar DEPOIS das migrations, no SQL Editor)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- NADA FICA GRAVADO: cada teste prepara os dados, simula o usuário (operador, aprovador, usuário
-- da Sushi PN), executa e, no fim, força um erro proposital ("ROLLBACK_TESTE") que desfaz tudo o
-- que o teste fez. Só sobra a tabela temporária de resultados, que some ao fechar a sessão.
-- Resultado: uma linha por teste com OK / FALHOU / PULADO e o detalhe.
-- ════════════════════════════════════════════════════════════════════════════════════════════

create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

-- simula um usuário logado (claims do JWT + papel authenticated) até o fim da (sub)transação
create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

do $$
declare
  T   constant uuid := '00000000-0000-0000-0000-000000000001';   -- tenant de testes (ativo)
  SPN constant uuid := 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';   -- Sushi PN (NÃO ativo)
  v_loja uuid; v_ins uuid; v_op uuid; v_apr uuid; v_spn_user uuid; v_spn_loja uuid; v_spn_ins uuid;
  v_med numeric; v_q numeric; v_r text; v_j jsonb; v_ok boolean; v_msg text; v_n int; v_sid uuid; v_aid uuid;
  v_loja2 uuid; v_s1 numeric; v_s2 numeric; v_exc uuid;
begin
  select id into v_loja from public.lojas where tenant_id = T order by nome limit 1;
  -- insumo SEM nenhuma saída (testes determinísticos: a mediana vem só do histórico que cada teste cria)
  select id into v_ins  from public.insumos i where i.tenant_id = T
     and not exists (select 1 from public.saidas_estoque s where s.insumo_id = i.id) order by nome limit 1;
  select id into v_loja2 from public.lojas where tenant_id = T and id <> v_loja order by nome limit 1;
  -- operador = qualquer usuário ativo do tenant de testes que NÃO seja aprovador (lá hoje: "Leitura Teste")
  select id into v_op   from public.usuarios u where u.tenant_id = T and coalesce(u.ativo, true)
     and lower(coalesce(nullif(u.role, ''), u.perfil, '')) not in ('admin','supervisor') order by u.nome limit 1;
  select id into v_apr  from public.usuarios u where u.tenant_id = T and lower(coalesce(to_jsonb(u)->>'role', to_jsonb(u)->>'perfil', '')) in ('admin','supervisor') limit 1;
  select id into v_spn_user from public.usuarios where tenant_id = SPN limit 1;
  select id into v_spn_loja from public.lojas    where tenant_id = SPN limit 1;
  select id into v_spn_ins  from public.insumos  where tenant_id = SPN limit 1;

  if v_loja is null or v_ins is null or v_op is null or v_apr is null then
    insert into pg_temp.resultado values ('PRE', false,
      format('Faltam dados no tenant de testes: loja=%s insumo=%s operador(não aprovador)=%s aprovador(admin/supervisor)=%s', v_loja, v_ins, v_op, v_apr));
    return;
  end if;

  -- Base comum: 6 saídas de consumo de 2 (histórico p/ mediana) — criadas dentro de cada teste.

  ---------------------------------------------------------------------------------------------
  -- T01 · Sushi PN sem linha de configuração → gatilho não age (saída gigante passa como hoje)
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    if exists (select 1 from public.estoque_validacao_config where tenant_id = SPN) then
      v_msg := 'Sushi PN TEM linha de configuração (não deveria)';
    else
      insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
      values (SPN, v_spn_ins, v_spn_loja, 999999, 'consumo', 'TESTE', now()) returning id into v_sid;
      select count(*) into v_n from public.estoque_excecoes where saida_id = v_sid;
      v_ok := v_n = 0; v_msg := format('saída de 999999 aceita sem exigência; exceções geradas: %s', v_n);
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T01 Sushi PN não afetada', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T02 · acima do saldo SEM justificativa → bloqueia
  -- T03 · com justificativa → grava, exceção "pendente_revisao", autorização consumida
  -- T04 · a mesma autorização não serve 2 vezes
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_op);
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T02 acima do saldo sem justificativa bloqueia', v_ok, v_msg);

  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_op);
    v_j := public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
             'tipo', 'consumo', 'quantidade', 3, 'justificativa', 'Teste: nota ainda não lançada')));
    v_j := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
    v_sid := (v_j->>'saida_id')::uuid;
    select count(*) into v_n from public.estoque_excecoes
     where saida_id = v_sid and regra = 'acima_saldo' and status = 'pendente_revisao'
       and justificativa like 'Teste:%' and saldo_disponivel = 1 and responsavel_id = v_op;
    v_ok := v_n = 1; v_msg := format('saída gravada; exceção pendente com justificativa, saldo e responsável: %s', v_n);
    -- T04 na mesma transação: segunda saída igual, sem nova justificativa
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' | T04 reuso: ' || v_r;
    v_ok := v_ok and v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T03+T04 justificativa grava pendente e não é reutilizável', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T05 · ≥ 10× a mediana, dentro do saldo, SEM aprovação → bloqueia
  -- T06 · aprovado por admin/supervisor (login próprio) → grava, exceção "aprovada"
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    select T, v_ins, v_loja, 2, 'consumo', 'TESTE histórico', now() - (g || ' days')::interval from generate_series(1, 6) g;
    select m.mediana into v_med from public._estoque_mediana_saida(T, v_loja, v_ins, 'consumo', 90, 5, null) m;
    v_q := round(v_med * 12, 3);
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, v_q * 10, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = v_q * 10;
    perform pg_temp.como(v_op);
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', v_q, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like 'AIKO_VALIDACAO:APROVACAO%'; v_msg := format('mediana %s, saída %s: %s', v_med, v_q, v_r);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T05 10x sem aprovação bloqueia', v_ok, v_msg);

  v_ok := false; v_msg := '';
  begin
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    select T, v_ins, v_loja, 2, 'consumo', 'TESTE histórico', now() - (g || ' days')::interval from generate_series(1, 6) g;
    select m.mediana into v_med from public._estoque_mediana_saida(T, v_loja, v_ins, 'consumo', 90, 5, null) m;
    v_q := round(v_med * 12, 3);
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, v_q * 10, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = v_q * 10;
    perform pg_temp.como(v_apr);                                   -- o APROVADOR entra com o login dele
    v_j := public.aprovar_movimentos_estoque(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
             'tipo', 'consumo', 'quantidade', v_q)), 'Teste: evento confirmado', v_op);
    perform pg_temp.como(v_op);                                    -- o OPERADOR lança
    v_j := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', v_q, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
    v_sid := (v_j->>'saida_id')::uuid;
    select count(*) into v_n from public.estoque_excecoes
     where saida_id = v_sid and regra = 'acima_fator' and status = 'aprovada' and aprovacao_id is not null;
    v_ok := v_n = 1; v_msg := format('saída %s aprovada e gravada; exceção "aprovada": %s', v_q, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T06 10x com aprovação individual grava', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T07 · gerente/operador NÃO pode aprovar
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_op);
    begin
      perform public.aprovar_movimentos_estoque(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
        'tipo', 'consumo', 'quantidade', 100)), 'Teste: tentativa indevida', v_op);
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like '%não tem permissão para aprovar%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T07 operador não aprova', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T08 · 3×–5× a mediana dentro do saldo → grava SEM pedir nada e registra alerta silencioso
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    select T, v_ins, v_loja, 2, 'consumo', 'TESTE histórico', now() - (g || ' days')::interval from generate_series(1, 6) g;
    select m.mediana into v_med from public._estoque_mediana_saida(T, v_loja, v_ins, 'consumo', 90, 5, null) m;
    v_q := round(v_med * 4, 3);
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, v_q * 10, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = v_q * 10;
    perform pg_temp.como(v_op);
    v_j := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
             'quantidade', v_q, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
    v_sid := (v_j->>'saida_id')::uuid;
    select count(*) into v_n from public.estoque_excecoes where saida_id = v_sid and status = 'silencioso' and faixa = 3;
    v_ok := v_n = 1; v_msg := format('saída %s (4x) gravada sem exigência; alerta silencioso faixa 3: %s', v_q, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T08 faixa 3x/5x só registra (silencioso)', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T09 · edição que AUMENTA a saída acima do saldo exige justificativa (caminho UPDATE)
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 5, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 5;
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    values (T, v_ins, v_loja, 1, 'consumo', 'TESTE', now()) returning id into v_sid;
    perform pg_temp.como(v_op);
    begin
      perform public.editar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
        'saida_id', v_sid, 'nova_qtd', 50));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like 'AIKO_VALIDACAO:%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T09 editar saída para cima exige validação', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T10 · (v2) ajuste PELO Ajuste de Estoque passa; ajuste lançado DIRETO pela API é bloqueado
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 100, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 100;
    perform pg_temp.como(v_op);
    v_j := public.ajustar_estoque_loja(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja, 'nova', 40, 'motivo', 'TESTE ajuste'));
    v_msg := 'ajuste pela função: ' || coalesce(v_j->>'ok', '?');
    begin
      insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
      values (T, v_ins, v_loja, 99999, 'ajuste', 'TESTE forjado', now());
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · ajuste direto: ' || v_r;
    v_ok := (v_j->>'ok') = 'true' and v_r like 'AIKO_VALIDACAO:BLOQUEADO%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T10 ajuste só pelo Inventário/Ajuste (direto bloqueia)', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T11 · autorização vencida não vale
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    insert into public.estoque_autorizacoes (tenant_id, loja_id, insumo_id, tipo, quantidade, operador_id, justificativa, criado_em, expira_em)
    values (T, v_loja, v_ins, 'consumo', 3, v_op, 'Teste: vencida', now() - interval '1 hour', now() - interval '45 minutes');
    perform pg_temp.como(v_op);
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T11 autorização vencida não vale', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T12 · a tela NÃO consegue criar autorização direto na tabela (só pelas funções)
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_op);
    begin
      insert into public.estoque_autorizacoes (tenant_id, loja_id, insumo_id, quantidade, operador_id, justificativa, aprovador_id, expira_em)
      values (T, v_loja, v_ins, 1, v_op, 'forjada', v_op, now() + interval '10 minutes');
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like '%permission denied%' or v_r like '%permissão negada%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T12 aprovação não pode ser forjada', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- T13 · ISOLAMENTO: operador do tenant de testes não avalia loja da Sushi PN
  -- T14 · ISOLAMENTO: usuário da Sushi PN não vê config/exceções de outro tenant e não usa as funções
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_op);
    begin
      perform public.avaliar_movimentos_estoque(jsonb_build_array(jsonb_build_object('loja_id', v_spn_loja,
        'insumo_id', v_spn_ins, 'tipo', 'consumo', 'quantidade', 1)));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like '%loja fora do seu tenant%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T13 isolamento: testes não alcança Sushi PN', v_ok, v_msg);

  v_ok := false; v_msg := '';
  begin
    if v_spn_user is null then
      v_msg := 'PULADO: nenhum usuário da Sushi PN encontrado';
    else
      perform pg_temp.como(v_spn_user);
      select count(*) into v_n from public.estoque_validacao_config;                 -- RLS: só a do próprio tenant (nenhuma)
      v_msg := format('config visíveis: %s', v_n); v_ok := v_n = 0;
      select count(*) into v_n from public.estoque_excecoes where tenant_id = T;
      v_msg := v_msg || format(' · exceções do tenant de testes visíveis: %s', v_n); v_ok := v_ok and v_n = 0;
      v_j := public.avaliar_movimentos_estoque(jsonb_build_array(jsonb_build_object('loja_id', v_spn_loja,
               'insumo_id', v_spn_ins, 'tipo', 'consumo', 'quantidade', 999999)));
      v_msg := v_msg || ' · avaliação na Sushi PN: ativo=' || (v_j->>'ativo'); v_ok := v_ok and (v_j->>'ativo') = 'false';
      begin
        perform public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_spn_loja,
          'insumo_id', v_spn_ins, 'tipo', 'consumo', 'quantidade', 1, 'justificativa', 'Teste: não deveria')));
        v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := v_msg || ' · justificativa: ' || v_r; v_ok := v_ok and v_r like '%não está ativa%';
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T14 isolamento: Sushi PN não vê nem usa a regra', v_ok, v_msg);
  ---------------------------------------------------------------------------------------------
  -- V01 · mensagem no padrão brasileiro, com unidade, motivo e como corrigir
  ---------------------------------------------------------------------------------------------
  v_ok := public._fmt_qtd_br(4800, 'kg') = '4.800 kg' and public._fmt_qtd_br(4.8, 'kg') = '4,8 kg'
      and public._fmt_qtd_br(1550.5, null) = '1.550,5' and public._fmt_qtd_br(0, 'un') = '0 un'
      and public._fmt_qtd_br(-2, 'kg') = '-2 kg';
  insert into pg_temp.resultado values ('V01 número no padrão BR (4.800 kg · 4,8 kg · 1.550,5)', v_ok,
    public._fmt_qtd_br(4800, 'kg') || ' | ' || public._fmt_qtd_br(4.8, 'kg') || ' | ' || public._fmt_qtd_br(1550.5, null));

  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_op);
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 4800, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like '%4.800%' and v_r like '%saldo registrado (1%' and v_r like '%justificativa%' and v_r like '%corrija a quantidade%';
    v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V02 mensagem clara (quantidade, unidade, motivo, como corrigir)', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V03 · "Distribuição #" digitada à mão NÃO escapa da regra
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_op);
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 50, 'tipo', 'consumo', 'motivo', 'Distribuição #999', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_ok := v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%'; v_msg := v_r;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V03 "Distribuição #" à mão não escapa', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V04/V05 · saída gravada: trocar TIPO (p/ ajuste) ou LOJA é bloqueado; mudar observação passa
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 100, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 100;
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    values (T, v_ins, v_loja, 1, 'consumo', 'TESTE', now()) returning id into v_sid;
    perform pg_temp.como(v_op);
    begin
      update public.saidas_estoque set tipo = 'ajuste', quantidade = 500 where id = v_sid;
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := 'tipo→ajuste: ' || v_r; v_ok := v_r like 'AIKO_VALIDACAO:BLOQUEADO%';
    if v_loja2 is not null then
      begin
        update public.saidas_estoque set loja_id = v_loja2 where id = v_sid;
        v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := v_msg || ' · troca de loja: ' || v_r; v_ok := v_ok and v_r like 'AIKO_VALIDACAO:BLOQUEADO%';
    end if;
    begin
      update public.saidas_estoque set observacao = 'TESTE obs' where id = v_sid;
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · só observação: ' || v_r; v_ok := v_ok and v_r = 'sem erro';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V04 saída gravada: não troca tipo/loja (observação pode)', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V06 · autorização de OUTRO operador não serve · V07 · quantidade diferente da autorizada não serve
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_apr);   -- OUTRA pessoa justifica 3
    perform public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
      'tipo', 'consumo', 'quantidade', 3, 'justificativa', 'Teste: de outra pessoa')));
    perform pg_temp.como(v_op);    -- operador tenta usar
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := 'de outro operador: ' || v_r; v_ok := v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%';
    perform public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
      'tipo', 'consumo', 'quantidade', 3, 'justificativa', 'Teste: autorizei 3')));
    begin
      perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
        'quantidade', 30, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · autorizou 3, lançou 30: ' || v_r; v_ok := v_ok and v_r like 'AIKO_VALIDACAO:%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V06 autorização é pessoal e da quantidade exata', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V08 · TRANSFERÊNCIA acima do saldo: sem justificativa bloqueia; com justificativa grava + exceção
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    if v_loja2 is null then
      v_msg := 'PULADO: tenant de testes tem só 1 loja';
    else
      insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
      values (T, v_ins, v_loja, 1, 1, now())
      on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
      perform pg_temp.como(v_op);
      begin
        perform public.transferir_estoque(T, v_ins, v_loja, v_loja2, 5, now(), 'TESTE transf', 'teste');
        v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := 'sem justificativa: ' || v_r; v_ok := v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%';
      perform public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
        'tipo', 'transferencia', 'quantidade', 5, 'justificativa', 'Teste: transferência urgente')));
      perform public.transferir_estoque(T, v_ins, v_loja, v_loja2, 5, now(), 'TESTE transf', 'teste');
      select count(*) into v_n from public.estoque_excecoes
       where tenant_id = T and loja_id = v_loja and insumo_id = v_ins and tipo_mov = 'transferencia' and status = 'pendente_revisao';
      v_msg := v_msg || format(' · com justificativa: gravou, exceções: %s', v_n); v_ok := v_ok and v_n = 1;
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V08 transferência acima do saldo exige justificativa', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V09 · ATIVAÇÃO POR LOJA: só a loja listada é validada
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    if v_loja2 is null then
      v_msg := 'PULADO: tenant de testes tem só 1 loja';
    else
      update public.estoque_validacao_config set lojas_ativas = array[v_loja2] where tenant_id = T;
      insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
      values (T, v_ins, v_loja, 1, 1, now()) on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
      insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
      values (T, v_ins, v_loja2, 1, 1, now()) on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
      perform pg_temp.como(v_op);
      begin
        perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
          'quantidade', 50, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
        v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := 'loja fora da lista: ' || v_r; v_ok := v_r = 'sem erro';
      begin
        perform public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja2,
          'quantidade', 50, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
        v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := v_msg || ' · loja da lista: ' || v_r; v_ok := v_ok and v_r like 'AIKO_VALIDACAO:JUSTIFICATIVA%';
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V09 ativação por loja', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V10 · REVISÃO: operador não revisa; admin classifica (irregular / em investigação);
  --       histórico registrado; a revisão NÃO mexe no saldo; exceção guarda saldo resultante e unidade
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (T, v_ins, v_loja, 1, 1, now())
    on conflict (tenant_id, insumo_id, loja_id) do update set quantidade = 1;
    perform pg_temp.como(v_op);
    perform public.registrar_justificativas_saida(jsonb_build_array(jsonb_build_object('loja_id', v_loja, 'insumo_id', v_ins,
      'tipo', 'consumo', 'quantidade', 3, 'justificativa', 'Teste: revisão')));
    v_j := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', v_ins, 'loja_id', v_loja,
      'quantidade', 3, 'tipo', 'consumo', 'motivo', 'TESTE', 'permite_negativo', true));
    select id into v_exc from public.estoque_excecoes where saida_id = (v_j->>'saida_id')::uuid and status = 'pendente_revisao';
    select saldo_resultante into v_q from public.estoque_excecoes where id = v_exc;
    v_msg := format('saldo anterior 1, saída 3 → saldo resultante %s', v_q); v_ok := v_q = -2;
    begin
      perform public.revisar_excecao_estoque(v_exc, 'legitima', 'Teste: operador tentando');
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · operador revisando: ' || v_r; v_ok := v_ok and v_r like '%Somente administrador ou supervisor%';
    select quantidade into v_s1 from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_apr);
    perform public.revisar_excecao_estoque(v_exc, 'pendente_investigacao', 'Teste: vou apurar');
    select status into v_r from public.estoque_excecoes where id = v_exc;
    v_msg := v_msg || ' · investigação: ' || v_r; v_ok := v_ok and v_r = 'em_investigacao';
    perform public.revisar_excecao_estoque(v_exc, 'irregular', 'Teste: lançamento indevido');
    select status || '/' || classificacao into v_r from public.estoque_excecoes where id = v_exc;
    v_msg := v_msg || ' · final: ' || v_r; v_ok := v_ok and v_r = 'revisada/irregular';
    select count(*) into v_n from public.estoque_excecoes_historico where excecao_id = v_exc;
    v_msg := v_msg || format(' · eventos no histórico: %s', v_n); v_ok := v_ok and v_n = 3;
    select quantidade into v_s2 from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_msg := v_msg || format(' · saldo antes/depois da revisão: %s/%s', v_s1, v_s2); v_ok := v_ok and v_s1 = v_s2;
    begin
      perform public.revisar_excecao_estoque(v_exc, 'legitima', 'oi');
      v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · sem observação: ' || v_r; v_ok := v_ok and v_r like '%mínimo 5%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V10 revisão: só aprovador, histórico, não mexe no saldo', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V11 · histórico é só-anexar (nem o dono do banco edita/apaga pela via normal)
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.estoque_excecoes (tenant_id, loja_id, insumo_id, operacao, regra, quantidade, status)
    values (T, v_loja, v_ins, 'insert', 'acima_saldo', 1, 'pendente_revisao') returning id into v_exc;
    insert into public.estoque_excecoes_historico (tenant_id, excecao_id, evento, observacao) values (T, v_exc, 'criada', 'Teste: hist');
    begin update public.estoque_excecoes_historico set observacao = 'adulterado' where excecao_id = v_exc; v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := 'editar: ' || v_r; v_ok := v_r like '%não pode ser alterado%';
    begin delete from public.estoque_excecoes_historico where excecao_id = v_exc; v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · apagar: ' || v_r; v_ok := v_ok and v_r like '%não pode ser alterado%';
    perform pg_temp.como(v_op);
    begin update public.estoque_excecoes set status = 'revisada' where id = v_exc; v_r := 'sem erro';
    exception when others then v_r := sqlerrm; end;
    v_msg := v_msg || ' · operador editar exceção direto: ' || v_r; v_ok := v_ok and v_r like '%permission denied%';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V11 histórico e exceções não podem ser adulterados', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V12 · Sushi PN: ajuste direto e troca de tipo continuam como hoje (regra desligada lá)
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, motivo, criado_em)
    values (SPN, v_spn_ins, v_spn_loja, 1, 'ajuste', 'TESTE', now()) returning id into v_sid;
    update public.saidas_estoque set tipo = 'consumo', quantidade = 999999 where id = v_sid;
    v_ok := true; v_msg := 'ajuste direto e troca de tipo aceitos (comportamento atual preservado)';
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V12 Sushi PN sem mudança (v2)', v_ok, v_msg);

  ---------------------------------------------------------------------------------------------
  -- V13 · Sushi PN não revisa exceção do tenant de testes
  ---------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    insert into public.estoque_excecoes (tenant_id, loja_id, insumo_id, operacao, regra, quantidade, status)
    values (T, v_loja, v_ins, 'insert', 'acima_saldo', 1, 'pendente_revisao') returning id into v_exc;
    if v_spn_user is null then v_msg := 'PULADO: sem usuário Sushi PN';
    else
      perform pg_temp.como(v_spn_user);
      begin perform public.revisar_excecao_estoque(v_exc, 'legitima', 'Teste: outro tenant'); v_r := 'sem erro';
      exception when others then v_r := sqlerrm; end;
      v_msg := v_r; v_ok := v_r <> 'sem erro';
    end if;
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := 'erro inesperado: ' || sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('V13 isolamento: outro tenant não revisa', v_ok, v_msg);
end $$;

-- Prova de que nada ficou gravado pelos testes (devem ser 0) + resultado
select teste, case when ok then 'OK' when detalhe like 'PULADO%' then 'PULADO' else 'FALHOU' end as situacao, detalhe
  from pg_temp.resultado
union all
select 'Z01 resíduo: saídas "TESTE" gravadas', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.saidas_estoque where motivo like 'TESTE%'
union all
select 'Z02 resíduo: autorizações/exceções de teste', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.estoque_autorizacoes where justificativa like 'Teste:%'
union all
select 'Z03 resíduo: histórico de teste', case when count(*) = 0 then 'OK' else 'FALHOU' end, count(*)::text
  from public.estoque_excecoes_historico where observacao like '%Teste:%'
union all
select 'Z04 configuração intacta (só testes, sem lista de lojas)', case when count(*) = 1 and bool_and(tenant_id = '00000000-0000-0000-0000-000000000001' and lojas_ativas is null) then 'OK' else 'FALHOU' end, count(*)::text
  from public.estoque_validacao_config where ativo
order by 1;
