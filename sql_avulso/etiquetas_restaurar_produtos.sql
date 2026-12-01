-- =====================================================================
-- ETIQUETAS · RESTAURAR produtos apagados — Sushi PN (tenant ad59e5f2)
-- Situação (30/11/2026): etiqueta_itens e etiqueta_prazos ficaram VAZIOS
-- (grupos e as 744 etiquetas emitidas continuam). Este script:
--   1) recria os ~199 produtos + prazos da planilha original;
--   2) recria produtos que foram cadastrados DEPOIS (achados no histórico
--      de etiquetas emitidas, com o grupo deles);
--   3) atualiza os prazos com o ÚLTIMO prazo usado na emissão (pega edições
--      feitas depois da importação);
--   4) religa as etiquetas antigas aos produtos (Lista/Baixa).
-- Só roda se NÃO houver produto cadastrado (trava contra rodar 2x).
-- Tudo escopado no tenant. Confira a ref trczpnjidqfippbfxtpe na URL.
-- =====================================================================
do $$
declare v_tenant uuid := 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5';
  n_hist int; n_prazo int; n_link int;
begin
  if exists (select 1 from etiqueta_itens where tenant_id = v_tenant) then
    raise exception 'Já existem produtos de etiqueta neste cliente. Nada foi feito.';
  end if;

  create temp table _imp(grupo text, nome text, resf int, cong int, amb int) on commit drop;
  insert into _imp(grupo, nome, resf, cong, amb) values
  -- PROTEÍNAS
  ('PROTEÍNAS','Filé Mignon',1,30,null),
  ('PROTEÍNAS','Peito de Frango',1,30,null),
  ('PROTEÍNAS','Patinho',1,30,null),
  ('PROTEÍNAS','Ovo',14,null,7),
  -- FRUTOS DO MAR / PESCADOS
  ('FRUTOS DO MAR / PESCADOS','Salmão Inteiro',10,30,null),
  ('FRUTOS DO MAR / PESCADOS','Camarão',1,30,null),
  ('FRUTOS DO MAR / PESCADOS','Peixe Branco',1,30,null),
  ('FRUTOS DO MAR / PESCADOS','Kani',2,30,null),
  ('FRUTOS DO MAR / PESCADOS','Pirarucu',1,30,null),
  -- ORIENTAIS
  ('ORIENTAIS','Nori',null,null,365),
  ('ORIENTAIS','Arroz Sushi',null,null,365),
  ('ORIENTAIS','Gergelim Mix',null,null,7),
  ('ORIENTAIS','Agridoce',null,null,365),
  ('ORIENTAIS','Alho Torrado',null,null,7),
  ('ORIENTAIS','Bomba Shoyu Premium',null,null,365),
  ('ORIENTAIS','Bomba Shoyu Light',null,null,365),
  ('ORIENTAIS','Bomba Taré',null,null,90),
  ('ORIENTAIS','Gengibre',null,null,365),
  ('ORIENTAIS','Hondashi',null,null,365),
  ('ORIENTAIS','Pasta de Misso',365,null,null),
  ('ORIENTAIS','Óleo Gergelim',null,null,365),
  ('ORIENTAIS','Shoyu Sachê Premium',null,null,365),
  ('ORIENTAIS','Shoyu Sachê Light',null,null,365),
  ('ORIENTAIS','Taré Sachê',null,null,365),
  ('ORIENTAIS','Wasabi',null,null,365),
  ('ORIENTAIS','Sake Mirim',null,null,365),
  -- FRIOS
  ('FRIOS','Cream Cheese',120,null,null),
  ('FRIOS','Belga Pote',4,null,null),
  ('FRIOS','Guioza',1,30,null),
  ('FRIOS','Lula',1,30,null),
  ('FRIOS','Massa Harumaki',3,30,null),
  ('FRIOS','Shimeji',7,null,null),
  ('FRIOS','Morango',7,null,null),
  ('FRIOS','Batata Palito',null,30,null),
  ('FRIOS','Sorvete',null,null,365),
  ('FRIOS','Presunto',3,null,null),
  ('FRIOS','Queijo Mussarela',5,null,null),
  ('FRIOS','Ninho Pote',4,null,null),
  -- ESTIVAS SECA
  ('ESTIVAS SECA','Ajinomoto',null,null,365),
  ('ESTIVAS SECA','Açúcar',null,null,365),
  ('ESTIVAS SECA','Amaciante de Carne',null,null,120),
  ('ESTIVAS SECA','Atum em Lata',null,null,365),
  ('ESTIVAS SECA','Azeite de Oliva',null,null,365),
  ('ESTIVAS SECA','Biscoito Oreo',null,null,180),
  ('ESTIVAS SECA','Chantilly',null,null,120),
  ('ESTIVAS SECA','Creme de Avelã',null,null,365),
  ('ESTIVAS SECA','Doce de Leite',null,null,180),
  ('ESTIVAS SECA','Doritos',null,null,60),
  ('ESTIVAS SECA','Farinha Panko',null,30,null),
  ('ESTIVAS SECA','Goiabada',null,null,180),
  ('ESTIVAS SECA','Kit Kat',null,null,210),
  ('ESTIVAS SECA','Leite Condensado',null,null,90),
  ('ESTIVAS SECA','Maionese',null,null,120),
  ('ESTIVAS SECA','Maisena',null,null,365),
  ('ESTIVAS SECA','Manteiga',null,null,210),
  ('ESTIVAS SECA','Macarrão Yakisoba',null,null,365),
  ('ESTIVAS SECA','Mel Karo',null,null,365),
  ('ESTIVAS SECA','Mostarda',null,null,120),
  ('ESTIVAS SECA','Óleo de Soja',null,null,180),
  ('ESTIVAS SECA','Pimenta Gota',null,null,365),
  ('ESTIVAS SECA','Pimenta Sriracha',null,null,365),
  ('ESTIVAS SECA','Sachê de Açúcar',null,null,365),
  ('ESTIVAS SECA','Sachê de Sal',null,null,365),
  ('ESTIVAS SECA','Sal Refinado',null,null,365),
  ('ESTIVAS SECA','Tempero Completo',null,null,365),
  ('ESTIVAS SECA','Trigo Sem Fermento',null,null,120),
  ('ESTIVAS SECA','Vinagre',null,null,365),
  -- FEIRA
  ('FEIRA','Abacate',3,null,null),
  ('FEIRA','Alface',3,null,null),
  ('FEIRA','Alho Cabeça',null,null,30),
  ('FEIRA','Banana Pacovã',5,null,3),
  ('FEIRA','Banana Prata',5,null,3),
  ('FEIRA','Batata Doce',7,null,4),
  ('FEIRA','Batata Portuguesa',7,null,4),
  ('FEIRA','Brócolis',4,null,2),
  ('FEIRA','Cebola Branca',7,null,4),
  ('FEIRA','Cebola Roxa',7,null,4),
  ('FEIRA','Cebolinha',4,null,2),
  ('FEIRA','Cenoura',7,null,5),
  ('FEIRA','Coentro',3,null,3),
  ('FEIRA','Colorau',null,null,30),
  ('FEIRA','Couve',3,null,2),
  ('FEIRA','Feijão de Corda',7,null,5),
  ('FEIRA','Laranja',7,null,5),
  ('FEIRA','Limão',7,null,5),
  ('FEIRA','Manga',4,null,2),
  ('FEIRA','Maracujá',5,null,3),
  ('FEIRA','Pepino',5,null,3),
  ('FEIRA','Pimenta de Cheiro',5,null,3),
  ('FEIRA','Pimenta do Reino',null,null,30),
  ('FEIRA','Queijo Coalho',7,null,null),
  ('FEIRA','Repolho Branco',7,null,3),
  ('FEIRA','Repolho Roxo',7,null,3),
  ('FEIRA','Tomate',4,null,2),
  ('FEIRA','Tucumã',3,null,2),
  -- MOLHOS
  ('MOLHOS','Molho de Yakissoba',4,null,null),
  ('MOLHOS','Molho Su (Soro)',null,null,7),
  ('MOLHOS','Molho do Chefe Bisnaga',3,null,null),
  ('MOLHOS','Molho de Maracujá',3,null,null),
  ('MOLHOS','Molho Chilli',3,null,null),
  ('MOLHOS','Molho Salsa Mielli',3,null,null),
  ('MOLHOS','Maionese Spicy',3,null,null),
  ('MOLHOS','Molho Ceviche',4,null,null),
  ('MOLHOS','Taré Bisnaga / Mesa Cliente',null,null,7),
  ('MOLHOS','Shoyu Bisnaga / Mesa Cliente',null,null,7),
  -- PROCESSADOS
  ('PROCESSADOS','Atum Processado',1,null,null),
  ('PROCESSADOS','Camarão Empanado',1,null,null),
  ('PROCESSADOS','Camarão Frito',1,null,null),
  ('PROCESSADOS','Camarão na Panko',1,30,null),
  ('PROCESSADOS','Pele Frita',2,null,null),
  ('PROCESSADOS','Yakimeshi',1,null,null),
  ('PROCESSADOS','Massa de Trigo',1,null,null),
  ('PROCESSADOS','Lula Cozida',1,30,null),
  ('PROCESSADOS','Camarão Cozido',1,30,null),
  ('PROCESSADOS','Recheio Harumaki Camarão',1,null,null),
  ('PROCESSADOS','Recheio Harumaki Mix',1,null,null),
  ('PROCESSADOS','Legumes para Yakissoba',3,null,null),
  ('PROCESSADOS','Legumes para Teppan',3,null,null),
  ('PROCESSADOS','Legumes para Harumaki',3,null,null),
  ('PROCESSADOS','Patinho p/ Yakissoba',1,30,null),
  ('PROCESSADOS','Frango p/ Yakissoba',null,null,null),
  ('PROCESSADOS','Filé Mignon p/ Teppan',1,30,null),
  ('PROCESSADOS','Frango p/ Teppan',1,30,null),
  ('PROCESSADOS','Recheio Caboquinho',2,null,null),
  ('PROCESSADOS','Recheio Califórnia',2,null,null),
  ('PROCESSADOS','Produção Hot Boll',1,30,null),
  ('PROCESSADOS','Casquinha Temaki',1,null,null),
  ('PROCESSADOS','Limão Cortado',1,null,null),
  ('PROCESSADOS','Gengibre Processado',7,null,null),
  ('PROCESSADOS','Macarrão Yakissoba Processado',3,null,null),
  ('PROCESSADOS','Wasabi Processado',2,null,null),
  -- EM USO (industrializado aberto)
  ('EM USO','Maionese Aberta',5,null,null),
  ('EM USO','Açúcar Aberto',null,null,30),
  ('EM USO','Ajinomoto Aberto',null,null,30),
  ('EM USO','Manteiga Aberta',15,null,10),
  ('EM USO','Mel Karo Aberto',null,null,30),
  ('EM USO','Maisena Aberta',null,null,30),
  ('EM USO','Goiabada Aberta',30,null,null),
  ('EM USO','Pimenta Sriracha Aberta',7,null,null),
  ('EM USO','Tempero Completo Aberto',null,null,30),
  ('EM USO','Mostarda Aberta',20,null,null),
  ('EM USO','Óleo Aberto',null,null,30),
  ('EM USO','Farinha Panko Aberta',3,null,null),
  ('EM USO','Hondashi Aberto',null,null,30),
  ('EM USO','Azeite de Oliva Aberto',null,null,30),
  ('EM USO','Wasabi Aberto',3,null,30),
  ('EM USO','Doce de Leite Aberto',10,null,null),
  ('EM USO','Creme de Avelã Aberta',null,null,30),
  ('EM USO','Óleo Gergelim Aberto',null,null,30),
  ('EM USO','Doritos Aberto',null,null,5),
  ('EM USO','Sorvete Aberto',null,30,null),
  ('EM USO','Pasta de Misso Aberto',7,null,null),
  ('EM USO','Bomba Shoyu Premium Aberta',null,null,60),
  ('EM USO','Bomba Shoyu Light Aberta',null,null,60),
  ('EM USO','Bomba Taré Aberta',null,null,30),
  ('EM USO','Sake Mirim Aberto',null,null,30),
  -- PRODUÇÃO SUSHI
  ('PRODUÇÃO SUSHI','Produção Hot',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki Philadelfia',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki Salmão',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki Butterfly',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki Ponta Negra',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Uramaki Salmonfly',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Ponta Negra',1,null,null),
  ('PRODUÇÃO SUSHI','Produção (R) - Hot Philadelfia',1,null,null),
  ('PRODUÇÃO SUSHI','Produção (AL) - Hot Philadelfia',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Butterfly',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Salmonfly',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Supreme',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Skin',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Shimeji',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Caboquinho',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Morango',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Banana',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Hot Haru Banana',1,null,null),
  ('PRODUÇÃO SUSHI','Hossomaki Salmão',1,null,null),
  ('PRODUÇÃO SUSHI','Hossomaki Butterfly',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Joy',1,null,null),
  ('PRODUÇÃO SUSHI','Produção Gunkan',1,null,null),
  ('PRODUÇÃO SUSHI','Salmão em Cubos',1,null,null),
  ('PRODUÇÃO SUSHI','Crispy de Couve',null,null,2),
  ('PRODUÇÃO SUSHI','Crispy de Batata',null,null,2),
  ('PRODUÇÃO SUSHI','Cebolinha Cortada',1,null,1),
  ('PRODUÇÃO SUSHI','Chantilly Batido',3,null,null),
  ('PRODUÇÃO SUSHI','Shari (Arroz)',1,null,2),
  ('PRODUÇÃO SUSHI','Patê de Salmão',1,null,null),
  ('PRODUÇÃO SUSHI','Patê Grill',1,null,null),
  ('PRODUÇÃO SUSHI','Filé de Salmão',1,30,null),
  ('PRODUÇÃO SUSHI','Raspa Salmão',1,30,null),
  ('PRODUÇÃO SUSHI','Pele Salmão',1,30,null),
  ('PRODUÇÃO SUSHI','Morango Cortado',1,null,null),
  ('PRODUÇÃO SUSHI','Sunomono',5,null,null),
  ('PRODUÇÃO SUSHI','Nori Cortada',null,null,15),
  ('PRODUÇÃO SUSHI','Leite Condensado Bisnaga',6,null,null),
  ('PRODUÇÃO SUSHI','Creme de Avelã Bisnaga',7,null,null),
  ('PRODUÇÃO SUSHI','Belga Bisnaga',2,null,null),
  ('PRODUÇÃO SUSHI','Ninho Bisnaga',2,null,null),
  ('PRODUÇÃO SUSHI','Molho Ceviche / Frutos do Mar',1,null,null),
  ('PRODUÇÃO SUSHI','Cream Cheese Aberto',7,null,null);

  -- 1) grupos que faltarem + produtos + prazos da planilha
  insert into etiqueta_grupos(tenant_id, nome)
    select distinct v_tenant, grupo from _imp
    where not exists (select 1 from etiqueta_grupos g where g.tenant_id = v_tenant and g.nome = _imp.grupo);

  insert into etiqueta_itens(tenant_id, nome, grupo_id)
    select v_tenant, i.nome, g.id
    from _imp i join etiqueta_grupos g on g.tenant_id = v_tenant and g.nome = i.grupo;

  insert into etiqueta_prazos(tenant_id, item_id, modo, prazo_horas)
    select v_tenant, it.id, m.modo, m.d * 24
    from _imp i
    join etiqueta_grupos g on g.tenant_id = v_tenant and g.nome = i.grupo
    join etiqueta_itens it on it.tenant_id = v_tenant and it.grupo_id = g.id and it.nome = i.nome
    cross join lateral (values
      ('resfriado'::modo_conservacao, i.resf),
      ('congelado'::modo_conservacao, i.cong),
      ('ambiente'::modo_conservacao,  i.amb)
    ) m(modo, d)
    where m.d is not null;

  -- histórico: emissões de produto do cadastro (grupo existe; avulsa fica de fora)
  -- prazo usado = validade - manipulação (só quando não foi cortado pela validade original)
  create temp table _hist on commit drop as
    select e.nome_snap as nome, g.id as grupo_id, e.modo,
           round(extract(epoch from (e.validade_em - e.manipulacao_em)) / 3600)::int as horas,
           e.created_at
    from etiquetas e
    join etiqueta_grupos g on g.tenant_id = v_tenant and g.nome = e.grupo_snap
    where e.tenant_id = v_tenant and e.item_id is null and e.val_original is null;

  -- 2) produtos emitidos que não estão na planilha (cadastrados depois)
  insert into etiqueta_itens(tenant_id, nome, grupo_id)
    select distinct on (lower(h.nome)) v_tenant, h.nome, h.grupo_id
    from _hist h
    where not exists (select 1 from etiqueta_itens it where it.tenant_id = v_tenant and lower(it.nome) = lower(h.nome))
    order by lower(h.nome), h.created_at desc;
  get diagnostics n_hist = row_count;

  -- 3) prazo = o da ÚLTIMA emissão de cada produto+modo (cria o modo se faltar)
  insert into etiqueta_prazos(tenant_id, item_id, modo, prazo_horas)
    select v_tenant, it.id, u.modo, u.horas
    from (select distinct on (lower(nome), modo) nome, modo, horas
            from _hist where horas between 1 and 17520
            order by lower(nome), modo, created_at desc) u
    join etiqueta_itens it on it.tenant_id = v_tenant and lower(it.nome) = lower(u.nome)
  on conflict (item_id, modo) do update set prazo_horas = excluded.prazo_horas
    where etiqueta_prazos.prazo_horas is distinct from excluded.prazo_horas;
  get diagnostics n_prazo = row_count;

  -- 4) religa as etiquetas emitidas ao produto recriado
  update etiquetas e set item_id = it.id
    from etiqueta_itens it, etiqueta_grupos g
    where e.tenant_id = v_tenant and e.item_id is null
      and it.tenant_id = v_tenant and lower(it.nome) = lower(e.nome_snap)
      and g.id = it.grupo_id and g.nome = e.grupo_snap;
  get diagnostics n_link = row_count;

  raise notice 'Restaurado: % produtos (% achados só no histórico), % prazos, % prazos criados/ajustados pelo histórico, % etiquetas religadas',
    (select count(*) from etiqueta_itens  where tenant_id = v_tenant), n_hist,
    (select count(*) from etiqueta_prazos where tenant_id = v_tenant), n_prazo, n_link;
end $$;

-- conferência (deve mostrar ~200 produtos e os prazos)
select (select count(*) from etiqueta_itens  where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5') as produtos,
       (select count(*) from etiqueta_prazos where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5') as prazos,
       (select count(*) from etiquetas where tenant_id = 'ad59e5f2-1c1f-4abb-b816-44a1c4f9cfb5' and item_id is not null) as etiquetas_ligadas;
