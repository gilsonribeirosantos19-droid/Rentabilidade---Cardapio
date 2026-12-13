-- E2.6b · CONFERÊNCIA PÓS-PUBLICAÇÃO DAS TELAS (SOMENTE LEITURA)
-- publicação em produção: main fd5782f, 13/12/2026 ~13:22 (Manaus)
with pub as (select '2026-12-13 13:20:00-04'::timestamptz as t),
proc as (select distinct f.tenant_id, f.insumo_vinculado_id as insumo_id from public.fichas_tecnicas f where f.insumo_vinculado_id is not null),
sal_proc as (   -- custo/saldo de PROCESSADO alterado desde a publicação
  select s.tenant_id, s.loja_id, s.insumo_id, s.atualizado_em
    from public.saldo_estoque s join proc p on p.tenant_id = s.tenant_id and p.insumo_id = s.insumo_id, pub
   where s.atualizado_em > pub.t
),
sem_mov as (    -- ...sem nenhuma entrada/saída daquele item naquela loja desde a publicação (seria gravação pela ficha)
  select sp.* from sal_proc sp, pub
   where not exists (select 1 from public.entradas_estoque e where e.tenant_id = sp.tenant_id and e.loja_id = sp.loja_id and e.insumo_id = sp.insumo_id and e.criado_em > pub.t)
     and not exists (select 1 from public.saidas_estoque x where x.tenant_id = sp.tenant_id and x.loja_id = sp.loja_id and x.insumo_id = sp.insumo_id and x.criado_em > pub.t)
),
emp as (select * from (values ('ad59e5f2', 'Sushi PN'), ('33e81daf', 'Mori'), ('a9b68882', 'Joya'), ('00000000', 'Testes')) v(p, n))
select '1 trava da Parte 2 instalada? (esperado 0)' as item,
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) as valor
union all
select '2 controle de implantação',
       (select string_agg(etapa || ': instalada ' || coalesce(to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), '—')
                          || ' · validada ' || coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'não'), ' | ' order by etapa)
          from public.implantacao_etapas)
union all
select '3 processados com custo/saldo alterado desde a publicação (informativo)', count(*)::text from sal_proc
union all
select '4 ...SEM movimentação que explique (esperado 0 = ficha não grava mais)', count(*)::text from sem_mov
union all
select '4a detalhe (se houver)',
       coalesce((select string_agg(coalesce(e.n, left(sm.tenant_id::text, 8)) || ' · ' || coalesce(i.nome, '?') || ' · ' || coalesce(l.nome, '?')
                                   || ' · ' || to_char(sm.atualizado_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), ' | ')
                   from sem_mov sm left join public.insumos i on i.id = sm.insumo_id left join public.lojas l on l.id = sm.loja_id
                   left join emp e on e.p = left(sm.tenant_id::text, 8)), 'nenhum')
union all
select '5 fichas salvas desde a publicação (por empresa, informativo)',
       coalesce((select string_agg(coalesce(e.n, left(a.tenant_id::text, 8)) || ' ' || a.acao || ': ' || a.n, ' · ')
                   from (select tenant_id, acao, count(*) n from public.auditoria, pub where entidade = 'fichas_tecnicas' and criado_em > pub.t group by 1, 2) a
                   left join emp e on e.p = left(a.tenant_id::text, 8)), 'nenhuma')
union all
select '6 cadastros de insumo alterados desde a publicação (informativo — edição manual de cadastro)',
       coalesce((select string_agg(coalesce(e.n, left(a.tenant_id::text, 8)) || ': ' || a.n, ' · ')
                   from (select tenant_id, count(*) n from public.auditoria, pub where entidade = 'insumos' and acao = 'UPDATE' and criado_em > pub.t group by 1) a
                   left join emp e on e.p = left(a.tenant_id::text, 8)), 'nenhum')
union all
select '7 rotinas agendadas desde a publicação (rodadas · sucesso)',
       coalesce((select string_agg(r.jobname || ' ' || r.rodadas || '·' || r.ok, ' | ' order by r.jobname)
                   from (select j.jobname, count(d.jobid) as rodadas, count(d.jobid) filter (where d.status = 'succeeded') as ok
                           from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > (select t from pub)
                          where j.jobname in ('custo-alerta-fila', 'custo-alerta-conferencia', 'custo-teorico-fila', 'custo-teorico-conferencia', 'recalc-custo-medio')
                          group by j.jobname) r), 'nenhuma rotina encontrada')
union all
select '8 execuções de alerta desde a publicação (esperado 0 falhas)',
       (select format('%s execuções · %s itens · %s falhas', count(*), coalesce(sum(itens), 0), coalesce(sum(falhas), 0))
          from public.custo_alerta_execucoes, pub where inicio > pub.t)
union all
select '9 custo teórico recalculado desde a publicação (por empresa, informativo)',
       coalesce((select string_agg(coalesce(e.n, left(c.tenant_id::text, 8)) || ': ' || c.n, ' · ')
                   from (select tenant_id, count(*) n from public.custo_teorico, pub where calculado_em > pub.t group by 1) c
                   left join emp e on e.p = left(c.tenant_id::text, 8)), 'nenhum')
order by 1;
