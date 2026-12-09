-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 (rodar DEPOIS de supabase/e2_motor_saida_entrada_perdas.sql)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- NADA FICA GRAVADO: cada teste mexe só no TENANT DE TESTES e termina com um erro proposital
-- ("ROLLBACK_TESTE") que desfaz tudo. Os Z conferem que não sobrou nada e que o saldo do tenant
-- de testes ficou idêntico ao de antes. Resultado: uma linha por teste com OK / FALHOU.
-- ════════════════════════════════════════════════════════════════════════════════════════════

create temp table if not exists resultado (teste text, ok boolean, detalhe text) on commit preserve rows;
truncate pg_temp.resultado;

create or replace function pg_temp.como(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

-- desliga a conferência de saídas SÓ dentro do teste (desfeito pelo ROLLBACK_TESTE) — o tenant de testes
-- tem a conferência ligada; aqui queremos medir o cálculo, não a conferência (ela é testada no T13)
create or replace function pg_temp.sem_conferencia(p_t uuid) returns void language sql as $f$
  update public.estoque_validacao_config set ativo = false where tenant_id = p_t;
$f$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_E2';
  v_loja uuid; v_ins uuid; v_ins2 uuid; v_adm uuid; v_outro_tenant uuid; v_motivo uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_r2 jsonb; v_j jsonb; v_n int; v_n2 int;
  v_qA numeric; v_cmA numeric; v_q numeric; v_cm numeric; v_esp_cm numeric; v_valid boolean;
  v_snap_antes jsonb; v_snap_depois jsonb;
begin
  -- preparação: loja + 2 insumos com saldo + admin do tenant de testes
  select s.loja_id, s.insumo_id into v_loja, v_ins
    from public.saldo_estoque s where s.tenant_id = T order by s.atualizado_em desc nulls last limit 1;
  select s.insumo_id into v_ins2
    from public.saldo_estoque s where s.tenant_id = T and s.loja_id = v_loja and s.insumo_id <> v_ins limit 1;
  select id into v_adm from public.usuarios
   where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro_tenant from public.tenants where id <> T limit 1;
  select exists (select 1 from public.estoque_validacao_config c where c.tenant_id = T and c.ativo) into v_valid;

  if v_loja is null or v_ins2 is null or v_adm is null then
    insert into pg_temp.resultado values ('T00 preparação', false, 'tenant de testes sem 2 insumos com saldo ou sem admin');
    return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('T00 preparação', true,
    format('loja %s · insumos %s / %s · validação de saída ligada no tenant de testes: %s', v_loja, v_ins, v_ins2, v_valid));

  -------------------------------------------------------------------------------------------
  -- T01 · saída normal: grava a saída, baixa o saldo pelo MOTOR, resultado igual à regra antiga
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    select quantidade, custo_medio into v_qA, v_cmA from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 0.1234, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (select canal, via_motor, origem_tipo, origem_id, delta_qtd from public.estoque_razao
      where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_q = round(v_qA - 0.1234, 4) and v_cm is not distinct from v_cmA
            and (v_r->>'saldo')::numeric = v_q
            and v_j->>'canal' = 'motor' and (v_j->>'via_motor')::boolean and v_j->>'origem_tipo' = 'saida_consumo'
            and v_j->>'origem_id' = v_r->>'saida_id'
            and exists (select 1 from public.saidas_estoque where id = (v_r->>'saida_id')::uuid and responsavel = MARCA);
    v_msg := format('saldo %s → %s (esperado %s) · custo %s → %s · razão %s', v_qA, v_q, round(v_qA - 0.1234, 4), v_cmA, v_cm, v_j);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T01 saída pelo motor (igual à regra antiga)', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T02 · saída com estoque negativo BLOQUEADO: recusa e não grava nada
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 99999999, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', false));
    v_msg := 'NÃO bloqueou: ' || v_r::text;
  exception when others then
    v_ok := sqlerrm like 'Saldo insuficiente%' or sqlerrm like 'AIKO_VALIDACAO%'; v_msg := sqlerrm;
  end;
  insert into pg_temp.resultado values ('T02 saída acima do saldo bloqueada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T03 · saída "piso zero" (clamp_zero): saldo para em 0, nunca negativo
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = 5 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 8, 'tipo', 'consumo', 'responsavel', MARCA, 'clamp_zero', true));
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 0; v_msg := format('saldo 5, saída 8 com piso zero → %s', v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T03 saída com piso zero', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T04 · entrada: custo médio pelo motor = fórmula antiga (casas decimais quebradas de propósito)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    select quantidade, coalesce(custo_medio, 0) into v_qA, v_cmA from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_esp_cm := round((greatest(0, v_qA) * v_cmA + 0.33333 * 7.777777) / (greatest(0, v_qA) + 0.33333), 6);
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 0.33333, 'custo_unitario', 7.777777, 'tipo', 'manual', 'origem', 'manual', 'responsavel', MARCA));
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select to_jsonb(x) into v_j from (select canal, origem_tipo, delta_qtd from public.estoque_razao
      where tenant_id = T and loja_id = v_loja and insumo_id = v_ins order by seq desc limit 1) x;
    v_ok := v_q = round(v_qA + 0.33333, 4) and v_cm = v_esp_cm
            and v_j->>'canal' = 'motor' and v_j->>'origem_tipo' = 'entrada_manual'
            and exists (select 1 from public.entradas_estoque where id = (v_r->>'entrada_id')::uuid and responsavel = MARCA)
            and exists (select 1 from public.historico_custo where tenant_id = T and insumo_id = v_ins and loja_id = v_loja
                          and novo_custo_medio = round(v_esp_cm, 4) and qtd_entrada = round(0.33333, 4));
    v_msg := format('qtd %s → %s · custo %s → %s (esperado pela fórmula antiga %s) · razão %s', v_qA, v_q, v_cmA, v_cm, v_esp_cm, v_j);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T04 entrada: custo médio igual à fórmula antiga', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T05 · entrada com saldo NEGATIVO: o negativo não "puxa" o custo (regra mantida)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    update public.saldo_estoque set quantidade = -5, custo_medio = 100 where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 10, 'custo_unitario', 2, 'responsavel', MARCA));
    select quantidade, custo_medio into v_q, v_cm from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    v_ok := v_q = 5 and v_cm = 2; v_msg := format('saldo -5 (custo 100) + entrada 10 a R$2 → saldo %s, custo %s (esperado 5 e 2)', v_q, v_cm);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T05 entrada sobre saldo negativo', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T06 · sem login: recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
    perform set_config('role', 'authenticated', true);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 1, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
    v_msg := 'NÃO recusou: ' || v_r::text;
  exception when others then v_ok := sqlerrm = 'Login obrigatório.'; v_msg := sqlerrm;
  end;
  insert into pg_temp.resultado values ('T06 sem login é recusado', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T07 · usuário do tenant de testes tentando gravar em OUTRA empresa: recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', v_outro_tenant, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 1, 'custo_unitario', 1, 'responsavel', MARCA));
    v_msg := 'NÃO recusou: ' || v_r::text;
  exception when others then v_ok := sqlerrm = 'Acesso negado (outro tenant)'; v_msg := sqlerrm;
  end;
  insert into pg_temp.resultado values ('T07 outra empresa é recusada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T08 · permissões: sem login (anon) não executa; app logado executa; motor fechado para o app
  -------------------------------------------------------------------------------------------
  v_ok := not has_function_privilege('anon', 'public.registrar_saida_estoque(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.registrar_entrada_estoque(jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.registrar_perda(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.registrar_saida_estoque(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.registrar_entrada_estoque(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.registrar_perda(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean)', 'execute');
  insert into pg_temp.resultado values ('T08 permissões', v_ok, 'anon sem acesso · app com acesso · motor interno');

  -------------------------------------------------------------------------------------------
  -- T09 · mesma chave 2x (duplo clique): grava UMA vez só
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    select quantidade into v_qA from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 2, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true, 'chave', 'teste-e2-duplo'));
    v_r2 := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
             'quantidade', 2, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true, 'chave', 'teste-e2-duplo'));
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.saidas_estoque where tenant_id = T and responsavel = MARCA;
    v_ok := v_q = round(v_qA - 2, 4) and v_n = 1 and (v_r2->>'duplicada')::boolean;
    v_msg := format('saldo %s → %s (1 baixa só) · saídas gravadas %s · 2ª chamada: %s', v_qA, v_q, v_n, v_r2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T09 duplo clique grava 1 vez', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T10 · PERDA com 2 insumos: perda + itens ligados + 2 saídas "perda" + baixa pelo motor
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    insert into public.motivos_perda (tenant_id, nome, ativo) values (T, MARCA, true) returning id into v_motivo;
    select quantidade, coalesce(custo_medio, 0) into v_qA, v_cmA from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    perform pg_temp.como(v_adm);
    v_r := public.registrar_perda(jsonb_build_object('loja_id', v_loja, 'motivo_id', v_motivo, 'observacao', MARCA,
             'responsavel', MARCA, 'itens', jsonb_build_array(
               jsonb_build_object('insumo_id', v_ins,  'quantidade', 0.5, 'origem', 'insumo'),
               jsonb_build_object('insumo_id', v_ins2, 'quantidade', 1.25, 'origem', 'produto'))));
    perform set_config('role', 'postgres', true);   -- confere como dono do banco (vê tudo, sem RLS)
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.perdas_itens pi join public.saidas_estoque s on s.id = pi.saida_id
     where pi.perda_id = (v_r->>'perda_id')::uuid and pi.movimentou_estoque and s.tipo = 'perda' and s.quantidade = pi.quantidade;
    select count(*) into v_n2 from public.estoque_razao
     where tenant_id = T and canal = 'motor' and origem_tipo = 'perda' and origem_id = v_r->>'perda_id';
    v_ok := (v_r->>'itens')::int = 2 and v_n = 2 and v_n2 = 2 and v_q = round(v_qA - 0.5, 4)
            and exists (select 1 from public.saidas_estoque s join public.perdas_itens pi on pi.saida_id = s.id
                         where pi.perda_id = (v_r->>'perda_id')::uuid and s.insumo_id = v_ins and s.custo_unitario = v_cmA);
    v_msg := format('itens ligados a saídas %s/2 · razão (motor/perda) %s/2 · saldo %s → %s', v_n, v_n2, v_qA, v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T10 perda baixa estoque e fica ligada à saída', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T11 · PERDA tudo-ou-nada: 2º item inválido → nada fica (nem perda, nem saída, nem baixa)
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.sem_conferencia(T);
    insert into public.motivos_perda (tenant_id, nome, ativo) values (T, MARCA, true) returning id into v_motivo;
    select quantidade into v_qA from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    begin
      perform pg_temp.como(v_adm);
      v_r := public.registrar_perda(jsonb_build_object('loja_id', v_loja, 'motivo_id', v_motivo, 'observacao', MARCA,
               'itens', jsonb_build_array(
                 jsonb_build_object('insumo_id', v_ins, 'quantidade', 0.5),
                 jsonb_build_object('insumo_id', v_ins2, 'quantidade', 0))));
      v_msg := 'NÃO recusou: ' || v_r::text;
    exception when others then v_msg := sqlerrm;
    end;
    perform set_config('role', 'postgres', true);
    select quantidade into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = v_ins;
    select count(*) into v_n from public.perdas where tenant_id = T and observacao = MARCA;
    v_ok := v_msg like 'Item da perda%' and v_n = 0 and v_q = v_qA;
    v_msg := format('%s · perdas que sobraram %s · saldo %s → %s', v_msg, v_n, v_qA, v_q);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  insert into pg_temp.resultado values ('T11 perda é tudo-ou-nada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T12 · PERDA sem motivo válido: recusa
  -------------------------------------------------------------------------------------------
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.como(v_adm);
    v_r := public.registrar_perda(jsonb_build_object('loja_id', v_loja, 'motivo_id', gen_random_uuid(),
             'itens', jsonb_build_array(jsonb_build_object('insumo_id', v_ins, 'quantidade', 1))));
    v_msg := 'NÃO recusou: ' || v_r::text;
  exception when others then v_ok := sqlerrm = 'Selecione o motivo.'; v_msg := sqlerrm;
  end;
  insert into pg_temp.resultado values ('T12 perda sem motivo é recusada', v_ok, v_msg);

  -------------------------------------------------------------------------------------------
  -- T13 · validação de saída (justificativa/aprovação) continua valendo — só se ligada no tenant
  -------------------------------------------------------------------------------------------
  if v_valid then
    v_ok := false; v_msg := '';
    begin
      update public.estoque_validacao_config set lojas_ativas = null where tenant_id = T;   -- vale p/ a loja do teste
      perform pg_temp.como(v_adm);
      v_r := public.registrar_saida_estoque(jsonb_build_object('tenant_id', T, 'loja_id', v_loja, 'insumo_id', v_ins,
               'quantidade', 99999999, 'tipo', 'consumo', 'responsavel', MARCA, 'permite_negativo', true));
      v_msg := 'NÃO pediu justificativa: ' || v_r::text;
      raise exception 'ROLLBACK_TESTE';
    exception when others then v_ok := sqlerrm like 'AIKO_VALIDACAO%'; v_msg := left(sqlerrm, 160);
    end;
    insert into pg_temp.resultado values ('T13 validação de saída continua valendo', v_ok, v_msg);
  else
    insert into pg_temp.resultado values ('T13 validação de saída continua valendo', true, 'PULADO: validação não está ligada no tenant de testes');
  end if;

  -------------------------------------------------------------------------------------------
  -- Z · nada sobrou e o saldo do tenant de testes está idêntico ao de antes
  -------------------------------------------------------------------------------------------
  perform set_config('role', 'postgres', true);
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes = v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n from public.saidas_estoque where tenant_id = T and responsavel = MARCA;
  select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and responsavel = MARCA;
  insert into pg_temp.resultado values ('Z02 nenhuma saída/entrada de teste sobrou', v_n = 0 and v_n2 = 0, format('saídas %s · entradas %s', v_n, v_n2));
  select count(*) into v_n from public.perdas where tenant_id = T and observacao = MARCA;
  select count(*) into v_n2 from public.motivos_perda where tenant_id = T and nome = MARCA;
  insert into pg_temp.resultado values ('Z03 nenhuma perda/motivo de teste sobrou', v_n = 0 and v_n2 = 0, format('perdas %s · motivos %s', v_n, v_n2));
  select count(*) into v_n from public.estoque_operacoes where tenant_id = T and chave like '%teste-e2%';
  insert into pg_temp.resultado values ('Z04 nenhuma chave de teste sobrou', v_n = 0, format('chaves %s', v_n));
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
