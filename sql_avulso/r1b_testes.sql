-- ════════════════════════════════════════════════════════════════════════════════════════════
-- TESTES da R1 + R1b · cenários reais de recebimento (rodar DEPOIS de supabase/r1b_detalhes_conversao.sql)
-- NADA FICA GRAVADO: tudo no TENANT DE TESTES, cada teste desfaz o que fez ("ROLLBACK_TESTE").
-- Cenários: Nori (pacote 50 folhas), Amido de Milho (Maizena 1kg + Yoki 500g no MESMO insumo), bebida em
-- caixa (CX 12 com ICMS-ST rateado pelo Monitor), água em embalagens diferentes (FD 6 × CX 12), nota sem os
-- campos novos, alteração posterior do fator, reprocessamento, estorno, isolamento e preservação de saldo/custo.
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

-- cria fornecedor + vínculos + nota + itens. p_itens = [{cod, desc, un, qtd, vu, insumo, emb, fator, no_item, campos{...}}]
-- devolve {forn, nfe, itens:[{id, vinc}]} na mesma ordem
create or replace function pg_temp.nota(T uuid, p_loja uuid, MARCA text, p_itens jsonb) returns jsonb language plpgsql as $$
declare v_forn uuid; v_nfe uuid; v_v uuid; v_i uuid; e jsonb; k int := 0; v_out jsonb := '[]'::jsonb; v_tot numeric := 0;
        v_cnpj text := '99' || lpad((floor(random() * 1e12))::bigint::text, 12, '0');
        v_chave text := lpad((floor(random() * 1e15))::bigint::text, 44, '9');
begin
  insert into public.fornecedores (tenant_id, nome, cnpj) values (T, MARCA, v_cnpj) returning id into v_forn;
  for e in select * from jsonb_array_elements(p_itens) loop v_tot := v_tot + (e->>'qtd')::numeric * (e->>'vu')::numeric; end loop;
  insert into public.nfe_recebidas (tenant_id, loja_id, numero, serie, chave_acesso, cnpj_emitente, nome_emitente, data_emissao, valor_total, status)
  values (T, p_loja, '992', '1', v_chave, v_cnpj, MARCA, now(), v_tot, 'pronta') returning id into v_nfe;
  for e in select * from jsonb_array_elements(p_itens) loop
    k := k + 1;
    insert into public.insumo_fornecedores (tenant_id, fornecedor_id, insumo_id, codigo_fornecedor, embalagem_descricao, qtd_por_embalagem)
    values (T, v_forn, (e->>'insumo')::uuid, e->>'cod', e->>'emb', (e->>'fator')::numeric) returning id into v_v;
    insert into public.nfe_itens (nfe_id, tenant_id, n_item, descricao_nfe, codigo_item_fornecedor, quantidade, unidade_nfe, valor_unitario, valor_total, vinculacao_id,
                                  unidade_tributavel, quantidade_tributavel, gtin_comercial, gtin_tributavel, ncm, cfop, cest, dados_origem)
    values (v_nfe, T, k, MARCA || ' ' || (e->>'desc'), e->>'cod', (e->>'qtd')::numeric, e->>'un', (e->>'vu')::numeric,
            round((e->>'qtd')::numeric * (e->>'vu')::numeric, 2),
            case when coalesce((e->>'no_item')::boolean, true) then v_v end,
            e->'campos'->>'utrib', nullif(e->'campos'->>'qtrib', '')::numeric, e->'campos'->>'gtin', e->'campos'->>'gtin_trib',
            e->'campos'->>'ncm', e->'campos'->>'cfop', e->'campos'->>'cest',
            case when e ? 'campos' then jsonb_build_object('fonte', 'teste', 'item', e) end)
    returning id into v_i;
    v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_i, 'vinc', v_v));
  end loop;
  return jsonb_build_object('forn', v_forn, 'nfe', v_nfe, 'itens', v_out);
end $$;

