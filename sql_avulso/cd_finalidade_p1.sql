-- ── CD POR FINALIDADE · Parte 1 de 1 (somente leitura) ──
-- Mostra, por unidade, se já está marcada como CD (lojas.is_cd) e o que ela tem hoje
-- de estoque com custo, custo teórico de processados e vendas.
select case left(l.tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' when '33e81daf' then 'Mori'
                                        when 'a9b68882' then 'Joya' else left(l.tenant_id::text, 8) end as empresa,
       l.nome                                                         as unidade,
       l.ativo,
       coalesce(l.is_cd, false)                                       as marcada_como_cd,
       (select count(*) from public.saldo_estoque s
         where s.tenant_id = l.tenant_id and s.loja_id = l.id and s.custo_medio > 0)       as itens_com_custo_medio,
       (select count(*) from public.custo_teorico c
         where c.tenant_id = l.tenant_id and c.loja_id = l.id)                            as processados_com_custo_teorico,
       (select count(distinct v.data) from public.icomanda_vendas_dia v
         where v.tenant_id = l.tenant_id and v.loja_id = l.id)                            as dias_com_venda,
       (select to_char(max(v.data), 'DD/MM/YYYY') from public.icomanda_vendas_dia v
         where v.tenant_id = l.tenant_id and v.loja_id = l.id)                            as ultima_venda
  from public.lojas l
 where l.tenant_id::text not like '00000000%'
 order by empresa, coalesce(l.is_cd, false) desc, l.nome;
