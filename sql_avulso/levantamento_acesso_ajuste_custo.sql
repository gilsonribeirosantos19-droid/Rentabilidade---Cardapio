-- FRENTE 1 · Quem TEM acesso × quem USA o Ajuste de Custo Médio (SOMENTE LEITURA)
-- Regra de acesso da tela 'ajustes/custo' (igual ao app, lib/perms.tsx):
--   admin (role começa com 'admin') → vê e grava · grupo SEM matriz → vê e grava ·
--   tela ausente da matriz do grupo → vê e grava · senão: ver = visualizar; gravar = criar/editar/excluir
-- Uso: auditoria das entradas de "Ajuste de custo médio" (trilha desde a implantação da auditoria)
--      + livro-razão do motor (origem 'ajuste_custo', desde a E1).
with emp as (select * from (values ('ad59e5f2', 'Sushi PN'), ('33e81daf', 'Mori'), ('a9b68882', 'Joya'), ('00000000', 'Testes')) v(p, n)),
u as (
  select u.*, coalesce(e.n, left(u.tenant_id::text, 8)) as empresa,
         lower(coalesce(nullif(btrim(u.role), ''), u.perfil, '')) like 'admin%' as is_admin,
         exists (select 1 from public.permissoes p where p.tenant_id = u.tenant_id and p.perfil = u.grupo) as grupo_com_matriz,
         (select to_jsonb(p) from public.permissoes p where p.tenant_id = u.tenant_id and p.perfil = u.grupo and p.modulo = 'ajustes/custo' limit 1) as linha
    from public.usuarios u left join emp e on e.p = left(u.tenant_id::text, 8)
   where u.ativo is not false
),
acesso as (
  select u.*,
         case when is_admin then 'admin'
              when coalesce(grupo, '') = '' or not grupo_com_matriz then 'grupo sem matriz (vê tudo)'
              when linha is null then 'tela fora da matriz do grupo'
              else 'matriz do grupo' end as origem_acesso,
         (is_admin or coalesce(grupo, '') = '' or not grupo_com_matriz or linha is null or (linha->>'visualizar')::boolean is true) as pode_ver,
         (is_admin or coalesce(grupo, '') = '' or not grupo_com_matriz or linha is null
            or (linha->>'criar')::boolean is true or (linha->>'editar')::boolean is true or (linha->>'excluir')::boolean is true) as pode_gravar
    from u
),
uso as (   -- ajustes de custo feitos por cada usuário
  select a.tenant_id, a.usuario_id, count(*) n, max(a.criado_em) ultimo
    from public.auditoria a
   where a.entidade = 'entradas_estoque' and a.acao = 'INSERT' and a.dados::text ilike '%Ajuste de custo m%'
   group by 1, 2
)
-- A) usuário a usuário (só quem tem acesso OU já usou)
select 'A usuário' as secao, x.empresa,
       coalesce(x.nome, x.email) as usuario,
       coalesce(nullif(btrim(x.role), ''), x.perfil) as papel,
       coalesce(x.grupo, '—') as grupo,
       case when x.loja_id is null and coalesce(array_length(x.lojas_acesso, 1), 0) = 0 then 'todas as lojas'
            else coalesce((select string_agg(l.nome, ', ' order by l.nome) from public.lojas l
                            where l.id = x.loja_id or l.id::text = any (coalesce(x.lojas_acesso::text[], '{}'))), '?') end as lojas,
       x.origem_acesso,
       case when x.pode_gravar then 'vê e GRAVA' when x.pode_ver then 'só vê' else 'sem acesso' end as acesso,
       coalesce(s.n, 0) as ajustes_feitos,
       coalesce(to_char(s.ultimo at time zone 'America/Manaus', 'DD/MM/YYYY'), '—') as ultimo_ajuste
  from acesso x left join uso s on s.tenant_id = x.tenant_id and s.usuario_id = x.id
 where (x.pode_ver or coalesce(s.n, 0) > 0) and x.empresa <> 'Testes'
union all
-- B) resumo por empresa
select 'B resumo', x.empresa, count(*)::text || ' usuários ativos', null, null, null,
       count(*) filter (where x.pode_gravar) || ' podem gravar · ' || count(*) filter (where x.pode_ver and not x.pode_gravar) || ' só veem',
       count(*) filter (where x.pode_gravar and coalesce(s.n, 0) > 0) || ' usaram de fato',
       (select count(*) from public.entradas_estoque ee where ee.tenant_id = x.tenant_id
           and ee.tipo = 'ajuste' and ee.observacao ilike 'Ajuste de custo m%'),
       coalesce((select to_char(max(ee.criado_em) at time zone 'America/Manaus', 'DD/MM/YYYY') from public.entradas_estoque ee
                  where ee.tenant_id = x.tenant_id and ee.tipo = 'ajuste' and ee.observacao ilike 'Ajuste de custo m%'), '—')
  from acesso x left join uso s on s.tenant_id = x.tenant_id and s.usuario_id = x.id
 where x.empresa <> 'Testes'
 group by x.empresa, x.tenant_id
union all
-- C) grupos: como a tela está configurada na matriz de cada grupo
select 'C grupo', coalesce(e.n, left(p.tenant_id::text, 8)), p.perfil, null, null, null,
       case when p.visualizar is true then 'visualizar' else 'NÃO visualiza' end,
       case when coalesce(p.criar, false) or coalesce(p.editar, false) or coalesce(p.excluir, false) then 'grava' else 'só leitura' end,
       null, null
  from public.permissoes p left join emp e on e.p = left(p.tenant_id::text, 8)
 where p.modulo = 'ajustes/custo' and coalesce(e.n, '') <> 'Testes'
order by 1, 2, 3;
