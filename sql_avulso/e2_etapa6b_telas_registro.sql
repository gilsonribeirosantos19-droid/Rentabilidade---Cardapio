-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2.6b · REGISTRO DE VALIDAÇÃO DAS TELAS (etapa 'e2_6b_telas') — APRESENTADO PARA REVISÃO
-- NÃO EXECUTAR sem autorização própria. Grava SÓ 1 linha na tabela técnica public.implantacao_etapas.
-- Não altera custo, saldo, preço de compra, ficha, movimentação, parâmetro nem rotina.
-- NÃO instala a Parte 2 (a trava continua sendo um arquivo separado, com autorização separada).
-- Ordem: T0 (leitura) → T1 (grava) → T2 (leitura). T3 = reversão, só se necessário.
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── T0 · PRÉ-VERIFICAÇÃO (somente leitura) ─────────────────────────────────────────────────
with pub as (select '2026-12-13 13:20:00-04'::timestamptz as t),
proc as (select distinct f.tenant_id, f.insumo_vinculado_id as insumo_id from public.fichas_tecnicas f where f.insumo_vinculado_id is not null),
sem_mov as (
  select s.* from public.saldo_estoque s join proc p on p.tenant_id = s.tenant_id and p.insumo_id = s.insumo_id, pub
   where s.atualizado_em > pub.t
     and not exists (select 1 from public.entradas_estoque e where e.tenant_id = s.tenant_id and e.loja_id = s.loja_id and e.insumo_id = s.insumo_id and e.criado_em > pub.t)
     and not exists (select 1 from public.saidas_estoque x where x.tenant_id = s.tenant_id and x.loja_id = s.loja_id and x.insumo_id = s.insumo_id and x.criado_em > pub.t)
)
select '1 parte 1 instalada e validada (esperado sim)' as item,
       case when exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_p1' and instalada_em is not null and validada_em is not null) then 'sim' else 'NÃO' end as valor
union all
select '2 registro das telas (esperado: não existe)',
       coalesce((select 'existe · validada ' || coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'não') from public.implantacao_etapas where etapa = 'e2_6b_telas'), 'não existe')
union all
select '3 trava da Parte 2 instalada? (esperado 0)',
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))
union all
select '4 processado com custo alterado sem movimentação desde a publicação (esperado 0)', count(*)::text from sem_mov
union all
select '5 execuções de alerta com falha desde a publicação (esperado 0)',
       (select count(*)::text from public.custo_alerta_execucoes, pub where inicio > pub.t and falhas > 0)
union all
select '6 pendências com erro na fila de alertas (esperado 0)', (select count(*)::text from public.custo_alerta_fila where tentativas > 0)
union all
select '7 triggers na tabela de controle (esperado 0)',
       (select count(*)::text from pg_trigger where tgrelid = 'public.implantacao_etapas'::regclass and not tgisinternal)
order by 1;

-- ── T1 · REGISTRO (GRAVA 1 linha — só com autorização) ─────────────────────────────────────
-- Idempotente: refaz todas as verificações; se já estiver validada, recusa sem alterar nada.
do $$
declare v_falta text[] := '{}'; v_n int; v_pub timestamptz := '2026-12-13 13:20:00-04';
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_p1' and instalada_em is not null and validada_em is not null) then
    v_falta := v_falta || 'parte 1 instalada e validada'::text;
  end if;
  if exists (select 1 from public.implantacao_etapas where etapa = 'e2_6b_telas' and validada_em is not null) then
    raise exception 'Telas da E2.6b JÁ estão registradas como validadas — nada foi alterado.';
  end if;
  if exists (select 1 from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) then
    v_falta := v_falta || 'Parte 2 NÃO pode estar instalada antes deste registro'::text;
  end if;
  if exists (select 1 from pg_trigger where tgrelid = 'public.implantacao_etapas'::regclass and not tgisinternal) then
    v_falta := v_falta || 'tabela de controle sem triggers'::text;
  end if;
  if exists (
    select 1 from public.saldo_estoque s
     where s.atualizado_em > v_pub
       and exists (select 1 from public.fichas_tecnicas f where f.tenant_id = s.tenant_id and f.insumo_vinculado_id = s.insumo_id)
       and not exists (select 1 from public.entradas_estoque e where e.tenant_id = s.tenant_id and e.loja_id = s.loja_id and e.insumo_id = s.insumo_id and e.criado_em > v_pub)
       and not exists (select 1 from public.saidas_estoque x where x.tenant_id = s.tenant_id and x.loja_id = s.loja_id and x.insumo_id = s.insumo_id and x.criado_em > v_pub)
  ) then
    v_falta := v_falta || 'nenhum processado com custo alterado sem movimentação desde a publicação (caminho antigo desativado)'::text;
  end if;
  if exists (select 1 from public.custo_alerta_execucoes where inicio > v_pub and falhas > 0) then
    v_falta := v_falta || 'nenhuma execução de alerta com falha desde a publicação'::text;
  end if;
  if exists (select 1 from public.custo_alerta_fila where tentativas > 0) then
    v_falta := v_falta || 'fila de alertas sem pendências com erro'::text;
  end if;
  if array_length(v_falta, 1) > 0 then
    raise exception 'Validação das telas NÃO registrada. Falta: %', array_to_string(v_falta, '; ');
  end if;

  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('e2_6b_telas', v_pub, now(), jsonb_build_object(
            'publicacao', 'main fd5782f em 13/12/2026 ~13:22 (Manaus)',
            'validada_por', 'dono (homologação visual "conferido" + conferência pós-publicação em 13/12/2026)',
            'testes', 'T1–T3 + T1b×T2b (tenant de testes): estoque e preço de compra intocados ao salvar ficha; vitest 236/236',
            'pos_publicacao', 'Parte 2 = 0; processado alterado sem movimentação = 0; rotinas fila 4/4; 0 falhas',
            'documento', 'E2_6B_TELAS.md'))
  on conflict (etapa) do update
     set instalada_em = excluded.instalada_em, validada_em = excluded.validada_em, detalhe = excluded.detalhe
   where public.implantacao_etapas.validada_em is null;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'Esperava gravar 1 linha, gravou %. Nada gravado.', v_n; end if;
  raise notice 'Telas da E2.6b VALIDADAS.';
end $$;

-- ── T2 · VALIDAÇÃO APÓS O REGISTRO (somente leitura) ───────────────────────────────────────
select etapa,
       instalada_em at time zone 'America/Manaus' as instalada,
       validada_em  at time zone 'America/Manaus' as validada,
       detalhe->>'validada_por' as validada_por,
       (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) as trava_p2_instalada
  from public.implantacao_etapas
 order by etapa;

-- ── T3 · REVERSÃO (só se necessário e com autorização) ─────────────────────────────────────
-- Apaga só a linha 'e2_6b_telas'. Recusa se a Parte 2 já estiver instalada (ela depende deste registro).
do $$
declare v_n int;
begin
  if exists (select 1 from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) then
    raise exception 'Parte 2 instalada — reverta a Parte 2 antes de desfazer o registro das telas.';
  end if;
  delete from public.implantacao_etapas where etapa = 'e2_6b_telas';
  get diagnostics v_n = row_count;
  raise notice 'Reversão: % linha(s) removida(s).', v_n;
end $$;
