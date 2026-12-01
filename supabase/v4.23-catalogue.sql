-- v4.23 : bibliothèque des produits dangereux (CSV Oasis importé par un admin), lisible par les comptes actifs
create policy "docs: bibliothèque produits" on public.docs for select to authenticated using ((select app_private.is_active()) and kind = 'catalog');
