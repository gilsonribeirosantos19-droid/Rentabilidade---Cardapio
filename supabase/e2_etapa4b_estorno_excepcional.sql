-- ════════════════════════════════════════════════════════════════════════════════════════════
-- E2 · ETAPA 4B — ESTORNO EXCEPCIONAL DE NF-e + PERMISSÕES ESPECIAIS POR LOJA
--   1) Log da NF-e passa a aceitar 'estorno' (antes o registro era descartado em silêncio)
--   2) Permissões especiais por LOJA (configuráveis no cadastro de usuários; só administrador concede)
--   3) Simulação do estorno (só leitura) — item a item: saldo e custo antes/depois, dependências
--   4) Estorno em 4 níveis:
--        desfazer  : nota ainda NÃO concluída, lançada há minutos (o Monitor desfazendo uma falha)
--        livre     : sem dependência e no estoque há até 7 dias → igual a hoje
--        exceção   : saídas registradas depois OU nota há mais de 7 dias no estoque (sem baixa
--                    automática, a mercadoria pode ter sido consumida) → permissão especial na loja
--                    + simulação conferida + justificativa; custo marcado PROVISÓRIO
--        bloqueado : competência fechada, inventário, ajuste, transferência, produção posterior,
--                    ou saldo menor que a nota → nem a exceção libera; mensagem com orientação
--   5) Exclusão de entrada manual: a permissão especial passa a respeitar a LOJA
--
-- Sem correção retroativa. Reversão: sql_avulso/e2_etapa4b_reversao.sql
-- ════════════════════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1) LOG DA NF-e aceita 'estorno' ───────────────────────────────────────────────────────────
do $$
declare v_con text; v_def text;
begin
  select c.conname, pg_get_constraintdef(c.oid) into v_con, v_def
    from pg_constraint c
   where c.conrelid = 'public.nfe_log'::regclass and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%acao%'
   limit 1;
  if v_con is not null and v_def not like '%''estorno''%' then
    if position('ARRAY[' in v_def) = 0 then
      raise exception 'Formato inesperado da regra do log da NF-e: %', v_def;
    end if;
    execute format('alter table public.nfe_log drop constraint %I', v_con);
    execute format('alter table public.nfe_log add constraint %I %s', v_con,
                   replace(v_def, 'ARRAY[', 'ARRAY[''estorno''::text, '));
  end if;
end $$;

-- ── 2) PERMISSÕES ESPECIAIS POR LOJA ────────────────────────────────────────────────────────
--    lojas = null/vazio → vale em todas as lojas que o usuário acessa (acompanha o cadastro dele)
alter table public.permissoes_especiais add column if not exists lojas uuid[];
alter table public.permissoes_especiais add column if not exists concedida_por_id uuid;

-- acesso do usuário à loja (mesma regra do restante do sistema: admin = todas; gerente = a dele;
-- supervisor = as concedidas; sem loja definida = todas do tenant)
create or replace function public._usuario_acessa_loja(p_uid uuid, p_loja uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
      from public.usuarios u
      join public.lojas l on l.id = p_loja and l.tenant_id = u.tenant_id
     where u.id = p_uid
       and u.ativo is not false
       and ( lower(coalesce(nullif(u.role, ''), u.perfil, '')) like 'admin%'
             or (u.loja_id is null and coalesce(array_length(u.lojas_acesso, 1), 0) = 0)
             or p_loja = u.loja_id
             or p_loja::text = any (coalesce(u.lojas_acesso::text[], '{}'::text[])) ))
$$;
revoke all on function public._usuario_acessa_loja(uuid, uuid) from public, anon, authenticated;

-- permissão especial NESTA loja (a de 1 argumento, da 4A, continua: "tem em alguma loja")
create or replace function public.tem_permissao_especial(p_permissao text, p_loja uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.permissoes_especiais pe
      join public.usuarios u on u.id = pe.usuario_id
     where pe.usuario_id = auth.uid()
       and pe.tenant_id = u.tenant_id
       and pe.permissao = p_permissao
       and u.ativo is not false
       and (pe.lojas is null or cardinality(pe.lojas) = 0 or p_loja = any (pe.lojas)))
     and public._usuario_acessa_loja(auth.uid(), p_loja)
$$;
revoke all on function public.tem_permissao_especial(text, uuid) from public, anon;
grant execute on function public.tem_permissao_especial(text, uuid) to authenticated;

