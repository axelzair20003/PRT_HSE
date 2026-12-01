-- v4.21 — les droits par module sont aussi appliqués par le serveur (pas seulement cachés dans l'app).
-- Règle identique à l'app (cloud.can) : un droit est accordé sauf s'il est explicitement à false ; l'admin a tout.
-- Module → droit : audit PRT = audit ; incident = incident ; permis + RAMS = permit ; communication = event ;
-- équipements + produits dangereux = registers ; actions = actions. Observations, metrics, plans : pas de droit propre.
-- Les personnes explicitement désignées (approbateur, assigné, vérificateur, participants, équipe d'enquête)
-- gardent leur accès à l'élément concerné. Les RAMS approuvées restent lisibles par tout le projet.

create or replace function app_private.may(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and active
    and (role = 'admin' or coalesce((perms ->> p)::boolean, true)));
$$;
revoke all on function app_private.may(text) from public;
grant execute on function app_private.may(text) to authenticated;

-- droit du module d'un document (évalué une seule fois par requête grâce aux (select …))
create or replace function app_private.kind_perm(k text) returns text
language sql immutable as $$
  select case k when 'inspection' then 'audit' when 'incident' then 'incident' when 'permit' then 'permit' when 'rams' then 'permit'
    when 'event' then 'event' when 'equipment' then 'registers' when 'chemical' then 'registers' when 'action' then 'actions' else null end;
$$;

-- docs : création
drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs for insert to authenticated with check (
  (select app_private.is_active()) and (
    (kind = any (array['inspection','action','observation','incident','permit','rams','event','equipment','chemical','metric','sub','summary'])
      and owner = (select auth.uid()) and app_private.can_project(project)
      and (app_private.kind_perm(kind) is null or app_private.may(app_private.kind_perm(kind))))
    or (select app_private.is_admin())));

-- docs : lecture (les registres partagés du projet demandent le droit du module)
drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs for select to authenticated using (
  (select app_private.is_active()) and (
    kind = 'sub'
    or owner = (select auth.uid())
    or (select app_private.is_admin())
    or (kind = any (array['plan','project','metric']) and app_private.can_project(project))
    or (kind = any (array['event','equipment','chemical']) and app_private.can_project(project) and app_private.may(app_private.kind_perm(kind)))
    or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
    or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
    or (kind = any (array['action','incident','permit','rams','metric']) and (data -> 'participants') ? ((select auth.uid())::text) and app_private.can_project(project))
    or (kind = 'rams' and data ->> 'status' = 'approved' and app_private.can_project(project))
    or (kind = 'article' and data ->> 'status' = 'published' and (coalesce(data ->> 'restrict', 'false') <> 'true'
      or exists (select 1 from jsonb_array_elements_text(coalesce(docs.data -> 'projects', '[]'::jsonb)) p(value) where app_private.can_project(p.value))))));

-- docs : modification
drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs for update to authenticated using (
  (select app_private.is_active()) and (
    (kind = any (array['inspection','action','observation','incident','permit','rams','event','equipment','chemical','metric','sub','summary'])
      and owner = (select auth.uid()) and (app_private.kind_perm(kind) is null or app_private.may(app_private.kind_perm(kind))))
    or (select app_private.is_admin())
    or (kind = any (array['equipment','chemical']) and app_private.can_project(project) and (select app_private.may('registers')))
    or (kind = 'action' and (data ->> 'assignee' = (select auth.uid())::text or data ->> 'verifier' = (select auth.uid())::text) and app_private.can_project(project))
    or (kind = any (array['incident','rams']) and (data -> 'editors') ? ((select auth.uid())::text) and app_private.can_project(project))
    or (kind = any (array['permit','rams']) and data ->> 'approver' = (select auth.uid())::text and app_private.can_project(project))
    or (kind = 'metric' and data ->> 'validator' = (select auth.uid())::text and app_private.can_project(project))
    or (kind = 'article' and data ->> 'status' = 'published')))
with check (
  (select app_private.is_active()) and (
    (kind = any (array['inspection','action','observation','incident','permit','rams','event','equipment','chemical','metric','sub','summary'])
      and owner = (select auth.uid()) and app_private.can_project(project) and (app_private.kind_perm(kind) is null or app_private.may(app_private.kind_perm(kind))))
    or (select app_private.is_admin())
    or (kind = any (array['equipment','chemical']) and app_private.can_project(project) and (select app_private.may('registers')))
    or (kind = any (array['action','incident','permit','rams','metric']) and (data -> 'participants') ? ((select auth.uid())::text) and app_private.can_project(project))
    or (kind = 'article' and data ->> 'status' = 'published')));

-- photos des registres et de la communication : même droit que le module
drop policy if exists "photos: registres" on storage.objects;
create policy "photos: registres" on storage.objects for select using (
  bucket_id = 'photos' and app_private.is_active() and exists (select 1 from public.docs d
    where d.kind = any (array['equipment','chemical','metric']) and (d.kind = 'metric' or app_private.may('registers')) and not d.deleted and app_private.can_project(d.project)
      and (d.data -> 'photos') ? storage.filename(objects.name)
      and ((d.owner)::text = (storage.foldername(objects.name))[1] or ((d.data -> 'photoBy') ->> storage.filename(objects.name)) = (storage.foldername(objects.name))[1])));
drop policy if exists "photos: communication" on storage.objects;
create policy "photos: communication" on storage.objects for select using (
  bucket_id = 'photos' and app_private.is_active() and app_private.may('event') and exists (select 1 from public.docs d
    where d.kind = 'event' and not d.deleted and app_private.can_project(d.project) and (d.owner)::text = (storage.foldername(objects.name))[1]
      and ((d.data -> 'photos') ? storage.filename(objects.name)
        or exists (select 1 from jsonb_array_elements(d.data -> 'attendees') s(value) where s.value ->> 'blobId' = storage.filename(objects.name)))));

alter function app_private.kind_perm(text) set search_path = '';
