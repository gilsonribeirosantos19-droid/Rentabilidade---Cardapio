-- =====================================================================
-- FICHA OPERACIONAL · correção da permissão da pasta de fotos (fichas-fotos)
-- Erro visto: "new row violates row-level security policy" ao enviar a foto.
-- Recria as regras: usuário logado lê/grava/apaga SÓ dentro da pasta do próprio cliente
-- (1ª pasta do caminho = tenant_id do usuário). Não mexe em nenhum dado.
-- Confira a ref trczpnjidqfippbfxtpe na URL.
-- =====================================================================
drop policy if exists fichas_fotos_select on storage.objects;
drop policy if exists fichas_fotos_insert on storage.objects;
drop policy if exists fichas_fotos_update on storage.objects;
drop policy if exists fichas_fotos_delete on storage.objects;

create policy fichas_fotos_select on storage.objects for select to authenticated
  using (bucket_id = 'fichas-fotos'
         and (storage.foldername(name))[1] in (select u.tenant_id::text from public.usuarios u where u.id = auth.uid()));

create policy fichas_fotos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'fichas-fotos'
              and (storage.foldername(name))[1] in (select u.tenant_id::text from public.usuarios u where u.id = auth.uid()));

create policy fichas_fotos_update on storage.objects for update to authenticated
  using (bucket_id = 'fichas-fotos'
         and (storage.foldername(name))[1] in (select u.tenant_id::text from public.usuarios u where u.id = auth.uid()));

create policy fichas_fotos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'fichas-fotos'
         and (storage.foldername(name))[1] in (select u.tenant_id::text from public.usuarios u where u.id = auth.uid()));

-- conferência: deve listar as 4 regras
select policyname, cmd from pg_policies
where schemaname = 'storage' and tablename = 'objects' and policyname like 'fichas_fotos_%'
order by policyname;
