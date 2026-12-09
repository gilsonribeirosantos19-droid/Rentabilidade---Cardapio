-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E1 · PAINEL DE COBERTURA DOS FLUXOS (somente leitura) — rodar 1x por semana junto com o acompanhamento
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Para liberar a E3/E4, TODO fluxo desta lista precisa aparecer como "comprovado" no razão
-- (inclusive os raros). Fluxo que não acontecer naturalmente → provocar de forma controlada no
-- tenant de testes. Considera TODAS as empresas (o SQL Editor enxerga tudo).
-- ════════════════════════════════════════════════════════════════════════════════════════════
with fluxos(ordem, fluxo, uso, frequencia, rotina) as (values
  -- uso: 'PRODUÇÃO' = a operação usa no dia a dia · 'DISPONÍVEL' = existe no sistema mas a operação não usa (CD/transferência: uso FUTURO — dono 09/12)
  --      (comprovar provocando na empresa de testes) · 'A CONFIRMAR' = dono ainda vai dizer se usa
  ( 1, 'Saída manual (consumo/perda/vencimento)',      'PRODUÇÃO',    'diária',     'registrar_saida_estoque'),
  ( 2, 'Entrada manual + NF-e lançada pelo Monitor (ERP)', 'PRODUÇÃO', 'diária',     'registrar_entrada_estoque'),
  ( 3, 'Recebimento de NF-e pelo Portal',              'DISPONÍVEL',  '—',          'processar_recebimento_nfe'),
  ( 4, 'Edição de saída',                              'PRODUÇÃO'   , 'semanal',    'editar_saida_estoque'),
  ( 5, 'Baixa por etiqueta',                           'FORA',        '—',          '(etiqueta = só validade, não mexe em estoque)'),
  ( 6, 'Requisição do CD (atender)',                   'DISPONÍVEL' , 'semanal',    'atender_requisicao'),
  ( 7, 'Transferência entre lojas',                    'DISPONÍVEL' , 'semanal',    'transferir_estoque'),
  ( 8, 'Encerramento de inventário',                   'PRODUÇÃO',    'mensal',     'encerrar_inventario'),
  ( 9, 'Ajuste de estoque',                            'PRODUÇÃO'   , 'rara',       'ajustar_estoque_loja'),
  (10, 'Estorno de NF-e',                              'PRODUÇÃO',    'rara',       'estornar_nfe'),
  (11, 'Recálculo de custo (aplicar)',                 'PRODUÇÃO',    'rara',       'aplicar_recalc_custo_medio'),
  (12, 'Perdas do Portal',                             'PRODUÇÃO'   , 'diária',     '(hoje NÃO movimenta estoque — entra na E2)'),
  (13, 'Tarefas automáticas (cron)',                   'PRODUÇÃO',    'automática', '(nenhuma deve gravar saldo — conferir canal cron = 0)')
),
obs as (
  select rotina, canal, sum(gravacoes) as gravacoes, max(ultima_vez) as ultima_vez,
         count(distinct tenant_id) as empresas
    from public.estoque_razao_observacao
   group by rotina, canal
)
select f.ordem, f.fluxo, f.uso, f.frequencia, f.rotina,
       coalesce(o.gravacoes, 0) as gravacoes,
       o.empresas,
       o.ultima_vez,
       case
         when f.ordem = 12 then '⏳ aguarda E2'
         when f.ordem = 5  then 'ℹ️ fora do escopo — etiqueta é só validade, não mexe em estoque (decisão do dono 09/12)'
         when f.ordem in (6, 7) and coalesce(o.gravacoes, 0) = 0 then '🚫 bloqueado hoje (entrada tipo transferência recusada) — corrigir c/ teste de 11 pontos'
         when f.ordem = 13 then case when exists (select 1 from obs where canal = 'cron') then '⚠️ cron gravou saldo — investigar' else '✅ nenhuma gravação (esperado)' end
         when o.gravacoes > 0 then '✅ comprovado'
         when f.uso = 'DISPONÍVEL' then '🧪 não usado na operação — comprovar na empresa de testes'
         else '❌ ainda não apareceu'
       end as situacao
  from fluxos f
  left join obs o on o.rotina = f.rotina and o.canal = 'rotina'
 order by case f.uso when 'PRODUÇÃO' then 1 when 'A CONFIRMAR' then 2 when 'DISPONÍVEL' then 3 else 4 end, f.ordem;

-- Gravações que NÃO são de nenhuma rotina do mapa (telas gravando direto = canal api_direta, ou SQL manual)
select canal, rotina, sum(gravacoes) as gravacoes, max(ultima_vez) as ultima_vez
  from public.estoque_razao_observacao
 where canal in ('api_direta', 'sql_manual', 'cron')
 group by canal, rotina
 order by gravacoes desc;
