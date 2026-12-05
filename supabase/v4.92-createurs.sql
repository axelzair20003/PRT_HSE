-- Atlas v4.92 — niveau « créateur » au-dessus des admins de chantier, et correction des envois (upsert)
--
-- 1) Correction : l'app envoie ses propres fiches par « upsert ». Les contrôles « à la création » se déclenchaient
--    donc aussi quand l'auteur modifiait une fiche existante (ex. clôturer son permis approuvé → refusé à tort).
--    Désormais, si la fiche existe déjà, seul le contrôle « à la modification » s'applique.
-- 2) Créateurs : colonne profiles.owner. Seul un créateur crée / archive / supprime un projet, nomme un admin
--    ou un créateur, et touche au compte d'un admin. Les admins de chantier gardent tout le reste.

-- ---------- 1) upsert ----------
do $do$
declare r record; d text; skip text := E'\n  if tg_op = ''INSERT'' and exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;';
begin
  for r in select * from (values
    ('guard_docs',      $f$if auth.uid() is null or app_private.is_admin() then return new; end if;$f$),
    ('guard_lift',      $f$if new.kind <> 'lift' or me is null or app_private.is_admin() then return new; end if;$f$),
    ('guard_modules',   $f$if m is null or new.project is null or app_private.is_admin() then return new; end if;$f$),
    ('guard_equipment', $f$if me is null or app_private.is_admin() then return new; end if;$f$)) as t(fn, anchor)
  loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and p.proname = r.fn;
    if position('d0.id = new.id' in d) > 0 then continue; end if;
    if position(r.anchor in d) = 0 then raise exception '% : point d''insertion introuvable', r.fn; end if;
    execute replace(d, r.anchor, r.anchor || skip);
  end loop;
end $do$;

-- ---------- 2) créateurs ----------
alter table public.profiles add column if not exists owner boolean not null default false;
-- les administrateurs actuels sont les créateurs de l'app
update public.profiles set owner = true where role = 'admin' and not exists (select 1 from public.profiles where owner);

create or replace function app_private.is_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin' and owner and active);
$$;
revoke execute on function app_private.is_owner() from public, anon, authenticated;

create or replace function app_private.guard_profiles()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare me uuid := (select auth.uid());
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
  return new;
end $$;
revoke execute on function app_private.guard_profiles() from public, anon, authenticated;
drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles for each row execute function app_private.guard_profiles();

create or replace function app_private.guard_invites()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and new.role = 'admin' and not app_private.is_owner() then
    raise exception 'not allowed: only a creator invites an admin' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function app_private.guard_invites() from public, anon, authenticated;
drop trigger if exists invites_guard on public.invites;
create trigger invites_guard before insert or update on public.invites for each row execute function app_private.guard_invites();

-- bloquer ou supprimer le compte d'un admin ou d'un créateur : créateurs seulement
do $do$
declare r record; d text; anchor text := $f$if not app_private.is_admin() then raise exception 'réservé aux administrateurs'; end if;$f$;
  extra text := E'\n  if exists (select 1 from public.profiles where id = target and (role = ''admin'' or owner)) and not app_private.is_owner() then raise exception ''réservé aux créateurs''; end if;';
begin
  for r in select unnest(array['delete_user', 'set_access']) fn loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and p.proname = r.fn;
    if position('réservé aux créateurs' in d) > 0 then continue; end if;
    if position(anchor in d) = 0 then raise exception '% : point d''insertion introuvable', r.fn; end if;
    execute replace(d, anchor, anchor || extra);
  end loop;
end $do$;

-- projets : créer, archiver, supprimer = créateurs ; le reste de la configuration = admins
create or replace function app_private.guard_project()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or app_private.is_owner() then return new; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
    raise exception 'not allowed: only a creator creates a project' using errcode = '42501';
  end if;
  if new.deleted is distinct from old.deleted
     or coalesce(new.data ->> 'archived', 'false') is distinct from coalesce(old.data ->> 'archived', 'false') then
    raise exception 'not allowed: only a creator archives or deletes a project' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function app_private.guard_project() from public, anon, authenticated;
drop trigger if exists docs_guard_project on public.docs;
create trigger docs_guard_project before insert or update on public.docs for each row when (new.kind = 'project') execute function app_private.guard_project();
