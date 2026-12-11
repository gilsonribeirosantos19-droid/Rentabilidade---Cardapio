-- ── R1 · PRÉ-CHECAGEM (somente leitura) ──────────────────────────────────────────────────────
-- Confirma que o banco está como o repositório antes de preparar a instalação da R1:
--  1) as 2 funções que a R1 vai estender são IDÊNTICAS às do repositório (impressão digital md5);
--  2) as colunas/tabela novas ainda NÃO existem (nada a sobrescrever);
--  3) gatilhos atuais da tabela de entradas (a R1 acrescenta 1 gatilho de "marca de estorno");
--  4) para onde aponta a tarefa automática de reprocessar notas (só o endereço, sem segredo).
select '1a registrar_entrada_estoque igual ao repositório' as verificacao,
       (md5(replace(p.prosrc, E'\r', '')) = '1e6d29b43753384de34916c3c42e0c38')::text as resultado,
       md5(replace(p.prosrc, E'\r', '')) as detalhe
  from pg_proc p where p.oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure
union all
select '1b processar_recebimento_nfe igual ao repositório',
       (md5(replace(p.prosrc, E'\r', '')) = '5a75241345f8930ffd02e536abf5024a')::text,
       md5(replace(p.prosrc, E'\r', ''))
  from pg_proc p where p.oid = 'public.processar_recebimento_nfe(uuid, jsonb, boolean, text)'::regprocedure
union all
select '2a colunas novas em nfe_itens já existem?',
       (count(*) > 0)::text,
       coalesce(string_agg(column_name, ', '), 'nenhuma (ok)')
  from information_schema.columns
 where table_schema = 'public' and table_name = 'nfe_itens'
   and column_name in ('unidade_tributavel', 'quantidade_tributavel', 'valor_unitario_tributavel', 'gtin_comercial',
                       'gtin_tributavel', 'ncm', 'cfop', 'cest', 'dados_origem')
union all
select '2b tabela nfe_item_conversoes já existe?',
       (to_regclass('public.nfe_item_conversoes') is not null)::text,
       coalesce(to_regclass('public.nfe_item_conversoes')::text, 'não existe (ok)')
union all
select '2c colunas atuais de nfe_itens', count(*)::text, string_agg(column_name, ', ' order by ordinal_position)
  from information_schema.columns where table_schema = 'public' and table_name = 'nfe_itens'
union all
select '3 gatilhos atuais em entradas_estoque', count(*)::text, string_agg(tgname, ', ' order by tgname)
  from pg_trigger where tgrelid = 'public.entradas_estoque'::regclass and not tgisinternal
union all
select '4 tarefa automática nfe-reprocessar-auto',
       count(*)::text,
       string_agg(coalesce(substring(command from 'https://[^''" ]+'), '(sem endereço no texto)'), ' | ')
  from cron.job where jobname = 'nfe-reprocessar-auto';
