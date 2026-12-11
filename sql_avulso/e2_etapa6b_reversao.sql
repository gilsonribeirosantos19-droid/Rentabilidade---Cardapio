-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 6b — rodar SÓ a parte necessária, NA ORDEM INVERSA da instalação.
-- Nenhuma das duas mexe em custo médio, quantidade, preço de cadastro, ficha ou histórico.
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── REVERSÃO DA PARTE 2 (trava) — devolve o comportamento antigo de gravação ──────────────
-- ATENÇÃO: se a tela nova já estiver publicada, nada volta a gravar (a tela não grava mais);
-- se for preciso voltar a tela antiga também, reverter o commit do front DEPOIS desta parte.
begin;
drop trigger if exists trg_protege_custo_processado on public.saldo_estoque;
drop trigger if exists trg_protege_preco_processado on public.insumos;
drop function if exists public.trg_protege_custo_processado();
drop function if exists public.trg_protege_preco_processado();
drop function if exists public._e26b_excecao(uuid, text, text, text, jsonb);
drop function if exists public._e26b_gravacao_direta();
commit;

-- ── REVERSÃO DA PARTE 1 (referência + alertas) — desliga rotinas e gatilhos ────────────────
-- As TABELAS ficam (alerta atual, histórico, parâmetros, execuções): não são apagadas,
-- para preservar o histórico. A tela deixa de mostrar o alerta assim que a view some.
begin;
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('custo-alerta-fila', 'custo-alerta-conferencia');
end $$;
drop trigger if exists trg_ca_saldo_ins on public.saldo_estoque;
drop trigger if exists trg_ca_saldo_upd on public.saldo_estoque;
drop view if exists public.custo_teorico_alertas;
drop function if exists public.verificar_custo_alertas(uuid, text);
drop function if exists public.processar_custo_alertas(uuid, int);
drop function if exists public.trg_ca_saldo();
drop function if exists public._ca_gravar(uuid, uuid, uuid, jsonb, text);
drop function if exists public._ca_avaliar(uuid, uuid, uuid, jsonb);
drop function if exists public.referencia_custo(uuid, uuid, uuid, timestamptz, jsonb);
drop function if exists public._cr_parametros(uuid);
commit;

-- Conferência da reversão (somente leitura)
select 'travas restantes (esperado 0)' as item,
       (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))::text as valor
union all
select 'gatilhos de alerta restantes (esperado 0)', (select count(*) from pg_trigger where tgname in ('trg_ca_saldo_ins', 'trg_ca_saldo_upd'))::text
union all
select 'tarefas de alerta restantes (esperado 0)', (select count(*) from cron.job where jobname like 'custo-alerta%')::text
union all
select 'rotinas da 6a intactas', (select string_agg(jobname || ' ativo=' || active, ' | ' order by jobname) from cron.job
                                   where jobname in ('recalc-custo-medio', 'custo-teorico-fila', 'custo-teorico-conferencia'));
