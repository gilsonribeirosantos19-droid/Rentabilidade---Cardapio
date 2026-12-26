-- ════════════════════════════════════════════════════════════════════════════════════════════
-- INVENTÁRIO · UNIDADE CONVERTIDA DEPOIS DA CONTAGEM (ALTERA — instala; empresas reais NÃO mudam)
--   Problema: item contado numa unidade (ex.: caixa) e convertido depois (ex.: sachê). A trava de hoje
--   bloqueia e manda "corrigir a contagem", mas não há como liberar — e corrigir não resolve, porque a
--   conversão grava uma entrada de compensação com data posterior que o encerramento somaria.
--   Tratamento:
--   1) PREVENÇÃO NA ORIGEM: conversão de unidade é recusada se o item estiver contado em inventário aberto.
--   2) DECLARAÇÃO: no encerramento, cada item afetado exige que a pessoa informe em qual unidade contou
--      (antiga / nova / não sei). Sem escolha padrão. "Não sei" mantém bloqueado e pede conferência.
--      A declaração fica registrada (quem, quando, contagem daquele momento); a contagem original NÃO muda.
--   3) CÁLCULO: contagem e posição na data convertidas pelo fator REGISTRADO da conversão; movimentos
--      posteriores na unidade em que foram lançados; a entrada de compensação da conversão não conta.
--   4) SEM LIBERAÇÃO (erro de conversão → corrigir pela origem): fator sem registro; mais de uma conversão;
--      unidade mudada no cadastro sem conversão registrada; livro-razão que não bate com o fator; valor do
--      estoque alterado na conversão; movimento cuja unidade não dá para saber.
--   5) A confirmação refaz tudo e compara com a simulação (declaração, contagem, conversão e movimentos).
--   LIBERAÇÃO GRADUAL: vale SÓ no tenant de Testes. Sushi PN, Mori e Joya seguem com a trava de hoje até
--   a ativação (passo separado, com autorização).
-- Só instala se as funções no banco forem EXATAMENTE as de hoje (impressão digital conferida).
-- Guarda as versões de hoje em implantacao_etapas ('inv_unidade_convertida') para a reversão exata.
-- ════════════════════════════════════════════════════════════════════════════════════════════
do $instalar$
declare
  v_esp_a constant text := 'ce61324e8229ff7b6a5aa04fa86ac1f3';
  v_esp_e constant text := 'cb4405ec3396077cbddd4f034ad5b1f8';
  v_oa oid := to_regprocedure('public._inventario_analisar(uuid,boolean)');
  v_oe oid := to_regprocedure('public.encerrar_inventario(uuid,boolean,text,text)');
  v_fa text; v_fe text; v_da text; v_de text;
  v_par text[]; v_i int; v_n int;
  v_trocas_a text[];
  v_trocas_e text[];
