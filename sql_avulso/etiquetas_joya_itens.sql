-- =====================================================================
-- ETIQUETAS · JOYA — cadastra 6 produtos copiando grupo + prazos (e temperatura)
-- do Sushi Ponta Negra (tenant ad59e5f2). Escrita escopada no tenant do Joya.
-- Pode rodar 2x: produto que já existe no Joya (mesmo nome) é pulado.
-- Confira a ref trczpnjidqfippbfxtpe na URL.
-- =====================================================================
do $$
declare
  v_pn   uuid := 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';   -- Sushi Ponta Negra (origem dos prazos)
  v_joya uuid;
  n_tenant int; n_falta int; n_itens int; n_prazos int;
begin
  select count(*), min(id::text)::uuid into n_tenant, v_joya from tenants where nome ilike '%joya%';
  if n_tenant <> 1 then raise exception 'Esperava 1 cliente Joya, achei %. Nada foi feito.', n_tenant; end if;

  -- nome no Joya  ->  produto de origem no Sushi PN
  create temp table _map(nome_joya text, nome_pn text) on commit drop;
  insert into _map values
    ('Salmão',                'Salmão Inteiro'),
    ('Camarão',               'Camarão'),
    ('Crispy de Batata Doce', 'Crispy de Batata'),
    ('Crispy de Couve',       'Crispy de Couve'),
    ('Molho Su',              'Molho Su (Soro)'),
    ('Salmão Filetado',       'Filé de Salmão');

  -- trava: todo produto de origem precisa existir (ativo) no Sushi PN
  select count(*) into n_falta from _map m
   where not exists (select 1 from etiqueta_itens i where i.tenant_id = v_pn and i.ativo and lower(i.nome) = lower(m.nome_pn));
  if n_falta > 0 then
    raise exception 'Produto de origem não encontrado no Sushi PN: %. Nada foi feito.',
      (select string_agg(nome_pn, ', ') from _map m
        where not exists (select 1 from etiqueta_itens i where i.tenant_id = v_pn and i.ativo and lower(i.nome) = lower(m.nome_pn)));
  end if;

  -- origem: item + grupo do PN
  create temp table _src on commit drop as
    select m.nome_joya, i.id as item_pn, g.nome as grupo
    from _map m
    join lateral (select * from etiqueta_itens i where i.tenant_id = v_pn and i.ativo and lower(i.nome) = lower(m.nome_pn) order by i.created_at limit 1) i on true
    left join etiqueta_grupos g on g.id = i.grupo_id;

  -- grupos que faltarem no Joya (mesmo nome do PN)
  insert into etiqueta_grupos(tenant_id, nome)
    select distinct v_joya, s.grupo from _src s
    where s.grupo is not null
      and not exists (select 1 from etiqueta_grupos g where g.tenant_id = v_joya and g.nome = s.grupo);

  -- produtos (pula quem já existe no Joya)
  insert into etiqueta_itens(tenant_id, nome, grupo_id)
    select v_joya, s.nome_joya, g.id
    from _src s
    left join etiqueta_grupos g on g.tenant_id = v_joya and g.nome = s.grupo
    where not exists (select 1 from etiqueta_itens i where i.tenant_id = v_joya and lower(i.nome) = lower(s.nome_joya));
  get diagnostics n_itens = row_count;

  -- prazos por modo = os do PN (mesmas horas e temperatura)
  insert into etiqueta_prazos(tenant_id, item_id, modo, prazo_horas, temperatura)
    select v_joya, ij.id, p.modo, p.prazo_horas, p.temperatura
    from _src s
    join etiqueta_itens ij on ij.tenant_id = v_joya and lower(ij.nome) = lower(s.nome_joya)
    join etiqueta_prazos p on p.tenant_id = v_pn and p.item_id = s.item_pn
  on conflict (item_id, modo) do nothing;
  get diagnostics n_prazos = row_count;

  -- liga o menu Etiquetas para o Joya (se já tiver parâmetro salvo, mantém)
  insert into parametros(tenant_id, modulo, chave, valor)
  values (v_joya, 'etiquetas', 'modulo_ativo', 'sim')
  on conflict (tenant_id, modulo, chave) do nothing;

  raise notice 'Joya: % produto(s) novo(s), % prazo(s) copiado(s) do Sushi PN', n_itens, n_prazos;
end $$;

-- conferência: produtos do Joya com prazos (em dias/horas)
select i.nome as produto, g.nome as grupo, p.modo,
       (p.prazo_horas / 24) || ' dia(s)' || case when p.prazo_horas % 24 > 0 then ' ' || (p.prazo_horas % 24) || ' h' else '' end as prazo,
       p.temperatura
from etiqueta_itens i
join tenants t on t.id = i.tenant_id and t.nome ilike '%joya%'
left join etiqueta_grupos g on g.id = i.grupo_id
left join etiqueta_prazos p on p.item_id = i.id
order by i.nome, p.modo;
