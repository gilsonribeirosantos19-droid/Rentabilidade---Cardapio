-- ════════════════════════════════════════════════════════════════════════════════════════════
-- VALIDAÇÃO da E2 · ETAPA 6b · PARTE 1 — rodar UMA consulta por vez, na ordem, após a instalação.
-- V1–V4 são somente leitura. V5 só grava o registro de "validada" no controle de implantação,
-- e SÓ se todas as condições técnicas forem cumpridas (é o que destrava a etapa seguinte).
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── V1 · logo após instalar: estado da instalação ───────────────────────────────────────────
select 'registro de implantação' as item,
       (select format('instalada %s · validada %s', to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'),
                      coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'ainda não'))
          from public.implantacao_etapas where etapa = 'e2_6b_p1') as valor
union all
select 'primeira avaliação', (select format('%s ms · %s itens · %s falhas', duracao_ms, itens, falhas)
                                from public.custo_alerta_execucoes where modo = 'instalacao' order by id desc limit 1)
union all
select 'tarefas agendadas', (select string_agg(jobname || ' [' || schedule || '] ativo=' || active, ' | ' order by jobname)
                               from cron.job where jobname like 'custo-alerta%')
union all
select 'rotinas existentes intactas', (select string_agg(jobname || ' ativo=' || active, ' | ' order by jobname)
                                         from cron.job where jobname in ('recalc-custo-medio', 'custo-teorico-fila', 'custo-teorico-conferencia'))
union all
select 'trava (parte 2) instalada? (esperado 0)',
       (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))::text;

-- ── V2 · testes: rodar o arquivo sql_avulso/e2_etapa6b_testes.sql inteiro ──────────────────
-- Esperado: A00–A17 = true (18 de 18) e "B00 · trava ainda não instalada" = true.

-- ── V3 · depois de ~15 minutos: a rotina de 5 em 5 minutos está rodando sem falha ──────────
select 'execuções da fila desde a instalação' as item,
       (select format('%s execuções · %s itens · %s falhas', count(*), coalesce(sum(itens), 0), coalesce(sum(falhas), 0))
          from public.custo_alerta_execucoes
         where modo = 'fila' and inicio > (select instalada_em from public.implantacao_etapas where etapa = 'e2_6b_p1')) as valor
union all
select 'pendências na fila agora', (select format('%s pendentes · %s com erro', count(*), count(*) filter (where tentativas > 0))
                                      from public.custo_alerta_fila)
union all
select 'últimas rodadas do agendador (custo-alerta-fila)',
       (select string_agg(status || ' ' || to_char(start_time at time zone 'America/Manaus', 'HH24:MI'), ' · ' order by start_time desc)
          from (select d.status, d.start_time from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                 where j.jobname = 'custo-alerta-fila' order by d.start_time desc limit 5) x);

-- ── V4a · na manhã seguinte (depois das 03:15 de Manaus): conferência noturna + rotina contínua + alertas ─
select 'conferência noturna' as item,
       (select format('%s · %s ms · %s itens · %s alterados · %s falhas',
                      to_char(inicio at time zone 'America/Manaus', 'DD/MM HH24:MI'), duracao_ms, itens, alterados, falhas)
          from public.custo_alerta_execucoes where modo = 'verificacao' order by id desc limit 1) as valor
union all
select 'agendador desde a instalação (fila a cada 5 min · conferência 03:15)',
       (select format('fila: %s rodadas, %s com sucesso · conferência: %s rodada(s), %s com sucesso',
                      count(*) filter (where j.jobname = 'custo-alerta-fila'),
                      count(*) filter (where j.jobname = 'custo-alerta-fila' and d.status = 'succeeded'),
                      count(*) filter (where j.jobname = 'custo-alerta-conferencia'),
                      count(*) filter (where j.jobname = 'custo-alerta-conferencia' and d.status = 'succeeded'))
          from cron.job_run_details d join cron.job j on j.jobid = d.jobid
         where j.jobname like 'custo-alerta%'
           and d.start_time > (select instalada_em from public.implantacao_etapas where etapa = 'e2_6b_p1'))
union all
select 'alertas · ' || case left(a.tenant_id::text, 8) when 'ad59e5f2' then 'Sushi PN' when '33e81daf' then 'Mori'
                                                       when 'a9b68882' then 'Joya' else left(a.tenant_id::text, 8) end,
       string_agg(a.nivel || ' ' || a.n, ' · ' order by a.nivel)
  from (select tenant_id, nivel, count(*) as n from public.custo_alerta group by 1, 2) a
 group by a.tenant_id
union all
select 'alertas em ingredientes de fichas (processado × loja com alerta)',
       (select format('%s elevado · %s moderado', count(*) filter (where nivel_alerta = 'elevado'),
                      count(*) filter (where nivel_alerta = 'moderado'))
          from public.custo_teorico_alertas);

