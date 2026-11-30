-- =====================================================================
-- Audit HSE v4.10 — registres partagés : Équipement QHSE + Produits dangereux
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
--   • visibles et modifiables par toute l'équipe du projet (ajout, contrôle, mise hors service) ;
--     le propriétaire d'une fiche ne change jamais (garde-fou existant)
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project', 'event', 'equipment', 'chemical') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
      or (kind = 'rams' and (data ->> 'status') = 'approved' and app_private.can_project(project))
    )
  );

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'sub', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind in ('equipment', 'chemical') and app_private.can_project(project))
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))
    or (kind in ('incident', 'rams') and (data -> 'editors') ? (select auth.uid())::text and app_private.can_project(project))
    or (kind in ('permit', 'rams') and (data ->> 'approver') = (select auth.uid())::text and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind in ('equipment', 'chemical') and app_private.can_project(project))
    or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

-- Photos des registres : visibles de l'équipe du projet
drop policy if exists "photos: registres" on storage.objects;
create policy "photos: registres" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind in ('equipment', 'chemical') and not d.deleted and app_private.can_project(d.project)
      and (d.data -> 'photos') ? storage.filename(name)
      and (d.owner::text = (storage.foldername(name))[1] or (d.data -> 'photoBy' ->> storage.filename(name)) = (storage.foldername(name))[1])));
