-- ════════════════════════════════════════════════════════════════════════════════════════════
-- PRÉ-V2 da validação de estoque — SOMENTE LEITURA (rodar antes de supabase/validacao_estoque_v2.sql)
-- ════════════════════════════════════════════════════════════════════════════════════════════
--  G2 : gatilhos nas tabelas de PERDAS (confirmar que a perda do Portal não vira saída de estoque)
--  F2 : funções do banco que leem perdas_itens E gravam saidas_estoque (esperado: nenhuma)
--  P  : regras de acesso (RLS) de saídas e saldo — o que um usuário logado consegue gravar direto
--  E  : exceções já gravadas no tenant de testes (serão levadas para o histórico)
--  Z00: confirma modo somente leitura
-- ════════════════════════════════════════════════════════════════════════════════════════════
set transaction read only;

select 1 as ordem, 'G2' as codigo, c.relname || '.' || t.tgname as objeto, pg_get_triggerdef(t.oid) as conteudo
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relname in ('perdas','perdas_itens') and not t.tgisinternal
union all
select 2, 'F2', p.proname, 'lê perdas_itens e grava saidas_estoque'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosrc ilike '%perdas_itens%' and p.prosrc ilike '%saidas_estoque%'
union all
select 3, 'P', tablename || ' · ' || policyname || ' · ' || cmd || ' · ' || array_to_string(roles, ','),
       'using: ' || coalesce(qual, '—') || ' | check: ' || coalesce(with_check, '—')
  from pg_policies where schemaname = 'public' and tablename in ('saidas_estoque','saldo_estoque','perdas','perdas_itens')
union all
select 4, 'E', status || ' / ' || regra, count(*)::text
  from public.estoque_excecoes where tenant_id = '00000000-0000-0000-0000-000000000001'
 group by status, regra
union all
select 0, 'Z00', 'transaction_read_only', current_setting('transaction_read_only')
order by 1, 2, 3;
