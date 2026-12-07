-- v5.28.2 : admin d'entreprise (FS-ORG-13, FS-ORG-16, FS-DIST-06)
-- Un compte non admin, limité à une entreprise (perms.ownSub) et marqué perms.compAdmin = true, gère SON entreprise :
--   • il lit et modifie les comptes de son entreprise (fonction, droits, projets), jamais un admin ni lui-même ;
--   • il invite des personnes dans son entreprise, avec des droits jamais supérieurs aux siens (« on ne donne que ce qu'on a ») ;
--   • il tient la liste du personnel de son entreprise (doc « staff »).
-- Il ne nomme pas d'autre admin d'entreprise : seuls les admins et les créateurs le font.

create or replace function app_private.my_comp() returns text
language sql stable security definer set search_path = '' as $$
  select nullif(p.perms ->> 'ownSub', '') from public.profiles p
  where p.id = (select auth.uid()) and p.active and p.role <> 'admin' and coalesce(p.perms ->> 'compAdmin', 'false') = 'true'
$$;
revoke all on function app_private.my_comp() from public, anon;
grant execute on function app_private.my_comp() to authenticated;

-- rang d'un droit : aucun < le sien / lecture < tout
create or replace function app_private.perm_rank(v jsonb) returns int
language sql immutable set search_path = '' as $$
  select case when v is null or v = 'false'::jsonb or v = 'null'::jsonb then 0
              when v = 'true'::jsonb or v = '"own"'::jsonb or v = '"view"'::jsonb then 1
              when v = '"all"'::jsonb then 2 else 9 end
$$;

-- les droits demandés ne dépassent pas les miens (ownSub forcé à mon entreprise, compAdmin interdit)
create or replace function app_private.perms_within(np jsonb) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare mp jsonb; k text; v jsonb;
begin
  select perms into mp from public.profiles where id = (select auth.uid());
  if np is null or jsonb_typeof(np) <> 'object' then return false; end if;
  if (np ->> 'ownSub') is distinct from app_private.my_comp() then return false; end if;
  if coalesce(np ->> 'compAdmin', 'false') = 'true' then return false; end if;
  for k, v in select * from jsonb_each(np) loop
    if k in ('ownSub', 'compAdmin') then continue; end if;
    if app_private.perm_rank(v) > app_private.perm_rank(mp -> k) then return false; end if;
    if v = '"view"'::jsonb and coalesce(mp ->> k, 'false') not in ('view', 'all') then return false; end if; -- « voir tout » exige que je voie tout
  end loop;
  return true;
end $$;
revoke all on function app_private.perms_within(jsonb) from public, anon;
grant execute on function app_private.perms_within(jsonb) to authenticated;

create or replace function app_private.my_projects() returns text[]
language sql stable security definer set search_path = '' as $$
  select projects from public.profiles where id = (select auth.uid())
$$;
revoke all on function app_private.my_projects() from public, anon;
grant execute on function app_private.my_projects() to authenticated;

-- invitations de son entreprise
drop policy if exists "invites: admin d'entreprise" on public.invites;
create policy "invites: admin d'entreprise" on public.invites for all to authenticated
  using ((select app_private.my_comp()) is not null and perms ->> 'ownSub' = (select app_private.my_comp()))
  with check ((select app_private.my_comp()) is not null and role = 'inspector' and app_private.perms_within(perms)
    and cardinality(coalesce(projects, '{}')) > 0
    and ((select app_private.my_projects()) is null or projects <@ (select app_private.my_projects())));

-- l'entreprise de l'invitation est forcée à la sienne
create or replace function app_private.guard_invites() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare c text;
begin
  if (select auth.uid()) is not null and new.role = 'admin' and not app_private.is_owner() then
    raise exception 'not allowed: only a creator invites an admin' using errcode = '42501';
  end if;
  c := app_private.my_comp();
  if c is not null and not app_private.is_admin() then
    select d.data ->> 'name' into new.company from public.docs d where d.kind = 'sub' and d.id = c;
    new.manager := coalesce(new.manager, (select auth.uid()));
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_invites() from public, anon, authenticated;

-- comptes de son entreprise : lecture et modification
drop policy if exists "profiles: admin d'entreprise lit" on public.profiles;
create policy "profiles: admin d'entreprise lit" on public.profiles for select to authenticated
  using ((select app_private.my_comp()) is not null and perms ->> 'ownSub' = (select app_private.my_comp()));
drop policy if exists "profiles: admin d'entreprise modifie" on public.profiles;
create policy "profiles: admin d'entreprise modifie" on public.profiles for update to authenticated
  using ((select app_private.my_comp()) is not null and perms ->> 'ownSub' = (select app_private.my_comp()) and role <> 'admin' and not owner and id <> (select auth.uid()))
  with check ((select app_private.my_comp()) is not null and role <> 'admin' and not owner and app_private.perms_within(perms)
    and cardinality(coalesce(projects, '{}')) > 0
    and ((select app_private.my_projects()) is null or projects <@ (select app_private.my_projects())));

-- un admin d'entreprise ne change ni le nom, ni l'email, ni le responsable direct d'un compte hors de son entreprise
create or replace function app_private.guard_profiles() returns trigger
language plpgsql security definer set search_path = '' as $function$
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
  -- v5.28.2 : admin d'entreprise (non admin) — seulement fonction, droits (dans ses limites), projets (dans les siens), actif, responsable
  if not app_private.is_admin() then
    if old.id = me then raise exception 'not allowed: you cannot change your own access' using errcode = '42501'; end if;
    if new.email is distinct from old.email or new.name is distinct from old.name then
      raise exception 'not allowed: only an admin changes a name or an email' using errcode = '42501';
    end if;
    return new;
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
end $function$;
revoke execute on function app_private.guard_profiles() from public, anon, authenticated;

-- liste du personnel de son entreprise (doc « staff-<entreprise> »)
drop policy if exists "docs: personnel de mon entreprise (création)" on public.docs;
create policy "docs: personnel de mon entreprise (création)" on public.docs for insert to authenticated
  with check ((select app_private.is_active()) and kind = 'staff' and (select app_private.my_comp()) is not null
    and data ->> 'subId' = (select app_private.my_comp()) and id = 'staff-' || (select app_private.my_comp()));
drop policy if exists "docs: personnel de mon entreprise (modification)" on public.docs;
create policy "docs: personnel de mon entreprise (modification)" on public.docs for update to authenticated
  using ((select app_private.is_active()) and kind = 'staff' and (select app_private.my_comp()) is not null and data ->> 'subId' = (select app_private.my_comp()))
  with check ((select app_private.is_active()) and kind = 'staff' and data ->> 'subId' = (select app_private.my_comp()) and id = 'staff-' || (select app_private.my_comp()));

-- lecture de la liste du personnel de son entreprise (nécessaire pour la modifier)
drop policy if exists "docs: personnel de mon entreprise (lecture)" on public.docs;
create policy "docs: personnel de mon entreprise (lecture)" on public.docs for select to authenticated
  using ((select app_private.is_active()) and kind = 'staff' and (select app_private.my_comp()) is not null and data ->> 'subId' = (select app_private.my_comp()));
