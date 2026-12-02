-- v4.57 : personnel des sous-traitants à part (kind 'staff', admins seulement) + réponse des invités (« Je serai présent »)
-- (appliquée le 02/12/2026 via le connecteur ; fichier gardé pour l'historique)
alter table public.docs drop constraint if exists docs_kind_check;
-- NB : la contrainte reprend la liste existante + 'staff' (voir la base pour la liste exacte)

create policy "docs: réponse invité" on public.docs for update to authenticated
  using ((select app_private.is_active()) and kind = 'event' and (data -> 'participants') ? ((select auth.uid())::text) and app_private.can_project(project))
  with check ((select app_private.is_active()) and kind = 'event' and (data -> 'participants') ? ((select auth.uid())::text) and app_private.can_project(project));

create or replace function app_private.guard_event_rsvp() returns trigger language plpgsql security definer set search_path = '' as $$
declare me text := (select auth.uid())::text;
begin
  if me is null or new.kind <> 'event' or new.owner::text = me or app_private.is_admin() then return new; end if;
  if (new.data - 'rsvp' - 'updatedAt') is distinct from (old.data - 'rsvp' - 'updatedAt')
     or (coalesce(new.data -> 'rsvp', '{}'::jsonb) - me) is distinct from (coalesce(old.data -> 'rsvp', '{}'::jsonb) - me)
     or coalesce(new.data -> 'rsvp' ->> me, 'yes') not in ('yes', 'no')
     or new.owner is distinct from old.owner or new.project is distinct from old.project or new.deleted is distinct from old.deleted then
    raise exception 'not allowed: an invitee can only answer the invitation';
  end if;
  return new;
end $$;
create trigger docs_event_rsvp before update on public.docs for each row execute function app_private.guard_event_rsvp();
