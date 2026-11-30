-- =====================================================================
-- Audit HSE v4.9 — Communication (C&T events) + entreprises ajoutées par un utilisateur
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
--   • une communication (toolbox, briefing, formation…) est visible de toute l'équipe du projet ;
--     seul son auteur (ou l'admin) la modifie
--   • un utilisateur (conducteur) peut ajouter une entreprise ; il ne peut modifier que celles qu'il a ajoutées
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project', 'event') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
      or (kind = 'rams' and (data ->> 'status') = 'approved' and app_private.can_project(project))
    )
  );

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'sub', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))
    or (kind in ('incident', 'rams') and (data -> 'editors') ? (select auth.uid())::text and app_private.can_project(project))
    or (kind in ('permit', 'rams') and (data ->> 'approver') = (select auth.uid())::text and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

-- Photos et signatures de présence des communications : visibles de l'équipe du projet
drop policy if exists "photos: communication" on storage.objects;
create policy "photos: communication" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind = 'event' and not d.deleted and app_private.can_project(d.project)
      and d.owner::text = (storage.foldername(name))[1]
      and ((d.data -> 'photos') ? storage.filename(name)
           or exists (select 1 from jsonb_array_elements(d.data -> 'attendees') s where s ->> 'blobId' = storage.filename(name)))));
