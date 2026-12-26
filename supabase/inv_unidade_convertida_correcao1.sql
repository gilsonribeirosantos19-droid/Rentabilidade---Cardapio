-- ALTERA · CORREÇÃO 1 do tratamento de unidade convertida (instalado em 25/12 23:00)
-- Defeito (achado na homologação da tela, 26/12): a simulação do encerramento devolvia uma linha a mais, vazia,
-- para cada item contado — em TODAS as empresas. O banco ignora essas linhas (nada de saldo, custo ou Kardex é
-- afetado), mas a tela de Inventário quebra ao montar a lista quando o encerramento está liberado.
-- Correção: cada item volta a ser UM objeto; item sem conversão fica igual a antes da instalação (sem a chave nova).
-- Muda só a função de análise do inventário. Guarda a versão de agora para desfazer a correção, se preciso.
do $correcaoum$
declare
  v_oid  oid := to_regprocedure('public._inventario_analisar(uuid,boolean)');
  v_def  text;
  v_pat  text := $p$'negativo', v_final < 0\)\s*\|\|\s*case when v_cx is not null then jsonb_build_object\('conversao', v_cx\) else '\{\}'::jsonb end;$p$;
  v_novo text := $n$'negativo', v_final < 0, 'conversao', v_cx) - (case when v_cx is null then 'conversao' else '' end);  -- 1 objeto por item; sem conversão = igual a antes (sem a chave)$n$;
  v_ach  text;
  v_n    int;
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida') then
    raise exception 'PARADO, nada alterado: o tratamento de unidade convertida não está instalado.';
  end if;
  if exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida_correcao1') then
    raise exception 'PARADO, nada alterado: a correção 1 já foi aplicada.';
  end if;
  if v_oid is null then raise exception 'PARADO, nada alterado: função de análise do inventário não encontrada.'; end if;
  v_def := pg_get_functiondef(v_oid);
  select count(*) into v_n from regexp_matches(v_def, v_pat, 'g');
  if v_n <> 1 then
    raise exception 'PARADO, nada alterado: trecho a corrigir encontrado % vez(es) (esperado 1).', v_n;
  end if;
  v_ach := substring(v_def from v_pat);
  insert into public.implantacao_etapas (etapa, instalada_em, detalhe)
  values ('inv_unidade_convertida_correcao1', now(), jsonb_build_object(
    'descricao', 'Correção 1: uma linha por item na simulação do encerramento (a lista ganhava linhas vazias)',
    'anterior_analisar', v_def));
  execute replace(v_def, v_ach, v_novo);
  revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;
  -- conferência dentro do bloco
  v_def := pg_get_functiondef(v_oid);
  if position($c$'conversao', v_cx) - (case when v_cx is null then 'conversao' else '' end);$c$ in v_def) = 0
     or (select count(*) from regexp_matches(v_def, v_pat, 'g')) <> 0 then
    raise exception 'PARADO: a correção não ficou como esperado — nada foi alterado.';
  end if;
end $correcaoum$;

select etapa, to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI') as quando, detalhe->>'descricao' as descricao,
       position('''conversao'', v_cx) - (case when v_cx is null' in pg_get_functiondef('public._inventario_analisar(uuid,boolean)'::regprocedure)) > 0 as corrigida,
       has_function_privilege('authenticated', 'public._inventario_analisar(uuid, boolean)', 'execute') as app_executa_analise
  from public.implantacao_etapas where etapa like 'inv_unidade_convertida%' order by instalada_em;
