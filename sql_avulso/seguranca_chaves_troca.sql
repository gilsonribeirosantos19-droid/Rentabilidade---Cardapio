-- ════════════════════════════════════════════════════════════════════════════════════════════
-- SEGURANÇA · FASE 2 — TROCA DAS CHAVES (rodar SÓ depois da fase 1 validada, no horário combinado)
-- ════════════════════════════════════════════════════════════════════════════════════════════
-- Horário: entre 10h e 17h de Brasília (13h–20h UTC) nenhuma das 6 tarefas da chave de tarefas
-- roda. A da NF-e roda a cada 15 min → fazer logo depois de :00 / :15 / :30 / :45.
--
-- ⚠️ A chave nova aparece SÓ na sua tela do SQL Editor. NÃO cole no chat, WhatsApp ou e-mail.
--    Copie direto para o painel: Supabase › Edge Functions › Secrets (Manage secrets).
--
-- Cada parte tem 2 passos que devem ser feitos EM SEQUÊNCIA, sem intervalo:
--   (1) rodar o bloco abaixo (gera a chave nova no cofre e mostra)
--   (2) colar no painel no segredo indicado e salvar
-- Entre (1) e (2), uma execução da tarefa falharia (no máximo 1 ciclo). Nada de dado é perdido:
-- a NF-e não processada fica para o ciclo seguinte; a recepção pela Focus não usa essa chave.
-- ════════════════════════════════════════════════════════════════════════════════════════════

-- ── PARTE A · CHAVE DA NF-e (painel: WEBHOOK_SECRET) ────────────────────────────────────────
select vault.update_secret(
         (select id from vault.secrets where name = 'aiko_nfe_webhook_secret'),
         encode(extensions.gen_random_bytes(32), 'hex'));
select decrypted_secret as copiar_para_WEBHOOK_SECRET
  from vault.decrypted_secrets where name = 'aiko_nfe_webhook_secret';

-- ── PARTE B · CHAVE DAS TAREFAS (painel: CRON_SECRET) ───────────────────────────────────────
-- (rodar só depois de concluir a parte A)
-- select vault.update_secret(
--          (select id from vault.secrets where name = 'aiko_cron_secret'),
--          encode(extensions.gen_random_bytes(32), 'hex'));
-- select decrypted_secret as copiar_para_CRON_SECRET
--   from vault.decrypted_secrets where name = 'aiko_cron_secret';

-- ── CONFERÊNCIA (depois de cada parte) ──────────────────────────────────────────────────────
-- NF-e: esperar o próximo ciclo de 15 min e ver a resposta mais recente = 200
-- select id, status_code, created from net._http_response order by id desc limit 5;
-- Tarefas: disparar o alerta de metas UMA vez manualmente (envia o WhatsApp parcial normal):
-- select net.http_post(url := 'https://trczpnjidqfippbfxtpe.supabase.co/functions/v1/metas-alerta',
--   headers := jsonb_build_object('Content-Type', 'application/json',
--              'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'aiko_cron_secret')),
--   body := jsonb_build_object('modo', 'parcial'), timeout_milliseconds := 60000);
-- e depois: select id, status_code, created from net._http_response order by id desc limit 3;   → 200
-- (401 = o painel ainda não tem a chave nova → conferir o passo (2))