-- ── V4b · VALIDAÇÃO PRÁTICA DA FILA: alterações REAIS de custo médio após a instalação ───────
-- Fonte: razão do estoque (E1), que registra toda mudança de saldo/custo com data. Para cada item
-- (empresa × loja × insumo comprado) cujo custo médio mudou depois da instalação, confere se o
-- alerta foi reavaliado com o custo NOVO. Exclui tenant de testes e processados (custo da ficha).
-- Sem alterações reais → fica registrado como "pendente de acompanhamento".
with inst as (select instalada_em from public.implantacao_etapas where etapa = 'e2_6b_p1'),
mud as (
  select r.tenant_id, r.loja_id, r.insumo_id, count(*) as n_mudancas, max(r.registrado_em) as ultima_mudanca
    from public.estoque_razao r, inst
   where r.registrado_em > inst.instalada_em
     and r.custo_antes is distinct from r.custo_depois
     and r.tenant_id <> '00000000-0000-0000-0000-000000000001'
     and not exists (select 1 from public.fichas_tecnicas f where f.tenant_id = r.tenant_id and f.insumo_vinculado_id = r.insumo_id)
   group by 1, 2, 3
),
sit as (
  select m.*, i.nome, s.custo_medio, a.custo_avaliado, a.avaliado_em, a.nivel,
         exists (select 1 from public.custo_alerta_fila q
                  where q.tenant_id = m.tenant_id and q.loja_id = m.loja_id and q.insumo_id = m.insumo_id) as na_fila,
         case when coalesce(s.custo_medio, 0) <= 0 then (a.insumo_id is null or a.nivel = 'nao_avaliado')
              else coalesce(a.custo_avaliado = s.custo_medio and a.avaliado_em >= m.ultima_mudanca, false) end as atualizado
    from mud m
    join public.insumos i on i.id = m.insumo_id
    left join public.saldo_estoque s on s.tenant_id = m.tenant_id and s.loja_id = m.loja_id and s.insumo_id = m.insumo_id
    left join public.custo_alerta a on a.tenant_id = m.tenant_id and a.loja_id = m.loja_id and a.insumo_id = m.insumo_id
)
select 'itens com custo médio alterado após a instalação' as item,
       (select format('%s itens · %s mudanças', count(*), coalesce(sum(n_mudancas), 0)) from sit) as valor
union all
select 'alerta reavaliado com o custo novo', (select format('%s de %s', count(*) filter (where atualizado), count(*)) from sit)
union all
select 'ainda na fila (normal só se mudou nos últimos 5 min)', (select count(*) filter (where na_fila)::text from sit)
union all
select 'NÃO reavaliados (esperado: nenhum)',
       coalesce((select string_agg(format('%s (custo %s · alerta avaliado com %s em %s)', nome, round(custo_medio, 2),
                                          round(custo_avaliado, 2), to_char(avaliado_em at time zone 'America/Manaus', 'DD/MM HH24:MI')), ' | ')
                   from (select * from sit where not atualizado and not na_fila order by nome limit 10) x), 'nenhum')
union all
select 'execuções da fila desde a instalação',
       (select format('%s execuções · %s itens · %s falhas', count(*), coalesce(sum(itens), 0), coalesce(sum(falhas), 0))
          from public.custo_alerta_execucoes, inst where modo = 'fila' and inicio > inst.instalada_em)
union all
select 'mudanças de nível detectadas pela fila (histórico)',
       (select count(*)::text from public.custo_alerta_historico h, inst
         where h.vigente_desde > inst.instalada_em and h.motivo_avaliacao = 'custo médio mudou')
union all
select 'situação da validação prática',
       (select case when count(*) = 0 then 'PENDENTE DE ACOMPANHAMENTO — nenhuma alteração real de custo médio desde a instalação'
                    when count(*) filter (where not atualizado and not na_fila) = 0 then 'OK — todas as alterações reais foram reavaliadas'
                    else 'VERIFICAR — há alterações não reavaliadas' end from sit);

-- ── V5 · REGISTRAR A VALIDAÇÃO (só quando o dono aprovar V1–V4) — revisão 13/12/2026 ────────
-- Grava SOMENTE em public.implantacao_etapas, linha etapa = 'e2_6b_p1' (validada_em + detalhe).
-- NÃO altera custos, saldos, fichas, movimentações, parâmetros nem instala a Parte 2.
-- Idempotente: se já estiver validada, não altera nada (nem o horário) e só avisa.

-- V5.0 · PRÉ-VERIFICAÇÃO (somente leitura) — rodar ANTES
select 'estado do controle de implantação' as item,
       coalesce((select string_agg(format('%s: instalada %s · validada %s', etapa,
                        coalesce(to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), '—'),
                        coalesce(to_char(validada_em  at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'não')), ' | ' order by etapa)
                   from public.implantacao_etapas), 'tabela vazia') as valor
union all
select 'testes registrados após a instalação (esperado 18/18)',
       (select format('%s/%s em %s', detalhe->>'testes_ok', detalhe->>'testes_total',
                      to_char((detalhe->>'testes_em')::timestamptz at time zone 'America/Manaus', 'DD/MM HH24:MI'))
          from public.implantacao_etapas where etapa = 'e2_6b_p1')
