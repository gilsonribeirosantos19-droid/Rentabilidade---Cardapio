-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO · R1d (compra com data anterior a inventário encerrado)
-- ALTERA: volta as 4 funções exatamente como estavam antes da instalação e remove as funções da R1d.
-- NÃO apaga nada da fila (r1c_conferencias), do estoque nem do Kardex: o que foi liberado continua lançado.
-- ATENÇÃO: pendências "data anterior ao inventário" ainda abertas voltam a ser liberadas pela regra antiga
-- (entram na data da nota, SEM compensação). Decida-as antes de reverter.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $reverter$
declare
  e public.implantacao_etapas;
  v_imp jsonb;
begin
  select * into e from public.implantacao_etapas where etapa = 'inv_retro';
  if not found then raise exception 'PARADO: a R1d não está instalada.'; end if;
  if e.detalhe->>'revertida_em' is not null then raise exception 'PARADO: a R1d já foi revertida.'; end if;

  execute e.detalhe->>'anterior_registrar';
  execute e.detalhe->>'anterior_conferir';
  execute e.detalhe->>'anterior_decidir';
  execute e.detalhe->>'anterior_validar_saida';

  drop function if exists public.inv_retro_simular(jsonb);
  drop function if exists public._inv_retro_compensar(uuid, uuid, uuid, numeric, uuid, jsonb, text);
  drop function if exists public._inv_retro_tratamento(uuid, uuid, uuid, timestamptz, jsonb, boolean);
  drop function if exists public._inv_retro_alvo(uuid, uuid, uuid, timestamptz);
  drop function if exists public._inv_retro_ativo(uuid);

  revoke all on function public.registrar_entrada_estoque(jsonb) from public, anon;
  revoke all on function public.r1c_conferir_entradas(jsonb)     from public, anon;
  revoke all on function public.r1c_decidir_pendencia(jsonb)     from public, anon;
  grant execute on function public.registrar_entrada_estoque(jsonb) to authenticated;
  grant execute on function public.r1c_conferir_entradas(jsonb)     to authenticated;
  grant execute on function public.r1c_decidir_pendencia(jsonb)     to authenticated;

  -- confere: as 4 funções voltaram idênticas às de antes
  v_imp := e.detalhe->'impressao_anterior';
  if (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.registrar_entrada_estoque(jsonb)'::regprocedure) <> v_imp->>'registrar'
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_conferir_entradas(jsonb)'::regprocedure) <> v_imp->>'conferir'
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.r1c_decidir_pendencia(jsonb)'::regprocedure) <> v_imp->>'decidir'
     or (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = 'public.trg_validar_saida_estoque()'::regprocedure) <> v_imp->>'validar_saida' then
    raise exception 'PARADO, nada alterado: alguma função não voltou idêntica à versão anterior.';
  end if;

  update public.implantacao_etapas set detalhe = detalhe || jsonb_build_object('revertida_em', now()) where etapa = 'inv_retro';
  raise notice 'R1d revertida: funções de antes restauradas; fila e lançamentos preservados.';
end $reverter$;
