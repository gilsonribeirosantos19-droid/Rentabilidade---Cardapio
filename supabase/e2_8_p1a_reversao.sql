-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2.8 · PARTE 1A — fechamento versionado
-- Desliga as funções novas e devolve a tela de Usuários ao estado da S3.
-- PRESERVA: tabelas de versões, itens e marcos com TODO o conteúdo (se o fechamento já foi usado,
-- a fotografia continua guardada e só leitura). Os cabeçalhos em fechamento_custo ficam como estão
-- (meses fechados continuam travados). Permissões já concedidas ficam registradas.
-- Tudo ou nada. Não mexe em saldo, custo, entradas, saídas nem inventários.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $rev$
declare
  v_snap0 text; v_snap1 text; v_vers int; v_marcos int; v_con text; v_def text;
begin
  if not exists (select 1 from public.implantacao_etapas where etapa = 'e2_8_p1a') then
    raise exception 'PARADO, nada alterado: E2.8 Parte 1A não está registrada como instalada';
  end if;
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_snap0 from public.saldo_estoque;
  select count(*) into v_vers from public.fechamento_versoes;
  select count(*) into v_marcos from public.estoque_marco_inicial;

  -- 1. funções públicas: ninguém mais chama (ficam para auditoria do código; sem execução)
  revoke all on function public.fechamento_prevalidar(jsonb)        from public, anon, authenticated;
  revoke all on function public.fechamento_fechar(jsonb)            from public, anon, authenticated;
  revoke all on function public.fechamento_reabrir(jsonb)           from public, anon, authenticated;
  revoke all on function public.fechamento_desistir_revisao(jsonb)  from public, anon, authenticated;
  revoke all on function public.fechamento_marco_avaliar(jsonb)     from public, anon, authenticated;
  revoke all on function public.fechamento_marco_registrar(jsonb)   from public, anon, authenticated;

  -- 2. tabelas: continuam existindo, leitura por empresa mantida; triggers de proteção mantidos
  --    (a fotografia não pode ser alterada nem apagada nem depois da reversão)

  -- 3. permissão 'fechar_competencia' sai da lista se ninguém a recebeu; se alguém recebeu, a regra fica
  if not exists (select 1 from public.permissoes_especiais where permissao = 'fechar_competencia') then
    select c.conname, pg_get_constraintdef(c.oid) into v_con, v_def
      from pg_constraint c
     where c.conrelid = 'public.permissoes_especiais'::regclass and c.contype = 'c'
       and pg_get_constraintdef(c.oid) like '%fechar_competencia%'
     limit 1;
    if v_con is not null then
      execute format('alter table public.permissoes_especiais drop constraint %I', v_con);
      execute format('alter table public.permissoes_especiais add constraint %I %s', v_con,
                     replace(v_def, '''fechar_competencia''::text, ', ''));
    end if;
  end if;

  -- 4. tela de Usuários volta à versão da S3 (sem fechar/reabrir competência na lista)
    create or replace function public.salvar_permissoes_especiais(p jsonb)
    returns jsonb
    language plpgsql security definer set search_path = public as $fn$
    declare
      u       public.usuarios;
      v_alvo  public.usuarios;
      it      jsonb;
      v_perm  text;
      v_lojas uuid[];
      v_keep  text[] := '{}';
      v_pedido jsonb := '{}'::jsonb;
      v_atual  jsonb;
      v_mot   text := nullif(btrim(p->>'motivo'), '');
      c_geridas constant text[] := array['excluir_entrada_com_dependencias', 'estornar_nfe_com_dependencias', 'reabrir_inventario', 'ajustar_custo_medio'];
    begin
      if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
      select * into u from public.usuarios where id = auth.uid();
      if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
      if lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' then
        raise exception 'Somente administradores podem conceder ou retirar permissões especiais.';
      end if;
  
      select * into v_alvo from public.usuarios where id = (p->>'usuario_id')::uuid and tenant_id = u.tenant_id;
      if not found then raise exception 'Usuário não encontrado.'; end if;
  
      -- monta o pedido (permissão → lojas) e confere a lista fechada e as lojas do usuário
      for it in select * from jsonb_array_elements(coalesce(p->'permissoes', '[]'::jsonb)) loop
        v_perm := it->>'permissao';
        if v_perm is null or not (v_perm = any (c_geridas)) then
          raise exception 'Permissão especial desconhecida: %', coalesce(v_perm, '(vazia)');
        end if;
        v_lojas := case when jsonb_typeof(it->'lojas') = 'array' and jsonb_array_length(it->'lojas') > 0
                        then array(select distinct x::uuid from jsonb_array_elements_text(it->'lojas') x order by 1)
                        else null end;
        if v_lojas is not null and exists (
             select 1 from unnest(v_lojas) l where not public._usuario_acessa_loja(v_alvo.id, l)) then
          raise exception 'Uma das lojas escolhidas não está entre as lojas que % acessa. Ajuste o acesso do usuário primeiro.', coalesce(v_alvo.nome, 'o usuário');
        end if;
        v_pedido := v_pedido || jsonb_build_object(v_perm, to_jsonb(v_lojas));
      end loop;
  
      -- AUTOCONCESSÃO: ninguém altera as próprias permissões especiais (nem administrador)
      if v_alvo.id = u.id then
        select coalesce(jsonb_object_agg(pe.permissao,
                          to_jsonb(case when pe.lojas is null then null else array(select x from unnest(pe.lojas) x order by 1) end)), '{}'::jsonb)
          into v_atual
          from public.permissoes_especiais pe
         where pe.tenant_id = u.tenant_id and pe.usuario_id = u.id and pe.permissao = any (c_geridas);
        if v_atual is distinct from v_pedido then
          raise exception 'Você não pode alterar as suas próprias permissões especiais. Peça a outro administrador. Nada foi alterado.';
        end if;
        return jsonb_build_object('ok', true, 'sem_alteracao', true);
      end if;
  
      for v_perm in select jsonb_object_keys(v_pedido) loop
        v_lojas := case when jsonb_typeof(v_pedido->v_perm) = 'array'
                        then array(select x::uuid from jsonb_array_elements_text(v_pedido->v_perm) x) end;
        insert into public.permissoes_especiais (tenant_id, usuario_id, permissao, lojas, motivo, concedida_por, concedida_por_id, concedida_em)
        values (u.tenant_id, v_alvo.id, v_perm, v_lojas, v_mot, coalesce(u.nome, u.email, u.id::text), u.id, now())
        on conflict (tenant_id, usuario_id, permissao) do update
           set lojas = excluded.lojas,
               motivo = coalesce(excluded.motivo, public.permissoes_especiais.motivo),
               concedida_por = excluded.concedida_por,
               concedida_por_id = excluded.concedida_por_id,
               concedida_em = now()
         where public.permissoes_especiais.lojas is distinct from excluded.lojas;
        v_keep := v_keep || v_perm;
      end loop;
  
      delete from public.permissoes_especiais
       where tenant_id = u.tenant_id and usuario_id = v_alvo.id
         and permissao = any (c_geridas) and not (permissao = any (v_keep));
  
      return jsonb_build_object('ok', true, 'permissoes', to_jsonb(v_keep));
    end $fn$;
    revoke all on function public.salvar_permissoes_especiais(jsonb) from public, anon;
    grant execute on function public.salvar_permissoes_especiais(jsonb) to authenticated;

  -- 5. conferência: nada de saldo/custo mudou e nenhuma versão/marco foi apagado
  select md5(coalesce(string_agg(tenant_id::text || loja_id::text || insumo_id::text || quantidade::text || coalesce(custo_medio::text, '-'), ',' order by tenant_id, loja_id, insumo_id), ''))
    into v_snap1 from public.saldo_estoque;
  if v_snap0 <> v_snap1 then raise exception 'PARADO, nada alterado: saldo/custo mudou durante a reversão'; end if;
  if (select count(*) from public.fechamento_versoes) <> v_vers or (select count(*) from public.estoque_marco_inicial) <> v_marcos then
    raise exception 'PARADO, nada alterado: versões ou marcos mudaram durante a reversão';
  end if;

  update public.implantacao_etapas
     set etapa = 'e2_8_p1a_revertida_' || to_char(now() at time zone 'America/Manaus', 'YYYYMMDD_HH24MI'),
         detalhe = coalesce(detalhe, '{}'::jsonb) || jsonb_build_object('revertida_em', now(), 'versoes_preservadas', v_vers, 'marcos_preservados', v_marcos)
   where etapa = 'e2_8_p1a';
  raise notice 'Reversão concluída: % versão(ões) e % marco(s) preservados', v_vers, v_marcos;
end $rev$;
