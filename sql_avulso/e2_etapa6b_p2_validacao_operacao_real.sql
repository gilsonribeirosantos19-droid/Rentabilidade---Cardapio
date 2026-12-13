-- E2.6b · PARTE 2 · VALIDAÇÃO COM OPERAÇÃO REAL (SOMENTE LEITURA) — rodar em 14/12 depois das primeiras movimentações
-- Regra: um fluxo só conta como validado se OCORREU de fato. Fluxo sem uso aparece como "NÃO UTILIZADO".
with inst as (select instalada_em as t from public.implantacao_etapas where etapa = 'e2_6b_p2'),
emp as (select * from (values ('ad59e5f2', 'Sushi PN'), ('33e81daf', 'Mori'), ('a9b68882', 'Joya'), ('00000000', 'Testes')) v(p, n)),
proc as (select distinct tenant_id, insumo_vinculado_id as insumo_id from public.fichas_tecnicas where insumo_vinculado_id is not null),
raz as (   -- toda gravação no saldo desde a instalação (livro-razão registra canal, custo antes/depois)
  select r.*, coalesce(e.n, left(r.tenant_id::text, 8)) as empresa,
         exists (select 1 from proc p where p.tenant_id = r.tenant_id and p.insumo_id = r.insumo_id) as processado
    from public.estoque_razao r join inst on r.registrado_em > inst.t
    left join emp e on e.p = left(r.tenant_id::text, 8)
),
fluxos as (select * from (values ('entrada_nfe'), ('entrada_manual'), ('producao'), ('saida'), ('perda'),
                                  ('transferencia'), ('inventario'), ('ajuste'), ('estorno')) v(f))
-- 1) FLUXOS: ocorreram de fato? (por tipo de origem do motor, somando todas as empresas reais)
select '1 fluxo · ' || f.f as item,
       coalesce((select string_agg(empresa || ' ' || n, ' · ' order by empresa)
                   from (select empresa, count(*) n from raz
                          where via_motor and origem_tipo ilike '%' || f.f || '%' and empresa <> 'Testes' group by empresa) z),
                'NÃO UTILIZADO desde a instalação') as valor
  from fluxos f
union all
-- 1b) outros tipos de origem que apareceram (para não esconder nenhum fluxo)
select '1b outros tipos de origem do motor',
       coalesce((select string_agg(origem_tipo || ' ' || n, ' · ' order by origem_tipo)
                   from (select origem_tipo, count(*) n from raz r
                          where via_motor and empresa <> 'Testes'
                            and not exists (select 1 from fluxos f where r.origem_tipo ilike '%' || f.f || '%')
                          group by origem_tipo) z), 'nenhum')
union all
-- 2) movimentações que mexeram em PROCESSADO (o alvo da trava) passaram normalmente?
select '2 movimentações em processados (pelo motor/rotina)',
       coalesce((select string_agg(empresa || ' ' || n, ' · ' order by empresa)
                   from (select empresa, count(*) n from raz where processado and canal in ('motor', 'rotina', 'cron') and empresa <> 'Testes' group by empresa) z),
                'NÃO UTILIZADO desde a instalação')
union all
-- 3) CUSTO alterado fora dos caminhos autorizados (api_direta / sql_manual) — esperado 0
select '3 custo alterado por gravação direta (api_direta/sql_manual) — processados (esperado 0)',
       (select count(*)::text from raz where processado and canal in ('api_direta', 'sql_manual')
          and custo_antes is distinct from custo_depois and empresa <> 'Testes')
union all
select '3b custo alterado por gravação direta — insumos comprados (informativo, regra normal)',
       (select count(*)::text from raz where not processado and canal in ('api_direta', 'sql_manual')
          and custo_antes is distinct from custo_depois and empresa <> 'Testes')
union all
-- 4) integridade do custo oficial dos processados: toda mudança de custo tem lançamento no razão pelo motor/rotina
select '4 processado com custo alterado SEM registro de motor/rotina (esperado 0)',
       (select count(*)::text from public.saldo_estoque s, inst
         where s.atualizado_em > inst.t
           and exists (select 1 from proc p where p.tenant_id = s.tenant_id and p.insumo_id = s.insumo_id)
           and not exists (select 1 from raz r where r.tenant_id = s.tenant_id and r.loja_id = s.loja_id and r.insumo_id = s.insumo_id
                             and r.canal in ('motor', 'rotina', 'cron')))
union all
select '5 exceções autorizadas usadas (esperado 0)',
       (select count(*)::text from public.auditoria, inst where entidade like '%.excecao_autorizada' and criado_em > inst.t)
union all
-- 6) rotinas automáticas, incluindo as da madrugada (03:15 conferências, 04:00 recálculo)
select '6 rotina · ' || j.jobname,
       count(d.jobid) || ' rodadas · ' || count(d.jobid) filter (where d.status = 'succeeded') || ' com sucesso'
       || case when count(d.jobid) = 0 then ' · NÃO RODOU AINDA' else '' end
       || coalesce(' · última ' || to_char(max(d.start_time) at time zone 'America/Manaus', 'DD/MM HH24:MI'), '')
  from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > (select t from inst)
 where j.jobname in ('custo-alerta-fila', 'custo-alerta-conferencia', 'custo-teorico-fila', 'custo-teorico-conferencia', 'recalc-custo-medio')
 group by j.jobname
union all
-- 7) custo teórico atualizado (por empresa)
select '7 custo teórico recalculado desde a instalação',
       coalesce((select string_agg(coalesce(e.n, left(c.tenant_id::text, 8)) || ' ' || c.n, ' · ')
                   from (select tenant_id, count(*) n from public.custo_teorico, inst where calculado_em > inst.t group by 1) c
                   left join emp e on e.p = left(c.tenant_id::text, 8)), 'NENHUM (nenhuma mudança de ingrediente/ficha ainda?)')
union all
select '8 falhas: alertas · custo teórico · pendências com erro (esperado 0 · 0 · 0)',
       (select count(*) from public.custo_alerta_execucoes, inst where inicio > inst.t and falhas > 0) || ' · ' ||
       (select count(*) from public.custo_teorico_execucoes, inst where inicio > inst.t and falhas > 0) || ' · ' ||
       (select count(*) from public.custo_teorico_fila where ultimo_erro is not null and tentativas > 0)
union all
select '9 fichas salvas desde a instalação (por empresa — devem ter salvo normalmente)',
       coalesce((select string_agg(coalesce(e.n, left(a.tenant_id::text, 8)) || ' ' || a.n, ' · ')
                   from (select tenant_id, count(*) n from public.auditoria, inst where entidade = 'fichas_tecnicas' and criado_em > inst.t group by 1) a
                   left join emp e on e.p = left(a.tenant_id::text, 8)), 'NÃO UTILIZADO desde a instalação')
union all
select '10 travas ainda instaladas (esperado 2)',
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))
order by 1;
