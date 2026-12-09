-- ════════════════════════════════════════════════════════════════════════════════════════════
-- SEGURANÇA · CHAVES DAS TAREFAS AGENDADAS → COFRE (Vault) + TROCA  (aprovação específica do dono)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Problema: as tarefas agendadas (pg_cron) guardam as chaves em TEXTO ABERTO no comando, e uma
-- cópia desses comandos passou pelo chat no levantamento → chaves consideradas comprometidas.
--   · aiko_cron_secret        = x-cron-secret (= CRON_SECRET das Edge Functions) — 6 tarefas
--   · aiko_nfe_webhook_secret = "secret" do nfe-webhook (= WEBHOOK_SECRET) — tarefa nfe-reprocessar-auto
--
-- FASE 1 (este bloco) — SEM TROCAR NADA, comportamento IDÊNTICO:
--   o próprio banco copia as chaves ATUAIS para o cofre e reescreve as tarefas para lerem do cofre.
--   Nenhuma chave aparece na tela nem no chat. Se algo não bater, NADA é alterado (erro + rollback).
-- FASE 2 (arquivo separado, no horário combinado) — gera chaves NOVAS no cofre e você cola cada
--   uma no painel (Edge Functions › Secrets). A partir daí as antigas não valem mais.
--
-- NÃO mexe em saldo, custo, notas, vendas ou qualquer dado. Só no texto das 7 tarefas e no cofre.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$
declare
  v_cron text;
  v_nfe  text;
  v_n    int;
  r      record;
begin
  if not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    raise exception 'O cofre (extensão supabase_vault) não está ativo neste projeto — pare e me avise.';
  end if;
  if exists (select 1 from vault.secrets where name in ('aiko_cron_secret', 'aiko_nfe_webhook_secret')) then
    raise exception 'As chaves já estão no cofre — a fase 1 já foi rodada antes. Nada foi alterado.';
  end if;

  -- todas as tarefas têm que usar A MESMA chave de tarefas (senão paro e investigamos)
  select count(distinct substring(command from '''x-cron-secret''\s*,\s*''([^'']+)''')) into v_n
    from cron.job where command ilike '%x-cron-secret%';
  if v_n <> 1 then
    raise exception 'Esperava 1 chave de tarefas igual em todas as tarefas; encontrei %. Nada foi alterado.', v_n;
  end if;
  select substring(command from '''x-cron-secret''\s*,\s*''([^'']+)''') into v_cron
    from cron.job where command ilike '%x-cron-secret%' limit 1;
  select substring(command from '"secret"\s*:\s*"([^"]+)"') into v_nfe
    from cron.job where jobname = 'nfe-reprocessar-auto';
  if coalesce(v_cron, '') = '' or coalesce(v_nfe, '') = '' then
    raise exception 'Não encontrei as chaves no formato esperado. Nada foi alterado.';
  end if;

  -- guarda as chaves ATUAIS no cofre (criptografadas)
  perform vault.create_secret(v_cron, 'aiko_cron_secret', 'x-cron-secret das tarefas agendadas (= CRON_SECRET das Edge Functions)');
  perform vault.create_secret(v_nfe,  'aiko_nfe_webhook_secret', 'secret do nfe-webhook (= WEBHOOK_SECRET da Edge Function)');

  -- reescreve as tarefas: no lugar da chave escrita, a leitura do cofre na hora de rodar
  for r in select jobid, command from cron.job where command ilike '%x-cron-secret%' loop
    perform cron.alter_job(r.jobid, command := regexp_replace(r.command,
      '''x-cron-secret''(\s*),(\s*)''[^'']+''',
      '''x-cron-secret''\1,\2(select decrypted_secret from vault.decrypted_secrets where name = ''aiko_cron_secret'')', 'g'));
  end loop;
  for r in select jobid, command from cron.job where jobname = 'nfe-reprocessar-auto' loop
    perform cron.alter_job(r.jobid, command := regexp_replace(r.command,
      '''\{"reprocessar"\s*:\s*true\s*,\s*"secret"\s*:\s*"[^"]+"\}''::jsonb',
      'jsonb_build_object(''reprocessar'', true, ''secret'', (select decrypted_secret from vault.decrypted_secrets where name = ''aiko_nfe_webhook_secret''))'));
  end loop;

  -- conferência: nenhuma tarefa pode continuar com chave escrita
  if exists (select 1 from cron.job where command ~ '''x-cron-secret''\s*,\s*''')
     or exists (select 1 from cron.job where command ~ '"secret"\s*:\s*"') then
    raise exception 'Reescrita incompleta — nada foi alterado.';
  end if;
  if (select count(*) from cron.job where command like '%aiko_cron_secret%') <> 6
     or (select count(*) from cron.job where command like '%aiko_nfe_webhook_secret%') <> 1 then
    raise exception 'Esperava 6 tarefas lendo a chave de tarefas e 1 lendo a da NF-e — nada foi alterado.';
  end if;
end $$;

commit;

-- Conferência (somente leitura): as 7 tarefas agora leem do cofre; nenhuma chave escrita
select jobname, schedule,
       command like '%aiko_cron_secret%'        as le_chave_tarefas_do_cofre,
       command like '%aiko_nfe_webhook_secret%' as le_chave_nfe_do_cofre,
       command ~ '''x-cron-secret''\s*,\s*''' or command ~ '"secret"\s*:\s*"' as ainda_tem_chave_escrita
  from cron.job
 where command ilike '%secret%'
 order by jobname;
