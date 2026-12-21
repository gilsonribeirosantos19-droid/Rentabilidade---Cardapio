-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2.8 · PARTE 1A — CORREÇÃO 1 (20/12/2026) · troca SÓ 3 funções: fechar, reabrir, desistir da revisão
--  (1) a autorização interna 'aiko.fechamento' é desligada ao terminar — no sucesso E no erro
--  (2) desistir da revisão: recusa se houve QUALQUER inclusão, alteração ou exclusão relevante no mês:
--      (a) movimento no razão ou na auditoria desta loja desde a reabertura (agora "no mesmo instante ou depois")
--      (b) inventário final diferente do usado na versão
--      (c) recálculo do mês diferente da fotografia guardada (insumo a insumo, todos os campos)
-- Não mexe em tabela, dado, saldo, custo, movimento, permissão, marco ou fechamento.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $correcao$
declare
  v_s0 text; v_s1 text; v_m0 text; v_m1 text;
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_8_p1a') then
    raise exception 'PARADO: E2.8 Parte 1A não está instalada. Nada foi alterado.';
  end if;
  if exists (select 1 from public.implantacao_etapas where etapa = 'e2_8_p1a_correcao1') then
    raise exception 'PARADO: correção 1 já aplicada. Nada foi alterado.';
  end if;
  if exists (select 1 from public.estoque_marco_inicial) or exists (select 1 from public.fechamento_versoes) then
    raise exception 'PARADO: já existe marco ou versão de fechamento — revisar antes de trocar as funções. Nada foi alterado.';
  end if;
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_s0 from public.saldo_estoque;
  select concat_ws('|', (select count(*) from public.entradas_estoque), (select count(*) from public.saidas_estoque),
                        (select count(*) from public.inventario_itens), (select count(*) from public.fechamento_custo),
                        (select count(*) from public.permissoes_especiais))
    into v_m0;

  -- ── FECHAR ─────────────────────────────────────────────────────────────────────────────
  create or replace function public.fechamento_fechar(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v_pre jsonb; v_nb int; v_na int; v_inv uuid; v_cont date;
    v_prev text; v_base uuid; v_marco uuid; v_rev public.fechamento_versoes; v_num int; v_id uuid;
    t record; a record; v_fat numeric; v_de date; v_ate date;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('fechar_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Fechar competência" nesta loja. Nada foi gravado.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));

    -- VALIDAÇÃO NOVAMENTE NA CONFIRMAÇÃO (o que a tela mostrou pode ter mudado)
    v_pre := public._fechamento_prevalidar(v_t, v_l, v_comp);
    select count(*) filter (where x->>'nivel' = 'BLOQUEIO'), count(*) filter (where x->>'nivel' = 'ALERTA')
      into v_nb, v_na from jsonb_array_elements(v_pre) x;
    if v_nb > 0 then
      raise exception 'Fechamento bloqueado (%): %. Nada foi gravado.', v_nb,
        (select string_agg(x->>'codigo' || ' ' || (x->>'mensagem'), ' | ') from jsonb_array_elements(v_pre) x where x->>'nivel' = 'BLOQUEIO');
    end if;
    if v_na > 0 and coalesce((p->>'ciencia_alertas')::boolean, false) is not true then
      raise exception 'Há % alerta(s) — confirme a ciência para fechar: %. Nada foi gravado.', v_na,
        (select string_agg(x->>'codigo' || ' ' || (x->>'mensagem'), ' | ') from jsonb_array_elements(v_pre) x where x->>'nivel' = 'ALERTA');
    end if;

    v_de := to_date(v_comp || '-01', 'YYYY-MM-DD');
    v_ate := (v_de + interval '1 month' - interval '1 day')::date;
    v_prev := to_char(v_de - interval '1 month', 'YYYY-MM');
    v_inv := public._fechamento_inventario_final(v_t, v_l, v_comp);
    select i.data_final::date into v_cont from public.inventarios i where i.id = v_inv;
    select v.id into v_base from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_prev and v.status = 'vigente';
    if v_base is null then
      select m.id into v_marco from public.estoque_marco_inicial m
       where m.tenant_id = v_t and m.loja_id = v_l and m.situacao = 'vigente' and m.primeira_competencia = v_comp;
    end if;
    select * into v_rev from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_comp and v.status = 'em_revisao';
    select coalesce(max(v.numero), 0) + 1 into v_num from public.fechamento_versoes v
     where v.tenant_id = v_t and v.loja_id = v_l and v.competencia = v_comp;
    select coalesce(sum(coalesce(r.faturado, 0)), 0) into v_fat from public.recebimento_vendas r
     where r.tenant_id = v_t and r.loja_id = v_l and r.status = 'processado' and r.data between v_de and v_ate;

    begin
      perform set_config('aiko.fechamento', '1', true);
      if v_rev.id is not null then
        update public.fechamento_versoes set status = 'substituida' where id = v_rev.id;
      end if;

      insert into public.fechamento_versoes (tenant_id, loja_id, competencia, numero, status, origem, metodologia,
          base_ei, base_ei_ref, inventario_final_id, data_contagem,
          estoque_inicial, compras, entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento,
          itens, prevalidacao, ciencia_alertas, motivo, versao_anterior_id, fechado_por, fechado_por_id)
      values (v_t, v_l, v_comp, v_num, 'vigente', 'versionado', 'e2_8_p1a/2026-12-17',
          case when v_base is not null then 'versao_anterior' else 'marco' end, coalesce(v_base, v_marco), v_inv, v_cont,
          0, 0, 0, 0, 0, 0, 0, 0, v_fat, 0, v_pre, v_na > 0, nullif(btrim(p->>'motivo'), ''), v_rev.id,
          v_ex->>'nome', nullif(v_ex->>'id', '')::uuid)
      returning id into v_id;

      insert into public.fechamento_versao_itens
      select v_id, v_t, v_l, c.* from public._fechamento_calcular(v_t, v_l, v_comp, v_inv) c;

      select count(*) as n, coalesce(sum(ei_valor), 0) as ei, coalesce(sum(compras_valor), 0) as co, coalesce(sum(entt_valor), 0) as et,
             coalesce(sum(sait_valor), 0) as st, coalesce(sum(consumo_valor), 0) as cs, coalesce(sum(perdas_valor), 0) as pe,
             coalesce(sum(ef_valor), 0) as ef, coalesce(sum(cmv_valor), 0) as cmv
        into t from public.fechamento_versao_itens where versao_id = v_id;

      -- CONCILIAÇÃO independente (somas diretas nas tabelas de movimento) × soma dos itens
      select coalesce(sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where coalesce(e.tipo, '') not in ('transferencia', 'ajuste')), 0) as co,
             coalesce(sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) filter (where e.tipo = 'transferencia'), 0) as et
        into a
        from public.entradas_estoque e join public.insumos s on s.id = e.insumo_id and coalesce(s.participa_cmv, '') <> 'nao'
       where e.tenant_id = v_t and e.loja_id = v_l and (e.criado_em at time zone 'America/Manaus')::date between v_de and v_ate;
      if abs(a.co - t.co) > 0.01 or abs(a.et - t.et) > 0.01
         or abs((t.ei + t.co + t.et - t.st - t.ef) - t.cmv) > 0.01 then
        raise exception 'Conciliação falhou (itens × totais): compras % × %, transf. % × %, CMV % × %. Nada foi gravado.',
          round(t.co, 2), round(a.co, 2), round(t.et, 2), round(a.et, 2), round(t.ei + t.co + t.et - t.st - t.ef, 2), round(t.cmv, 2);
      end if;

      update public.fechamento_versoes
         set estoque_inicial = t.ei, compras = t.co, entradas_transferencia = t.et, saidas_transferencia = t.st,
             consumo = t.cs, perdas = t.pe, estoque_final = t.ef, cmv = t.cmv, itens = t.n
       where id = v_id;

      -- cabeçalho VIGENTE (mantém as travas de mês fechado e a tela atual funcionando)
      insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao, estoque_inicial, compras,
          entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento, fechado_por)
      values (v_t, v_l, v_comp, 'fechado', t.ei, t.co, t.et, t.st, t.cs, t.pe, t.ef, t.cmv, v_fat, nullif(v_ex->>'id', '')::uuid)
      on conflict (tenant_id, loja_id, competencia) do update
         set situacao = 'fechado', estoque_inicial = excluded.estoque_inicial, compras = excluded.compras,
             entradas_transferencia = excluded.entradas_transferencia, saidas_transferencia = excluded.saidas_transferencia,
             consumo = excluded.consumo, perdas = excluded.perdas, estoque_final = excluded.estoque_final,
             cmv = excluded.cmv, faturamento = excluded.faturamento, fechado_por = excluded.fechado_por;
    exception when others then
      perform set_config('aiko.fechamento', '', true);   -- erro: desliga a autorização antes de devolver o erro
      raise;
    end;
    perform set_config('aiko.fechamento', '', true);     -- sucesso: desliga a autorização

    return jsonb_build_object('ok', true, 'versao_id', v_id, 'numero', v_num, 'competencia', v_comp,
      'estoque_inicial', round(t.ei, 2), 'compras', round(t.co, 2), 'estoque_final', round(t.ef, 2), 'cmv', round(t.cmv, 2),
      'faturamento', round(v_fat, 2), 'itens', t.n, 'alertas', v_na, 'canal', v_ex->>'canal');
  end $fn$;
  revoke all on function public.fechamento_fechar(jsonb) from public, anon;
  grant execute on function public.fechamento_fechar(jsonb) to authenticated;

  -- ── REABRIR ────────────────────────────────────────────────────────────────────────────
  create or replace function public.fechamento_reabrir(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v_mot text := nullif(btrim(p->>'motivo'), ''); v public.fechamento_versoes; v_prox text;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('reabrir_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Reabrir competência" nesta loja. Nada foi alterado.';
    end if;
    if v_mot is null or length(v_mot) < 10 then raise exception 'Informe o motivo da reabertura (mínimo 10 caracteres).'; end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));
    select * into v from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia = v_comp and x.status = 'vigente';
    if v.id is null then raise exception 'Este mês não está fechado nesta loja.'; end if;
    select min(x.competencia) into v_prox from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia > v_comp and x.status in ('vigente', 'em_revisao');
    if v_prox is not null then
      raise exception 'Reabertura é sequencial: reabra antes o mês %.', v_prox;
    end if;
    begin
      perform set_config('aiko.fechamento', '1', true);
      update public.fechamento_versoes
         set status = 'em_revisao', reaberto_por = v_ex->>'nome', reaberto_por_id = nullif(v_ex->>'id', '')::uuid,
             reaberto_em = clock_timestamp(), motivo_reabertura = v_mot   -- instante real (não o início da transação)
       where id = v.id;
      delete from public.fechamento_custo where tenant_id = v_t and loja_id = v_l and competencia = v_comp;
    exception when others then
      perform set_config('aiko.fechamento', '', true);
      raise;
    end;
    perform set_config('aiko.fechamento', '', true);
    return jsonb_build_object('ok', true, 'versao_id', v.id, 'numero', v.numero, 'status', 'em_revisao');
  end $fn$;
  revoke all on function public.fechamento_reabrir(jsonb) from public, anon;
  grant execute on function public.fechamento_reabrir(jsonb) to authenticated;

  -- ── DESISTIR DA REVISÃO: só se NADA relevante do mês mudou desde a reabertura ────────────
  create or replace function public.fechamento_desistir_revisao(p jsonb)
  returns jsonb language plpgsql security definer set search_path = public as $fn$
  declare
    v_ex jsonb := public._fechamento_executor();
    v_t uuid; v_l uuid := nullif(p->>'loja_id', '')::uuid; v_comp text := p->>'competencia';
    v public.fechamento_versoes; v_n int; v_inv uuid;
  begin
    v_t := public._fechamento_alvo(p, v_ex);
    if v_ex->>'canal' = 'app' and not public.tem_permissao_especial('reabrir_competencia', v_l) then
      raise exception 'Você não tem a permissão especial "Reabrir competência" nesta loja.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('fechamento:' || v_t || ':' || v_l || ':' || coalesce(v_comp, ''), 0));
    select * into v from public.fechamento_versoes x
     where x.tenant_id = v_t and x.loja_id = v_l and x.competencia = v_comp and x.status = 'em_revisao';
    if v.id is null then raise exception 'Não há revisão aberta neste mês.'; end if;

    -- (a) movimento/inventário desta loja registrado no instante da reabertura ou depois
    select (select count(*) from public.auditoria a where a.tenant_id = v_t and a.criado_em >= v.reaberto_em
              and a.entidade in ('entradas_estoque', 'saidas_estoque', 'inventario_itens', 'inventarios')
              and coalesce(a.dados->'new'->>'loja_id', a.dados->'old'->>'loja_id') = v_l::text)
         + (select count(*) from public.estoque_razao z where z.tenant_id = v_t and z.loja_id = v_l and z.registrado_em >= v.reaberto_em)
      into v_n;
    if v_n > 0 then
      raise exception 'Houve % alteração(ões) nesta loja desde a reabertura — feche novamente (gera nova versão).', v_n;
    end if;
    -- (b) o inventário final do mês tem de ser o mesmo da versão
    v_inv := public._fechamento_inventario_final(v_t, v_l, v_comp);
    if v_inv is distinct from v.inventario_final_id then
      raise exception 'O inventário final do mês mudou desde a reabertura — feche novamente (gera nova versão).';
    end if;
    -- (c) recálculo do mês = fotografia guardada (qualquer inclusão, alteração ou exclusão que mude números aparece aqui)
    select count(*) into v_n from (
      (select x.insumo_id, x.ei_qtd, x.ei_valor, x.compras_qtd, x.compras_valor, x.entt_qtd, x.entt_valor, x.sait_qtd, x.sait_valor,
              x.consumo_qtd, x.consumo_valor, x.perdas_qtd, x.perdas_valor, x.ef_qtd, x.ef_custo, x.ef_valor, x.ef_pos_contagem_qtd, x.cmv_valor
         from public.fechamento_versao_itens x where x.versao_id = v.id
       except
       select * from public._fechamento_calcular(v_t, v_l, v_comp, v_inv))
      union all
      (select * from public._fechamento_calcular(v_t, v_l, v_comp, v_inv)
       except
       select x.insumo_id, x.ei_qtd, x.ei_valor, x.compras_qtd, x.compras_valor, x.entt_qtd, x.entt_valor, x.sait_qtd, x.sait_valor,
              x.consumo_qtd, x.consumo_valor, x.perdas_qtd, x.perdas_valor, x.ef_qtd, x.ef_custo, x.ef_valor, x.ef_pos_contagem_qtd, x.cmv_valor
         from public.fechamento_versao_itens x where x.versao_id = v.id)
    ) d;
    if v_n > 0 then
      raise exception 'Os números do mês mudaram desde a reabertura (% diferença(s) insumo a insumo) — feche novamente (gera nova versão).', v_n;
    end if;

    begin
      perform set_config('aiko.fechamento', '1', true);
      update public.fechamento_versoes set status = 'vigente' where id = v.id;
      insert into public.fechamento_custo (tenant_id, loja_id, competencia, situacao, estoque_inicial, compras,
          entradas_transferencia, saidas_transferencia, consumo, perdas, estoque_final, cmv, faturamento, fechado_por)
      values (v_t, v_l, v_comp, 'fechado', v.estoque_inicial, v.compras, v.entradas_transferencia, v.saidas_transferencia,
          v.consumo, v.perdas, v.estoque_final, v.cmv, v.faturamento, v.fechado_por_id)
      on conflict (tenant_id, loja_id, competencia) do update
         set situacao = 'fechado', estoque_inicial = excluded.estoque_inicial, compras = excluded.compras,
             entradas_transferencia = excluded.entradas_transferencia, saidas_transferencia = excluded.saidas_transferencia,
             consumo = excluded.consumo, perdas = excluded.perdas, estoque_final = excluded.estoque_final,
             cmv = excluded.cmv, faturamento = excluded.faturamento, fechado_por = excluded.fechado_por;
    exception when others then
      perform set_config('aiko.fechamento', '', true);
      raise;
    end;
    perform set_config('aiko.fechamento', '', true);
    return jsonb_build_object('ok', true, 'versao_id', v.id, 'numero', v.numero, 'status', 'vigente');
  end $fn$;
  revoke all on function public.fechamento_desistir_revisao(jsonb) from public, anon;
  grant execute on function public.fechamento_desistir_revisao(jsonb) to authenticated;

  -- ── CONFERÊNCIA + REGISTRO ─────────────────────────────────────────────────────────────
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_s1 from public.saldo_estoque;
  if v_s0 is distinct from v_s1 then raise exception 'PARADO: saldos/custos mudaram durante a correção. Nada foi alterado.'; end if;
  select concat_ws('|', (select count(*) from public.entradas_estoque), (select count(*) from public.saidas_estoque),
                        (select count(*) from public.inventario_itens), (select count(*) from public.fechamento_custo),
                        (select count(*) from public.permissoes_especiais))
    into v_m1;
  if v_m0 is distinct from v_m1 then raise exception 'PARADO: movimentos/inventários/fechamentos/permissões mudaram durante a correção (% → %). Nada foi alterado.', v_m0, v_m1; end if;
  if exists (select 1 from public.estoque_marco_inicial) or exists (select 1 from public.fechamento_versoes) then
    raise exception 'PARADO: a correção não pode registrar marco nem versão. Nada foi alterado.';
  end if;

  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('e2_8_p1a_correcao1', now(), null, jsonb_build_object(
    'arquivo', 'supabase/e2_8_p1a_correcao1.sql',
    'funcoes', jsonb_build_array('fechamento_fechar', 'fechamento_reabrir', 'fechamento_desistir_revisao'),
    'motivo', 'testes 20/12: I02 (autorização interna não desligada) e R05 (desistir aceitou movimento no mesmo instante); desistir agora também compara o recálculo com a fotografia'));
end $correcao$;
