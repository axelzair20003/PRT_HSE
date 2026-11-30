-- =====================================================================
-- Audit HSE v4.6 — observations HSE (séparées des audits)
-- Mise à jour d'une base existante (déjà intégrée dans schema.sql). Peut être relancé sans risque.
-- Chacun voit et modifie SES observations ; l'admin les voit toutes.
-- =====================================================================
alter table public.docs drop constraint if exists docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind in ('inspection', 'action', 'observation', 'sub', 'plan', 'project', 'summary'));

drop policy if exists "docs: création" on public.docs;
create policy "docs: création" on public.docs
  for insert to authenticated with check (
    (select app_private.is_active()) and ((kind in ('inspection', 'action', 'observation', 'summary') and owner = (select auth.uid()) and app_private.can_project(project)) or (select app_private.is_admin()))
  );

drop policy if exists "docs: modification" on public.docs;
create policy "docs: modification" on public.docs
  for update to authenticated
  using ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'summary') and owner = (select auth.uid()))
    or (select app_private.is_admin())
    or (kind = 'action' and ((data ->> 'assignee') = (select auth.uid())::text or (data ->> 'verifier') = (select auth.uid())::text) and app_private.can_project(project))))
  with check ((select app_private.is_active()) and (
    (kind in ('inspection', 'action', 'observation', 'summary') and owner = (select auth.uid()) and app_private.can_project(project))
    or (select app_private.is_admin())
    or (kind = 'action' and (data -> 'participants') ? (select auth.uid())::text and app_private.can_project(project))));

