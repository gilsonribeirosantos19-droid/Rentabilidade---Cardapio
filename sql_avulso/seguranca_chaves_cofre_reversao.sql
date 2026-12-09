-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da FASE 1 (cofre) — devolve as tarefas ao formato antigo (chave escrita no comando),
-- usando o valor que está no cofre. Só usar se as tarefas pararem de funcionar lendo do cofre.
-- (Depois da FASE 2 a "reversão" é só colar de novo no painel o valor que está no cofre.)
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

do $$
declare
  v_cron text := (select decrypted_secret from vault.decrypted_secrets where name = 'aiko_cron_secret');
  v_nfe  text := (select decrypted_secret from vault.decrypted_secrets where name = 'aiko_nfe_webhook_secret');
  r record;
begin
  if v_cron is null or v_nfe is null then raise exception 'Chaves não encontradas no cofre — nada alterado.'; end if;
  for r in select jobid, command from cron.job where command like '%aiko_cron_secret%' loop
    perform cron.alter_job(r.jobid, command := replace(r.command,
      '(select decrypted_secret from vault.decrypted_secrets where name = ''aiko_cron_secret'')', quote_literal(v_cron)));
  end loop;
  for r in select jobid, command from cron.job where command like '%aiko_nfe_webhook_secret%' loop
    perform cron.alter_job(r.jobid, command := replace(r.command,
      'jsonb_build_object(''reprocessar'', true, ''secret'', (select decrypted_secret from vault.decrypted_secrets where name = ''aiko_nfe_webhook_secret''))',
      quote_literal(jsonb_build_object('reprocessar', true, 'secret', v_nfe)::text) || '::jsonb'));
  end loop;
  if exists (select 1 from cron.job where command like '%vault.decrypted_secrets%') then
    raise exception 'Reversão incompleta — nada alterado.';
  end if;
end $$;

commit;
-- As chaves continuam guardadas no cofre (não se apagam); a fase 1 pode ser refeita depois
-- apagando-as do cofre antes: delete from vault.secrets where name in ('aiko_cron_secret','aiko_nfe_webhook_secret');
