-- v5.14 : admin de chantier = compte admin (non créateur) dont la liste « projects » n'est pas vide.
-- Il gère tout sur ses chantiers, ne voit pas les autres, ne gère que les comptes limités à ses chantiers.
-- Créateurs et admins généraux (projects vide) : aucun changement.

create or replace function app_private.my_scope() returns text[]
language sql stable security definer set search_path = '' as $$
  select case when p.role = 'admin' and not p.owner and cardinality(coalesce(p.projects, '{}')) > 0 then p.projects end
  from public.profiles p where p.id = (select auth.uid()) and p.active
$$;
create or replace function app_private.full_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_admin() and app_private.my_scope() is null
$$;
create or replace function app_private.can_manage(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_owner() or app_private.full_admin() or (app_private.is_admin() and exists (
    select 1 from public.profiles t where t.id = target and t.role <> 'admin' and not t.owner
      and cardinality(coalesce(t.projects, '{}')) > 0 and t.projects <@ app_private.my_scope()))
$$;
revoke all on function app_private.my_scope(), app_private.full_admin(), app_private.can_manage(uuid) from public, anon;
grant execute on function app_private.my_scope(), app_private.full_admin(), app_private.can_manage(uuid) to authenticated;

-- un admin de chantier ne passe plus « partout » : seuls les créateurs et les admins généraux voient tous les chantiers
create or replace function app_private.can_project(p text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from profiles where id = auth.uid() and active
    and (owner or projects is null or cardinality(projects) = 0 or p is null or p = any(projects)));
$$;

-- fiches : un admin de chantier ne lit ni n'écrit hors de ses chantiers
drop policy if exists "admin chantier: périmètre" on public.docs;
create policy "admin chantier: périmètre" on public.docs as restrictive for all to authenticated
  using ((select app_private.my_scope()) is null or app_private.can_project(project))
  with check ((select app_private.my_scope()) is null or app_private.can_project(project));

-- comptes : il voit les personnes de ses chantiers (et celles de tous les chantiers), pas les autres
drop policy if exists "admin chantier: comptes" on public.profiles;
create policy "admin chantier: comptes" on public.profiles as restrictive for select to authenticated
  using ((select app_private.my_scope()) is null or id = (select auth.uid()) or projects is null or cardinality(projects) = 0 or projects && (select app_private.my_scope()));

-- invitations : seulement des utilisateurs limités à ses chantiers
drop policy if exists "admin chantier: invitations" on public.invites;
create policy "admin chantier: invitations" on public.invites as restrictive for all to authenticated
  using ((select app_private.my_scope()) is null or (role <> 'admin' and cardinality(coalesce(projects, '{}')) > 0 and projects <@ (select app_private.my_scope())))
  with check ((select app_private.my_scope()) is null or (role <> 'admin' and cardinality(coalesce(projects, '{}')) > 0 and projects <@ (select app_private.my_scope())));

-- modification d'un compte
create or replace function app_private.guard_profiles() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); sc text[];
begin
  if me is null then return new; end if;
  if app_private.is_owner() then
    if old.id = me and (not new.owner or new.role <> 'admin' or not new.active) then
      raise exception 'not allowed: a creator cannot remove their own access' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.role is distinct from old.role or new.owner is distinct from old.owner then
    raise exception 'not allowed: only a creator names admins and creators' using errcode = '42501';
  end if;
  if (old.role = 'admin' or old.owner) and old.id <> me then
    raise exception 'not allowed: only a creator changes an admin account' using errcode = '42501';
  end if;
  sc := app_private.my_scope();
  if sc is not null then
    if old.id = me then
      if new.projects is distinct from old.projects then raise exception 'not allowed: only a creator changes your sites' using errcode = '42501'; end if;
    elsif not app_private.can_manage(old.id) or cardinality(coalesce(new.projects, '{}')) = 0 or not (new.projects <@ sc) then
      raise exception 'not allowed: outside your sites' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- actions sur un compte (mot de passe, double authentification, blocage, suppression)
create or replace function app_private.set_access(target uuid, allowed boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé aux administrateurs'; end if;
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'réservé aux créateurs'; end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers'; end if;
  if target = (select auth.uid()) then raise exception 'impossible de bloquer son propre compte'; end if;
  update public.profiles set active = allowed where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  update auth.users set banned_until = case when allowed then null else 'infinity'::timestamptz end, updated_at = now() where id = target;
  if not allowed then
    delete from auth.refresh_tokens where user_id = target::text;
    delete from auth.sessions where user_id = target;
  end if;
end $$;
create or replace function app_private.set_password(target uuid, new_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé à l''administrateur'; end if;
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Changer mon mot de passe'; end if;
  if length(coalesce(new_password, '')) < 8 then raise exception 'mot de passe trop court'; end if;
  if exists (select 1 from public.profiles where id = target and role = 'admin') and not app_private.is_owner() then
    raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner';
  end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers'; end if;
  update auth.users set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')), updated_at = now() where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  delete from auth.sessions where user_id = target;
end $$;
create or replace function app_private.reset_mfa(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé à l''administrateur'; end if;
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Double authentification'; end if;
  if exists (select 1 from public.profiles where id = target and role = 'admin') and not app_private.is_owner() then
    raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner';
  end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers'; end if;
  if not exists (select 1 from auth.users where id = target) then raise exception 'compte introuvable'; end if;
  delete from auth.mfa_factors where user_id = target;
  delete from auth.sessions where user_id = target;
end $$;
create or replace function app_private.delete_user(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé aux administrateurs'; end if;
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'réservé aux créateurs'; end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers'; end if;
  if target = auth.uid() then raise exception 'impossible de supprimer son propre compte'; end if;
  update public.docs set owner = auth.uid(), data = data || jsonb_build_object('formerOwner', 'compte supprimé', 'formerOwnerAt', now()), updated_at = now() where owner = target;
  update public.profiles set manager = null where manager = target;
  delete from public.invites where email = (select email from auth.users where id = target);
  delete from auth.users where id = target;
end $$;

-- photos : la lecture « tout » reste aux créateurs et admins généraux ; un admin de chantier passe par les fiches de ses chantiers
drop policy if exists "photos: lecture" on storage.objects;
create policy "photos: lecture" on storage.objects for select using (bucket_id = 'photos' and (app_private.full_admin() or (storage.foldername(name))[1] = (auth.uid())::text));
drop policy if exists "photos: remplacement" on storage.objects;
create policy "photos: remplacement" on storage.objects for update using (bucket_id = 'photos' and (((storage.foldername(name))[1] = (auth.uid())::text) or app_private.full_admin()));
drop policy if exists "photos: suppression" on storage.objects;
create policy "photos: suppression" on storage.objects for delete using (bucket_id = 'photos' and (((storage.foldername(name))[1] = (auth.uid())::text) or app_private.full_admin()));
