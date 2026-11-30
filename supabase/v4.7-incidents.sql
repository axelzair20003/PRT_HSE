-- =====================================================================
-- Audit HSE v4.7 — incidents (modèle Oasis : Validate → Investigation → Closed / Cancelled)
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
--   • voient l'incident : le déclarant, les personnes impliquées (data.participants) et l'admin
--   • font l'enquête : responsable, équipe d'enquête, QHSE responsables (data.editors)
--   • seul un admin valide, annule, clôture ou rouvre un incident
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'incident', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind in ('action', 'incident') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
    )
  );

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'incident', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))
    or (kind = 'incident' and (data -> 'editors') ? (select auth.uid())::text and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind in ('action', 'incident') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

-- Garde-fous : propriétaire/type/projet figés ; seul le créateur choisit le vérificateur d'une action ;
-- seul un admin valide, annule, clôture ou rouvre un incident
create or replace function app_private.guard_docs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or app_private.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    if new.kind = 'incident' and coalesce(new.data ->> 'stage', 'draft') not in ('draft', 'validate') then
      raise exception 'not allowed: only an admin validates or closes an incident';
    end if;
    return new;
  end if;
  if new.owner is distinct from old.owner or new.kind is distinct from old.kind or new.project is distinct from old.project then
    raise exception 'not allowed: owner, kind or project cannot change';
  end if;
  if new.kind = 'action' and new.owner <> auth.uid() and (new.data ->> 'verifier') is distinct from (old.data ->> 'verifier') then
    raise exception 'not allowed: only the creator chooses the verifier';
  end if;
  if new.kind = 'incident' and (new.data ->> 'stage') is distinct from (old.data ->> 'stage')
     and not ((old.data ->> 'stage') = 'draft' and (new.data ->> 'stage') = 'validate')
     and not ((old.data ->> 'stage') = 'investigation' and (new.data ->> 'stage') = 'review') then
    raise exception 'not allowed: only an admin validates or closes an incident';
  end if;
  return new;
end;
$$;
revoke execute on function app_private.guard_docs() from public, anon, authenticated;
drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs
  for each row execute function app_private.guard_docs();

-- Photos des actions et incidents partagés : visibles des personnes concernées
drop policy if exists "photos: actions partagées" on storage.objects;
create policy "photos: actions partagées" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind in ('action', 'incident') and not d.deleted and app_private.can_project(d.project)
      and (d.data -> 'participants') ? auth.uid()::text
      and ((d.data -> 'photos') ? storage.filename(name) or (d.data -> 'photosAfter') ? storage.filename(name))
      and (d.owner::text = (storage.foldername(name))[1] or (d.data -> 'photoBy' ->> storage.filename(name)) = (storage.foldername(name))[1])));
