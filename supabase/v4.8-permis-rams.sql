-- =====================================================================
-- Audit HSE v4.8 — permis de travail + registre RAMS
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
--   • permis : le demandeur et les approbateurs le voient ; seul l'approbateur de l'étape en cours le fait avancer
--   • RAMS : une RAMS approuvée est visible de toute l'équipe du projet (pour la choisir dans un permis) ;
--     le superviseur et l'EHS lead peuvent seulement ajouter les signatures des ouvriers
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
      or (kind = 'rams' and (data ->> 'status') = 'approved' and app_private.can_project(project))
    )
  );

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))
    or (kind in ('incident', 'rams') and (data -> 'editors') ? (select auth.uid())::text and app_private.can_project(project))
    or (kind in ('permit', 'rams') and (data ->> 'approver') = (select auth.uid())::text and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind in ('action', 'incident', 'permit', 'rams') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

-- Garde-fous des circuits (actions, incidents, permis, RAMS)
create or replace function app_private.guard_docs() returns trigger
language plpgsql security definer set search_path = public as $$
declare me text := auth.uid()::text; os text; ns text;
begin
  if auth.uid() is null or app_private.is_admin() then return new; end if;
  ns := new.data ->> 'status';
  if tg_op = 'INSERT' then
    if new.kind = 'incident' and coalesce(new.data ->> 'stage', 'draft') not in ('draft', 'validate') then
      raise exception 'not allowed: only an admin validates or closes an incident';
    end if;
    if new.kind = 'permit' and (coalesce(ns, 'draft') not in ('draft', 'pending') or coalesce(jsonb_array_length(new.data -> 'approvals'), 0) > 0 or coalesce(new.data ->> 'step', '0') <> '0') then
      raise exception 'not allowed: a permit starts as a draft or a request';
    end if;
    if new.kind = 'rams' and coalesce(ns, 'draft') not in ('draft', 'submitted') then
      raise exception 'not allowed: only the approver approves a RAMS';
    end if;
    return new;
  end if;
  os := old.data ->> 'status';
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
  if new.kind = 'permit' and (ns is distinct from os or (new.data ->> 'step') is distinct from (old.data ->> 'step')
     or (new.data ->> 'approver') is distinct from (old.data ->> 'approver') or (new.data -> 'approvals') is distinct from (old.data -> 'approvals')) then
    if not (
      -- l'approbateur de l'étape en cours : approuve (étape suivante, ou approuvé à la 4e) ou refuse
      ((old.data ->> 'approver') = me and os = 'pending' and ns in ('pending', 'approved', 'refused')
        and coalesce((new.data ->> 'step')::int, 0) <= coalesce((old.data ->> 'step')::int, 0) + 1
        and (ns <> 'approved' or (old.data ->> 'step') = '3'))
      -- le demandeur : envoie son brouillon, annule sa demande, clôture à la fin des travaux
      or (new.owner = auth.uid() and os = 'draft' and ns in ('draft', 'pending') and coalesce(jsonb_array_length(new.data -> 'approvals'), 0) = 0)
      or (new.owner = auth.uid() and os in ('draft', 'pending') and ns = 'cancelled')
      or (new.owner = auth.uid() and os = 'approved' and ns = 'closed' and (new.data -> 'approvals') = (old.data -> 'approvals'))
    ) then
      raise exception 'not allowed: permit approval step';
    end if;
  end if;
  if new.kind = 'rams' then
    if ns is distinct from os or (new.data ->> 'approver') is distinct from (old.data ->> 'approver') or (new.data -> 'approval') is distinct from (old.data -> 'approval') then
      if not (((old.data ->> 'approver') = me and os = 'submitted' and ns in ('approved', 'refused'))
         or (new.owner = auth.uid() and os in ('draft', 'refused') and ns in ('draft', 'submitted'))) then
        raise exception 'not allowed: RAMS approval';
      end if;
    end if;
    -- superviseur / EHS lead : seulement les signatures des ouvriers
    if new.owner <> auth.uid() and (old.data ->> 'approver') is distinct from me
       and (new.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') is distinct from (old.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') then
      raise exception 'not allowed: only worker signatures can be added';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function app_private.guard_docs() from public, anon, authenticated;
drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs
  for each row execute function app_private.guard_docs();

-- Photos et signatures : visibles des personnes concernées
drop policy if exists "photos: actions partagées" on storage.objects;
create policy "photos: actions partagées" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind in ('action', 'incident', 'permit', 'rams') and not d.deleted and app_private.can_project(d.project)
      and ((d.data -> 'participants') ? auth.uid()::text or (d.kind = 'rams' and (d.data ->> 'status') = 'approved'))
      and ((d.data -> 'photos') ? storage.filename(name) or (d.data -> 'photosAfter') ? storage.filename(name)
           or (d.kind = 'rams' and exists (select 1 from jsonb_array_elements(d.data -> 'signatures') s where s ->> 'blobId' = storage.filename(name))))
      and (d.owner::text = (storage.foldername(name))[1] or (d.data -> 'photoBy' ->> storage.filename(name)) = (storage.foldername(name))[1])));
