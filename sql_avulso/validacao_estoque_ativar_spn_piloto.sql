-- ════════════════════════════════════════════════════════════════════════════════════════════
-- ATIVAÇÃO DA VALIDAÇÃO DE ESTOQUE — Sushi PN, SOMENTE a loja piloto Parque Laranjeiras
-- (autorizado pelo dono em 09/12/2026). Rodar no SQL Editor.
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Travas: só liga se achar EXATAMENTE 1 loja "Parque Laranjeiras" ativa na Sushi PN e pelo menos
-- 1 usuário ativo admin/supervisor na Sushi PN (senão, ninguém conseguiria aprovar os ≥ 10×).
-- Qualquer trava falhando → erro e NADA é gravado.
-- Não mexe em saldo, custo, saída ou histórico. As outras lojas da Sushi PN continuam como hoje.
--
-- DESLIGAR (instantâneo, sem deploy):
--   update public.estoque_validacao_config set ativo = false, atualizado_em = now()
--    where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';
-- ════════════════════════════════════════════════════════════════════════════════════════════

begin;

do $$
declare
  SPN constant uuid := 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';
  v_n int; v_loja uuid; v_apr int;
begin
  select count(*), min(id::text)::uuid into v_n, v_loja
    from public.lojas
   where tenant_id = SPN and coalesce(ativo, true) and nome ilike '%laranjeiras%';
  if v_n <> 1 then
    raise exception 'Trava: esperava 1 loja "Laranjeiras" ativa na Sushi PN, achei %. Nada foi gravado.', v_n;
  end if;

  select count(*) into v_apr
    from public.usuarios u
   where u.tenant_id = SPN and coalesce(u.ativo, true)
     and lower(coalesce(nullif(u.role, ''), u.perfil, '')) in ('admin', 'supervisor');
  if v_apr = 0 then
    raise exception 'Trava: a Sushi PN não tem usuário ativo admin/supervisor para aprovar. Nada foi gravado.';
  end if;

  insert into public.estoque_validacao_config (tenant_id, ativo, lojas_ativas)
  values (SPN, true, array[v_loja])
  on conflict (tenant_id) do update
    set ativo = true, lojas_ativas = array[v_loja], atualizado_em = now();
end $$;

commit;

-- Conferência (o SQL Editor mostra só o último resultado, por isso vai tudo junto):
--   CONFIG  → 2 linhas: testes (todas as lojas) e Sushi PN (só Parque Laranjeiras)
--   APROVADOR → quem pode aprovar os ≥ 10× e revisar exceções na Sushi PN
select 'CONFIG' as item,
       case when c.tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5' then 'Sushi PN' else c.tenant_id::text end as quem,
       'ativo=' || c.ativo || ' · fator=' || c.fator_aprovacao || ' · silencioso=' || c.faixas_silenciosas::text
         || ' · lojas: ' || coalesce((select string_agg(l.nome, ', ') from public.lojas l where l.id = any (c.lojas_ativas)), 'TODAS') as detalhe
  from public.estoque_validacao_config c
union all
select 'APROVADOR', u.nome, lower(coalesce(nullif(u.role, ''), u.perfil, ''))
  from public.usuarios u
 where u.tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5' and coalesce(u.ativo, true)
   and lower(coalesce(nullif(u.role, ''), u.perfil, '')) in ('admin', 'supervisor')
order by 1 desc, 2;
