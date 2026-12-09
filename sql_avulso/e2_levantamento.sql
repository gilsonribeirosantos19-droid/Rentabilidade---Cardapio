-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · LEVANTAMENTO (somente leitura) — definições REAIS das rotinas de estoque + estrutura das
-- tabelas envolvidas + gatilhos. Exportar o resultado em CSV (Results › Export › CSV).
-- Não contém senhas/chaves: são só códigos de funções e nomes de colunas.
-- ════════════════════════════════════════════════════════════════════════════════════════════
select '1 funcao' as tipo, p.proname as nome,
       format('security %s · args: %s', case when p.prosecdef then 'DEFINER' else 'INVOKER' end,
              pg_get_function_identity_arguments(p.oid)) as resumo,
       pg_get_functiondef(p.oid) as detalhe
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('registrar_saida_estoque', 'registrar_entrada_estoque', 'editar_saida_estoque',
                     'ajustar_estoque_loja', 'transferir_estoque', 'encerrar_inventario', 'estornar_nfe',
                     'processar_recebimento_nfe', 'atender_requisicao', 'baixar_etiqueta',
                     'registrar_justificativas_saida', 'avaliar_movimentos_estoque', 'aprovar_movimentos_estoque',
                     'bloqueia_mov_mes_fechado', 'bloqueia_exclusao_mes_fechado')
union all
select '2 coluna', c.table_name, c.column_name,
       format('%s · nulo: %s · padrão: %s', c.data_type, c.is_nullable, coalesce(c.column_default, '-'))
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.table_name in ('saidas_estoque', 'entradas_estoque', 'perdas', 'perdas_itens', 'motivos_perda',
                        'saldo_estoque', 'transferencias', 'transferencias_estoque')
union all
select '3 gatilho', c.relname, t.tgname,
       pg_get_triggerdef(t.oid)
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and not t.tgisinternal
   and c.relname in ('saidas_estoque', 'entradas_estoque', 'perdas', 'perdas_itens', 'saldo_estoque')
union all
select '4 restricao', conrelid::regclass::text, conname, pg_get_constraintdef(oid)
  from pg_constraint
 where conrelid::regclass::text in ('saidas_estoque', 'entradas_estoque', 'perdas', 'perdas_itens', 'saldo_estoque')
union all
select '5 permissao', routine_name, grantee, privilege_type
  from information_schema.routine_privileges
 where routine_schema = 'public' and grantee in ('anon', 'authenticated')
   and routine_name in ('registrar_saida_estoque', 'registrar_entrada_estoque', 'editar_saida_estoque',
                        'ajustar_estoque_loja', 'transferir_estoque', 'encerrar_inventario', 'estornar_nfe',
                        'processar_recebimento_nfe', 'atender_requisicao', 'baixar_etiqueta')
order by 1, 2, 3;
