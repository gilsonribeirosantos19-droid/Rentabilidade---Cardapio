-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da E2.8 · PARTE 1A — fechamento versionado (rodar DEPOIS de supabase/e2_8_p1a_fechamento_versionado.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, num mês antigo sem movimento; o roteiro inteiro é
-- desfeito no fim (ROLLBACK_TESTE). Resultado: uma linha por teste (ok = true/false + detalhe).
-- Mesmo roteiro validado em simulação em 17/12 (24/24): marco → pré-validação → fechar → travas →
-- reabrir → desistir → refechar (versão 2) → mês seguinte → acesso.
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
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.novo_insumo(p_t uuid, p_l uuid, p_nome text, p_cmv text) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid(); v_j jsonb;
begin
  select to_jsonb(i) into v_j from public.insumos i where i.tenant_id = p_t and i.categoria is not null order by i.id limit 1;
  insert into public.insumos
  select * from jsonb_populate_record(null::public.insumos,
    v_j || jsonb_build_object('id', v, 'nome', p_nome, 'codigo', null, 'ativo', true, 'participa_cmv', p_cmv,
                              'unidade_medida', 'kg', 'unidade_compra', 'kg', 'rendimento_pct', 100, 'preco_compra', 0));
  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (p_t, v, p_l, 0, 0, now());
  return v;
end $f$;
-- entrada/saída pelo MOTOR (linha + estoque_movimentar, mesmo caminho dos SQLs manuais; não exige login)
create or replace function pg_temp.ent(p_t uuid, p_l uuid, p_i uuid, p_tipo text, p_q numeric, p_c numeric, p_dia date) returns void language plpgsql as $f$
declare v_id uuid; v_dt timestamptz := (p_dia + time '08:00') at time zone 'America/Manaus';
begin
  insert into public.entradas_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_unitario, tipo, observacao, criado_em)
  values (p_t, p_i, p_l, p_q, p_c, p_tipo, 'TESTE_E2_8', v_dt) returning id into v_id;
  perform public.estoque_movimentar(p_tenant => p_t, p_loja => p_l, p_insumo => p_i, p_delta_qtd => p_q,
    p_origem_tipo => 'teste_e2_8', p_valor_total => p_q * p_c, p_origem_id => v_id::text, p_documento => 'entradas_estoque',
    p_motivo => 'TESTE_E2_8', p_data_movimento => v_dt);
end $f$;
create or replace function pg_temp.sai(p_t uuid, p_l uuid, p_i uuid, p_tipo text, p_q numeric, p_dia date) returns void language plpgsql as $f$
declare v_id uuid; v_dt timestamptz := (p_dia + time '08:00') at time zone 'America/Manaus';
begin
  insert into public.saidas_estoque (tenant_id, insumo_id, loja_id, quantidade, tipo, responsavel, motivo, criado_em)
  values (p_t, p_i, p_l, p_q, p_tipo, 'TESTE_E2_8', 'TESTE_E2_8', v_dt) returning id into v_id;
  perform public.estoque_movimentar(p_tenant => p_t, p_loja => p_l, p_insumo => p_i, p_delta_qtd => -p_q,
    p_origem_tipo => 'teste_e2_8', p_origem_id => v_id::text, p_documento => 'saidas_estoque',
    p_motivo => 'TESTE_E2_8', p_data_movimento => v_dt);
end $f$;
create or replace function pg_temp.inv(p_t uuid, p_l uuid, p_dia date) returns uuid language plpgsql as $f$
declare v uuid;
begin
  insert into public.inventarios (tenant_id, loja_id, descricao, status, data_inicial, data_final, criado_em)
  values (p_t, p_l, 'TESTE_E2_8', 'ativo', p_dia, p_dia, now()) returning id into v;
  return v;
end $f$;
create or replace function pg_temp.item(p_t uuid, p_inv uuid, p_i uuid, p_q numeric, p_c numeric) returns void language sql as $f$
  insert into public.inventario_itens (inventario_id, insumo_id, qtd_contada, custo_medio, tenant_id) values (p_inv, p_i, p_q, p_c, p_t);
