-- =====================================================================
-- Audit HSE v4.5 — fonctions des personnes + circuit « assigner / vérifier »
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql).
-- Peut être relancé sans risque.
-- =====================================================================

-- ---------- Fonction et entreprise de chaque personne ----------
alter table public.invites  add column if not exists job text;      -- ex. conducteur, construction manager, HSE manager…
alter table public.invites  add column if not exists company text;  -- ex. entreprise générale, sous-traitant, client…
alter table public.profiles add column if not exists job text;
alter table public.profiles add column if not exists company text;
-- supérieur direct (N+1) : peut vérifier / approuver ce que fait la personne
alter table public.profiles add column if not exists manager uuid references public.profiles(id) on delete set null;
alter table public.invites  add column if not exists manager uuid references public.profiles(id) on delete set null;

create or replace function app_private.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv invites;
begin
  select * into inv from invites where email = lower(new.email);
  if not found then
    raise exception 'not invited';
  end if;
  if inv.code is not null and upper(coalesce(new.raw_user_meta_data ->> 'code', '')) <> upper(inv.code) then
    raise exception 'bad invite code';
  end if;
  insert into profiles (id, email, name, role, perms, projects, job, company, manager)
  values (new.id, lower(new.email), coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), inv.name), inv.role, inv.perms, inv.projects, inv.job, inv.company, inv.manager);
  return new;
end;
$$;

-- ---------- Annuaire : qui peut recevoir une action / une approbation ----------
-- Nom, fonction, entreprise et projets des comptes actifs (pas d'email ni de droits).
drop function if exists public.directory();
drop function if exists app_private.directory();
create or replace function app_private.directory()
returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid)
language sql stable security definer set search_path = public as $$
  select p.id, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)), p.job, p.company, p.role, p.projects, p.manager
  from profiles p
  where p.active and app_private.is_active()
  order by 2;
$$;
revoke execute on function app_private.directory() from public, anon;
grant execute on function app_private.directory() to authenticated;

create or replace function public.directory()
returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid)
language sql stable security invoker set search_path = '' as $$
  select * from app_private.directory();
$$;
revoke execute on function public.directory() from public, anon;
grant execute on function public.directory() to authenticated;

-- ---------- Actions partagées : créateur, personne assignée, vérificateur ----------
-- data.participants = toutes les personnes qui ont eu l'action (lecture)
-- data.assignee / data.verifier = personnes qui peuvent la faire avancer (modification)
drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind = 'action' and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
    )
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind = 'action' and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

-- Personne ne peut changer le propriétaire, le type ou le projet d'un enregistrement (sauf l'admin)
create or replace function app_private.guard_docs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not app_private.is_admin() and (new.owner is distinct from old.owner or new.kind is distinct from old.kind or new.project is distinct from old.project) then
    raise exception 'not allowed: owner, kind or project cannot change';
  end if;
  -- seul le créateur (ou l'admin) choisit qui vérifie : la personne qui fait l'action ne peut pas retirer la vérification
  if auth.uid() is not null and new.kind = 'action' and not app_private.is_admin() and new.owner <> auth.uid()
     and (new.data ->> 'verifier') is distinct from (old.data ->> 'verifier') then
    raise exception 'not allowed: only the creator chooses the verifier';
  end if;
  return new;
end;
$$;
revoke execute on function app_private.guard_docs() from public, anon, authenticated;
drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before update on public.docs
  for each row execute function app_private.guard_docs();

-- Photos des actions partagées : chacun envoie dans SON dossier (data.photoBy dit qui a pris quelle photo),
-- les participants de l'action peuvent les voir
drop policy if exists "photos: actions partagées" on storage.objects;
create policy "photos: actions partagées" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind = 'action' and not d.deleted and app_private.can_project(d.project)
      and (d.data -> 'participants') ? auth.uid()::text
      and ((d.data -> 'photos') ? storage.filename(name) or (d.data -> 'photosAfter') ? storage.filename(name))
      and (d.owner::text = (storage.foldername(name))[1] or (d.data -> 'photoBy' ->> storage.filename(name)) = (storage.foldername(name))[1])));
