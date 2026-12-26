-- REVERSÃO · inventário · unidade convertida depois da contagem
-- Volta a análise e o encerramento EXATAMENTE às versões guardadas na instalação; remove a declaração
-- (função), a prevenção (gatilhos) e o interruptor. As declarações já gravadas FICAM guardadas (registro).
do $reverter$
declare v_det jsonb;
begin
  select detalhe into v_det from public.implantacao_etapas where etapa = 'inv_unidade_convertida';
  if v_det is null then raise exception 'PARADO, nada alterado: o tratamento de unidade convertida não está instalado.'; end if;
  execute v_det->>'anterior_analisar';
  execute v_det->>'anterior_encerrar';
  revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;
  revoke all on function public.encerrar_inventario(uuid, boolean, text, text) from public, anon;
  grant execute on function public.encerrar_inventario(uuid, boolean, text, text) to authenticated;
  drop trigger if exists trg_conv_inv_aberto on public.estoque_razao;
  drop trigger if exists trg_conv_inv_aberto on public.auditoria;
  drop function if exists public._trg_conv_inv_aberto_razao();
  drop function if exists public._trg_conv_inv_aberto_aud();
  drop function if exists public.declarar_unidade_contagem(uuid, uuid, uuid, text, text);
  drop function if exists public._inventario_conversoes(uuid);
  drop function if exists public._inv_unidade_v3(uuid);
  delete from public.implantacao_etapas where etapa = 'inv_unidade_convertida';
end $reverter$;

notify pgrst, 'reload schema';