do $$
declare
  T      constant uuid := '00000000-0000-0000-0000-000000000001';
  MARCA  constant text := 'TESTE_R1B';
  v_loja uuid; v_adm uuid; v_outro uuid;
  i_nori uuid; i_amido uuid; i_coca uuid; i_agua uuid;
  v_ok boolean; v_msg text; v_r jsonb; v_x jsonb; v_n int; v_n2 int; v_n3 int; v_q0 numeric; v_q numeric;
  c public.nfe_item_conversoes; c2 public.nfe_item_conversoes;
  v_snap_antes jsonb; v_snap_depois jsonb; v_acc jsonb := '[]'::jsonb;
begin
  select l.id into v_loja from public.lojas l where l.tenant_id = T order by l.id limit 1;
  select id into v_adm from public.usuarios where tenant_id = T and ativo and lower(coalesce(role, perfil)) = 'admin' limit 1;
  select id into v_outro from public.usuarios where tenant_id <> T and ativo limit 1;
  -- insumos do tenant de testes: usa os de nome parecido; se não houver, quaisquer 4 distintos
  select id into i_nori  from public.insumos where tenant_id = T and nome ilike '%nori%'  order by id limit 1;
  select id into i_amido from public.insumos where tenant_id = T and nome ilike '%amido%' and id is distinct from i_nori order by id limit 1;
  select id into i_coca  from public.insumos where tenant_id = T and (nome ilike '%coca%' or nome ilike '%refri%') and id is distinct from i_nori and id is distinct from i_amido order by id limit 1;
  select id into i_agua  from public.insumos where tenant_id = T and nome ilike '%agua%' and id is distinct from i_nori and id is distinct from i_amido and id is distinct from i_coca order by id limit 1;
  if i_nori  is null then select id into i_nori  from public.insumos where tenant_id = T and id not in (coalesce(i_amido, T), coalesce(i_coca, T), coalesce(i_agua, T)) order by id limit 1; end if;
  if i_amido is null then select id into i_amido from public.insumos where tenant_id = T and id not in (i_nori, coalesce(i_coca, T), coalesce(i_agua, T)) order by id limit 1; end if;
  if i_coca  is null then select id into i_coca  from public.insumos where tenant_id = T and id not in (i_nori, i_amido, coalesce(i_agua, T)) order by id limit 1; end if;
  if i_agua  is null then select id into i_agua  from public.insumos where tenant_id = T and id not in (i_nori, i_amido, i_coca) order by id limit 1; end if;
  if v_loja is null or v_adm is null or i_agua is null then
    insert into pg_temp.resultado values ('T00 preparação', false, 'tenant de testes sem loja, admin ou 4 insumos');
    return;
  end if;
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_antes
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('T00 preparação', true, format('loja %s · insumos nori/amido/coca/agua = %s / %s / %s / %s', v_loja, i_nori, i_amido, i_coca, i_agua));

  -- T01 · NORI pelo Portal, nota COM os campos novos: 10 PCT × 50 = 500 folhas; custo 89,90/50; detalhes fiéis
  begin
    perform pg_temp.sem_conferencia(T);
    select coalesce(sum(quantidade), 0) into v_q0 from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = i_nori;
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(jsonb_build_object('cod', 'NORI50', 'desc', 'ALGA NORI YAKI 50 FOLHAS', 'un', 'PCT', 'qtd', 10, 'vu', 89.90,
             'insumo', i_nori, 'emb', 'PCT 50 FOLHAS', 'fator', 50,
             'campos', jsonb_build_object('utrib', 'UN', 'qtrib', 500, 'gtin', '7896543210982', 'gtin_trib', '17896543210989', 'ncm', '12122100', 'cfop', '5102', 'cest', '1700100'))));
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select * into c from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->0->>'id')::uuid;
    select coalesce(sum(quantidade), 0) into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = i_nori;
    v_ok := c.qtd_estoque = 500 and c.custo_unitario = round(89.90 / 50, 6) and c.fator = 50 and c.embalagem_descricao = 'PCT 50 FOLHAS'
        and c.detalhes->'produto'->>'gtin_comercial' = '7896543210982' and c.detalhes->'produto'->>'ncm' = '12122100'
        and (c.detalhes->'produto'->>'quantidade_tributavel')::numeric = 500 and c.detalhes->'vinculo'->>'id' = v_x->'itens'->0->>'vinc'
        and (c.detalhes->'quantidades'->>'qtd_estoque')::numeric = 500 and c.detalhes->'custo'->>'rateio_aplicado' = 'false'
        and v_q - v_q0 = 500
        and exists (select 1 from public.entradas_estoque e where e.id = c.entrada_id and e.quantidade = 500 and e.custo_unitario = c.custo_unitario);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T01 Nori (Portal, com campos novos)', v_ok,
      format('qtd %s · custo %s · fator %s · gtin %s · ncm %s · saldo +%s', c.qtd_estoque, c.custo_unitario, c.fator, c.detalhes->'produto'->>'gtin_comercial', c.detalhes->'produto'->>'ncm', v_q - v_q0)));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T01 Nori (Portal, com campos novos)', false, sqlerrm)); end if;
  end;

  -- T02 · nota SEM os campos novos (como as antigas): recebe igual, detalhes com produto vazio
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(jsonb_build_object('cod', 'NORI-ANTIGA', 'desc', 'ALGA NORI 50 FLS', 'un', 'PCT', 'qtd', 2, 'vu', 90, 'insumo', i_nori, 'emb', 'PCT 50', 'fator', 50)));
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select * into c from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->0->>'id')::uuid;
    v_ok := c.qtd_estoque = 100 and c.detalhes is not null and c.detalhes->'produto'->>'gtin_comercial' is null and c.detalhes->'produto'->>'ncm' is null;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T02 nota sem campos novos entra igual', v_ok, format('qtd %s · gtin %s · ncm %s', c.qtd_estoque, coalesce(c.detalhes->'produto'->>'gtin_comercial', 'vazio'), coalesce(c.detalhes->'produto'->>'ncm', 'vazio'))));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T02 nota sem campos novos entra igual', false, sqlerrm)); end if;
  end;

  -- T03 · AMIDO DE MILHO: Maizena 1kg (12 un) + Yoki 500g (10 un) no MESMO insumo → 12 kg + 5 kg = 17 kg; produtos distintos preservados
  begin
    perform pg_temp.sem_conferencia(T);
    select coalesce(sum(quantidade), 0) into v_q0 from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = i_amido;
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(
      jsonb_build_object('cod', 'MZ1', 'desc', 'AMIDO DE MILHO MAIZENA 1KG', 'un', 'UN', 'qtd', 12, 'vu', 14.90, 'insumo', i_amido, 'emb', 'UN 1KG', 'fator', 1, 'campos', jsonb_build_object('ncm', '11081200', 'utrib', 'UN', 'qtrib', 12)),
      jsonb_build_object('cod', 'YK5', 'desc', 'AMIDO MILHO YOKI 500G', 'un', 'UN', 'qtd', 10, 'vu', 6.50, 'insumo', i_amido, 'emb', 'UN 500G', 'fator', 0.5, 'no_item', false, 'campos', jsonb_build_object('ncm', '11081200'))));
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select * into c  from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->0->>'id')::uuid;
    select * into c2 from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->1->>'id')::uuid;
    select coalesce(sum(quantidade), 0) into v_q from public.saldo_estoque where tenant_id = T and loja_id = v_loja and insumo_id = i_amido;
    v_ok := c.insumo_id = i_amido and c2.insumo_id = i_amido and c.qtd_estoque = 12 and c2.qtd_estoque = 5
        and c.custo_unitario = 14.9 and c2.custo_unitario = 13 and c.regra_vinculo = 'vinculo_do_item' and c2.regra_vinculo = 'fornecedor_codigo'
        and c.descricao_nfe like '%MAIZENA%' and c2.descricao_nfe like '%YOKI%' and v_q - v_q0 = 17;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T03 Amido de Milho: 2 produtos equivalentes, 1 insumo', v_ok,
      format('Maizena %s kg a %s · Yoki %s kg a %s · saldo +%s kg · regras %s / %s', c.qtd_estoque, c.custo_unitario, c2.qtd_estoque, c2.custo_unitario, v_q - v_q0, c.regra_vinculo, c2.regra_vinculo)));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T03 Amido de Milho: 2 produtos equivalentes, 1 insumo', false, sqlerrm)); end if;
  end;

  -- T04 · BEBIDA EM CAIXA pelo MONITOR (como a tela envia): CX 12, ST destacado → rateio 1,1 registrado nos componentes do custo
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(jsonb_build_object('cod', '1020', 'desc', 'REFRI COCA-COLA LATA 350ML CX 12', 'un', 'CX', 'qtd', 20, 'vu', 39.81,
             'insumo', i_coca, 'emb', 'CX 12', 'fator', 12, 'campos', jsonb_build_object('utrib', 'UN', 'qtrib', 240, 'gtin', '7894900011517', 'ncm', '22021000', 'cfop', '5405', 'cest', '0300700'))));
    perform pg_temp.como(v_adm);
    v_r := public.registrar_entrada_estoque(jsonb_build_object('tenant_id', T, 'insumo_id', i_coca, 'loja_id', v_loja,
             'fornecedor_id', v_x->>'forn', 'fornecedor_nome', MARCA, 'origem', 'nfe', 'documento_ref', '992/1',
             'quantidade', 240, 'unidade_compra', 'CX', 'fator_conversao', 12, 'custo_unitario', round(39.81 * 1.1 / 12, 6), 'tipo', 'nfe',
             'nfe_numero', '992/1', 'observacao', 'NF-e 992/1 ' || MARCA, 'responsavel', MARCA,
             'rastreio', jsonb_build_object('nfe_id', v_x->>'nfe', 'nfe_item_id', v_x->'itens'->0->>'id', 'vinculo_id', v_x->'itens'->0->>'vinc',
               'regra_vinculo', 'vinculo_do_item', 'embalagem_descricao', 'CX 12', 'codigo_fornecedor', '1020', 'descricao_nfe', 'REFRI COCA-COLA LATA 350ML CX 12',
               'unidade_nfe', 'CX', 'qtd_nota', 20, 'qtd_recebida', null, 'valor_unitario_nota', 39.81, 'fator', 12, 'fator_custo_nota', 1.1, 'origem', 'monitor',
               'detalhes', jsonb_build_object(
                 'produto', jsonb_build_object('codigo', '1020', 'gtin_comercial', '7894900011517', 'ncm', '22021000', 'unidade_tributavel', 'UN', 'quantidade_tributavel', 240),
                 'vinculo', jsonb_build_object('id', v_x->'itens'->0->>'vinc', 'insumo_id', i_coca, 'embalagem_descricao', 'CX 12', 'qtd_por_embalagem', 12),
                 'custo', jsonb_build_object('valor_unitario_nota', 39.81, 'valor_total_item', 796.2, 'fator_nota', 1.1, 'rateio_aplicado', true,
                   'soma_produtos_nota', 796.2, 'total_nota', 875.82, 'fator_conversao', 12, 'custo_unitario', round(39.81 * 1.1 / 12, 6)),
                 'quantidades', jsonb_build_object('qtd_nota', 20, 'qtd_recebida', null, 'qtd_usada', 20, 'qtd_estoque', 240)))));
    perform set_config('role', 'postgres', true);
    select * into c from public.nfe_item_conversoes where entrada_id = (v_r->>'entrada_id')::uuid;
    v_ok := c.origem = 'monitor' and c.qtd_estoque = 240 and c.fator = 12 and c.fator_custo_nota = 1.1
        and (c.detalhes->'custo'->>'rateio_aplicado')::boolean and (c.detalhes->'custo'->>'total_nota')::numeric = 875.82
        and (c.detalhes->'custo'->>'custo_unitario')::numeric = c.custo_unitario
        and exists (select 1 from public.entradas_estoque e where e.id = c.entrada_id and e.quantidade = c.qtd_estoque and e.custo_unitario = c.custo_unitario);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T04 bebida em caixa pelo Monitor (rateio registrado)', v_ok,
      format('qtd %s latas · custo %s · rateio %s · total nota %s', c.qtd_estoque, c.custo_unitario, c.fator_custo_nota, c.detalhes->'custo'->>'total_nota')));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T04 bebida em caixa pelo Monitor (rateio registrado)', false, sqlerrm)); end if;
  end;

  -- T05 · ÁGUA em embalagens diferentes do mesmo insumo (FD 6 e CX 12) → cada registro com a SUA embalagem/fator
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(
      jsonb_build_object('cod', 'AG6',  'desc', 'AGUA MINERAL 500ML FD 6',  'un', 'FD', 'qtd', 5, 'vu', 9,  'insumo', i_agua, 'emb', 'FD 6',  'fator', 6),
      jsonb_build_object('cod', 'AG12', 'desc', 'AGUA MINERAL 500ML CX 12', 'un', 'CX', 'qtd', 2, 'vu', 17, 'insumo', i_agua, 'emb', 'CX 12', 'fator', 12)));
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select * into c  from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->0->>'id')::uuid;
    select * into c2 from public.nfe_item_conversoes where nfe_item_id = (v_x->'itens'->1->>'id')::uuid;
    v_ok := c.fator = 6 and c2.fator = 12 and c.qtd_estoque = 30 and c2.qtd_estoque = 24 and c.embalagem_descricao = 'FD 6' and c2.embalagem_descricao = 'CX 12'
        and c.custo_unitario = 1.5 and round(c2.custo_unitario, 6) = round(17.0 / 12, 6);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T05 mesmo insumo, embalagens diferentes', v_ok,
      format('FD 6: %s un a %s · CX 12: %s un a %s', c.qtd_estoque, c.custo_unitario, c2.qtd_estoque, c2.custo_unitario)));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T05 mesmo insumo, embalagens diferentes', false, sqlerrm)); end if;
  end;

  -- T06 · alteração POSTERIOR do fator/embalagem no cadastro → o registro já feito NÃO muda
  -- T07 · reprocessamento: chamar o recebimento de novo não duplica entrada nem registro
  -- T09 · estorno → registro fica, com marca e com os detalhes intactos
  -- T08 · reprocessamento dos itens da nota (apagar/regravar itens) → registro fica (só perde a ligação ao item)
  -- T10 · registro (com detalhes) não pode ser editado; outra empresa não enxerga
  begin
    perform pg_temp.sem_conferencia(T);
    v_x := pg_temp.nota(T, v_loja, MARCA, jsonb_build_array(jsonb_build_object('cod', 'NORI50', 'desc', 'ALGA NORI YAKI 50 FOLHAS', 'un', 'PCT', 'qtd', 4, 'vu', 88, 'insumo', i_nori, 'emb', 'PCT 50 FOLHAS', 'fator', 50,
             'campos', jsonb_build_object('gtin', '7896543210982'))));
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select * into c from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid;

    -- T06
    update public.insumo_fornecedores set qtd_por_embalagem = 100, embalagem_descricao = 'PCT 100 FOLHAS' where id = (v_x->'itens'->0->>'vinc')::uuid;
    select * into c2 from public.nfe_item_conversoes where id = c.id;
    v_ok := c2.fator = 50 and c2.embalagem_descricao = 'PCT 50 FOLHAS' and (c2.detalhes->'vinculo'->>'qtd_por_embalagem')::numeric = 50 and c2.qtd_estoque = 200;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T06 mudar o fator depois não altera o histórico', v_ok,
      format('cadastro agora 100 · registro continua fator %s, %s, foto do vínculo %s', c2.fator, c2.embalagem_descricao, c2.detalhes->'vinculo'->>'qtd_por_embalagem')));

    -- T07
    perform pg_temp.como(v_adm);
    v_r := public.processar_recebimento_nfe((v_x->>'nfe')::uuid, '{}'::jsonb, true, MARCA);
    perform set_config('role', 'postgres', true);
    select count(*) into v_n  from public.nfe_item_conversoes where nfe_id = (v_x->>'nfe')::uuid;
    select count(*) into v_n2 from public.entradas_estoque where tenant_id = T and chave_acesso = (select chave_acesso from public.nfe_recebidas where id = (v_x->>'nfe')::uuid);
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T07 reprocessar o recebimento não duplica', v_n = 1 and v_n2 = 1 and v_r->>'msg' = 'ja_no_estoque',
      format('resposta %s · registros %s (esp. 1) · entradas %s (esp. 1)', v_r->>'msg', v_n, v_n2)));

    -- T09
    perform pg_temp.como(v_adm);
    v_r := public.estornar_nfe((v_x->>'nfe')::uuid);
    perform set_config('role', 'postgres', true);
    select * into c2 from public.nfe_item_conversoes where id = c.id;
    select count(*) into v_n from public.entradas_estoque where id = c.entrada_id;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T09 estorno mantém registro + detalhes', c2.estornado_em is not null and v_n = 0 and c2.detalhes is not null and c2.qtd_estoque = 200,
      format('marcado %s · entrada restante %s (esp. 0) · detalhes %s', c2.estornado_em is not null, v_n, case when c2.detalhes is not null then 'intactos' else 'PERDIDOS' end)));

    -- T08 (o reprocessamento da Focus apaga e regrava os itens da nota)
    delete from public.nfe_itens where nfe_id = (v_x->>'nfe')::uuid;
    select * into c2 from public.nfe_item_conversoes where id = c.id;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T08 regravar itens da nota não apaga o histórico', c2.id is not null and c2.nfe_item_id is null and c2.nfe_id = (v_x->>'nfe')::uuid and c2.detalhes->'produto'->>'gtin_comercial' = '7896543210982',
      format('registro %s · ligação ao item %s · nota %s · gtin guardado %s', case when c2.id is null then 'SUMIU' else 'preservado' end, coalesce(c2.nfe_item_id::text, 'desfeita'), case when c2.nfe_id is not null then 'mantida' else 'perdida' end, c2.detalhes->'produto'->>'gtin_comercial')));

    -- T10
    v_ok := false; v_msg := '';
    begin
      update public.nfe_item_conversoes set detalhes = '{}'::jsonb where id = c.id;
      v_msg := 'edição de detalhes NÃO recusada';
    exception when others then v_ok := sqlerrm like '%somente-anexar%'; v_msg := 'edição recusada';
    end;
    if v_outro is not null then
      perform pg_temp.como(v_outro);
      select count(*) into v_n from public.nfe_item_conversoes where tenant_id = T;
      perform set_config('role', 'postgres', true);
      v_ok := v_ok and v_n = 0; v_msg := v_msg || format(' · outra empresa vê %s linhas (esp. 0)', v_n);
    end if;
    v_acc := v_acc || jsonb_build_array(jsonb_build_array('T10 somente-anexar + isolamento', v_ok, v_msg));
    raise exception 'ROLLBACK_TESTE';
  exception when others then if sqlerrm <> 'ROLLBACK_TESTE' then perform set_config('role', 'postgres', true); v_acc := v_acc || jsonb_build_array(jsonb_build_array('T06–T10', false, sqlerrm)); end if;
  end;

  insert into pg_temp.resultado select e->>0, (e->>1)::boolean, e->>2 from jsonb_array_elements(v_acc) e;

  -- Z · nada sobrou
  perform set_config('role', 'postgres', true);
  select jsonb_agg(to_jsonb(s) order by s.loja_id, s.insumo_id) into v_snap_depois
    from (select loja_id, insumo_id, quantidade, custo_medio from public.saldo_estoque where tenant_id = T) s;
  insert into pg_temp.resultado values ('Z01 saldos idênticos aos de antes', v_snap_antes is not distinct from v_snap_depois, 'comparação completa do saldo do tenant de testes');
  select count(*) into v_n  from public.entradas_estoque where tenant_id = T and (responsavel = MARCA or observacao like '%' || MARCA || '%');
  select count(*) into v_n2 from public.nfe_recebidas where tenant_id = T and nome_emitente = MARCA;
  select count(*) into v_n3 from public.nfe_item_conversoes where tenant_id = T and descricao_nfe like MARCA || '%';
  insert into pg_temp.resultado values ('Z02 nenhum lançamento de teste sobrou', v_n = 0 and v_n2 = 0 and v_n3 = 0,
    format('entradas %s · notas %s · registros de conversão %s', v_n, v_n2, v_n3));
end $$;

select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe
  from pg_temp.resultado order by teste;
