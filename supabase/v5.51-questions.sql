-- v5.51 : questions des formulaires (permis et types de documents) modifiables par l'équipe Atlas seulement.
-- Elles sont rangées dans la fiche du projet (data.forms) ; un propriétaire ou un admin de projet ne peut pas les changer.
create or replace function app_private.docs_forms_guard() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.kind = 'project' and (select auth.uid()) is not null and not app_private.is_owner()
     and (new.data -> 'forms') is distinct from (old.data -> 'forms') then
    raise exception 'not allowed: seule l’équipe Atlas modifie les questions des formulaires' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function app_private.docs_forms_guard() from public, anon, authenticated;
drop trigger if exists docs_forms_guard on public.docs;
create trigger docs_forms_guard before update on public.docs for each row execute function app_private.docs_forms_guard();
