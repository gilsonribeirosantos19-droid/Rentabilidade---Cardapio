-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E1 — desliga a observação e o motor. NÃO mexe em saldo, custo ou movimentação.
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- O que faz:
--  1) Remove o gatilho de observação do saldo_estoque (o saldo volta a ser exatamente como antes).
--  2) Remove o motor e as visões de acompanhamento.
--  3) MANTÉM as tabelas estoque_razao e estoque_operacoes (histórico já registrado não se apaga;
--     continuam só-leitura para o app). Para apagá-las de vez seria outra decisão, à parte.
-- Seguro rodar a qualquer momento: nenhuma rotina atual depende da E1.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists trg_estoque_razao_observa on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_ins on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_upd on public.saldo_estoque;
drop trigger if exists trg_estoque_razao_obs_del on public.saldo_estoque;
drop function if exists public.trg_estoque_razao_observa();

drop function if exists public.estoque_movimentar(uuid, uuid, uuid, numeric, text, numeric, numeric, text, text, text, timestamptz, text, boolean);

drop view if exists public.estoque_reconciliacao;
drop view if exists public.estoque_razao_observacao;

commit;

-- Conferência: deve vir vazio (nenhum gatilho da E1 no saldo)
select tgname from pg_trigger
 where tgrelid = 'public.saldo_estoque'::regclass and not tgisinternal and tgname like 'trg_estoque_razao%';
