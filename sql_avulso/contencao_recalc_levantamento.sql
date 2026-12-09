-- =====================================================================================
-- CONTENÇÃO DO RECÁLCULO DE CUSTO MÉDIO — levantamento (SÓ LEITURA, não altera nada)
-- Traz: o código atual das rotinas de recálculo, quem chama essas rotinas, as tarefas
-- agendadas e a estrutura do Fechamento de Custo (períodos fechados).
-- Não lê dado de cliente.
-- =====================================================================================
select * from (
  -- 1) Rotinas de recálculo / custo médio: código completo + quem pode executar
  select '1 ROTINA' as secao,
         p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as objeto,
         concat_ws(' | ',
           case when p.prosecdef then 'definer' else 'invoker' end,
           case when has_function_privilege('anon', p.oid, 'execute') then 'anon PODE executar' else 'anon não' end,
           case when has_function_privilege('authenticated', p.oid, 'execute') then 'logado PODE executar' else 'logado não' end
         ) as info,
         pg_get_functiondef(p.oid) as definicao
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and (p.proname ilike '%recalc%' or p.proname ilike '%custo_medio%')

  union all
  -- 2) Outras rotinas que CHAMAM o recálculo (rotinas alternativas)
  select '2 CHAMA RECÁLCULO', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         case when p.prosecdef then 'definer' else 'invoker' end, null
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosrc ~* 'recalc'
     and p.proname !~* 'recalc'

  union all
  -- 3) Tarefas agendadas (todas — para ver o recálculo noturno e qualquer outra)
  select '3 TAREFA AGENDADA', j.jobname,
         j.schedule || ' | ativa=' || j.active::text, j.command
    from cron.job j

  union all
  -- 4) Estrutura do Fechamento de Custo (para respeitar períodos fechados)
  select '4 FECHAMENTO (coluna)', c.table_name || '.' || c.column_name, c.data_type, null
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name ilike 'fechamento%'
) x
order by secao, objeto;
