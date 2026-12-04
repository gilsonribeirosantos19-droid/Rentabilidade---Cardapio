-- =====================================================================
-- FICHA OPERACIONAL (cozinha) — campos novos + pasta de fotos
-- Rodar UMA vez no SQL Editor (pode rodar de novo: tudo é "if not exists").
-- Não altera nenhum dado existente: só cria colunas vazias, a pasta e as regras de acesso.
-- Confira a ref trczpnjidqfippbfxtpe na URL.
-- =====================================================================

-- 1) ficha técnica: foto do prato + peso aproximado do prato pronto (em gramas)
alter table public.fichas_tecnicas add column if not exists foto_url     text;
alter table public.fichas_tecnicas add column if not exists peso_aprox_g numeric(10,1);

-- 2) insumo: "não aparece na ficha operacional" (óleo de fritura, gás, embalagem, filme...)
alter table public.insumos add column if not exists oculto_ficha_operacional boolean not null default false;

-- 3) pasta de fotos (Supabase Storage). Pública para LEITURA (a impressão abre a imagem pelo link);
--    só usuário logado grava, e só dentro da pasta do PRÓPRIO cliente (tenant_id/...).
insert into storage.buckets (id, name, public)
values ('fichas-fotos', 'fichas-fotos', true)
on conflict (id) do nothing;

drop policy if exists fichas_fotos_insert on storage.objects;
create policy fichas_fotos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'fichas-fotos' and (storage.foldername(name))[1] = public.get_my_tenant_id()::text);

drop policy if exists fichas_fotos_update on storage.objects;
create policy fichas_fotos_update on storage.objects for update to authenticated
  using (bucket_id = 'fichas-fotos' and (storage.foldername(name))[1] = public.get_my_tenant_id()::text);

drop policy if exists fichas_fotos_delete on storage.objects;
create policy fichas_fotos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'fichas-fotos' and (storage.foldername(name))[1] = public.get_my_tenant_id()::text);

-- conferência
select
  (select count(*) from information_schema.columns where table_name = 'fichas_tecnicas' and column_name in ('foto_url','peso_aprox_g')) as colunas_ficha,   -- esperado 2
  (select count(*) from information_schema.columns where table_name = 'insumos' and column_name = 'oculto_ficha_operacional')               as coluna_insumo,   -- esperado 1
  (select count(*) from storage.buckets where id = 'fichas-fotos')                                                                         as pasta_fotos;    -- esperado 1
