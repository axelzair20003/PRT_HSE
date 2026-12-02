-- v4.49 : niveaux d'accès par module + blocage complet d'un compte
-- Chaque droit de module vaut : false (aucun accès) · 'view' (voir tout, lecture seule) · true (créer, voit les siens) · 'all' (créer + voir tout)
-- Les administrateurs ont tout. Un droit absent = true (comportement d'avant).

create or replace function app_private.perm_level(p text) returns text language sql stable security definer set search_path = '' as $$
  select case when role = 'admin' then 'all' else coalesce(perms ->> p, 'true') end
  from public.profiles where id = (select auth.uid()) and active;
$$;
-- écrire (créer / modifier) : 'true' ou 'all'
create or replace function app_private.may(p text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.perm_level(p) in ('true', 'all'), false);
$$;
-- ouvrir le module (lecture) : tout sauf 'false'
create or replace function app_private.may_read(p text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.perm_level(p) <> 'false', false);
$$;
-- voir aussi les fiches des autres sur ses chantiers : 'view' ou 'all'
create or replace function app_private.may_all(p text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.perm_level(p) in ('view', 'all'), false);
$$;
revoke all on function app_private.perm_level(text), app_private.may_read(text), app_private.may_all(text) from public, anon;
grant execute on function app_private.perm_level(text), app_private.may_read(text), app_private.may_all(text) to authenticated;

-- les observations ont maintenant leur propre droit
create or replace function app_private.kind_perm(k text) returns text language sql immutable set search_path = '' as $$
  select case k when 'inspection' then 'audit' when 'incident' then 'incident' when 'permit' then 'permit' when 'rams' then 'permit'
    when 'event' then 'event' when 'equipment' then 'registers' when 'chemical' then 'registers' when 'action' then 'actions'
    when 'observation' then 'obs' else null end;
$$;

-- lecture des fiches : ajout du niveau « voir tout » ; registres et communication lisibles dès le niveau « voir »
drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs for select to authenticated using (
  (select app_private.is_active()) and (
    kind = 'sub' or kind = 'catalog' or owner = (select auth.uid()) or (select app_private.is_admin())
    or (kind = any (array['plan', 'project', 'metric']) and app_private.can_project(project))
    or (kind = any (array['event', 'equipment', 'chemical']) and app_private.can_project(project) and app_private.may_read(app_private.kind_perm(kind)))
    or (kind = any (array['inspection', 'action', 'observation', 'incident', 'permit', 'rams']) and app_private.can_project(project) and app_private.may_all(app_private.kind_perm(kind)))
    or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
    or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
    or (kind = any (array['action', 'incident', 'permit', 'rams', 'metric']) and (data -> 'participants') ? ((select auth.uid())::text) and app_private.can_project(project))
    or (kind = 'rams' and (data ->> 'status') = 'approved' and app_private.can_project(project))
    or (kind = 'article' and (data ->> 'status') = 'published' and (coalesce(data ->> 'restrict', 'false') <> 'true'
        or exists (select 1 from jsonb_array_elements_text(coalesce(docs.data -> 'projects', '[]'::jsonb)) p(value) where app_private.can_project(p.value))))
  ));

-- photos des fiches visibles en « voir tout »
drop policy if exists "photos: lecture par module" on storage.objects;
create policy "photos: lecture par module" on storage.objects for select to authenticated using (
  bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind = any (array['inspection', 'action', 'observation', 'incident', 'permit', 'rams']) and not d.deleted
      and app_private.can_project(d.project) and app_private.may_all(app_private.kind_perm(d.kind))
      and ((d.data -> 'photos') ? storage.filename(objects.name) or (d.data -> 'photosAfter') ? storage.filename(objects.name))
      and ((d.owner)::text = (storage.foldername(objects.name))[1] or ((d.data -> 'photoBy') ->> storage.filename(objects.name)) = (storage.foldername(objects.name))[1])));
-- registres et communication : lecture des photos dès le niveau « voir »
alter policy "photos: registres" on storage.objects using (
  bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind = any (array['equipment', 'chemical', 'metric']) and (d.kind = 'metric' or app_private.may_read('registers')) and not d.deleted
      and app_private.can_project(d.project) and (d.data -> 'photos') ? storage.filename(objects.name)
      and ((d.owner)::text = (storage.foldername(objects.name))[1] or ((d.data -> 'photoBy') ->> storage.filename(objects.name)) = (storage.foldername(objects.name))[1])));
alter policy "photos: communication" on storage.objects using (
  bucket_id = 'photos' and app_private.is_active() and app_private.may_read('event') and exists (
    select 1 from public.docs d
    where d.kind = 'event' and not d.deleted and app_private.can_project(d.project) and (d.owner)::text = (storage.foldername(objects.name))[1]
      and ((d.data -> 'photos') ? storage.filename(objects.name)
        or exists (select 1 from jsonb_array_elements(d.data -> 'attendees') s(value) where (s.value ->> 'blobId') = storage.filename(objects.name)))));

-- blocage complet : plus de connexion possible, sessions ouvertes coupées, plus aucune donnée lisible
create or replace function app_private.set_access(target uuid, allowed boolean) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé aux administrateurs'; end if;
  if target = (select auth.uid()) then raise exception 'impossible de bloquer son propre compte'; end if;
  update public.profiles set active = allowed where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  update auth.users set banned_until = case when allowed then null else 'infinity'::timestamptz end, updated_at = now() where id = target;
  if not allowed then
    delete from auth.refresh_tokens where user_id = target::text;
    delete from auth.sessions where user_id = target;
  end if;
end $$;
revoke all on function app_private.set_access(uuid, boolean) from public, anon;
grant execute on function app_private.set_access(uuid, boolean) to authenticated;
create or replace function public.admin_set_access(target uuid, allowed boolean) returns void language sql security invoker set search_path = '' as $$
  select app_private.set_access(target, allowed);
$$;
revoke all on function public.admin_set_access(uuid, boolean) from public, anon;
grant execute on function public.admin_set_access(uuid, boolean) to authenticated;

-- modèles de droits (« Sous-traitant », « Client »…) : document « catalog-roles » (kind catalog, lisible par tous, écrit par les admins)