$f$;
create or replace function pg_temp.encerra(p_t uuid, p_l uuid, p_inv uuid, p_evento boolean) returns void language plpgsql as $f$
begin
  update public.inventarios set status = 'encerrado' where id = p_inv;
  if p_evento then
    insert into public.inventario_eventos (tenant_id, loja_id, inventario_id, evento, motivo) values (p_t, p_l, p_inv, 'encerramento', 'TESTE_E2_8');
  end if;
end $f$;
create or replace function pg_temp.chama(p_fn text, p jsonb, out ok boolean, out r jsonb, out erro text) language plpgsql as $f$
begin
  execute format('select public.%I($1)', p_fn) into r using p; ok := true;
exception when others then ok := false; erro := sqlerrm;
end $f$;

do $$
declare
  T constant uuid := '00000000-0000-0000-0000-000000000001';
  v_l uuid; v_adm uuid; v_outro uuid; v_m0 date; v_m1 date; v_comp0 text; v_comp1 text; v_comp2 text;
  A uuid; B uuid; v_ic uuid; D uuid; v_io uuid; v_if uuid;
  v_res jsonb := '[]'::jsonb; c record; v_codes text; v_n int; v_snap0 text; v_snap1 text; v_x jsonb; v_e text;
  k int;
begin
  select id into v_l from public.lojas where tenant_id = T order by nome limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(nullif(role, ''), perfil, '')) like 'admin%' order by id limit 1;
  select id into v_outro from public.usuarios where tenant_id = T and ativo and lower(coalesce(nullif(role, ''), perfil, '')) not like 'admin%' order by id limit 1;
  if v_l is null or v_adm is null or not exists (select 1 from public.implantacao_etapas where etapa = 'e2_8_p1a') then
    insert into pg_temp.resultado values ('Z00 preparação', false, 'precisa: pacote instalado, loja e admin no tenant de testes'); return;
  end if;
  -- mês antigo SEM nenhum movimento/inventário na loja (procura até 36 meses para trás)
  for k in 12..48 loop
    v_m1 := date_trunc('month', now() at time zone 'America/Manaus')::date - (k || ' months')::interval;
    v_m0 := v_m1 - 1;   -- último dia do mês anterior (dia do marco)
    exit when not exists (select 1 from public.entradas_estoque e where e.tenant_id = T and e.loja_id = v_l
                             and (e.criado_em at time zone 'America/Manaus')::date between v_m0 - 31 and v_m1 + 62)
          and not exists (select 1 from public.saidas_estoque e where e.tenant_id = T and e.loja_id = v_l
                             and (e.criado_em at time zone 'America/Manaus')::date between v_m0 - 31 and v_m1 + 62)
          and not exists (select 1 from public.inventarios i where i.tenant_id = T and i.loja_id = v_l
                             and i.data_final::date between v_m0 - 31 and v_m1 + 62)
          and not exists (select 1 from public.fechamento_custo f where f.tenant_id = T and f.loja_id = v_l
                             and f.competencia between to_char(v_m0, 'YYYY-MM') and to_char(v_m1 + 62, 'YYYY-MM'));
  end loop;
  v_comp0 := to_char(v_m0, 'YYYY-MM'); v_comp1 := to_char(v_m1, 'YYYY-MM'); v_comp2 := to_char(v_m1 + interval '1 month', 'YYYY-MM');
  select md5(coalesce(string_agg(loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by loja_id, insumo_id), ''))
    into v_snap0 from public.saldo_estoque where tenant_id = T;
  insert into pg_temp.resultado values ('Z00 preparação', true, format('loja %s · marco %s · mês fechado no teste %s', v_l, v_m0, v_comp1));

  begin
    perform pg_temp.root();
    update public.estoque_validacao_config set ativo = false where tenant_id = T;
    A := pg_temp.novo_insumo(T, v_l, 'TESTE_E2_8 A', 'sim');
    B := pg_temp.novo_insumo(T, v_l, 'TESTE_E2_8 B', 'sim');
    v_ic := pg_temp.novo_insumo(T, v_l, 'TESTE_E2_8 C', 'nao');
    D := pg_temp.novo_insumo(T, v_l, 'TESTE_E2_8 D', 'sim');
    -- marco: A 10 @ 5 · B 4 @ 20 · C 3 @ 1 (fora do CMV) → valor 130
    v_io := pg_temp.inv(T, v_l, v_m0);
    perform pg_temp.item(T, v_io, A, 10, 5); perform pg_temp.item(T, v_io, B, 4, 20); perform pg_temp.item(T, v_io, v_ic, 3, 1);
    perform pg_temp.encerra(T, v_l, v_io, true);
    -- movimentos do mês
    perform pg_temp.ent(T, v_l, A, 'nfe', 20, 6, v_m1 + 4);
    perform pg_temp.ent(T, v_l, B, 'manual', 5, 22, v_m1 + 9);
    perform pg_temp.ent(T, v_l, v_ic, 'nfe', 10, 1, v_m1 + 4);
    perform pg_temp.sai(T, v_l, A, 'consumo', 15, v_m1 + 19);
    perform pg_temp.sai(T, v_l, B, 'perda', 1, v_m1 + 20);
    perform pg_temp.sai(T, v_l, A, 'transferencia', 3, v_m1 + 21);

    -- M · marco
    select * into c from pg_temp.chama('fechamento_marco_avaliar', jsonb_build_object('tenant_id', T, 'loja_id', v_l, 'inventario_id', v_io));
    v_res := v_res || jsonb_build_object('t', 'M01 avaliar marco sem bloqueio', 'ok', c.ok and (c.r->>'bloqueios')::int = 0 and c.r->>'primeira_competencia' = v_comp1, 'd', coalesce(c.r::text, c.erro));
    select * into c from pg_temp.chama('fechamento_marco_registrar', jsonb_build_object('tenant_id', T, 'loja_id', v_l, 'inventario_id', v_io, 'motivo', 'curto'));
    v_res := v_res || jsonb_build_object('t', 'M02 motivo curto recusado', 'ok', not c.ok, 'd', c.erro);
    select * into c from pg_temp.chama('fechamento_marco_registrar', jsonb_build_object('tenant_id', T, 'loja_id', v_l, 'inventario_id', v_io, 'motivo', 'TESTE_E2_8 marco de fechamento conferido', 'evidencia', 'teste'));
    v_res := v_res || jsonb_build_object('t', 'M03 registrar marco (SQL Editor) valor 130', 'ok', c.ok and (c.r->>'valor')::numeric = 130 and c.r->>'canal' = 'sql_manual', 'd', coalesce(c.r::text, c.erro));
    select * into c from pg_temp.chama('fechamento_marco_registrar', jsonb_build_object('tenant_id', T, 'loja_id', v_l, 'inventario_id', v_io, 'motivo', 'TESTE_E2_8 marco de fechamento conferido'));
    v_res := v_res || jsonb_build_object('t', 'M04 segundo marco recusado', 'ok', not c.ok, 'd', c.erro);

    -- P · pré-validação
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'P01 sem inventário final → B04', 'ok', c.ok and c.r::text like '%"B04"%', 'd', coalesce(c.r::text, c.erro));
    perform pg_temp.root();
    v_if := pg_temp.inv(T, v_l, (v_m1 + interval '1 month')::date - 3);   -- contagem 3 dias antes do fim
    perform pg_temp.item(T, v_if, A, 4, 5.8); perform pg_temp.item(T, v_if, B, 8, 0);
    perform pg_temp.encerra(T, v_l, v_if, false);
    perform pg_temp.ent(T, v_l, D, 'manual', 1, 10, v_m1 + 14);
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    select string_agg(x->>'codigo', ',') into v_codes from jsonb_array_elements(c.r->'itens') x;
    v_res := v_res || jsonb_build_object('t', 'P02 bloqueios B05 (sem motor) B06 (D sem contagem) B07 (B sem custo) + A01', 'ok',
      c.ok and v_codes like '%B05%' and v_codes like '%B06%' and v_codes like '%B07%' and v_codes like '%A01%', 'd', coalesce(v_codes, c.erro));
    perform pg_temp.root();
    insert into public.inventario_eventos (tenant_id, loja_id, inventario_id, evento, motivo) values (T, v_l, v_if, 'encerramento', 'TESTE_E2_8');
    perform pg_temp.item(T, v_if, D, 1, 10);
    update public.inventario_itens set custo_medio = 21.5 where inventario_id = v_if and insumo_id = B;
    perform pg_temp.sai(T, v_l, A, 'consumo', 1, (v_m1 + interval '1 month')::date - 2);   -- depois da contagem
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'P03 corrigido: zero bloqueios, só alertas', 'ok', c.ok and (c.r->>'bloqueios')::int = 0 and (c.r->>'alertas')::int >= 1, 'd', coalesce(c.r::text, c.erro));

    -- F · fechar
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true));
    v_res := v_res || jsonb_build_object('t', 'F01 admin SEM permissão especial recusado', 'ok', not c.ok and c.erro like '%permissão especial%', 'd', c.erro);
    perform pg_temp.root();
    insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, lojas, motivo)
    values (T, v_adm, 'fechar_competencia', null, 'TESTE_E2_8'), (T, v_adm, 'reabrir_competencia', null, 'TESTE_E2_8')
    on conflict (tenant_id, usuario_id, permissao) do nothing;
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'F02 sem ciência dos alertas recusado', 'ok', not c.ok and c.erro like '%ciência%', 'd', c.erro);
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true, 'motivo', 'TESTE_E2_8'));
    -- esperado: EI 130 · compras 240 (A 120 + B 110 + D 10) · transf. saída 18 (entrada não aceita tipo transferência) · EF 199,20 · CMV 152,80
    v_res := v_res || jsonb_build_object('t', 'F03 fechar: EI 130 · compras 240 · EF 199,20 · CMV 152,80', 'ok',
      c.ok and (c.r->>'estoque_inicial')::numeric = 130 and (c.r->>'compras')::numeric = 240
           and (c.r->>'estoque_final')::numeric = 199.2 and (c.r->>'cmv')::numeric = 152.8, 'd', coalesce(c.r::text, c.erro));
    perform pg_temp.root();
    select count(*) into v_n from public.fechamento_custo where tenant_id = T and loja_id = v_l and competencia = v_comp1 and situacao = 'fechado' and round(cmv, 2) = 152.8;
    v_res := v_res || jsonb_build_object('t', 'F04 cabeçalho fechado (travas atuais valem)', 'ok', v_n = 1, 'd', v_n::text);
    v_e := null;
    begin perform pg_temp.ent(T, v_l, A, 'manual', 1, 6, v_m1 + 5); exception when others then v_e := sqlerrm; end;
    v_res := v_res || jsonb_build_object('t', 'F05 lançar no mês fechado é barrado pela trava existente', 'ok', v_e is not null, 'd', coalesce(v_e, 'lançou!'));
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true));
    v_res := v_res || jsonb_build_object('t', 'F06 fechar de novo recusado (B02)', 'ok', not c.ok and c.erro like '%B02%', 'd', c.erro);

    -- I · fotografia imutável + autorização interna desligada
    perform pg_temp.root();
    v_res := v_res || jsonb_build_object('t', 'I04 autorização interna desligada após fechar e após recusa', 'ok',
      coalesce(current_setting('aiko.fechamento', true), '') = '', 'd', coalesce(current_setting('aiko.fechamento', true), '(vazia)'));
    v_e := null; begin update public.fechamento_versao_itens set ef_valor = 0 where tenant_id = T; exception when others then v_e := sqlerrm; end;
    v_res := v_res || jsonb_build_object('t', 'I01 itens imutáveis', 'ok', coalesce(v_e like '%não podem ser alterados%', false), 'd', coalesce(v_e, 'ALTEROU!'));
    v_e := null; begin update public.fechamento_versoes set cmv = 0 where tenant_id = T; exception when others then v_e := sqlerrm; end;
    v_res := v_res || jsonb_build_object('t', 'I02 versão sem alteração direta', 'ok', coalesce(v_e like '%bloqueada%', false), 'd', coalesce(v_e, 'ALTEROU!'));
    v_e := null; begin delete from public.fechamento_versoes where tenant_id = T; exception when others then v_e := sqlerrm; end;
    v_res := v_res || jsonb_build_object('t', 'I03 versão não pode ser apagada', 'ok', coalesce(v_e like '%não pode ser apagado%', false), 'd', coalesce(v_e, 'APAGOU!'));

    -- R · reabrir / desistir
    if v_outro is not null then
      perform pg_temp.como(v_outro);
      select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 correção de nota'));
      v_res := v_res || jsonb_build_object('t', 'R01 usuário sem permissão recusado', 'ok', not c.ok, 'd', c.erro);
    end if;
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'curto'));
    v_res := v_res || jsonb_build_object('t', 'R02 motivo curto recusado', 'ok', not c.ok, 'd', c.erro);
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 correção de nota'));
    perform pg_temp.root();
    select count(*) into v_n from public.fechamento_custo where tenant_id = T and loja_id = v_l and competencia = v_comp1;
    v_res := v_res || jsonb_build_object('t', 'R03 reabrir: versão 1 em revisão (preservada), mês destravado', 'ok',
      c.ok and v_n = 0 and exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and numero = 1 and status = 'em_revisao'),
      'd', coalesce(c.r::text, c.erro));
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_desistir_revisao', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'R04 desistir sem mudança: versão 1 volta a vigente', 'ok', c.ok and c.r->>'status' = 'vigente', 'd', coalesce(c.r::text, c.erro));

    -- R05 INCLUSÃO depois da reabertura → desistir recusado
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 correção de nota'));
    perform pg_temp.root();
    perform pg_temp.ent(T, v_l, A, 'nfe', 5, 6, v_m1 + 24);
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_desistir_revisao', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'R05 INCLUSÃO de entrada → desistir recusado', 'ok', not c.ok and c.erro like '%feche novamente%', 'd', c.erro);

    -- I05 erro DEPOIS de ligar a autorização interna (falha forçada só neste teste) → desligada e nada gravado
    perform pg_temp.root();
    create function public._teste_e2_8_falha() returns trigger language plpgsql as $t$
    begin
      if new.tenant_id = '00000000-0000-0000-0000-000000000001' then raise exception 'FALHA_FORCADA_TESTE'; end if;
      return new;
    end $t$;
    create trigger trg_teste_e2_8_falha before insert on public.fechamento_versao_itens
      for each row execute function public._teste_e2_8_falha();
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true, 'motivo', 'TESTE_E2_8 falha forçada'));
    perform pg_temp.root();
    v_res := v_res || jsonb_build_object('t', 'I05 erro no meio do fechamento: autorização desligada, nada gravado, versão 1 segue em revisão', 'ok',
      not c.ok and c.erro like '%FALHA_FORCADA_TESTE%'
      and coalesce(current_setting('aiko.fechamento', true), '') = ''
      and not exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and numero = 2)
      and exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and numero = 1 and status = 'em_revisao'),
      'd', c.erro);
    drop trigger trg_teste_e2_8_falha on public.fechamento_versao_itens;
    drop function public._teste_e2_8_falha();

    -- V · nova versão
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true, 'motivo', 'TESTE_E2_8 refechamento'));
    perform pg_temp.root();
    v_res := v_res || jsonb_build_object('t', 'V01 refechar: versão 2 vigente (compras 270), versão 1 substituída e guardada', 'ok',
      c.ok and (c.r->>'numero')::int = 2 and (c.r->>'compras')::numeric = 270
      and exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and numero = 1 and status = 'substituida')
      and exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and numero = 2 and status = 'vigente' and versao_anterior_id is not null),
      'd', coalesce(c.r::text, c.erro));

    -- R06 ALTERAÇÃO depois da reabertura (consumo 15 → 14) → desistir recusado
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 correção de saída'));
    perform pg_temp.root();
    v_e := null;
    begin
      update public.saidas_estoque set quantidade = 14
       where tenant_id = T and loja_id = v_l and insumo_id = A and tipo = 'consumo' and quantidade = 15;
    exception when others then v_e := sqlerrm; end;
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_desistir_revisao', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'R06 ALTERAÇÃO de saída → desistir recusado', 'ok', v_e is null and not c.ok and c.erro like '%feche novamente%', 'd', coalesce(v_e, c.erro));
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true, 'motivo', 'TESTE_E2_8 versão 3'));
    v_res := v_res || jsonb_build_object('t', 'V02 refechar após alteração: versão 3 vigente', 'ok', c.ok and (c.r->>'numero')::int = 3, 'd', coalesce(c.r::text, c.erro));

    -- R07 EXCLUSÃO depois da reabertura (apaga a saída de consumo depois da contagem) → desistir recusado
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 exclusão de saída'));
    perform pg_temp.root();
    v_e := null;
    begin
      delete from public.saidas_estoque
       where tenant_id = T and loja_id = v_l and insumo_id = A and tipo = 'consumo' and quantidade = 1;
    exception when others then v_e := sqlerrm; end;
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_desistir_revisao', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1));
    v_res := v_res || jsonb_build_object('t', 'R07 EXCLUSÃO de saída → desistir recusado', 'ok', v_e is null and not c.ok and c.erro like '%feche novamente%', 'd', coalesce(v_e, c.erro));
    select * into c from pg_temp.chama('fechamento_fechar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'ciencia_alertas', true, 'motivo', 'TESTE_E2_8 versão 4'));
    perform pg_temp.root();
    v_res := v_res || jsonb_build_object('t', 'V03 refechar após exclusão: versão 4 vigente, versões 1–3 guardadas como substituídas', 'ok',
      c.ok and (c.r->>'numero')::int = 4
      and (select count(*) from public.fechamento_versoes where tenant_id = T and loja_id = v_l and competencia = v_comp1 and status = 'substituida') = 3,
      'd', coalesce(c.r::text, c.erro));
    v_res := v_res || jsonb_build_object('t', 'I06 autorização interna desligada no fim de tudo', 'ok',
      coalesce(current_setting('aiko.fechamento', true), '') = '', 'd', coalesce(current_setting('aiko.fechamento', true), '(vazia)'));

    -- S · sequência e acesso
    perform pg_temp.como(v_adm);
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp0));
    v_res := v_res || jsonb_build_object('t', 'S01 mês do marco/anterior: bloqueado (B03 anterior ao marco)', 'ok', c.ok and c.r::text like '%anterior ao marco%', 'd', coalesce(c.r::text, c.erro));
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp2));
    v_res := v_res || jsonb_build_object('t', 'S02 mês seguinte usa a versão vigente como estoque inicial (sem B03)', 'ok', c.ok and c.r::text not like '%"B03"%', 'd', coalesce(c.r::text, c.erro));
    select * into c from pg_temp.chama('fechamento_reabrir', jsonb_build_object('loja_id', v_l, 'competencia', v_comp1, 'motivo', 'TESTE_E2_8 correção de nota'));
    select * into c from pg_temp.chama('fechamento_prevalidar', jsonb_build_object('loja_id', v_l, 'competencia', v_comp2));
    v_res := v_res || jsonb_build_object('t', 'S03 mês anterior em revisão → seguinte bloqueado (sequencial)', 'ok', c.ok and c.r::text like '%"B03"%', 'd', coalesce(c.r::text, c.erro));

    perform pg_temp.root();
    raise exception 'ROLLBACK_TESTE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TESTE' then
      v_res := v_res || jsonb_build_object('t', 'ERRO no roteiro', 'ok', false, 'd', sqlerrm);
    end if;
  end;
  perform pg_temp.root();

  insert into pg_temp.resultado select x->>'t', (x->>'ok')::boolean, x->>'d' from jsonb_array_elements(v_res) x;
  select md5(coalesce(string_agg(loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by loja_id, insumo_id), ''))
    into v_snap1 from public.saldo_estoque where tenant_id = T;
  insert into pg_temp.resultado values ('Z01 tenant de testes intacto, nada de teste sobrou',
    v_snap0 = v_snap1
    and not exists (select 1 from public.insumos where tenant_id = T and nome like 'TESTE_E2_8%')
    and not exists (select 1 from public.fechamento_versoes where tenant_id = T and loja_id = v_l)   -- a loja de prova (Loja Teste 3) tem fechamento real de propósito
    and not exists (select 1 from public.estoque_marco_inicial where tenant_id = T and loja_id = v_l)
    and not exists (select 1 from public.permissoes_especiais where tenant_id = T and motivo = 'TESTE_E2_8')
    and to_regprocedure('public._teste_e2_8_falha()') is null, '');
end $$;

select teste, ok, detalhe from pg_temp.resultado order by teste;
