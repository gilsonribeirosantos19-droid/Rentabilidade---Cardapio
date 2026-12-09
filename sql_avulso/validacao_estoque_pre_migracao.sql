-- ════════════════════════════════════════════════════════════════════════════════════════════
-- PRÉ-MIGRAÇÃO da validação emergencial de estoque — SOMENTE LEITURA
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Rodar ANTES da migration (supabase/validacao_estoque_emergencial.sql) e EXPORTAR O CSV.
-- Serve para duas coisas:
--   1) "fotografia" (backup lógico) de tudo o que a migration toca ou de que depende:
--      definição das funções de saída/transferência, gatilhos atuais da tabela de saídas, colunas;
--   2) confirmar as premissas da migration (ordem do débito na transferência, colunas de usuários,
--      ausência de objetos com o mesmo nome, usuários de teste disponíveis).
-- Não grava nada. Termina com a linha Z00 confirmando transaction_read_only = on.
-- ════════════════════════════════════════════════════════════════════════════════════════════
set transaction read only;

with
fn as (
  select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('registrar_saida_estoque','editar_saida_estoque','transferir_estoque','ajustar_estoque_loja',
                       'encerrar_inventario','atender_requisicao','get_my_tenant_id','bloqueia_mov_mes_fechado','fn_auditoria')
),
r as (
  -- F: definição completa das funções (backup)
  select 1 as ordem, 'F' as codigo, 'definição da função' as verificacao, proname || '(' || args || ')' as objeto,
         pg_get_functiondef(oid) as conteudo
    from fn
  union all
  -- G: gatilhos atuais da tabela de saídas (e entradas, para referência)
  select 2, 'G', 'gatilho existente', c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('saidas_estoque','entradas_estoque','saldo_estoque') and not t.tgisinternal
  union all
  -- C: colunas das tabelas envolvidas (tipo e default)
  select 3, 'C', 'coluna', table_name || '.' || column_name,
         data_type || coalesce(' default ' || column_default, '') || case when is_nullable = 'NO' then ' not null' else '' end
    from information_schema.columns
   where table_schema = 'public' and table_name in ('saidas_estoque','saldo_estoque','usuarios','lojas')
  union all
  -- N: objetos com os MESMOS nomes que a migration vai criar (esperado: nenhum)
  select 4, 'N', 'nome já existe (conflito)', c.relname, c.relkind::text
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname in ('estoque_validacao_config','estoque_autorizacoes','estoque_excecoes')
  union all
  select 4, 'N', 'nome já existe (conflito)', p.proname, 'função'
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('_estoque_mediana_saida','_estoque_avaliar_saida','trg_validar_saida_estoque',
                                                 'avaliar_movimentos_estoque','registrar_justificativas_saida','aprovar_movimentos_estoque')
  union all
  -- U: usuários do tenant de TESTES por papel (os testes precisam de 1 aprovador e 1 gerente/operador)
  select 5, 'U', 'usuários do tenant de testes', coalesce(to_jsonb(u)->>'role', to_jsonb(u)->>'perfil', '?'),
         count(*)::text || ' usuário(s): ' || string_agg(coalesce(u.nome, '?'), ', ')
    from public.usuarios u
   where u.tenant_id = '00000000-0000-0000-0000-000000000001'
   group by 1, 2, 3, 4
  union all
  -- L: lojas do tenant de testes
  select 6, 'L', 'lojas do tenant de testes', l.nome, l.id::text
    from public.lojas l where l.tenant_id = '00000000-0000-0000-0000-000000000001'
  union all
  -- V: volume de saídas por tenant nos últimos 90 dias (dimensiona o custo do gatilho)
  select 7, 'V', 'saídas por tenant (90 dias)', s.tenant_id::text, count(*)::text
    from public.saidas_estoque s where s.criado_em >= now() - interval '90 days'
   group by s.tenant_id
  union all
  select 0, 'Z00', 'execução em modo somente leitura', 'transaction_read_only', current_setting('transaction_read_only')
)
select * from r order by ordem, codigo, objeto;
