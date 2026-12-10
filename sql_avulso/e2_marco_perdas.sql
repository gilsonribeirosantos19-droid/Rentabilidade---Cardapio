-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · etapa 1 · MARCO de início da nova regra de PERDAS + trava das gravações antigas
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- 1) Registra no banco a DATA/HORA de início (tabela estoque_marcos, só anexar).
-- 2) Fecha a gravação DIRETA em perdas/perdas_itens pelo app: depois do marco, toda perda nova
--    só entra pela rotina registrar_perda (que baixa o estoque 1 vez). Uma aba antiga do Portal,
--    aberta antes da publicação, recebe erro e o gerente só precisa recarregar a página.
--    Leitura (histórico/resumo/Movimentação) continua igual.
-- Não altera nenhum dado existente. Perdas antigas continuam movimentou_estoque = false.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

create table if not exists public.estoque_marcos (
  id          uuid primary key default gen_random_uuid(),
  marco       text not null unique,
  inicio_em   timestamptz not null default now(),
  descricao   text,
  registrado_por text not null default current_user
);
alter table public.estoque_marcos enable row level security;
drop policy if exists leitura_marcos on public.estoque_marcos;
create policy leitura_marcos on public.estoque_marcos for select to authenticated using (true);
revoke all on public.estoque_marcos from public, anon, authenticated;
grant select on public.estoque_marcos to authenticated;
drop trigger if exists trg_estoque_marcos_imutavel on public.estoque_marcos;
create trigger trg_estoque_marcos_imutavel
  before update or delete on public.estoque_marcos
  for each row execute function public.trg_razao_somente_anexar();

insert into public.estoque_marcos (marco, inicio_em, descricao)
values ('e2_perdas_movimentam_estoque', now(),
        'Perdas do Portal passam a baixar o estoque pelo motor (registrar_perda). '
        || 'Perdas antigas: perdas_itens.movimentou_estoque = false (não baixaram, não serão processadas). '
        || 'Telas publicadas em produção: main 7710fe7 em 2026-12-09 17:35 (Brasília).')
on conflict (marco) do nothing;

revoke insert, update, delete on public.perdas       from anon, authenticated;
revoke insert, update, delete on public.perdas_itens from anon, authenticated;

commit;

-- Conferência
select 'MARCO' as item, marco || ' · início ' || to_char(inicio_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI:SS') as detalhe
  from public.estoque_marcos where marco = 'e2_perdas_movimentam_estoque'
union all
select 'APP GRAVA DIRETO EM perdas?',       has_table_privilege('authenticated', 'public.perdas', 'insert')::text
union all
select 'APP GRAVA DIRETO EM perdas_itens?', has_table_privilege('authenticated', 'public.perdas_itens', 'insert')::text
union all
select 'APP LÊ perdas?',                    has_table_privilege('authenticated', 'public.perdas', 'select')::text
union all
select 'PERDAS ANTIGAS (não baixaram)',     count(*)::text from public.perdas_itens where not movimentou_estoque
union all
select 'PERDAS NOVAS (baixaram pelo motor)', count(*)::text from public.perdas_itens where movimentou_estoque;

-- ── REVERSÃO (só se voltar a tela antiga de Perdas, que grava direto) ──────────────────────
-- grant insert, update, delete on public.perdas       to authenticated;
-- grant insert, update, delete on public.perdas_itens to authenticated;
-- (o marco fica: é histórico. As perdas que já baixaram pelo motor continuam com
--  movimentou_estoque = true e NUNCA são reprocessadas — nenhuma rotina relê perdas para baixar.)
