-- v5.34 : une fonction du client (CM client, HSE client) ne se donne en « fonction en plus » qu'à une personne du client.
-- Sinon un sous-traitant pourrait signer à la place du client. La valeur interdite est retirée sans bloquer le reste de l'enregistrement.
create or replace function app_private.guard_client_roles() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare e record; comp text; keep jsonb := '{}'::jsonb; changed boolean := false;
begin
  if new.kind <> 'project' or current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if jsonb_typeof(new.data -> 'extraJobs') <> 'object' then return new; end if;
  if tg_op = 'UPDATE' and (new.data -> 'extraJobs') is not distinct from (old.data -> 'extraJobs')
     and (new.data -> 'compOf') is not distinct from (old.data -> 'compOf') then return new; end if;
  for e in select key, value from jsonb_each(new.data -> 'extraJobs') loop
    if jsonb_typeof(e.value) = 'array' and e.value ?| array['client_cm', 'client_hse'] then
      comp := coalesce(nullif(new.data -> 'compOf' ->> e.key, ''),
        (select case when p.job in ('client_cm', 'client_hse') then '@client' when coalesce(p.perms ->> 'ownSub', '') <> '' then p.perms ->> 'ownSub' else '@main' end
           from public.profiles p where p.id::text = e.key), '@main');
      if comp <> '@client' then
        keep := keep || jsonb_build_object(e.key, (select coalesce(jsonb_agg(j), '[]'::jsonb) from jsonb_array_elements(e.value) j where j #>> '{}' not in ('client_cm', 'client_hse')));
        changed := true; continue;
      end if;
    end if;
    keep := keep || jsonb_build_object(e.key, e.value);
  end loop;
  if changed then new.data := jsonb_set(new.data, '{extraJobs}', keep); end if;
  return new;
end $function$;
revoke execute on function app_private.guard_client_roles() from public, anon, authenticated;
drop trigger if exists docs_guard_client_roles on public.docs;
create trigger docs_guard_client_roles before insert or update on public.docs for each row execute function app_private.guard_client_roles();