begin
  -- 0) PRÉ-REQUISITOS
  if exists (select 1 from public.implantacao_etapas where etapa = 'inv_unidade_convertida') then
    raise exception 'PARADO, nada alterado: o tratamento de unidade convertida já foi instalado.';
  end if;
  if not exists (select 1 from public.implantacao_etapas where etapa = 'inv_regra_v2') then
    raise exception 'PARADO, nada alterado: a regra v2 do inventário não está instalada.';
  end if;
  if v_oa is null or v_oe is null or to_regclass('public.auditoria') is null or to_regprocedure('public._inv_regra_v2(uuid)') is null then
    raise exception 'PARADO, nada alterado: falta função ou tabela esperada (análise %, encerrar %).', v_oa, v_oe;
  end if;
  select md5(regexp_replace(prosrc, '\s', '', 'g')) into v_fa from pg_proc where oid = v_oa;
  select md5(regexp_replace(prosrc, '\s', '', 'g')) into v_fe from pg_proc where oid = v_oe;
  if v_fa <> v_esp_a or v_fe <> v_esp_e then
    raise exception 'PARADO, nada alterado: as funções do inventário no banco não são as esperadas (análise %, encerrar %). Me mande este erro.',
      v_fa = v_esp_a, v_fe = v_esp_e;
  end if;
  v_da := pg_get_functiondef(v_oa);
  v_de := pg_get_functiondef(v_oe);

  -- 1) GUARDA as versões de hoje
  insert into public.implantacao_etapas (etapa, instalada_em, detalhe)
  values ('inv_unidade_convertida', now(), jsonb_build_object(
    'descricao', 'Inventário: unidade convertida depois da contagem — declaração da unidade + conversão pelo fator registrado',
    'tenants', '[]'::jsonb,
    'anterior_analisar', v_da, 'anterior_encerrar', v_de,
    'impressao_anterior', jsonb_build_object('analisar', v_fa, 'encerrar', v_fe)));

  -- 2) INTERRUPTOR por empresa: só Testes até a ativação
  execute $novog$create or replace function public._inv_unidade_v3(p_tenant uuid) returns boolean
    language sql stable security definer set search_path = public as $g$
      select p_tenant = '00000000-0000-0000-0000-000000000001'::uuid
          or coalesce((select (e.detalhe->'tenants') ? p_tenant::text from public.implantacao_etapas e where e.etapa = 'inv_unidade_convertida'), false)
    $g$$novog$;
  revoke all on function public._inv_unidade_v3(uuid) from public, anon;
  grant execute on function public._inv_unidade_v3(uuid) to authenticated;

  -- 3) REGISTRO DAS DECLARAÇÕES (só anexar; gravação só pela função; contagem original intacta)
  -- (montado por partes para o SQL Editor não injetar comandos dentro do bloco; o RLS é ligado logo abaixo)
  execute 'create ' || 'table if not exists public.inventario_unidade_declaracoes (' || $tabdecl$
    id uuid primary key default gen_random_uuid(),
    seq bigint generated always as identity,
    tenant_id uuid not null,
    loja_id uuid,
    inventario_id uuid not null,
    inventario_item_id uuid not null,
    insumo_id uuid not null,
    conversao_id uuid not null,
    fator numeric not null,
    un_antes text,
    un_depois text,
    unidade_declarada text not null check (unidade_declarada in ('antiga', 'nova', 'nao_sei')),
    qtd_contada_declarada numeric,
    observacao text,
    usuario_id uuid not null,
    usuario_nome text,
    criado_em timestamptz not null default clock_timestamp())$tabdecl$;
  create index if not exists ix_inv_unid_decl_item on public.inventario_unidade_declaracoes (inventario_item_id, conversao_id, seq);
  alter table public.inventario_unidade_declaracoes enable row level security;
  drop policy if exists inv_unid_decl_select on public.inventario_unidade_declaracoes;
  create policy inv_unid_decl_select on public.inventario_unidade_declaracoes for select to authenticated
    using (tenant_id = (select public.get_my_tenant_id()));
  revoke all on table public.inventario_unidade_declaracoes from public, anon, authenticated;
  grant select on table public.inventario_unidade_declaracoes to authenticated;

  execute $novot$create or replace function public._trg_inv_unid_decl_imutavel() returns trigger
    language plpgsql as $t$
    begin
      raise exception 'Declaração de unidade do inventário não pode ser alterada nem apagada (registro de auditoria).';
    end $t$$novot$;
  revoke all on function public._trg_inv_unid_decl_imutavel() from public, anon, authenticated;
  drop trigger if exists trg_inv_unid_decl_imutavel on public.inventario_unidade_declaracoes;
  create trigger trg_inv_unid_decl_imutavel before update or delete on public.inventario_unidade_declaracoes
    for each row execute function public._trg_inv_unid_decl_imutavel();

  -- 4) ANÁLISE DAS CONVERSÕES de um inventário (uso interno das funções do inventário)
  execute $novoc$create or replace function public._inventario_conversoes(p_inv uuid) returns jsonb
    language plpgsql stable security definer set search_path = public as $fn$
    declare
      v public.inventarios; v_ref date; v_res jsonb := '[]'::jsonb; it record;
      v_na int; v_ncad int; v_nd int; v_nc int;
      v_cid uuid; v_tc timestamptz; v_dados jsonb; v_f numeric;
      kd_qa numeric; kd_qd numeric; kd_ca numeric; kd_cd numeric; kd_reg timestamptz; kd_seq bigint; kd_orig text;
      kc_qa numeric; kc_qd numeric; kc_ca numeric; kc_cd numeric; kc_seq bigint;
      v_conv_seq bigint; v_va numeric; v_vd numeric;
      v_sit text; v_mot text; v_amb int;
      v_pos numeric; v_ed numeric; v_sd numeric; v_cc numeric;
      v_did uuid; v_ud text; v_uq numeric; v_unome text; v_uem timestamptz; v_bl text;
    begin
      select * into v from public.inventarios where id = p_inv;
      if not found then return '[]'::jsonb; end if;
      v_ref := coalesce(v.data_final, v.data_inicial, (v.criado_em at time zone 'America/Sao_Paulo')::date);

      for it in
        select ii.id as item_id, ii.insumo_id, ii.qtd_contada, i.nome, i.unidade_medida
          from public.inventario_itens ii join public.insumos i on i.id = ii.insumo_id
         where ii.inventario_id = p_inv and ii.qtd_contada is not null
           and (exists (select 1 from public.auditoria a
                         where a.tenant_id = v.tenant_id and a.entidade = 'conversao_unidade'
                           and a.registro_id = ii.insumo_id::text and (a.criado_em at time zone 'America/Manaus')::date >= v_ref)
             or exists (select 1 from public.auditoria a
                         where a.tenant_id = v.tenant_id and a.entidade = 'insumos' and a.acao = 'UPDATE'
                           and a.registro_id = ii.insumo_id::text and (a.criado_em at time zone 'America/Manaus')::date >= v_ref
                           and (a.dados->'old'->>'unidade_medida') is distinct from (a.dados->'new'->>'unidade_medida'))
             or exists (select 1 from public.estoque_razao rz
                         where rz.tenant_id = v.tenant_id and rz.loja_id = v.loja_id and rz.insumo_id = ii.insumo_id
                           and rz.origem_tipo = 'conversao_unidade' and (rz.registrado_em at time zone 'America/Manaus')::date >= v_ref))
         order by i.nome, ii.insumo_id
      loop
        v_sit := 'ok'; v_mot := null; v_f := null; v_cid := null; v_tc := null; v_dados := null; v_conv_seq := null;
        kd_qa := null; kd_qd := null; kd_ca := null; kd_cd := null; kd_reg := null; kd_seq := null; kd_orig := null;
        kc_qa := null; kc_qd := null; kc_ca := null; kc_cd := null; kc_seq := null;
        v_pos := null; v_ed := null; v_sd := null; v_cc := null; v_amb := 0;
        v_did := null; v_ud := null; v_uq := null; v_unome := null; v_uem := null;

        -- registro da conversão (fonte do fator)
        select count(*) into v_na from public.auditoria a
         where a.tenant_id = v.tenant_id and a.entidade = 'conversao_unidade'
           and a.registro_id = it.insumo_id::text and (a.criado_em at time zone 'America/Manaus')::date >= v_ref;
        select a.id, a.criado_em, a.dados into v_cid, v_tc, v_dados from public.auditoria a
         where a.tenant_id = v.tenant_id and a.entidade = 'conversao_unidade'
           and a.registro_id = it.insumo_id::text and (a.criado_em at time zone 'America/Manaus')::date >= v_ref
         order by a.criado_em desc, a.id desc limit 1;
        -- unidade trocada no cadastro (registro automático da auditoria)
        select count(*) into v_ncad from public.auditoria a
         where a.tenant_id = v.tenant_id and a.entidade = 'insumos' and a.acao = 'UPDATE'
           and a.registro_id = it.insumo_id::text and (a.criado_em at time zone 'America/Manaus')::date >= v_ref
           and (a.dados->'old'->>'unidade_medida') is distinct from (a.dados->'new'->>'unidade_medida');
        -- livro-razão da conversão nesta loja: linha de quantidade e linha de custo
        select count(*) filter (where rz.documento in ('entradas_estoque', 'saidas_estoque')),
               count(*) filter (where rz.documento is null or rz.documento not in ('entradas_estoque', 'saidas_estoque'))
          into v_nd, v_nc
          from public.estoque_razao rz
         where rz.tenant_id = v.tenant_id and rz.loja_id = v.loja_id and rz.insumo_id = it.insumo_id
           and rz.origem_tipo = 'conversao_unidade' and (rz.registrado_em at time zone 'America/Manaus')::date >= v_ref;
        if coalesce(v_dados->>'fator', '') ~ '^[0-9]+(\.[0-9]+)?$' then v_f := (v_dados->>'fator')::numeric; end if;

        if v_na = 0 and v_ncad > 0 then
          v_sit := 'erro'; v_mot := 'a unidade foi trocada no cadastro sem conversão registrada (quantidade e custo não foram convertidos)';
        elsif v_na = 0 then
          v_sit := 'erro'; v_mot := 'a conversão de unidade não tem registro do fator (aparece só no livro-razão)';
        elsif v_na > 1 or v_nd > 1 or v_nc > 1 or v_ncad > v_na then
          v_sit := 'erro'; v_mot := 'houve mais de uma mudança de unidade depois da contagem';
        elsif v_f is null or v_f <= 0 then
          v_sit := 'erro'; v_mot := 'o fator registrado da conversão é inválido';
        elsif coalesce(v_dados->>'un_depois', '') is distinct from coalesce(it.unidade_medida, '') then
          v_sit := 'erro'; v_mot := format('a unidade do cadastro (%s) não é a registrada na conversão (%s)', coalesce(it.unidade_medida, '—'), coalesce(v_dados->>'un_depois', '—'));
        end if;

        if v_sit = 'ok' and v_nd = 1 then
          select rz.qtd_antes, rz.qtd_depois, rz.custo_antes, rz.custo_depois, rz.registrado_em, rz.seq, rz.origem_id
            into kd_qa, kd_qd, kd_ca, kd_cd, kd_reg, kd_seq, kd_orig
            from public.estoque_razao rz
           where rz.tenant_id = v.tenant_id and rz.loja_id = v.loja_id and rz.insumo_id = it.insumo_id
             and rz.origem_tipo = 'conversao_unidade' and (rz.registrado_em at time zone 'America/Manaus')::date >= v_ref
             and rz.documento in ('entradas_estoque', 'saidas_estoque');
          if abs(kd_qd - kd_qa * v_f) > 0.001 then
            v_sit := 'erro'; v_mot := format('o livro-razão da conversão não bate com o fator (%s × %s ≠ %s)', round(kd_qa, 4), v_f, round(kd_qd, 4));
          elsif abs(extract(epoch from (kd_reg - v_tc))) > 300 then
            v_sit := 'erro'; v_mot := 'o livro-razão e o registro da conversão não são do mesmo momento';
          end if;
          v_conv_seq := kd_seq;
        end if;
        if v_sit = 'ok' and v_nc = 1 then
          select rz.qtd_antes, rz.qtd_depois, rz.custo_antes, rz.custo_depois, rz.seq
            into kc_qa, kc_qd, kc_ca, kc_cd, kc_seq
            from public.estoque_razao rz
           where rz.tenant_id = v.tenant_id and rz.loja_id = v.loja_id and rz.insumo_id = it.insumo_id
             and rz.origem_tipo = 'conversao_unidade' and (rz.registrado_em at time zone 'America/Manaus')::date >= v_ref
             and (rz.documento is null or rz.documento not in ('entradas_estoque', 'saidas_estoque'));
          v_conv_seq := greatest(coalesce(v_conv_seq, kc_seq), kc_seq);
        end if;
        if v_sit = 'ok' and (v_nd = 1 or v_nc = 1) then
          if v_nd = 0 and abs(coalesce(kc_qa, 0)) > 0.0001 and v_f <> 1 then
            v_sit := 'erro'; v_mot := 'a conversão mudou o custo mas não a quantidade';
          else
            v_va := case when v_nd = 1 then kd_qa * kd_ca else kc_qa * kc_ca end;
            v_vd := case when v_nc = 1 then kc_qd * kc_cd else kd_qd * kd_cd end;
            if abs(coalesce(v_vd, 0) - coalesce(v_va, 0)) > 0.05 then
              v_sit := 'erro'; v_mot := format('o valor do estoque mudou na conversão (R$ %s → R$ %s)', round(v_va, 2), round(v_vd, 2));
            end if;
          end if;
        end if;

        -- movimentos: unidade em que cada um foi lançado (pela ordem do livro-razão); a compensação da conversão não conta
        if v_sit = 'ok' then
          with mov as (
            select e.id::text as id, e.quantidade as q, (e.criado_em at time zone 'America/Manaus')::date as dia, 'entradas_estoque'::text as doc
              from public.entradas_estoque e
             where e.insumo_id = it.insumo_id and coalesce(e.loja_id, v.loja_id) = v.loja_id and e.id::text is distinct from kd_orig
            union all
            select x.id::text, -x.quantidade, (x.criado_em at time zone 'America/Manaus')::date, 'saidas_estoque'::text
              from public.saidas_estoque x
             where x.insumo_id = it.insumo_id and coalesce(x.loja_id, v.loja_id) = v.loja_id and x.id::text is distinct from kd_orig
          ), reg as (
            select m.*,
                   (select min(rz.seq) from public.estoque_razao rz where rz.tenant_id = v.tenant_id and rz.origem_id = m.id and rz.documento = m.doc) as s_min,
                   (select max(rz.seq) from public.estoque_razao rz where rz.tenant_id = v.tenant_id and rz.origem_id = m.id and rz.documento = m.doc) as s_max,
                   (select min(rz.registrado_em) from public.estoque_razao rz where rz.tenant_id = v.tenant_id and rz.origem_id = m.id and rz.documento = m.doc) as r_min,
                   (select max(rz.registrado_em) from public.estoque_razao rz where rz.tenant_id = v.tenant_id and rz.origem_id = m.id and rz.documento = m.doc) as r_max
              from mov m
          ), cls as (
            select r.*,
                   case when r.s_min is null then null
                        when v_conv_seq is not null then case when r.s_max < v_conv_seq then 'antiga' when r.s_min > v_conv_seq then 'nova' else 'mista' end
                        else case when r.r_max < v_tc then 'antiga' when r.r_min > v_tc then 'nova' else 'mista' end end as un
              from reg r
          )
          select coalesce(sum(q) filter (where dia <= v_ref), 0) * v_f,
                 coalesce(sum(q * case when un = 'antiga' then v_f else 1 end) filter (where dia > v_ref and q > 0), 0),
                 coalesce(sum(-q * case when un = 'antiga' then v_f else 1 end) filter (where dia > v_ref and q < 0), 0),
                 count(*) filter (where (dia > v_ref and (un is null or un = 'mista')) or (dia <= v_ref and un in ('nova', 'mista')))
            into v_pos, v_ed, v_sd, v_amb
            from cls;
          if v_amb > 0 then
            v_sit := 'erro';
            v_mot := format('%s movimento(s) deste item foram lançados ou editados depois da conversão de um jeito que não permite saber a unidade (conferir)', v_amb);
          end if;
        end if;

        -- declaração vigente (a mais recente para esta conversão; vale só se a contagem não mudou)
        if v_sit = 'ok' then
          select d.id, d.unidade_declarada, d.qtd_contada_declarada, d.usuario_nome, d.criado_em
            into v_did, v_ud, v_uq, v_unome, v_uem
            from public.inventario_unidade_declaracoes d
           where d.inventario_item_id = it.item_id and d.conversao_id = v_cid
           order by d.seq desc limit 1;
          if v_did is null then
            v_sit := 'aguarda_declaracao';
          elsif v_uq is distinct from it.qtd_contada then
            v_sit := 'aguarda_declaracao'; v_mot := 'a contagem mudou depois da declaração — informe de novo';
          elsif v_ud = 'nao_sei' then
            v_sit := 'nao_sei';
          else
            v_cc := case when v_ud = 'antiga' then round(it.qtd_contada * v_f, 4) else it.qtd_contada end;
          end if;
        end if;

        v_bl := case v_sit
          when 'aguarda_declaracao' then format('%s: a unidade mudou de %s para %s em %s (fator %s) — informe em qual unidade foi contado%s',
                 it.nome, coalesce(v_dados->>'un_antes', '?'), coalesce(v_dados->>'un_depois', '?'),
                 to_char(v_tc at time zone 'America/Manaus', 'DD/MM/YYYY'), v_f, coalesce(' (' || v_mot || ')', ''))
          when 'nao_sei' then format('%s: não foi confirmado em qual unidade a contagem foi feita — conferência solicitada', it.nome)
          when 'erro' then format('%s: %s', it.nome, v_mot)
          end;

        v_res := v_res || jsonb_build_object(
          'insumo_id', it.insumo_id, 'insumo', it.nome, 'item_id', it.item_id,
          'conversao_id', v_cid, 'conversao_em', v_tc, 'fator', v_f,
          'un_antes', v_dados->>'un_antes', 'un_depois', v_dados->>'un_depois',
          'contada_original', it.qtd_contada, 'situacao', v_sit, 'motivo', v_mot, 'bloqueio', v_bl,
          'declaracao_id', v_did, 'unidade_declarada', v_ud, 'declarada_por', v_unome, 'declarada_em', v_uem,
          'contada_convertida', v_cc,
          'posicao_convertida', round(v_pos, 4), 'entradas_depois_convertidas', round(v_ed, 4),
          'saidas_depois_convertidas', round(v_sd, 4), 'mov_depois_convertido', round(v_ed - v_sd, 4));
      end loop;
      return v_res;
    end $fn$$novoc$;
  revoke all on function public._inventario_conversoes(uuid) from public, anon, authenticated;

  -- 5) DECLARAR a unidade da contagem (pela tela; só inventário ativo, loja com acesso, conversão vigente)
  execute $novod$create or replace function public.declarar_unidade_contagem(
      p_inventario_id uuid, p_insumo_id uuid, p_conversao_id uuid, p_unidade text, p_observacao text default null)
    returns jsonb language plpgsql security definer set search_path = public as $fn$
    declare u public.usuarios; v public.inventarios; v_x jsonb; v_id uuid;
    begin
      if auth.uid() is null then raise exception 'Login obrigatório.'; end if;
      select * into u from public.usuarios where id = auth.uid();
      if not found or u.ativo is false then raise exception 'Usuário inativo ou sem cadastro.'; end if;
      if p_unidade is null or p_unidade not in ('antiga', 'nova', 'nao_sei') then
        raise exception 'Informe a unidade da contagem: antiga, nova ou não sei.';
      end if;
      select * into v from public.inventarios where id = p_inventario_id for update;
      if not found or v.tenant_id is distinct from u.tenant_id then raise exception 'Inventário não encontrado.'; end if;
      if v.loja_id is null or not public._usuario_acessa_loja(u.id, v.loja_id) then
        raise exception 'Você não tem acesso à loja deste inventário.';
      end if;
      if v.status is distinct from 'ativo' then raise exception 'Só inventário ativo aceita a declaração da unidade.'; end if;
      if not (public._inv_regra_v2(v.tenant_id) and public._inv_unidade_v3(v.tenant_id)) then
        raise exception 'A declaração da unidade ainda não está liberada para esta empresa.';
      end if;
      select x into v_x from jsonb_array_elements(public._inventario_conversoes(p_inventario_id)) x
       where x->>'insumo_id' = p_insumo_id::text;
      if v_x is null then raise exception 'Este item não tem mudança de unidade depois da contagem neste inventário.'; end if;
      if v_x->>'situacao' = 'erro' then
        raise exception 'A mudança de unidade deste item tem erro (%). Precisa ser corrigida pela origem — não há declaração possível.', v_x->>'motivo';
      end if;
      if (v_x->>'conversao_id') is distinct from p_conversao_id::text then
        raise exception 'A conversão de unidade mudou desde a simulação. Simule de novo.';
      end if;
      insert into public.inventario_unidade_declaracoes (tenant_id, loja_id, inventario_id, inventario_item_id, insumo_id, conversao_id,
                    fator, un_antes, un_depois, unidade_declarada, qtd_contada_declarada, observacao, usuario_id, usuario_nome)
      values (v.tenant_id, v.loja_id, v.id, (v_x->>'item_id')::uuid, p_insumo_id, p_conversao_id,
              (v_x->>'fator')::numeric, v_x->>'un_antes', v_x->>'un_depois', p_unidade, (v_x->>'contada_original')::numeric,
              nullif(btrim(coalesce(p_observacao, '')), ''), u.id, coalesce(u.nome, u.email))
      returning id into v_id;
      return jsonb_build_object('ok', true, 'declaracao_id', v_id, 'unidade_declarada', p_unidade);
    end $fn$$novod$;
  revoke all on function public.declarar_unidade_contagem(uuid, uuid, uuid, text, text) from public, anon;
  grant execute on function public.declarar_unidade_contagem(uuid, uuid, uuid, text, text) to authenticated;

  -- 6) PREVENÇÃO: conversão de unidade com o item contado em inventário aberto é recusada
  execute $novox$create or replace function public._trg_conv_inv_aberto_razao() returns trigger
    language plpgsql security definer set search_path = public as $t$
    declare v_d date; v_l text;
    begin
      if not public._inv_unidade_v3(new.tenant_id) then return new; end if;
      select iv.data_final, l.nome into v_d, v_l
        from public.inventario_itens ii join public.inventarios iv on iv.id = ii.inventario_id
        left join public.lojas l on l.id = iv.loja_id
       where ii.insumo_id = new.insumo_id and ii.qtd_contada is not null and iv.tenant_id = new.tenant_id
         and iv.status = 'ativo' and iv.loja_id = new.loja_id
       limit 1;
      if found then
        raise exception 'Conversão de unidade recusada: o item está contado no inventário aberto de % (%). Encerre ou cancele esse inventário, ou apague a contagem do item, antes de converter a unidade.',
          to_char(v_d, 'DD/MM/YYYY'), coalesce(v_l, '—');
      end if;
      return new;
    end $t$$novox$;
  execute $novoy$create or replace function public._trg_conv_inv_aberto_aud() returns trigger
    language plpgsql security definer set search_path = public as $t$
    declare v_d date; v_l text;
    begin
      if new.tenant_id is null or not public._inv_unidade_v3(new.tenant_id) then return new; end if;
      select iv.data_final, l.nome into v_d, v_l
        from public.inventario_itens ii join public.inventarios iv on iv.id = ii.inventario_id
        left join public.lojas l on l.id = iv.loja_id
       where ii.insumo_id::text = new.registro_id and ii.qtd_contada is not null and iv.tenant_id = new.tenant_id
         and iv.status = 'ativo'
       limit 1;
      if found then
        raise exception 'Conversão de unidade recusada: o item está contado no inventário aberto de % (%). Encerre ou cancele esse inventário, ou apague a contagem do item, antes de converter a unidade.',
          to_char(v_d, 'DD/MM/YYYY'), coalesce(v_l, '—');
      end if;
      return new;
    end $t$$novoy$;
  revoke all on function public._trg_conv_inv_aberto_razao() from public, anon, authenticated;
  revoke all on function public._trg_conv_inv_aberto_aud() from public, anon, authenticated;
  create trigger trg_conv_inv_aberto before insert on public.estoque_razao
    for each row when (new.origem_tipo = 'conversao_unidade') execute function public._trg_conv_inv_aberto_razao();
  create trigger trg_conv_inv_aberto before insert on public.auditoria
    for each row when (new.entidade = 'conversao_unidade') execute function public._trg_conv_inv_aberto_aud();

  -- 7) ANÁLISE DO INVENTÁRIO: troca só os trechos necessários da versão de hoje (cada trecho tem de existir 1 vez)
  v_trocas_a := array[
    $oa$  v_conv text;
  v_v2   boolean;$oa$,
    $na$  v_conv text;
  v_v2   boolean;
  v_v3   boolean;
  v_cvs  jsonb := '[]'::jsonb;
  v_cx   jsonb;$na$,

    $ob$  v_v2 := public._inv_regra_v2(v.tenant_id);     -- regra v2 liberada para esta empresa?$ob$,
    $nb$  v_v2 := public._inv_regra_v2(v.tenant_id);     -- regra v2 liberada para esta empresa?
  v_v3 := v_v2 and public._inv_unidade_v3(v.tenant_id);   -- unidade convertida depois da contagem: tratamento por declaração$nb$,

    $oc$  -- REGRA V2: unidade do item convertida DEPOIS do dia da contagem → a contagem está na unidade antiga
  select string_agg(distinct i.nome, ', ') into v_conv$oc$,
    $nc$  if v_v3 then
    -- UNIDADE CONVERTIDA DEPOIS DA CONTAGEM: cada item exige a declaração da unidade; erro de conversão não libera
    v_cvs := public._inventario_conversoes(p_inv);
    for v_cx in select x from jsonb_array_elements(v_cvs) x where x->>'situacao' <> 'ok' loop
      v_bloq := v_bloq || (v_cx->>'bloqueio');
    end loop;
    if exists (select 1 from jsonb_array_elements(v_cvs) x where x->>'situacao' = 'aguarda_declaracao') then
      v_ori := v_ori || 'Para cada item marcado, informe em qual unidade a contagem foi feita. Se não tiver certeza, marque "Não sei" e peça a recontagem — não escolha por suposição.'::text;
    end if;
    if exists (select 1 from jsonb_array_elements(v_cvs) x where x->>'situacao' = 'nao_sei') then
      v_ori := v_ori || 'Conferência solicitada: reconte o item na unidade nova, corrija a contagem e informe "contei na unidade nova"; ou apague a contagem do item neste inventário (o saldo dele não muda e a próxima contagem acerta).'::text;
    end if;
    if exists (select 1 from jsonb_array_elements(v_cvs) x where x->>'situacao' = 'erro') then
      v_ori := v_ori || 'Há erro na mudança de unidade: precisa ser corrigido pela origem antes de encerrar. Não há liberação para este caso.'::text;
    end if;
    v_cx := null;
  end if;
  -- REGRA V2 (empresas sem o tratamento novo): unidade do item convertida DEPOIS do dia da contagem → a contagem está na unidade antiga
  select string_agg(distinct i.nome, ', ') into v_conv$nc$,

    $od$  if v_conv is not null and v_v2 then$od$,
    $nd$  if v_conv is not null and v_v2 and not v_v3 then$nd$,

    $oe$    v_cont  := v_cont + 1;
$oe$,
    $ne$    v_cont  := v_cont + 1;
    v_cx := null;
    if v_v3 then
      select x into v_cx from jsonb_array_elements(v_cvs) x where x->>'insumo_id' = r.insumo_id::text limit 1;
      if v_cx->>'situacao' = 'ok' then
        r.qtd_contada := (v_cx->>'contada_convertida')::numeric;
        r.pos         := (v_cx->>'posicao_convertida')::numeric;
        r.dep         := (v_cx->>'mov_depois_convertido')::numeric;
        r.ent_dep     := (v_cx->>'entradas_depois_convertidas')::numeric;
        r.sai_dep     := (v_cx->>'saidas_depois_convertidas')::numeric;
      end if;
    end if;
$ne$,

    $of$      'negativo', v_final < 0);$of$,
    $nf$      'negativo', v_final < 0, 'conversao', v_cx) - (case when v_cx is null then 'conversao' else '' end);  -- 1 objeto por item; sem conversão = igual a hoje (sem a chave)$nf$,

    $og$    'itens', v_itens,$og$,
    $ng$    'itens', v_itens,
    'conversoes', v_cvs,$ng$
  ];
  for v_i in 1 .. array_length(v_trocas_a, 1) / 2 loop
    v_n := (length(v_da) - length(replace(v_da, v_trocas_a[2 * v_i - 1], ''))) / length(v_trocas_a[2 * v_i - 1]);
    if v_n <> 1 then
      raise exception 'PARADO, nada alterado: trecho % da análise encontrado % vez(es) (esperado 1).', v_i, v_n;
    end if;
    v_da := replace(v_da, v_trocas_a[2 * v_i - 1], v_trocas_a[2 * v_i]);
  end loop;
  execute v_da;

  -- 8) ENCERRAR: confirmação exige a simulação quando há unidade convertida; registra as declarações no evento
  v_trocas_e := array[
    $oh$  if p_assinatura is not null and p_assinatura is distinct from v_an->>'assinatura' then$oh$,
    $nh$  if p_assinatura is null and jsonb_array_length(coalesce(v_an->'conversoes', '[]'::jsonb)) > 0 then
    raise exception 'Este inventário tem item com unidade convertida depois da contagem: simule e confirme pela tela (a confirmação confere a simulação).';
  end if;
  if p_assinatura is not null and p_assinatura is distinct from v_an->>'assinatura' then$nh$,

    $oi$'regra', v_an->>'regra', 'acertos_saldo', v_nac),$oi$,
    $ni$'regra', v_an->>'regra', 'acertos_saldo', v_nac,
                             'conversoes', coalesce(v_an->'conversoes', '[]'::jsonb)),$ni$
  ];
  for v_i in 1 .. array_length(v_trocas_e, 1) / 2 loop
    v_n := (length(v_de) - length(replace(v_de, v_trocas_e[2 * v_i - 1], ''))) / length(v_trocas_e[2 * v_i - 1]);
    if v_n <> 1 then
      raise exception 'PARADO, nada alterado: trecho % do encerramento encontrado % vez(es) (esperado 1).', v_i, v_n;
    end if;
    v_de := replace(v_de, v_trocas_e[2 * v_i - 1], v_trocas_e[2 * v_i]);
  end loop;
  execute v_de;

  -- privilégios iguais aos de hoje
  revoke all on function public._inventario_analisar(uuid, boolean) from public, anon, authenticated;
  revoke all on function public.encerrar_inventario(uuid, boolean, text, text) from public, anon;
  grant execute on function public.encerrar_inventario(uuid, boolean, text, text) to authenticated;
end $instalar$;

notify pgrst, 'reload schema';
