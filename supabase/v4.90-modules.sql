-- Atlas v4.90 — modules activés par projet, contrôlés aussi par le serveur.
-- Si l'admin a désactivé un module sur un projet (data.modulesOff du projet), on ne peut plus y créer de fiche
-- (les fiches existantes restent lisibles et modifiables). Les admins ne sont pas bloqués.
create or replace function app_private.guard_modules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m text := case new.kind
    when 'inspection' then 'inspection' when 'observation' then 'observation' when 'incident' then 'incident'
    when 'event' then 'communication' when 'permit' then 'permit' when 'rams' then 'rams' when 'lift' then 'lifts'
    when 'equipment' then 'equipment' when 'eqreq' then 'equipment' when 'chemical' then 'hazard'
    when 'action' then 'action' when 'metric' then 'metrics' when 'article' then 'kb' else null end;
begin
  if m is null or new.project is null or app_private.is_admin() then return new; end if;
  if exists (select 1 from public.docs p where p.kind = 'project' and p.id = new.project and coalesce(p.data -> 'modulesOff', '[]'::jsonb) ? m) then
    raise exception 'module désactivé pour ce projet' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function app_private.guard_modules() from public, anon, authenticated;
drop trigger if exists docs_guard_modules on public.docs;
create trigger docs_guard_modules before insert on public.docs for each row execute function app_private.guard_modules();
