-- E2.6b · PARTE 2 · VALIDAÇÃO APÓS A INSTALAÇÃO (SOMENTE LEITURA)
-- Rodar depois de: (1) instalar a trava; (2) sql_avulso/e2_etapa6b_p2_testes.sql (B01–B09 = true);
-- (3) sql_avulso/e2_etapa6a_testes.sql (regressão 19/19).
with inst as (select instalada_em as t from public.implantacao_etapas where etapa = 'e2_6b_p2'),
sem_mov as (
  select s.* from public.saldo_estoque s, inst
   where s.atualizado_em > inst.t
     and exists (select 1 from public.fichas_tecnicas f where f.tenant_id = s.tenant_id and f.insumo_vinculado_id = s.insumo_id)
     and not exists (select 1 from public.entradas_estoque e where e.tenant_id = s.tenant_id and e.loja_id = s.loja_id and e.insumo_id = s.insumo_id and e.criado_em > inst.t)
     and not exists (select 1 from public.saidas_estoque x where x.tenant_id = s.tenant_id and x.loja_id = s.loja_id and x.insumo_id = s.insumo_id and x.criado_em > inst.t)
)
select '1 travas instaladas (esperado 2)' as item,
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) as valor
union all
select '2 controle de implantação',
       (select string_agg(etapa || ': instalada ' || coalesce(to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), '—')
                          || ' · validada ' || coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'não'), ' | ' order by etapa)
          from public.implantacao_etapas)
union all
select '3 testes registrados (último resultado da série A gravado no controle)',
       (select coalesce(detalhe->>'testes_ok', '?') || '/' || coalesce(detalhe->>'testes_total', '?') || ' em ' || coalesce(detalhe->>'testes_em', '?')
          from public.implantacao_etapas where etapa = 'e2_6b_p1')
union all
select '4 processado com custo alterado SEM movimentação desde a instalação (esperado 0)', count(*)::text from sem_mov
union all
select '5 exceções autorizadas usadas desde a instalação (informativo)',
       (select count(*)::text from public.auditoria, inst where entidade like '%.excecao_autorizada' and criado_em > inst.t)
union all
select '6 movimentos de estoque desde a instalação (entradas · saídas — operação normal continua)',
       (select count(*) from public.entradas_estoque, inst where criado_em > inst.t) || ' · ' ||
       (select count(*) from public.saidas_estoque, inst where criado_em > inst.t)
union all
select '7 rotinas agendadas desde a instalação (rodadas · sucesso)',
       coalesce((select string_agg(r.jobname || ' ' || r.rodadas || '·' || r.ok, ' | ' order by r.jobname)
                   from (select j.jobname, count(d.jobid) as rodadas, count(d.jobid) filter (where d.status = 'succeeded') as ok
                           from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > (select t from inst)
                          where j.jobname in ('custo-alerta-fila', 'custo-alerta-conferencia', 'custo-teorico-fila', 'custo-teorico-conferencia', 'recalc-custo-medio')
                          group by j.jobname) r), 'nenhuma')
union all
select '8 execuções de alerta com falha desde a instalação (esperado 0)',
       (select count(*)::text from public.custo_alerta_execucoes, inst where inicio > inst.t and falhas > 0)
order by 1;
