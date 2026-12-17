-- NF-e · SITUAÇÃO NA SEFAZ · PASSO 4 — ROTINA DIÁRIA (4 rodadas: 01:30, 01:35, 01:40, 01:45 Manaus = 05:30–05:45 UTC; máx 90 notas cada). Só depois da rodada manual conferida.
do $p4$
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'nfe_sefaz_abertas') then
    raise exception 'PARADO: passo 1 não instalado.';
  end if;
  if exists (select 1 from cron.job where jobname = 'nfe-sefaz-abertas') then
    raise exception 'PARADO: rotina nfe-sefaz-abertas já existe.';
  end if;
  perform cron.schedule('nfe-sefaz-abertas', '30,35,40,45 5 * * *', $cmd$
    select net.http_post(
      url := 'https://trczpnjidqfippbfxtpe.supabase.co/functions/v1/nfe-webhook',
      body := jsonb_build_object('verificar_sefaz_abertas', true,
                'secret', (select decrypted_secret from vault.decrypted_secrets where name = 'aiko_nfe_webhook_secret')),
      headers := jsonb_build_object('Content-Type', 'application/json',
                'Authorization', 'Bearer sb_publishable_GJqQ_qWVg5Y8GWaKy1qe7w_VvZiIQ3i'),
      timeout_milliseconds := 60000);
  $cmd$);
  update public.implantacao_etapas set detalhe = detalhe || jsonb_build_object('rotina', 'nfe-sefaz-abertas 05:30,35,40,45 UTC', 'rotina_em', now())
   where etapa = 'nfe_sefaz_abertas';
end $p4$;
