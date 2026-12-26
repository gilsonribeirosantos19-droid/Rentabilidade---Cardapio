-- ALTERA · CORREÇÃO 2 do tratamento de unidade convertida depois da contagem
-- A lista do inventário (atrás da janela de encerramento) calculava o ajuste misturando a posição na data
-- (unidade antiga) com o custo de hoje (unidade nova). Esta correção cria UMA função de leitura que devolve
-- à lista as mesmas conversões que a janela de encerramento usa (_inventario_conversoes).
-- Só leitura: não grava nada, não muda saldo, custo nem movimento. Só responde para a empresa do usuário,
-- na loja a que ele tem acesso, e só onde o tratamento está ligado (hoje: só o Testes).
do $correcaodois$
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida') then
    raise exception 'PARADO, nada alterado: o tratamento de unidade convertida não está instalado.';
  end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida_correcao1') then
    raise exception 'PARADO, nada alterado: a correção 1 não está instalada.';
  end if;
  if exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida_correcao2') then
    raise exception 'PARADO, nada alterado: a correção 2 já foi instalada.';
  end if;
  if to_regprocedure('public.inventario_conversoes_lista(uuid)') is not null then
    raise exception 'PARADO, nada alterado: já existe uma função inventario_conversoes_lista.';
  end if;
  if to_regprocedure('public._inventario_conversoes(uuid)') is null or to_regprocedure('public._usuario_acessa_loja(uuid, uuid)') is null then
    raise exception 'PARADO, nada alterado: falta função esperada (_inventario_conversoes ou _usuario_acessa_loja).';
  end if;

  execute $novafn$create function public.inventario_conversoes_lista(p_inventario_id uuid) returns jsonb
    language plpgsql stable security definer set search_path = public as $fn$
    declare u public.usuarios; v public.inventarios;
    begin
      if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
      select * into u from public.usuarios where id = auth.uid();
      if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
      select * into v from public.inventarios where id = p_inventario_id;
      if not found or v.tenant_id is distinct from u.tenant_id then raise exception 'Inventário não encontrado.'; end if;
      if v.loja_id is null or not public._usuario_acessa_loja(u.id, v.loja_id) then
        raise exception 'Você não tem acesso à loja deste inventário.';
      end if;
      if not (public._inv_regra_v2(v.tenant_id) and public._inv_unidade_v3(v.tenant_id)) then return '[]'::jsonb; end if;
      return coalesce((
        select jsonb_agg(jsonb_build_object(
                 'insumo_id', x->'insumo_id', 'situacao', x->'situacao', 'motivo', x->'motivo',
                 'fator', x->'fator', 'un_antes', x->'un_antes', 'un_depois', x->'un_depois',
                 'contada_original', x->'contada_original', 'unidade_declarada', x->'unidade_declarada',
                 'contada_convertida', x->'contada_convertida', 'posicao_convertida', x->'posicao_convertida'))
          from jsonb_array_elements(public._inventario_conversoes(p_inventario_id)) x), '[]'::jsonb);
    end $fn$$novafn$;
  revoke all on function public.inventario_conversoes_lista(uuid) from public, anon;
  grant execute on function public.inventario_conversoes_lista(uuid) to authenticated;

  insert into public.implantacao_etapas (etapa, instalada_em, detalhe)
  values ('inv_unidade_convertida_correcao2', now(), jsonb_build_object(
    'descricao', 'Correção 2: a lista do inventário mostra quantidade e valor do ajuste na unidade convertida (mesma conta da janela de encerramento)'));

  -- conferência dentro do bloco
  if not has_function_privilege('authenticated', 'public.inventario_conversoes_lista(uuid)', 'execute')
     or has_function_privilege('anon', 'public.inventario_conversoes_lista(uuid)', 'execute') then
    raise exception 'PARADO: permissões da função não ficaram como esperado — nada foi alterado.';
  end if;
end $correcaodois$;

select etapa, to_char(instalada_em at time zone 'America/Manaus', 'DD/MM HH24:MI') as quando, detalhe->>'descricao' as descricao,
       has_function_privilege('authenticated', 'public.inventario_conversoes_lista(uuid)', 'execute') as app_le,
       has_function_privilege('anon', 'public.inventario_conversoes_lista(uuid)', 'execute') as visitante_le
  from public.implantacao_etapas where etapa like 'inv_unidade_convertida%' order by instalada_em;
