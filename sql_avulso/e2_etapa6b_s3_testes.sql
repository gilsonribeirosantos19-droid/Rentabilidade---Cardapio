-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2 · ETAPA 6b · S3 (proteção do ajuste de custo médio) — série C (C00–C18 + Z01)
-- Rodar DEPOIS de instalar supabase/e2_etapa6b_s3_ajuste_custo_protecao.sql.
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES; cada teste desfaz o que criou (ROLLBACK_TESTE).
-- Resultado: uma linha por teste (ok = true/false + detalhe). Esperado: todos = true.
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
  perform set_config('request.path', '', true);
  perform set_config('aiko.excecao_autorizada', '', true);
  perform set_config('aiko.motor', '', true);
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.ins(p_t uuid, p_nome text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid(); v_j jsonb;
begin
  select to_jsonb(i) into v_j from public.insumos i where i.tenant_id = p_t and i.categoria is not null order by i.id limit 1;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true, 'unidade_medida', 'kg',
                              'unidade_compra', 'kg', 'rendimento_pct', 100, 'preco_compra', 0));
  return v;
end $f$;
create or replace function pg_temp.cm(p_t uuid, p_l uuid, p_i uuid, p_cm numeric, p_q numeric) returns void language sql as $f$
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, p_i, p_l, p_q, p_cm, now())
  on conflict (tenant_id, insumo_id, loja_id) do update set custo_medio = excluded.custo_medio, quantidade = excluded.quantidade;
$f$;
create or replace function pg_temp.perm(p_t uuid, p_u uuid, p_lojas uuid[]) returns void language sql as $f$
  insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, lojas, motivo)
  values (p_t, p_u, 'ajustar_custo_medio', p_lojas, 'TESTE_E2_6B_S3')
  on conflict (tenant_id, usuario_id, permissao) do update set lojas = excluded.lojas;
$f$;
create or replace function pg_temp.custo(p_t uuid, p_l uuid, p_i uuid) returns numeric language sql as $f$
  select custo_medio from public.saldo_estoque where tenant_id = p_t and loja_id = p_l and insumo_id = p_i;
$f$;
-- o que a tela mostrou na simulação (saldo e custo de cada loja) — vai junto na confirmação
create or replace function pg_temp.conf(p jsonb) returns jsonb language sql as $f$
  select coalesce(jsonb_agg(jsonb_build_object('loja_id', l.x, 'quantidade', coalesce(s.quantidade, 0), 'custo_atual', s.custo_medio)), '[]'::jsonb)
    from jsonb_array_elements_text(p->'lojas') l(x)
    left join public.saldo_estoque s on s.tenant_id = (p->>'tenant_id')::uuid and s.loja_id = l.x::uuid and s.insumo_id = (p->>'insumo_id')::uuid;
$f$;
-- ajuste como a tela faz: simula (conferência) e confirma
create or replace function pg_temp.aj(p jsonb) returns jsonb language sql as $f$
  select public.ajustar_custo_medio(p || jsonb_build_object('conferencia', pg_temp.conf(p)));
$f$;

do $$
declare
  T     constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA constant text := 'TESTE_E2_6B_S3';
  JUST  constant text := 'Nota lançada com preço unitário errado pelo fornecedor';
  v_l1 uuid; v_l2 uuid; v_adm uuid; v_outro uuid; v_i uuid; v_p uuid; v_ficha uuid;
  v_ok boolean; v_msg text; v_t text; v_r jsonb; v_n int; v_c1 numeric; v_c2 numeric; v_aud jsonb;
  v_snap0 text; v_snap1 text; v_comp text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM');
