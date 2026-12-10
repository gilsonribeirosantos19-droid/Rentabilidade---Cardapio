-- ════════════════════════════════════════════════════════════════════════════════════════════
-- REVERSÃO da E2 · ETAPA 3 (desfaz supabase/e2_etapa3_entrada_nfe_custo.sql)
-- • Movimentos já feitos pelo motor FICAM no razão (nada é reprocessado nem apagado).
-- • Registros já gravados na auditoria FICAM (só-anexar).
-- • estornar_nfe volta EXATAMENTE à versão anterior (copiada de supabase/contencao_recalculo.sql).
-- • ATENÇÃO: antes de reverter, voltar as telas Entradas/Ajuste de Custo Médio para a versão anterior.
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

drop trigger if exists trg_aud_entradas_upd on public.entradas_estoque;
drop trigger if exists trg_aud_saidas_upd   on public.saidas_estoque;

drop function if exists public.excluir_entrada_estoque(jsonb);
drop function if exists public.ajustar_custo_medio(jsonb);

-- estornar_nfe ORIGINAL
create or replace function public.estornar_nfe(p_nfe_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u          public.usuarios;
  v_nfe      public.nfe_recebidas%rowtype;
  v_ref      text;
  v_chave    text;
  v_tenant   uuid;
  v_gerente  boolean;
  r          record;
  v_q        numeric;
  v_cm       numeric;
  v_nq       numeric;
  v_ncm      numeric;
  v_pares    int := 0;
  v_apagadas int := 0;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;

  -- trava a nota: dois estornos ao mesmo tempo não passam
  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id for update;
  if not found or v_nfe.tenant_id is distinct from u.tenant_id then raise exception 'NF-e não encontrada'; end if;

  v_tenant  := v_nfe.tenant_id;
  v_ref     := v_nfe.numero::text || '/' || v_nfe.serie::text;
  v_chave   := v_nfe.chave_acesso;
  v_gerente := lower(coalesce(nullif(u.role, ''), u.perfil, '')) = 'gerente';

  -- 1) o que ESTA nota lançou, por insumo/loja (quantidade e valor)
  drop table if exists _estorno_itens;
  create temp table _estorno_itens on commit drop as
    select insumo_id, loja_id,
           sum(coalesce(quantidade, 0)) as qtd,
           sum(coalesce(quantidade, 0) * coalesce(custo_unitario, 0)) as valor
      from public.entradas_estoque
     where tenant_id = v_tenant
       and ( (v_chave is not null and chave_acesso = v_chave)
             or (chave_acesso is null and nfe_numero = v_ref) )
     group by insumo_id, loja_id;
  select count(*) into v_pares from _estorno_itens;

  if v_gerente and exists (select 1 from _estorno_itens where loja_id is distinct from u.loja_id) then
    raise exception 'Sem acesso para estornar nota de outra loja.';
  end if;

  -- 2) trava os saldos afetados (ordem fixa)
  perform 1 from public.saldo_estoque s
    join _estorno_itens i on i.insumo_id = s.insumo_id and i.loja_id = s.loja_id
   where s.tenant_id = v_tenant
   order by s.loja_id, s.insumo_id
     for update of s;

  -- 3) apaga as entradas desta nota (o gatilho de mês fechado barra se a data estiver fechada;
  --    a auditoria de entradas registra cada exclusão)
  delete from public.entradas_estoque
   where tenant_id = v_tenant
     and ( (v_chave is not null and chave_acesso = v_chave)
           or (chave_acesso is null and nfe_numero = v_ref) );
  get diagnostics v_apagadas = row_count;

  -- 4) desconta SÓ o que a nota lançou (delta) e registra antes/depois
  for r in select * from _estorno_itens where loja_id is not null order by loja_id, insumo_id loop
    select quantidade, custo_medio into v_q, v_cm
      from public.saldo_estoque
     where tenant_id = v_tenant and insumo_id = r.insumo_id and loja_id = r.loja_id;
    v_q  := coalesce(v_q, 0);
    v_cm := coalesce(v_cm, 0);
    v_nq := v_q - r.qtd;
    v_ncm := v_cm;
    -- custo: tira o valor da nota da média SÓ se o saldo ainda contém a nota inteira; senão mantém
    if v_nq > 0 and v_q >= r.qtd then
      v_ncm := (v_q * v_cm - r.valor) / v_nq;
      if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
    end if;
    insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
    values (v_tenant, r.insumo_id, r.loja_id, round(v_nq, 4), round(v_ncm, 6), now())
    on conflict (tenant_id, insumo_id, loja_id)
    do update set quantidade = excluded.quantidade, custo_medio = excluded.custo_medio, atualizado_em = now();
    insert into public.custo_medio_ajustes_log
      (tenant_id, loja_id, insumo_id, origem, referencia, qtd_antes, qtd_depois, custo_antes, custo_depois, usuario_id, usuario_nome)
    values (v_tenant, r.loja_id, r.insumo_id, 'estorno_nfe', 'NF-e ' || v_ref, v_q, round(v_nq, 4), v_cm, round(v_ncm, 6), u.id, u.nome);
  end loop;

  -- 5) devolve a nota ao Monitor — SEMPRE (mesmo sem entradas: destrava nota presa)
  update public.nfe_recebidas set status = 'pronta', processada_em = null where id = p_nfe_id;

  -- 6) log da nota (não derruba o estorno se a tabela de log falhar)
  begin
    insert into public.nfe_log (tenant_id, nfe_id, acao, descricao)
    values (v_tenant, p_nfe_id, 'estorno',
      'NF-e ' || v_nfe.numero || ' estornada (delta) — ' || v_apagadas
      || ' entradas removidas, ' || v_pares || ' itens descontados do saldo; voltou ao Monitor');
  exception when others then null; end;

  return jsonb_build_object('ok', true, 'apagadas', v_apagadas, 'pares', v_pares, 'ref', v_ref);
end $$;

revoke all on function public.estornar_nfe(uuid) from public, anon;
grant execute on function public.estornar_nfe(uuid) to authenticated;

commit;

select 'excluir_entrada_estoque existe' as item, (to_regprocedure('public.excluir_entrada_estoque(jsonb)') is not null)::text as valor
union all select 'ajustar_custo_medio existe', (to_regprocedure('public.ajustar_custo_medio(jsonb)') is not null)::text
union all select 'estornar_nfe usa motor', (select prosrc ilike '%estoque_movimentar%' from pg_proc where oid = 'public.estornar_nfe(uuid)'::regprocedure)::text;
