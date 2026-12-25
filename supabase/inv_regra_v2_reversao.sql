-- INVENTÁRIO · REGRA V2 · REVERSÃO (ALTERA — volta as 3 funções EXATAMENTE à versão guardada na instalação)
-- Não apaga nenhum movimento, ajuste, acerto ou ocorrência já gravados (histórico preservado).
do $reverter$
declare d jsonb;
begin
  select detalhe into d from public.implantacao_etapas where etapa = 'inv_regra_v2';
  if d is null then raise exception 'PARADO, nada alterado: a regra v2 não está instalada.'; end if;
  if d ? 'revertida_em' then raise exception 'PARADO, nada alterado: a regra v2 já foi revertida em %.', d->>'revertida_em'; end if;
  execute d->>'anterior_analisar';
  execute d->>'anterior_encerrar';
  execute d->>'anterior_posicoes';
  drop function if exists public._inv_regra_v2(uuid);
  revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;
  revoke all on function public.encerrar_inventario(uuid, boolean, text, text) from public, anon;
  grant execute on function public.encerrar_inventario(uuid, boolean, text, text) to authenticated;
  revoke all on function public.inventario_posicoes(uuid) from public, anon;
  grant execute on function public.inventario_posicoes(uuid) to authenticated;
  if (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.encerrar_inventario(uuid,boolean,text,text)'::regprocedure)
     <> d->'impressao_anterior'->>'encerrar'
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public._inventario_analisar(uuid,boolean)'::regprocedure) <> d->'impressao_anterior'->>'analisar'
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.inventario_posicoes(uuid)'::regprocedure) <> d->'impressao_anterior'->>'posicoes' then
    raise exception 'PARADO: a função voltou diferente da guardada — nada foi revertido.';
  end if;
  update public.implantacao_etapas set detalhe = detalhe || jsonb_build_object('revertida_em', now()) where etapa = 'inv_regra_v2';
end $reverter$;
