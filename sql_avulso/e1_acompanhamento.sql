-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E1 · ACOMPANHAMENTO DA OBSERVAÇÃO (somente leitura) — rodar 1x por semana
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Troque o tenant abaixo para ver cada empresa (Sushi PN / testes / Mori...).

-- 1) Quem ainda grava no saldo POR FORA do motor (o objetivo da E2 é zerar esta lista)
select canal, rotina, gravacoes, ultimos_7_dias, primeira_vez, ultima_vez
  from public.estoque_razao_observacao
 where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5'
 order by (canal = 'motor'), ultimos_7_dias desc, gravacoes desc;

-- 2) Rotinas DESCONHECIDAS (fora do mapa: nomes REAIS usados pelo app, conferidos no código 09/12)
--    → investigar uma a uma. Gravação direta pela API (canal api_direta) aparece na consulta 1.
select canal, rotina, gravacoes, ultima_vez
  from public.estoque_razao_observacao
 where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5'
   and canal in ('rotina', 'cron', 'sql_manual')
   and rotina not in ('registrar_entrada_estoque', 'registrar_saida_estoque', 'editar_saida_estoque',
                      'ajustar_estoque_loja', 'transferir_estoque', 'encerrar_inventario', 'estornar_nfe',
                      'processar_recebimento_nfe', 'aplicar_recalc_custo_medio', 'atender_requisicao',
                      'baixar_etiqueta');

-- 3) Reconciliação: saldo atual × último registro do razão (tem que ser 0 DIVERGENTE)
select situacao, count(*)
  from public.estoque_reconciliacao
 where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5'
 group by situacao;

-- 4) Dias seguidos SEM gravação por fora (critério de bloqueio da E3/E4: ≥ 7, todas as empresas)
select coalesce(extract(day from now() - max(registrado_em))::int, null) as dias_sem_gravacao_por_fora,
       max(registrado_em) as ultima_gravacao_por_fora
  from public.estoque_razao
 where not via_motor;