-- conceder / alterar / retirar (SÓ administrador; tudo registrado na auditoria)
--   p = { usuario_id, permissoes: [ { permissao, lojas: [uuid] | null } ], motivo }
--   a lista enviada SUBSTITUI as permissões gerenciadas por esta tela (as não enviadas são retiradas)
create or replace function public.salvar_permissoes_especiais(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u       public.usuarios;
  v_alvo  public.usuarios;
  it      jsonb;
  v_perm  text;
  v_lojas uuid[];
  v_keep  text[] := '{}';
  v_mot   text := nullif(btrim(p->>'motivo'), '');
  c_geridas constant text[] := array['excluir_entrada_com_dependencias', 'estornar_nfe_com_dependencias'];
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
  if lower(coalesce(nullif(u.role, ''), u.perfil, '')) not like 'admin%' then
    raise exception 'Somente administradores podem conceder ou retirar permissões especiais.';
  end if;

  select * into v_alvo from public.usuarios where id = (p->>'usuario_id')::uuid and tenant_id = u.tenant_id;
  if not found then raise exception 'Usuário não encontrado.'; end if;

  for it in select * from jsonb_array_elements(coalesce(p->'permissoes', '[]'::jsonb)) loop
    v_perm := it->>'permissao';
    if v_perm is null or not (v_perm = any (c_geridas)) then
      raise exception 'Permissão especial desconhecida: %', coalesce(v_perm, '(vazia)');
    end if;
    v_lojas := case when jsonb_typeof(it->'lojas') = 'array' and jsonb_array_length(it->'lojas') > 0
                    then array(select x::uuid from jsonb_array_elements_text(it->'lojas') x)
                    else null end;
    if v_lojas is not null and exists (
         select 1 from unnest(v_lojas) l where not public._usuario_acessa_loja(v_alvo.id, l)) then
      raise exception 'Uma das lojas escolhidas não está entre as lojas que % acessa. Ajuste o acesso do usuário primeiro.', coalesce(v_alvo.nome, 'o usuário');
    end if;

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
end $$;
revoke all on function public.salvar_permissoes_especiais(jsonb) from public, anon;
grant execute on function public.salvar_permissoes_especiais(jsonb) to authenticated;

-- ── 3) ANÁLISE DO ESTORNO (usada pela simulação e revalidada na confirmação) ─────────────────
create or replace function public._estorno_nfe_analisar(p_nfe_id uuid, p_travar boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c_dias      constant int := 7;              -- até 7 dias no estoque sem dependência = livre
  v_nfe       public.nfe_recebidas%rowtype;
  v_ref       text;
  v_chave     text;
  r           record;
  v_q numeric; v_cm numeric; v_nq numeric; v_ncm numeric;
  v_dep       jsonb;
  v_mot       text[];
  v_niv       text;
  v_fechs     text;
  v_rmin timestamptz; v_rmax timestamptz;
  v_reg_min timestamptz; v_reg_max timestamptz; v_desde_min timestamptz;
  v_n int := 0; v_sem_razao int := 0; v_n_saidas int := 0;
  v_tem_fechado boolean := false; v_tem_bloq boolean := false; v_tem_exc boolean := false;
  v_itens     jsonb := '[]'::jsonb;
  v_todos_mot text[] := '{}';
  v_motivos   text[] := '{}';
  v_orient    text[] := '{}';
  v_idade     numeric;
  v_nivel     text;
  v_pode      boolean := true;
  v_comp_hoje text := to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM');
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id;
  if not found or v_nfe.tenant_id is distinct from (select tenant_id from public.usuarios where id = auth.uid()) then
    raise exception 'NF-e não encontrada';
  end if;
  v_ref   := v_nfe.numero::text || '/' || v_nfe.serie::text;
  v_chave := v_nfe.chave_acesso;

  for r in
    select e.insumo_id, e.loja_id,
           sum(coalesce(e.quantidade, 0)) as qtd,
           sum(coalesce(e.quantidade, 0) * coalesce(e.custo_unitario, 0)) as valor,
           min(e.criado_em) as desde,
           array_agg(e.id::text) as ids,
           max(i.nome) as insumo_nome,
           max(l.nome) as loja_nome
      from public.entradas_estoque e
      left join public.insumos i on i.id = e.insumo_id
      left join public.lojas   l on l.id = e.loja_id
     where e.tenant_id = v_nfe.tenant_id
       and e.loja_id is not null
       and ( (v_chave is not null and e.chave_acesso = v_chave)
             or (e.chave_acesso is null and e.nfe_numero = v_ref) )
     group by e.insumo_id, e.loja_id
     order by e.loja_id, e.insumo_id
  loop
    v_n := v_n + 1;
    if not public._usuario_acessa_loja(auth.uid(), r.loja_id) then
      raise exception 'Sem acesso para estornar nota de outra loja.';
    end if;

    if p_travar then
      perform 1 from public.saldo_estoque s
       where s.tenant_id = v_nfe.tenant_id and s.loja_id = r.loja_id and s.insumo_id = r.insumo_id
         for update;
    end if;
    select quantidade, custo_medio into v_q, v_cm
      from public.saldo_estoque
     where tenant_id = v_nfe.tenant_id and loja_id = r.loja_id and insumo_id = r.insumo_id;
    v_q  := coalesce(v_q, 0);
    v_cm := coalesce(v_cm, 0);
    v_nq := round(v_q - r.qtd, 4);
    v_ncm := v_cm;
    if v_nq > 0 and v_q >= r.qtd then
      v_ncm := (v_q * v_cm - r.valor) / v_nq;
      if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
    end if;
    v_ncm := round(v_ncm, 6);

    -- quando a nota ENTROU no sistema (livro-razão do motor — não editável pelo app)
    select min(z.registrado_em), max(z.registrado_em) into v_rmin, v_rmax
      from public.estoque_razao z
     where z.tenant_id = v_nfe.tenant_id and z.loja_id = r.loja_id and z.insumo_id = r.insumo_id
       and z.origem_id = any (r.ids) and z.delta_qtd > 0;
    if v_rmin is null then v_sem_razao := v_sem_razao + 1; end if;
    v_reg_min   := least(v_reg_min, v_rmin);
    v_reg_max   := greatest(v_reg_max, v_rmax);
    v_desde_min := least(v_desde_min, r.desde);

    -- o que aconteceu DEPOIS da entrada neste insumo/loja
    v_dep := public._estoque_dependencias(v_nfe.tenant_id, r.loja_id, r.insumo_id, r.desde, null);
    v_mot := array_remove(array[
      case when (v_dep->>'inventarios')::int > 0 then 'inventário posterior' end,
      case when (v_dep->>'saidas_ajuste')::int + (v_dep->>'entradas_ajuste_qtd')::int > 0 then 'ajuste de estoque posterior' end,
      case when (v_dep->>'entradas_ajuste_custo')::int > 0 then 'ajuste de custo médio posterior' end,
      case when (v_dep->>'saidas_transferencia')::int + (v_dep->>'entradas_transferencia')::int > 0 then 'transferência posterior' end,
      case when (v_dep->>'saidas_producao')::int + (v_dep->>'entradas_producao')::int > 0 then 'produção posterior' end,
      case when r.qtd > 0 and v_q < r.qtd then 'saldo atual menor que a quantidade da nota' end
    ], null);

    -- competência fechada: a da ENTRADA e a ATUAL (data da correção)
    select string_agg(distinct f.competencia, ', ') into v_fechs
      from public.fechamento_custo f
     where f.tenant_id = v_nfe.tenant_id and f.loja_id = r.loja_id and f.situacao = 'fechado'
       and f.competencia in (to_char(r.desde at time zone 'America/Sao_Paulo', 'YYYY-MM'), v_comp_hoje);
    if v_fechs is not null then
      v_mot := v_mot || ('competência fechada (' || v_fechs || ')');
      v_tem_fechado := true;
    end if;

    if cardinality(v_mot) > 0 then
      v_niv := 'bloqueado'; v_tem_bloq := true;
    elsif (v_dep->>'saidas_consumo')::int > 0 then
      v_niv := 'excecao'; v_tem_exc := true; v_n_saidas := v_n_saidas + 1;
    else
      v_niv := 'livre';
    end if;
    v_todos_mot := v_todos_mot || v_mot;

    if not public.tem_permissao_especial('estornar_nfe_com_dependencias', r.loja_id) then
      v_pode := false;
    end if;

    v_itens := v_itens || jsonb_build_array(jsonb_build_object(
      'insumo_id', r.insumo_id, 'insumo', coalesce(r.insumo_nome, '—'),
      'loja_id', r.loja_id, 'loja', coalesce(r.loja_nome, '—'),
      'qtd', round(r.qtd, 4), 'valor', round(r.valor, 2),
      'saldo_antes', round(v_q, 4), 'saldo_depois', v_nq,
      'custo_antes', round(v_cm, 6), 'custo_depois', v_ncm,
      'saidas_depois', (v_dep->>'saidas_consumo')::int,
      'motivos', to_jsonb(v_mot), 'nivel', v_niv));
  end loop;

  v_idade := round((extract(epoch from (now() - coalesce(v_reg_max, v_desde_min, now()))) / 86400)::numeric, 1);

  if v_n = 0 then
    v_nivel := 'livre';                                   -- nota sem entradas: só destrava
  elsif v_tem_fechado then
    v_nivel := 'bloqueado';                               -- nada passa por cima de competência fechada
  elsif v_nfe.status is distinct from 'processada' and v_sem_razao = 0
        and v_reg_min > now() - interval '30 minutes' then
    v_nivel := 'desfazer';                                -- processamento que falhou no meio (Monitor)
  elsif v_tem_bloq then
    v_nivel := 'bloqueado';
  elsif v_tem_exc or v_idade > c_dias then
    v_nivel := 'excecao';
  else
    v_nivel := 'livre';
  end if;

  if v_nivel = 'bloqueado' then
    v_motivos := array(select distinct m from unnest(v_todos_mot) m order by 1);
    if exists (select 1 from unnest(v_todos_mot) m where m like 'competência fechada%') then
      v_orient := v_orient || 'O mês está fechado no Fechamento de Custo. O estorno só é possível depois da reabertura da competência, que é um processo próprio, com permissão específica.'::text;
    end if;
    if 'inventário posterior' = any (v_todos_mot) then
      v_orient := v_orient || 'Os itens já foram contados em inventário depois da entrada; estornar agora desfaria uma contagem conferida. Diferença de quantidade se acerta na próxima contagem; correção de valor ou custo aguarda o estorno rastreável (em desenvolvimento) — fale com a diretoria.'::text;
    end if;
    if exists (select 1 from unnest(v_todos_mot) m where m like 'ajuste%') then
      v_orient := v_orient || 'Houve ajuste de estoque ou de custo médio depois da entrada, que já considerou esta nota. A correção será feita pelo estorno rastreável (em desenvolvimento) — fale com a diretoria.'::text;
    end if;
    if exists (select 1 from unnest(v_todos_mot) m where m in ('transferência posterior', 'produção posterior')) then
      v_orient := v_orient || 'Parte da mercadoria já foi transferida ou usada em produção. A correção deve partir desse processo (pela origem) — fale com a diretoria.'::text;
    end if;
    if 'saldo atual menor que a quantidade da nota' = any (v_todos_mot) then
      v_orient := v_orient || 'O saldo atual é menor que a quantidade da nota: parte da mercadoria já saiu do estoque. Confira o estoque físico; a correção será feita pelo estorno rastreável (em desenvolvimento) — fale com a diretoria.'::text;
    end if;
  elsif v_nivel = 'excecao' then
    if v_n_saidas > 0 then
      v_motivos := v_motivos || format('%s item(ns) com saída registrada depois da entrada', v_n_saidas);
    end if;
    if v_idade > c_dias then
      v_motivos := v_motivos || format('nota no estoque há %s dias (sem baixa automática pelas vendas, a mercadoria pode ter sido consumida mesmo sem saída registrada)', replace(v_idade::text, '.', ','));
    end if;
    v_orient := v_orient || 'Confira a simulação item a item. O custo após o estorno é PROVISÓRIO até a regra definitiva de valorização. Somente usuário com a permissão especial nesta loja pode confirmar, com justificativa.'::text;
  end if;

  return jsonb_build_object(
    'nfe_id', p_nfe_id, 'ref', v_ref, 'fornecedor', v_nfe.nome_emitente,
    'nivel', v_nivel, 'motivos', to_jsonb(v_motivos), 'orientacoes', to_jsonb(v_orient),
    'itens', v_itens, 'idade_dias', v_idade, 'limite_dias', c_dias,
    'pode_excecao', v_pode, 'custo_provisorio', v_nivel = 'excecao',
    'assinatura', md5(jsonb_build_object('nivel', v_nivel, 'itens', v_itens)::text));
end $$;
revoke all on function public._estorno_nfe_analisar(uuid, boolean) from public, anon, authenticated;

-- simulação (só leitura) para a tela
create or replace function public.simular_estorno_nfe(p_nfe_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return public._estorno_nfe_analisar(p_nfe_id, false);
end $$;
revoke all on function public.simular_estorno_nfe(uuid) from public, anon;
grant execute on function public.simular_estorno_nfe(uuid) to authenticated;

-- ── 4) APLICAÇÃO DO ESTORNO (mesma conta por delta da etapa 3, pelo motor) ───────────────────
--    p_just preenchida = estorno excepcional: a trava de lançamento automático registra cada
--    entrada apagada com a justificativa (exceção autorizada e rastreável)
create or replace function public._estornar_nfe_aplicar(p_nfe_id uuid, p_just text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u          public.usuarios;
  v_nfe      public.nfe_recebidas%rowtype;
  v_ref      text;
  v_chave    text;
  v_tenant   uuid;
  r          record;
  v_q        numeric;
  v_cm       numeric;
  v_nq       numeric;
  v_ncm      numeric;
  v_pares    int := 0;
  v_apagadas int := 0;
begin
  select * into u from public.usuarios where id = auth.uid();
  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id;
  v_tenant := v_nfe.tenant_id;
  v_ref    := v_nfe.numero::text || '/' || v_nfe.serie::text;
  v_chave  := v_nfe.chave_acesso;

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

  perform 1 from public.saldo_estoque s
    join _estorno_itens i on i.insumo_id = s.insumo_id and i.loja_id = s.loja_id
   where s.tenant_id = v_tenant
   order by s.loja_id, s.insumo_id
     for update of s;

  if p_just is not null then
    perform set_config('aiko.excecao_autorizada', 'Estorno excepcional NF-e ' || v_ref || ': ' || p_just, true);
  end if;
  delete from public.entradas_estoque
   where tenant_id = v_tenant
     and ( (v_chave is not null and chave_acesso = v_chave)
           or (chave_acesso is null and nfe_numero = v_ref) );
  get diagnostics v_apagadas = row_count;
  if p_just is not null then
    perform set_config('aiko.excecao_autorizada', '', true);
  end if;

  for r in select * from _estorno_itens where loja_id is not null order by loja_id, insumo_id loop
    select quantidade, custo_medio into v_q, v_cm
      from public.saldo_estoque
     where tenant_id = v_tenant and insumo_id = r.insumo_id and loja_id = r.loja_id;
    v_q  := coalesce(v_q, 0);
    v_cm := coalesce(v_cm, 0);
    v_nq := v_q - r.qtd;
    v_ncm := v_cm;
    if v_nq > 0 and v_q >= r.qtd then
      v_ncm := (v_q * v_cm - r.valor) / v_nq;
      if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
    end if;

    if r.qtd <> 0 then
      perform public.estoque_movimentar(
        p_tenant => v_tenant, p_loja => r.loja_id, p_insumo => r.insumo_id, p_delta_qtd => -r.qtd,
        p_origem_tipo => 'estorno_nfe', p_origem_id => p_nfe_id::text, p_documento => 'NF-e ' || v_ref,
        p_motivo => case when p_just is null then 'estorno da NF-e ' || v_ref
                         else 'estorno EXCEPCIONAL da NF-e ' || v_ref || ': ' || p_just end,
        p_permite_negativo => true);
    end if;
    if round(v_ncm, 6) is distinct from round(v_cm, 6) then
      perform public.estoque_movimentar(
        p_tenant => v_tenant, p_loja => r.loja_id, p_insumo => r.insumo_id, p_delta_qtd => 0,
        p_origem_tipo => 'estorno_nfe', p_custo_novo => round(v_ncm, 6), p_origem_id => p_nfe_id::text,
        p_documento => 'NF-e ' || v_ref,
        p_motivo => case when p_just is null then 'custo médio sem o valor da NF-e ' || v_ref
                         else 'custo médio PROVISÓRIO sem o valor da NF-e ' || v_ref end);
    end if;

    insert into public.custo_medio_ajustes_log
      (tenant_id, loja_id, insumo_id, origem, referencia, qtd_antes, qtd_depois, custo_antes, custo_depois, usuario_id, usuario_nome)
    values (v_tenant, r.loja_id, r.insumo_id, 'estorno_nfe', 'NF-e ' || v_ref, v_q, round(v_nq, 4), v_cm, round(v_ncm, 6), u.id, u.nome);
  end loop;

  update public.nfe_recebidas set status = 'pronta', processada_em = null where id = p_nfe_id;

  begin
    insert into public.nfe_log (tenant_id, nfe_id, usuario_id, acao, descricao)
    values (v_tenant, p_nfe_id, u.id, 'estorno',
      'NF-e ' || v_nfe.numero || case when p_just is null then ' estornada' else ' estornada (EXCEPCIONAL)' end
      || ' — ' || v_apagadas || ' entradas removidas, ' || v_pares || ' itens descontados do saldo; voltou ao Monitor'
      || case when p_just is null then '' else '. Justificativa: ' || p_just end);
  exception when others then null; end;

  return jsonb_build_object('ok', true, 'apagadas', v_apagadas, 'pares', v_pares, 'ref', v_ref);
end $$;
revoke all on function public._estornar_nfe_aplicar(uuid, text) from public, anon, authenticated;

-- ── 5) ESTORNO COMUM (tela e Monitor) — livre / desfazer; exceção e bloqueio são recusados ────
create or replace function public.estornar_nfe(p_nfe_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u     public.usuarios;
  v_nfe public.nfe_recebidas%rowtype;
  v_an  jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;

  select * into v_nfe from public.nfe_recebidas where id = p_nfe_id for update;   -- dois estornos ao mesmo tempo não passam
  if not found or v_nfe.tenant_id is distinct from u.tenant_id then raise exception 'NF-e não encontrada'; end if;

  v_an := public._estorno_nfe_analisar(p_nfe_id, true);
  if v_an->>'nivel' = 'bloqueado' then
    raise exception 'Não é possível estornar a NF-e %: %. %', v_an->>'ref',
      array_to_string(array(select jsonb_array_elements_text(v_an->'motivos')), '; '),
      array_to_string(array(select jsonb_array_elements_text(v_an->'orientacoes')), ' ');
  end if;
  if v_an->>'nivel' = 'excecao' then
    raise exception 'A NF-e % precisa de estorno excepcional: %. Use "Estornar nota" em Entradas Processadas — a tela mostra a simulação e pede a justificativa.', v_an->>'ref',
      array_to_string(array(select jsonb_array_elements_text(v_an->'motivos')), '; ');
  end if;

  return public._estornar_nfe_aplicar(p_nfe_id, null) || jsonb_build_object('nivel', v_an->>'nivel');
end $$;
revoke all on function public.estornar_nfe(uuid) from public, anon;
grant execute on function public.estornar_nfe(uuid) to authenticated;

-- ── 6) ESTORNO EXCEPCIONAL — permissão na loja + simulação conferida + justificativa ──────────
--    p = { nfe_id, justificativa, assinatura (da simulação que o usuário viu), chave }
create or replace function public.estornar_nfe_excecao(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u         public.usuarios;
  v_id      uuid := (p->>'nfe_id')::uuid;
  v_just    text := nullif(btrim(p->>'justificativa'), '');
  v_ass     text := nullif(btrim(p->>'assinatura'), '');
  v_chave   text := nullif(btrim(p->>'chave'), '');
  v_nfe     public.nfe_recebidas%rowtype;
  v_an      jsonb;
  v_ent     jsonb;
  v_reserva jsonb;
  v_res     jsonb;
  it        jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  select * into u from public.usuarios where id = auth.uid();
  if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
  if v_id is null then raise exception 'NF-e obrigatória'; end if;

  select * into v_nfe from public.nfe_recebidas where id = v_id for update;
  if not found or v_nfe.tenant_id is distinct from u.tenant_id then raise exception 'NF-e não encontrada'; end if;

  -- trava contra repetição (clique duplo / reenvio): a 2ª chamada com a mesma chave responde 'já feita'
  v_reserva := public._estoque_reservar_chave(v_nfe.tenant_id, case when v_chave is not null then 'estorno_nfe:' || v_chave end, 'estorno_nfe');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  -- REVALIDA a simulação agora, com os saldos travados
  v_an := public._estorno_nfe_analisar(v_id, true);
  if v_an->>'nivel' = 'bloqueado' then
    raise exception 'Não é possível estornar a NF-e %: %. %', v_an->>'ref',
      array_to_string(array(select jsonb_array_elements_text(v_an->'motivos')), '; '),
      array_to_string(array(select jsonb_array_elements_text(v_an->'orientacoes')), ' ');
  end if;
  if v_ass is null or v_ass is distinct from v_an->>'assinatura' then
    raise exception 'A situação desta NF-e mudou desde a simulação (saldo, custo ou movimentações). Feche e abra a simulação de novo para conferir antes de confirmar.';
  end if;
  if v_an->>'nivel' <> 'excecao' then
    raise exception 'Esta NF-e não precisa de estorno excepcional — use o estorno comum.';
  end if;
  for it in select * from jsonb_array_elements(v_an->'itens') loop
    if not public.tem_permissao_especial('estornar_nfe_com_dependencias', (it->>'loja_id')::uuid) then
      raise exception 'Este estorno exige a permissão especial "estornar NF-e com dependências" na loja %.', it->>'loja';
    end if;
  end loop;
  if v_just is null or length(v_just) < 15 then
    raise exception 'Informe a justificativa do estorno excepcional (mínimo 15 caracteres).';
  end if;

  -- documento original preservado: a nota e as entradas como estavam antes do estorno
  select coalesce(jsonb_agg(to_jsonb(e) order by e.loja_id, e.insumo_id), '[]'::jsonb) into v_ent
    from public.entradas_estoque e
   where e.tenant_id = v_nfe.tenant_id
     and ( (v_nfe.chave_acesso is not null and e.chave_acesso = v_nfe.chave_acesso)
           or (e.chave_acesso is null and e.nfe_numero = v_nfe.numero::text || '/' || v_nfe.serie::text) );

  v_res := public._estornar_nfe_aplicar(v_id, v_just);

  insert into public.estoque_correcoes_excecao (tenant_id, tabela, registro_id, operacao, origem, antes, depois, motivo, usuario_id)
  values (v_nfe.tenant_id, 'nfe_recebidas', v_id, 'ESTORNO', 'estorno de NF-e com dependências',
          jsonb_build_object('nfe', to_jsonb(v_nfe) - 'xml', 'entradas', v_ent),
          jsonb_build_object('itens', v_an->'itens', 'motivos', v_an->'motivos', 'idade_dias', v_an->'idade_dias',
                             'custo_provisorio', true, 'assinatura', v_an->>'assinatura'),
          v_just, u.id);

  v_res := v_res || jsonb_build_object('nivel', 'excecao', 'custo_provisorio', true);
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;
revoke all on function public.estornar_nfe_excecao(jsonb) from public, anon;
grant execute on function public.estornar_nfe_excecao(jsonb) to authenticated;

-- ── 7) EXCLUSÃO DE ENTRADA MANUAL — permissão especial passa a respeitar a LOJA ───────────────
--    (idêntica à 4A; única troca: tem_permissao_especial(..., e.loja_id))
create or replace function public.excluir_entrada_estoque(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := (p->>'tenant_id')::uuid;
  v_id     uuid := (p->>'entrada_id')::uuid;
  v_chave  text := nullif(btrim(p->>'chave'), '');
  v_exc    text := nullif(btrim(p->>'excecao_motivo'), '');
  e public.entradas_estoque;
  v_origem text; v_q numeric; v_cm numeric; v_qtd numeric; v_valor numeric; v_nq numeric; v_ncm numeric;
  v_dep jsonb; v_nivel text; v_porque text;
  v_reserva jsonb; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
  if v_tenant is null or v_id is null then raise exception 'tenant/entrada são obrigatórios'; end if;
  if v_tenant is distinct from public.get_my_tenant_id() then raise exception 'Acesso negado (outro tenant)'; end if;

  -- trava contra repetição ANTES de procurar a entrada (a 2ª chamada com a mesma chave responde 'já feita')
  v_reserva := public._estoque_reservar_chave(v_tenant, case when v_chave is not null then 'excluir_entrada:' || v_chave end, 'excluir_entrada');
  if v_reserva ? 'duplicada' then
    return jsonb_build_object('ok', true, 'duplicada', true, 'resultado_original', v_reserva->'resultado_original');
  end if;

  select * into e from public.entradas_estoque where id = v_id and tenant_id = v_tenant for update;
  if not found then raise exception 'entrada não encontrada'; end if;
  if e.loja_id is null or e.insumo_id is null then raise exception 'entrada sem loja/insumo'; end if;
  v_origem := public.estoque_mov_origem('entradas_estoque', e.id, e.tipo, null, e.chave_acesso);
  if v_origem is not null then
    raise exception 'Esta entrada foi gerada automaticamente (%). Ela não pode ser excluída pela tela de entradas.', v_origem;
  end if;

  insert into public.saldo_estoque (tenant_id, insumo_id, loja_id, quantidade, custo_medio, atualizado_em)
  values (v_tenant, e.insumo_id, e.loja_id, 0, 0, now())
  on conflict (tenant_id, insumo_id, loja_id) do nothing;
  select quantidade, custo_medio into v_q, v_cm
    from public.saldo_estoque
   where tenant_id = v_tenant and insumo_id = e.insumo_id and loja_id = e.loja_id
   for update;
  v_q   := coalesce(v_q, 0);
  v_cm  := coalesce(v_cm, 0);
  v_qtd := coalesce(e.quantidade, 0);

  -- dependências
  v_dep := public._estoque_dependencias(v_tenant, e.loja_id, e.insumo_id, e.criado_em, e.id);
  v_porque := concat_ws(', ',
    case when (v_dep->>'inventarios')::int > 0 then 'inventário posterior' end,
    case when (v_dep->>'saidas_ajuste')::int + (v_dep->>'entradas_ajuste_qtd')::int > 0 then 'ajuste de estoque posterior' end,
    case when (v_dep->>'entradas_ajuste_custo')::int > 0 then 'ajuste de custo médio posterior' end,
    case when (v_dep->>'saidas_transferencia')::int + (v_dep->>'entradas_transferencia')::int > 0 then 'transferência posterior' end,
    case when (v_dep->>'saidas_producao')::int + (v_dep->>'entradas_producao')::int > 0 then 'produção posterior' end,
    case when v_qtd > 0 and v_q < v_qtd then 'saldo atual menor que a entrada (mercadoria já usada)' end);
  if v_porque <> '' then
    v_nivel := 'bloqueado';
  elsif (v_dep->>'saidas_consumo')::int > 0 then
    v_nivel := 'excecao';
  else
    v_nivel := 'livre';
  end if;

  if v_nivel = 'bloqueado' then
    raise exception 'Não é possível excluir esta entrada: %. O impacto no estoque e no custo não pode ser determinado com segurança — a correção deve ser feita pelo estorno rastreável (em desenvolvimento).', v_porque;
  end if;
  if v_nivel = 'excecao' then
    if not public.tem_permissao_especial('excluir_entrada_com_dependencias', e.loja_id) then
      raise exception 'Esta entrada já teve % saída(s) depois dela. A exclusão exige a permissão especial "excluir entrada com dependências".', (v_dep->>'saidas_consumo')::int;
    end if;
    if v_exc is null or length(v_exc) < 15 then
      raise exception 'Esta entrada já teve saídas depois dela. Informe a justificativa da exclusão (mínimo 15 caracteres).';
    end if;
  end if;

  -- conta (custo: tira o valor da entrada da média só se o saldo ainda contém a entrada inteira)
  v_valor := v_qtd * coalesce(e.custo_unitario, 0);
  v_nq  := round(v_q - v_qtd, 4);
  v_ncm := v_cm;
  if v_qtd > 0 and v_nq > 0 and v_q >= v_qtd then
    v_ncm := (v_q * v_cm - v_valor) / v_nq;
    if v_ncm is null or v_ncm <= 0 then v_ncm := v_cm; end if;
  end if;
  v_ncm := round(v_ncm, 6);

  delete from public.entradas_estoque where id = v_id and tenant_id = v_tenant;

  if v_qtd <> 0 then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => e.loja_id, p_insumo => e.insumo_id, p_delta_qtd => -v_qtd,
      p_origem_tipo => 'entrada_exclusao', p_origem_id => v_id::text, p_documento => 'entradas_estoque',
      p_motivo => format('exclusão de entrada manual: %s × %s', v_qtd, coalesce(e.custo_unitario, 0)),
      p_permite_negativo => true);
  end if;
  if v_ncm is distinct from round(v_cm, 6) then
    perform public.estoque_movimentar(
      p_tenant => v_tenant, p_loja => e.loja_id, p_insumo => e.insumo_id, p_delta_qtd => 0,
      p_origem_tipo => 'entrada_exclusao', p_custo_novo => v_ncm, p_origem_id => v_id::text,
      p_documento => 'entradas_estoque', p_motivo => 'custo médio sem o valor da entrada excluída');
  end if;

  -- exceção: documento original + motivo + responsável + impactos (custo marcado como provisório)
  if v_nivel = 'excecao' then
    insert into public.estoque_correcoes_excecao (tenant_id, tabela, registro_id, operacao, origem, antes, depois, motivo, usuario_id)
    values (v_tenant, 'entradas_estoque', v_id, 'DELETE', 'entrada manual com dependências', to_jsonb(e),
            jsonb_build_object('saldo_antes', v_q, 'saldo_depois', v_nq, 'custo_antes', round(v_cm, 6), 'custo_depois', v_ncm,
                               'custo_provisorio', true, 'dependencias', v_dep),
            v_exc, auth.uid());
  end if;

  v_res := jsonb_build_object('ok', true, 'saldo', v_nq, 'custo', v_ncm, 'nivel', v_nivel, 'custo_provisorio', v_nivel = 'excecao');
  if v_reserva ? 'reservada' then
    update public.estoque_operacoes set resultado = v_res where id = (v_reserva->>'reservada')::uuid;
  end if;
  return v_res;
end $$;
revoke all     on function public.excluir_entrada_estoque(jsonb) from public, anon;
grant  execute on function public.excluir_entrada_estoque(jsonb) to authenticated;

commit;

-- Conferência
select r.item, r.valor
  from (
    select 1 as o, 'log da NF-e aceita estorno' as item,
           exists (select 1 from pg_constraint c where c.conrelid = 'public.nfe_log'::regclass and c.contype = 'c'
                    and pg_get_constraintdef(c.oid) like '%''estorno''%')::text as valor
    union all select 2, 'permissão especial por loja (coluna lojas)',
           exists (select 1 from information_schema.columns where table_schema = 'public'
                    and table_name = 'permissoes_especiais' and column_name = 'lojas')::text
    union all select 3, 'estorno comum revalida pela análise',
           ((select prosrc from pg_proc where oid = 'public.estornar_nfe(uuid)'::regprocedure) like '%_estorno_nfe_analisar%')::text
    union all select 4, 'estorno excepcional instalado',
           (to_regprocedure('public.estornar_nfe_excecao(jsonb)') is not null
            and to_regprocedure('public.simular_estorno_nfe(uuid)') is not null)::text
    union all select 5, 'exclusão de entrada usa permissão por loja',
           ((select prosrc from pg_proc where oid = 'public.excluir_entrada_estoque(jsonb)'::regprocedure) like '%excluir_entrada_com_dependencias'', e.loja_id%')::text
    union all select 6, 'app executa análise interna (esperado false)',
           (has_function_privilege('authenticated', 'public._estorno_nfe_analisar(uuid, boolean)', 'execute')
            or has_function_privilege('authenticated', 'public._estornar_nfe_aplicar(uuid, text)', 'execute')
            or has_function_privilege('authenticated', 'public._usuario_acessa_loja(uuid, uuid)', 'execute'))::text
    union all select 7, 'anon executa estorno/simulação/permissões (esperado false)',
           (has_function_privilege('anon', 'public.estornar_nfe(uuid)', 'execute')
            or has_function_privilege('anon', 'public.estornar_nfe_excecao(jsonb)', 'execute')
            or has_function_privilege('anon', 'public.simular_estorno_nfe(uuid)', 'execute')
            or has_function_privilege('anon', 'public.salvar_permissoes_especiais(jsonb)', 'execute'))::text
    union all select 8, 'permissões especiais concedidas (esperado 0)',
           (select count(*) from public.permissoes_especiais)::text
  ) r order by r.o;
