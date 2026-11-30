-- =====================================================================
-- Audit HSE v4.12 — Knowledge base (modèle Oasis) ; à appliquer après v4.11-metrics.sql
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
--   • articles écrits et publiés par les admins ; lus par tous (ou par les projets choisis)
--   • « à lire et confirmer » : chacun ajoute seulement sa propre confirmation
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'metric', 'article', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: lecture" on public.docs;
create policy "docs: lecture" on public.docs
  for select to authenticated using (
    (select app_private.is_active()) and (
      kind = 'sub' or owner = (select auth.uid()) or (select app_private.is_admin())
      or (kind in ('plan', 'project', 'event', 'equipment', 'chemical', 'metric') and app_private.can_project(project))
      or (kind = 'summary' and (select app_private.has_perm('team')) and app_private.can_project(project))
      or (kind = 'action' and (select app_private.has_perm('teamActions')) and app_private.can_project(project))
      or (kind in ('action', 'incident', 'permit', 'rams', 'metric') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
      or (kind = 'rams' and (data ->> 'status') = 'approved' and app_private.can_project(project))
      or (kind = 'article' and (data ->> 'status') = 'published'
          and (coalesce(data ->> 'restrict', 'false') <> 'true' or exists (select 1 from jsonb_array_elements_text(coalesce(data -> 'projects', '[]'::jsonb)) p where app_private.can_project(p))))
    )
  );

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'metric', 'article', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'metric', 'article', 'sub', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind in ('equipment', 'chemical') and app_private.can_project(project))
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))
    or (kind in ('incident', 'rams') and (data -> 'editors') ? (select auth.uid())::text and app_private.can_project(project))
    or (kind in ('permit', 'rams') and (data ->> 'approver') = (select auth.uid())::text and app_private.can_project(project))
    or (kind = 'metric' and (data ->> 'validator') = (select auth.uid())::text and app_private.can_project(project))
    or (kind = 'article' and (data ->> 'status') = 'published')))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'metric', 'article', 'sub', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind in ('equipment', 'chemical') and app_private.can_project(project))
    or (kind in ('action', 'incident', 'permit', 'rams', 'metric') and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))
    or (kind = 'article' and (data ->> 'status') = 'published')));

-- Pièces jointes des metrics : visibles de l'équipe du projet
drop policy if exists "photos: registres" on storage.objects;
create policy "photos: registres" on storage.objects for select
  using (bucket_id = 'photos' and app_private.is_active() and exists (
    select 1 from public.docs d
    where d.kind in ('equipment', 'chemical', 'metric') and not d.deleted and app_private.can_project(d.project)
      and (d.data -> 'photos') ? storage.filename(name)
      and (d.owner::text = (storage.foldername(name))[1] or (d.data -> 'photoBy' ->> storage.filename(name)) = (storage.foldername(name))[1])));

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
    if new.kind = 'rams' and (coalesce(ns, 'draft') not in ('draft', 'pending') or coalesce(jsonb_array_length(new.data -> 'approvals'), 0) > 0 or coalesce(new.data ->> 'step', '0') <> '0') then
      raise exception 'not allowed: a RAMS starts as a draft or a request';
    end if;
    if new.kind = 'metric' and coalesce(ns, 'draft') not in ('draft', 'submitted') then
      raise exception 'not allowed: metrics start as a draft';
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
  if new.kind in ('permit', 'rams') and (ns is distinct from os or (new.data ->> 'step') is distinct from (old.data ->> 'step')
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
      raise exception 'not allowed: approval step';
    end if;
  end if;
  if new.kind = 'rams' then
    -- superviseur / EHS lead : seulement les signatures des ouvriers
    if new.owner <> auth.uid() and (old.data ->> 'approver') is distinct from me
       and (new.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') is distinct from (old.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') then
      raise exception 'not allowed: only worker signatures can be added';
    end if;
  end if;
  if new.kind = 'article' then
    -- knowledge base : un lecteur ajoute seulement sa propre confirmation de lecture
    if (new.data - 'acks' - 'updatedAt') is distinct from (old.data - 'acks' - 'updatedAt')
       or not (coalesce(new.data -> 'acks', '[]'::jsonb) @> coalesce(old.data -> 'acks', '[]'::jsonb))
       or exists (select 1 from jsonb_array_elements(coalesce(new.data -> 'acks', '[]'::jsonb)) e
                  where (e ->> 'by') is distinct from me and not (coalesce(old.data -> 'acks', '[]'::jsonb) @> jsonb_build_array(e))) then
      raise exception 'not allowed: readers can only confirm their own reading';
    end if;
  end if;
  if new.kind = 'metric' then
    -- metrics HSE : validées uniquement par le validateur choisi (pas par le déclarant) ; une fois validées, seul l'admin rouvre
    if os = 'validated' then
      raise exception 'not allowed: validated metrics are locked';
    end if;
    if ns = 'validated' and not (os = 'submitted' and (old.data ->> 'validator') = me and new.owner <> auth.uid()) then
      raise exception 'not allowed: only the validator validates';
    end if;
    if new.owner <> auth.uid() and not (os = 'submitted' and ns in ('validated', 'returned')
       and (new.data - 'status' - 'validation' - 'returned' - 'log' - 'participants' - 'updatedAt') = (old.data - 'status' - 'validation' - 'returned' - 'log' - 'participants' - 'updatedAt')) then
      raise exception 'not allowed: the validator only validates or returns';
    end if;
  end if;
  return new;
end;
$$;
