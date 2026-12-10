-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 2 · LEVANTAMENTO (somente leitura)
-- Quais rotinas do banco ALTERAM ou APAGAM entradas/saídas de estoque já gravadas?
-- Serve para montar a lista de "processos de origem" que podem corrigir movimentos automáticos
-- (o gatilho de proteção vai liberar SÓ essas rotinas). Não altera nada.
-- ════════════════════════════════════════════════════════════════════════════════════════════
select p.proname as rotina,
       case when p.prosrc ~* 'update\s+(public\.)?saidas_estoque'        then 'altera saída '   else '' end ||
       case when p.prosrc ~* 'delete\s+from\s+(public\.)?saidas_estoque' then 'apaga saída '    else '' end ||
       case when p.prosrc ~* 'update\s+(public\.)?entradas_estoque'      then 'altera entrada ' else '' end ||
       case when p.prosrc ~* 'delete\s+from\s+(public\.)?entradas_estoque' then 'apaga entrada ' else '' end as o_que_faz,
       case when p.prosecdef then 'dono' else 'quem chama' end as roda_como,
       exists (select 1 from cron.job j where j.command ilike '%' || p.proname || '%') as tarefa_agendada_usa
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.prosrc ~* '(update\s+(public\.)?(saidas|entradas)_estoque|delete\s+from\s+(public\.)?(saidas|entradas)_estoque)'
 order by 1;