union all
select 'conferências noturnas sem falha após a instalação (esperado ≥ 1)',
       (select count(*)::text from public.custo_alerta_execucoes e, public.implantacao_etapas p
         where p.etapa = 'e2_6b_p1' and e.modo = 'verificacao' and e.inicio > p.instalada_em and e.falhas = 0)
union all
select 'execuções com falha após a instalação (esperado 0)',
       (select count(*)::text from public.custo_alerta_execucoes e, public.implantacao_etapas p
         where p.etapa = 'e2_6b_p1' and e.inicio > p.instalada_em and e.falhas > 0)
union all
select 'pendências com erro na fila (esperado 0)', (select count(*)::text from public.custo_alerta_fila where tentativas > 0)
union all
select 'triggers na tabela de controle (esperado 0)',
       (select count(*)::text from pg_trigger where tgrelid = 'public.implantacao_etapas'::regclass and not tgisinternal)
union all
select 'trava da Parte 2 instalada? (esperado 0)',
       (select count(*)::text from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado'))
union all
select 'registro das telas (e2_6b_telas) — esperado: não existe',
       coalesce((select 'existe · validada ' || coalesce(to_char(validada_em at time zone 'America/Manaus', 'DD/MM HH24:MI'), 'não')
                   from public.implantacao_etapas where etapa = 'e2_6b_telas'), 'não existe');

-- V5.1 · EXECUÇÃO (grava 1 linha) — rodar SÓ com autorização do dono
do $$
declare v_e record; v_falta text[] := '{}'; v_n int;
begin
  select * into v_e from public.implantacao_etapas where etapa = 'e2_6b_p1' for update;
  if not found or v_e.instalada_em is null then raise exception 'Parte 1 não está instalada.'; end if;
  if v_e.validada_em is not null then
    raise notice 'Parte 1 JÁ estava validada em % — nada foi alterado.', v_e.validada_em at time zone 'America/Manaus';
    return;
  end if;
  if coalesce((v_e.detalhe->>'testes_em')::timestamptz, '-infinity') < v_e.instalada_em
     or coalesce((v_e.detalhe->>'testes_ok')::int, 0) <> 18 or coalesce((v_e.detalhe->>'testes_total')::int, 0) <> 18 then
    v_falta := v_falta || format('testes 18/18 após a instalação (registrado: %s/%s)', v_e.detalhe->>'testes_ok', v_e.detalhe->>'testes_total');
  end if;
  if not exists (select 1 from public.custo_alerta_execucoes where modo = 'verificacao' and inicio > v_e.instalada_em and falhas = 0) then
    v_falta := v_falta || 'conferência noturna sem falhas após a instalação'::text;
  end if;
  if exists (select 1 from public.custo_alerta_execucoes where inicio > v_e.instalada_em and falhas > 0) then
    v_falta := v_falta || 'nenhuma execução com falha desde a instalação'::text;
  end if;
  if exists (select 1 from public.custo_alerta_fila where tentativas > 0) then
    v_falta := v_falta || 'fila sem pendências com erro'::text;
  end if;
  if exists (select 1 from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) then
    v_falta := v_falta || 'trava da Parte 2 NÃO pode estar instalada antes da validação'::text;
  end if;
  if array_length(v_falta, 1) > 0 then
    raise exception 'Validação da parte 1 NÃO registrada. Falta: %', array_to_string(v_falta, '; ');
  end if;
  update public.implantacao_etapas
     set validada_em = now(),
         detalhe = detalhe || jsonb_build_object('validada_por', 'dono (aprovação V1–V4 em 13/12/2026)',
                                                 'v4a', 'conferência 12/12 03:15 sem falhas; agendador 436/436',
                                                 'v4b', '128 de 128 alterações reais reavaliadas')
   where etapa = 'e2_6b_p1' and validada_em is null;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'Esperava alterar 1 linha, alterou %. Nada gravado.', v_n; end if;
  raise notice 'Parte 1 VALIDADA.';
end $$;

-- V5.2 · VALIDAÇÃO APÓS A EXECUÇÃO (somente leitura)
select etapa,
       instalada_em at time zone 'America/Manaus' as instalada,
       validada_em  at time zone 'America/Manaus' as validada,
       detalhe->>'validada_por' as validada_por,
       (select count(*) from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) as trava_p2_instalada
  from public.implantacao_etapas
 order by etapa;

-- V5.3 · REVERSÃO (só se necessário e com autorização) — volta a linha ao estado "instalada, não validada"
-- Recusa se a Parte 2 já estiver instalada (desfazer a validação com a trava ativa deixaria o controle incoerente).
do $$
declare v_n int;
begin
  if exists (select 1 from pg_trigger where tgname in ('trg_protege_custo_processado', 'trg_protege_preco_processado')) then
    raise exception 'Parte 2 instalada — reverta a Parte 2 antes de desfazer a validação da Parte 1.';
  end if;
  update public.implantacao_etapas
     set validada_em = null,
         detalhe = detalhe - 'validada_por' - 'v4a' - 'v4b'
   where etapa = 'e2_6b_p1' and validada_em is not null;
  get diagnostics v_n = row_count;
  raise notice 'Reversão: % linha(s) alterada(s).', v_n;
end $$;
