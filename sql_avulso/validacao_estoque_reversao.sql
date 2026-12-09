-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da validação emergencial de estoque — usar o NÍVEL necessário (do mais leve ao total)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Nenhum nível mexe em saídas, saldos ou custos já gravados.
-- As saídas gravadas com justificativa/aprovação continuam válidas; só a regra deixa de agir.

-- ── NÍVEL 1 — DESLIGAR (instantâneo, sem deploy). A tela volta ao comportamento antigo sozinha.
-- update public.estoque_validacao_config
--    set ativo = false, atualizado_em = now()
--  where tenant_id = '00000000-0000-0000-0000-000000000001';

-- ── NÍVEL 2 — TIRAR O GATILHO (mantém tabelas e histórico de exceções para consulta).
-- drop trigger if exists trg_validar_saida_estoque on public.saidas_estoque;

-- ── NÍVEL 3 — REMOVER TUDO. Antes, EXPORTE as exceções e autorizações (são trilha de auditoria):
--   select * from public.estoque_excecoes;      → exportar CSV
--   select * from public.estoque_autorizacoes;  → exportar CSV
--   select * from public.estoque_excecoes_historico; → exportar CSV (v2)
-- begin;
--   drop trigger  if exists trg_validar_saida_estoque on public.saidas_estoque;
--   drop function if exists public.trg_validar_saida_estoque();
--   drop function if exists public.avaliar_movimentos_estoque(jsonb);
--   drop function if exists public.registrar_justificativas_saida(jsonb);
--   drop function if exists public.aprovar_movimentos_estoque(jsonb, text, uuid);
--   drop function if exists public._estoque_avaliar_saida(public.estoque_validacao_config, uuid, uuid, text, numeric, uuid, numeric);
--   drop function if exists public._estoque_mediana_saida(uuid, uuid, uuid, text, int, int, uuid);
--   drop table    if exists public.estoque_excecoes_historico;
--   drop function if exists public.trg_bloqueia_alteracao_historico();
--   drop function if exists public.revisar_excecao_estoque(uuid, text, text);
--   drop function if exists public._estoque_loja_ativa(public.estoque_validacao_config, uuid);
--   drop function if exists public._fmt_qtd_br(numeric, text);
--   drop table    if exists public.estoque_excecoes;
--   drop table    if exists public.estoque_autorizacoes;
--   drop table    if exists public.estoque_validacao_config;
-- commit;

-- Conferência depois de qualquer nível (só leitura). Depois do nível 3 a tabela de configuração
-- não existe mais: rode só a primeira consulta.
select 'gatilho presente' as item, count(*)::text as valor
  from pg_trigger where tgname = 'trg_validar_saida_estoque';
-- select 'tenants ativos', coalesce(string_agg(tenant_id::text, ', '), 'nenhum')
--   from public.estoque_validacao_config where ativo;