begin
  select id into v_l1 from public.lojas where tenant_id = T order by nome limit 1;
  select id into v_l2 from public.lojas where tenant_id = T and id <> v_l1 order by nome limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(nullif(role, ''), perfil, '')) like 'admin%' order by id limit 1;
  select id into v_outro from public.usuarios where tenant_id = T and ativo and lower(coalesce(nullif(role, ''), perfil, '')) not like 'admin%' order by id limit 1;
  if v_l1 is null or v_l2 is null or v_adm is null then
    insert into pg_temp.resultado values ('C00 preparação', false, 'tenant de testes precisa de 2 lojas e 1 admin'); return;
  end if;
  select md5(coalesce(string_agg(loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by loja_id, insumo_id), ''))
    into v_snap0 from public.saldo_estoque where tenant_id = T;
  insert into pg_temp.resultado values ('C00 preparação', exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_s3'),
    format('proteção instalada: %s · 2 lojas · admin ok · usuário não-admin: %s',
           exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_s3'), coalesce(v_outro::text, 'nenhum')));

  -- C01 · ADMIN SEM a permissão especial → recusado, custo intacto (papel admin não basta)
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C01'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    delete from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_adm); v_t := null;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_t like 'Você não tem a permissão especial%' and v_c1 = 10;
    v_msg := format('recusa: %s · custo %s (10)', coalesce(v_t, 'NÃO RECUSOU'), v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C01 admin sem permissão especial é recusado', v_ok, v_msg);

  -- C02 · COM permissão: ajusta pelo motor, razão ajuste_custo, auditoria com categoria/justificativa/impacto
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C02'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    v_r := pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'chave', MARCA || gen_random_uuid()));
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    select count(*) into v_n from public.estoque_razao where tenant_id = T and loja_id = v_l1 and insumo_id = v_i
       and origem_tipo = 'ajuste_custo' and via_motor and custo_antes = 10 and custo_depois = 12;
    select dados into v_aud from public.auditoria where tenant_id = T and entidade = 'ajuste_custo_medio'
       and (dados->>'insumo_id')::uuid = v_i order by criado_em desc limit 1;
    v_ok := v_c1 = 12 and v_n = 1 and (v_r->>'impacto_total')::numeric = 10
            and v_aud->>'categoria' = 'erro_lancamento' and v_aud->>'justificativa' = JUST
            and (v_aud->'lojas'->0->>'custo_atual')::numeric = 10 and (v_aud->'lojas'->0->>'quantidade')::numeric = 5
            and (v_aud->>'impacto_valorizacao_estoque')::numeric = 10
            and (v_aud->'lojas'->0->>'valor_anterior')::numeric = 50 and (v_aud->'lojas'->0->>'valor_novo')::numeric = 60
            and (v_aud->'lojas'->0->>'variacao_pct')::numeric = 20
            and (select quantidade from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_i) = 5
            and exists (select 1 from public.entradas_estoque where tenant_id = T and insumo_id = v_i and observacao like 'Ajuste de custo médio — [Erro de lançamento]%');
    v_msg := format('custo 10 → %s (12) · qtd 5 preservada · razão %s (1) · valorização %s → %s (50 → 60) · variação %s%% (20) · impacto %s (10) · categoria %s',
                    v_c1, v_n, v_aud->'lojas'->0->>'valor_anterior', v_aud->'lojas'->0->>'valor_novo', v_aud->'lojas'->0->>'variacao_pct',
                    v_aud->>'impacto_valorizacao_estoque', v_aud->>'categoria');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C02 com permissão: ajusta pelo motor e registra impacto', v_ok, v_msg);

  -- C03 · sem categoria / categoria inválida → recusado
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C03'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm); v_t := null; v_msg := null;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 12, 'motivo', JUST));
    exception when others then v_t := sqlerrm; end;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 12, 'categoria', 'qualquer', 'motivo', JUST));
    exception when others then v_msg := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_t = 'Escolha a categoria do ajuste.' and v_msg = 'Escolha a categoria do ajuste.' and v_c1 = 10;
    v_msg := format('sem: %s · inválida: %s · custo %s (10)', v_t, v_msg, v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C03 categoria obrigatória (lista fechada)', v_ok, v_msg);

  -- C04 · justificativa fraca ("teste", curta, palavra repetida) → recusada
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C04'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm); v_n := 0;
    begin perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 12, 'categoria', 'outro', 'motivo', 'teste'));
    exception when others then v_n := v_n + 1; end;
    begin perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 12, 'categoria', 'outro', 'motivo', 'ajuste de custo'));
    exception when others then v_n := v_n + 1; end;
    begin perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 12, 'categoria', 'outro', 'motivo', 'teste teste teste teste'));
    exception when others then v_n := v_n + 1; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_n = 3 and v_c1 = 10;
    v_msg := format('recusadas %s de 3 · custo %s (10)', v_n, v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C04 justificativa efetiva obrigatória', v_ok, v_msg);

  -- C05 · permissão só na loja 1; pedido nas lojas 1 e 2 → recusa TUDO (loja 1 também intacta)
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C05'); perform pg_temp.cm(T, v_l1, v_i, 10, 5); perform pg_temp.cm(T, v_l2, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, array[v_l1]);
    perform pg_temp.como(v_adm); v_t := null;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1, v_l2),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i); v_c2 := pg_temp.custo(T, v_l2, v_i);
    v_ok := v_t like 'Você não tem a permissão especial%' and v_c1 = 10 and v_c2 = 10;
    v_msg := format('recusa: %s · loja1 %s (10) · loja2 %s (10)', coalesce(v_t, 'NÃO RECUSOU'), v_c1, v_c2);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C05 permissão por loja · tudo-ou-nada', v_ok, v_msg);

  -- C06 · mês fechado no Fechamento de Custo → recusado com mensagem clara
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C06'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    update public.fechamento_custo set situacao = 'fechado' where tenant_id = T and loja_id = v_l1 and competencia = v_comp;
    if not found then insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao) values (T, v_l1, v_comp, 'fechado'); end if;
    perform pg_temp.como(v_adm); v_t := null;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_t like 'Mês % fechado no Fechamento de Custo%' and v_c1 = 10;
    v_msg := format('recusa: %s · custo %s (10)', coalesce(v_t, 'NÃO RECUSOU'), v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C06 mês fechado bloqueia o ajuste', v_ok, v_msg);

  -- C07 · data diferente de hoje (futura ou passada) → recusada
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C07'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm); v_t := null;
    v_msg := null;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'criado_em', now() + interval '10 days'));
    exception when others then v_t := sqlerrm; end;
    begin
      perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'criado_em', now() - interval '10 days'));
    exception when others then v_msg := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_t like 'O ajuste de custo vale sempre para a data de hoje%' and v_msg like 'O ajuste de custo vale sempre para a data de hoje%' and v_c1 = 10;
    v_msg := format('futura: %s · passada: %s · custo %s (10)', coalesce(v_t, 'NÃO RECUSOU'), coalesce(v_msg, 'NÃO RECUSOU'), v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C07 data só hoje (sem retroativo nem futura)', v_ok, v_msg);

  -- C08 · simulação: permissão por loja e impacto = quantidade × diferença; não grava nada
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C08'); perform pg_temp.cm(T, v_l1, v_i, 10, 5); perform pg_temp.cm(T, v_l2, v_i, 8, 2);
    perform pg_temp.perm(T, v_adm, array[v_l1]);
    -- o razão já tem as linhas da montagem (gravação direta, sql_manual): conta ANTES e DEPOIS da simulação
    select count(*) into v_c2 from public.estoque_razao where tenant_id = T and insumo_id = v_i;
    perform pg_temp.como(v_adm);
    v_r := public.simular_ajuste_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1, v_l2), 'custo_novo', 12));
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    select count(*) - v_c2 into v_n from public.estoque_razao where tenant_id = T and insumo_id = v_i;
    v_ok := (v_r->>'pode_ajustar')::boolean
        and (select (x->>'permitido')::boolean from jsonb_array_elements(v_r->'lojas') x where (x->>'loja_id')::uuid = v_l1)
        and not (select (x->>'permitido')::boolean from jsonb_array_elements(v_r->'lojas') x where (x->>'loja_id')::uuid = v_l2)
        and (select (x->>'impacto')::numeric from jsonb_array_elements(v_r->'lojas') x where (x->>'loja_id')::uuid = v_l1) = 10
        and (select (x->>'impacto')::numeric from jsonb_array_elements(v_r->'lojas') x where (x->>'loja_id')::uuid = v_l2) = 8
        and (v_r->>'impacto_total')::numeric = 18 and (v_r->>'valor_anterior_total')::numeric = 66
        and (v_r->>'valor_novo_total')::numeric = 84 and v_c1 = 10 and v_n = 0;
    v_msg := format('pode %s · valorização %s → %s (66 → 84) · impacto total %s (18) · custo %s (10) · gravado pela simulação %s (0)',
                    v_r->>'pode_ajustar', v_r->>'valor_anterior_total', v_r->>'valor_novo_total', v_r->>'impacto_total', v_c1, v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C08 simulação mostra permissão e impacto sem gravar', v_ok, v_msg);

  -- C09 · concessão pela tela: admin concede e retira de OUTRA conta; não-admin não concede
  v_ok := false; v_msg := '';
  begin
    if v_outro is null then raise exception 'tenant de testes sem usuário não-admin para o teste'; end if;
    delete from public.permissoes_especiais where tenant_id = T and usuario_id = v_outro and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_adm);
    perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_outro, 'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'ajustar_custo_medio', 'lojas', null))));
    perform pg_temp.root();
    select count(*) into v_n from public.permissoes_especiais where tenant_id = T and usuario_id = v_outro and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_adm);
    perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_outro, 'permissoes', '[]'::jsonb));
    perform pg_temp.root();
    select v_n * 10 + count(*) into v_n from public.permissoes_especiais where tenant_id = T and usuario_id = v_outro and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_outro); v_t := null;
    begin
      perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm, 'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'ajustar_custo_medio'))));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    v_ok := v_n = 10 and v_t like 'Somente administradores%';
    v_msg := format('concedeu→retirou %s (10) · não-admin: %s', v_n, coalesce(v_t, 'NÃO RECUSOU'));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C09 concessão só por administrador (tela de Usuários)', v_ok, v_msg);

  -- C10 · usuário não consegue se dar a permissão gravando direto na tabela
  v_ok := false; v_msg := '';
  begin
    delete from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_adm); v_t := null;
    begin
      insert into public.permissoes_especiais (tenant_id, usuario_id, permissao) values (T, v_adm, 'ajustar_custo_medio');
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select count(*) into v_n from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    v_ok := v_t is not null and v_n = 0;
    v_msg := format('gravação direta recusada: %s · permissões %s (0)', coalesce(v_t, 'NÃO RECUSOU'), v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C10 ninguém se autoconcede pela API', v_ok, v_msg);

  -- C11 · PROCESSADO: com permissão, o ajuste pelo motor passa com a trava da Parte 2 ligada (regularização)
  v_ok := false; v_msg := '';
  begin
    v_p := pg_temp.ins(T, MARCA || ' C11 P'); perform pg_temp.cm(T, v_l1, v_p, 20, 3);
    insert into public.fichas_tecnicas (tenant_id, nome, categoria, rendimento_porcoes, status, insumo_vinculado_id, rendimento_receita_g)
    values (T, MARCA || ' C11 FP', 'outros', 1, 'ativa', v_p, 1000);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_p, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 25, 'categoria', 'processado', 'motivo', 'Regularização do processado após conferência da receita'));
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_p);
    v_ok := v_c1 = 25 and exists (select 1 from pg_trigger where tgname = 'trg_protege_custo_processado');
    v_msg := format('custo do processado 20 → %s (25) · trava ligada: %s', v_c1, exists (select 1 from pg_trigger where tgname = 'trg_protege_custo_processado'));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C11 processado regularizado pelo motor com permissão', v_ok, v_msg);

  -- C12 · visitante (sem login) não chama nada; as 5 contas aprovadas e só elas têm a permissão
  v_ok := not has_function_privilege('anon', 'public.ajustar_custo_medio(jsonb)', 'execute')
          and not has_function_privilege('anon', 'public.simular_ajuste_custo_medio(jsonb)', 'execute')
          and not has_function_privilege('anon', 'public.salvar_permissoes_especiais(jsonb)', 'execute')
          and (select count(*) from public.permissoes_especiais where permissao = 'ajustar_custo_medio' and tenant_id <> T) = 5;
  insert into pg_temp.resultado values ('C12 visitante bloqueado · concessão = 5 contas aprovadas', v_ok,
    format('contas com a permissão (empresas reais): %s (5)', (select count(*) from public.permissoes_especiais where permissao = 'ajustar_custo_medio' and tenant_id <> T)));

  -- C13 · AUTOCONCESSÃO: admin não altera as PRÓPRIAS permissões especiais (nem dar, nem tirar)
  v_ok := false; v_msg := '';
  begin
    delete from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    perform pg_temp.como(v_adm); v_t := null; v_msg := null;
    begin
      perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm, 'permissoes', jsonb_build_array(jsonb_build_object('permissao', 'ajustar_custo_medio'))));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    select count(*) into v_n from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    begin
      perform public.salvar_permissoes_especiais(jsonb_build_object('usuario_id', v_adm, 'permissoes', '[]'::jsonb));
    exception when others then v_msg := sqlerrm; end;
    perform pg_temp.root();
    select v_n * 10 + count(*) into v_n from public.permissoes_especiais where tenant_id = T and usuario_id = v_adm and permissao = 'ajustar_custo_medio';
    v_ok := v_t like 'Você não pode alterar as suas próprias permissões%' and v_msg like 'Você não pode alterar as suas próprias permissões%' and v_n = 1;
    v_msg := format('dar a si: %s · tirar de si: %s · resultado %s (1 = continuou como estava)', coalesce(v_t, 'NÃO RECUSOU'), coalesce(v_msg, 'NÃO RECUSOU'), v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C13 autoconcessão bloqueada (todas as especiais)', v_ok, v_msg);

  -- C14 · CONFERÊNCIA: saldo mudou depois da simulação → recusa e pede nova revisão
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C14'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    v_aud := pg_temp.conf(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1)));   -- o que a tela viu
    perform pg_temp.root();
    perform pg_temp.cm(T, v_l1, v_i, 10, 7);                                                                       -- entrou mercadoria
    perform pg_temp.como(v_adm); v_t := null;
    begin
      perform public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
              'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'conferencia', v_aud));
    exception when others then v_t := sqlerrm; end;
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    v_ok := v_t like 'O saldo ou o custo mudou desde a simulação%' and v_c1 = 10;
    v_msg := format('recusa: %s · custo %s (10)', coalesce(v_t, 'NÃO RECUSOU'), v_c1);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C14 saldo/custo mudou desde a simulação → nova revisão', v_ok, v_msg);

  -- C15 · ESTOQUE NEGATIVO: ajuste permitido, impacto NÃO calculado e sinalizado na auditoria
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C15'); perform pg_temp.cm(T, v_l1, v_i, 10, -3);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    v_r := pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST));
    perform pg_temp.root();
    v_c1 := pg_temp.custo(T, v_l1, v_i);
    select dados into v_aud from public.auditoria where tenant_id = T and entidade = 'ajuste_custo_medio'
       and (dados->>'insumo_id')::uuid = v_i order by criado_em desc limit 1;
    v_ok := v_c1 = 12 and (v_r->>'lojas_estoque_negativo')::int = 1 and (v_r->>'impacto_total')::numeric = 0
            and (v_aud->'lojas'->0->>'estoque_negativo')::boolean and v_aud->'lojas'->0->'impacto' = 'null'::jsonb
            and (select quantidade from public.saldo_estoque where tenant_id = T and loja_id = v_l1 and insumo_id = v_i) = -3;
    v_msg := format('custo 10 → %s (12) · qtd preservada -3 · negativo sinalizado %s · impacto da loja %s (não calculado)',
                    v_c1, v_aud->'lojas'->0->>'estoque_negativo', coalesce(v_aud->'lojas'->0->>'impacto', 'null'));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C15 estoque negativo: permitido, impacto não calculado', v_ok, v_msg);

  -- C16 · CUSTO ZERO: sem custo anterior → variação % não calculada, impacto = quantidade × novo
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C16'); perform pg_temp.cm(T, v_l1, v_i, 0, 4);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    v_r := public.simular_ajuste_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1), 'custo_novo', 5));
    perform pg_temp.root();
    v_ok := (v_r->'lojas'->0->>'sem_custo_anterior')::boolean and v_r->'lojas'->0->'variacao_pct' = 'null'::jsonb
            and (v_r->'lojas'->0->>'impacto')::numeric = 20 and (v_r->>'impacto_total')::numeric = 20;
    v_msg := format('sem custo anterior %s · variação %s · impacto %s (20)', v_r->'lojas'->0->>'sem_custo_anterior',
                    coalesce(v_r->'lojas'->0->>'variacao_pct', 'null'), v_r->>'impacto_total');
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C16 custo zero: variação não calculada', v_ok, v_msg);

  -- C17 · CUSTO TEÓRICO: ajuste num insumo usado num processado gera a pendência na fila (por loja)
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C17 I'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    v_p := pg_temp.ins(T, MARCA || ' C17 P');
    insert into public.fichas_tecnicas (tenant_id, nome, categoria, rendimento_porcoes, status, insumo_vinculado_id, rendimento_receita_g)
    values (T, MARCA || ' C17 FP', 'outros', 1, 'ativa', v_p, 1000) returning id into v_ficha;
    insert into public.itens_ficha (ficha_id, insumo_id, quantidade_g, ordem) values (v_ficha, v_i, 500, 1);
    delete from public.custo_teorico_fila where tenant_id = T and ficha_id = v_ficha;   -- limpa o que a criação da ficha marcou
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    perform pg_temp.aj(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST));
    perform pg_temp.root();
    select count(*) into v_n from public.custo_teorico_fila where tenant_id = T and ficha_id = v_ficha and loja_id = v_l1;
    v_ok := v_n = 1;
    v_msg := format('pendência do processado na loja: %s (1)', v_n);
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C17 custo teórico dos dependentes entra na fila', v_ok, v_msg);

  -- C18 · IDEMPOTÊNCIA: mesmo pedido (mesma chave) duas vezes → grava uma vez só
  v_ok := false; v_msg := '';
  begin
    v_i := pg_temp.ins(T, MARCA || ' C18'); perform pg_temp.cm(T, v_l1, v_i, 10, 5);
    perform pg_temp.perm(T, v_adm, null);
    perform pg_temp.como(v_adm);
    v_t := MARCA || gen_random_uuid();
    v_aud := pg_temp.conf(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1)));
    perform public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'chave', v_t, 'conferencia', v_aud));
    v_r := public.ajustar_custo_medio(jsonb_build_object('tenant_id', T, 'insumo_id', v_i, 'lojas', jsonb_build_array(v_l1),
            'custo_novo', 12, 'categoria', 'erro_lancamento', 'motivo', JUST, 'chave', v_t, 'conferencia', v_aud));
    perform pg_temp.root();
    select count(*) into v_n from public.estoque_razao where tenant_id = T and insumo_id = v_i and origem_tipo = 'ajuste_custo';
    v_ok := v_n = 1 and (v_r->>'duplicada')::boolean;
    v_msg := format('lançamentos no razão %s (1) · 2ª chamada duplicada: %s', v_n, coalesce(v_r->>'duplicada', 'não'));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then v_ok := false; v_msg := sqlerrm; end if;
  end;
  perform pg_temp.root();
  insert into pg_temp.resultado values ('C18 mesmo pedido duas vezes grava uma vez', v_ok, v_msg);

  -- Z01 · saldos do tenant de testes iguais ao início; nada de teste sobrou
  select md5(coalesce(string_agg(loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by loja_id, insumo_id), ''))
    into v_snap1 from public.saldo_estoque where tenant_id = T;
  v_ok := v_snap0 = v_snap1 and not exists (select 1 from public.insumos where tenant_id = T and nome like MARCA || '%')
          and not exists (select 1 from public.permissoes_especiais where tenant_id = T and motivo = MARCA)
          and not exists (select 1 from public.fichas_tecnicas where tenant_id = T and nome like MARCA || '%');
  insert into pg_temp.resultado values ('Z01 tenant de testes intacto, nada de teste sobrou', v_ok, '');
end $$;

select teste, ok, detalhe from pg_temp.resultado order by teste;
