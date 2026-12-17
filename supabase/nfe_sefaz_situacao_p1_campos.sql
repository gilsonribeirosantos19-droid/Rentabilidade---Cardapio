-- NF-e · SITUAÇÃO NA SEFAZ DAS NOTAS ABERTAS · PASSO 1 — CAMPOS (17/12/2026 · fase 1 = só aviso)
-- Cria 2 campos em nfe_recebidas. Não altera nenhuma nota, item, saldo ou custo.
-- A auditoria de NF-e só grava quando o STATUS muda — estes campos não disparam auditoria.
do $p1$
declare v_antes bigint; v_depois bigint; v_proc_antes bigint; v_proc_depois bigint;
begin
  if exists (select 1 from public.implantacao_etapas where etapa = 'nfe_sefaz_abertas') then
    raise exception 'PARADO: etapa nfe_sefaz_abertas já registrada. Nada foi alterado.';
  end if;
  select count(*), count(*) filter (where status = 'processada') into v_antes, v_proc_antes from public.nfe_recebidas;

  alter table public.nfe_recebidas add column if not exists sefaz_situacao text;
  alter table public.nfe_recebidas add column if not exists sefaz_verificado_em timestamptz;
  comment on column public.nfe_recebidas.sefaz_situacao is
    'Situação informada pela SEFAZ (via Focus) para nota ainda não processada — só aviso; não muda status (17/12/2026)';
  comment on column public.nfe_recebidas.sefaz_verificado_em is 'Quando a situação na SEFAZ foi conferida';

  select count(*), count(*) filter (where status = 'processada') into v_depois, v_proc_depois from public.nfe_recebidas;
  if v_antes <> v_depois or v_proc_antes <> v_proc_depois then
    raise exception 'PARADO: contagem de notas mudou (% → %). Nada foi alterado.', v_antes, v_depois;
  end if;

  insert into public.implantacao_etapas (etapa, instalada_em, validada_em, detalhe)
  values ('nfe_sefaz_abertas', now(), null, jsonb_build_object(
    'arquivo', 'supabase/nfe_sefaz_situacao_p1_campos.sql',
    'fase', 1, 'modo', 'so_aviso',
    'escopo', 'campos sefaz_situacao + sefaz_verificado_em em nfe_recebidas; modo verificar_sefaz_abertas no nfe-webhook; status nunca alterado',
    'rotina', 'pendente (passo 4, autorização separada)'));
end $p1$;
