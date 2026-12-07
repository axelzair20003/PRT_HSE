-- v5.32 : les familles de l'équipe suivent le verrou de l'organigramme (et non plus celui des circuits)
create or replace function app_private.guard_project() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare k text; v jsonb; site_admin boolean; po boolean; lk jsonb;
begin
  if current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if (select auth.uid()) is null or app_private.is_owner() then
    if (select auth.uid()) is not null then perform app_private.check_flows(new.data); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
    raise exception 'not allowed: only a creator creates a project' using errcode = '42501';
  end if;
  if new.deleted is distinct from old.deleted
     or coalesce(new.data ->> 'archived', 'false') is distinct from coalesce(old.data ->> 'archived', 'false') then
    raise exception 'not allowed: only a creator archives or deletes a project' using errcode = '42501';
  end if;
  foreach k in array array['projOwnerEmail', 'locks', 'creatorLog', 'fromLink', 'handedAt', 'handedBy'] loop
    new.data := (new.data - k) || case when old.data ? k then jsonb_build_object(k, old.data -> k) else '{}'::jsonb end;
  end loop;
  lk := coalesce(old.data -> 'locks', '{}'::jsonb);
  site_admin := app_private.is_admin() and app_private.can_project(new.id);
  po := app_private.is_proj_owner(new.id);
  if not po or coalesce(lk ->> 'org', 'false') = 'true' then
    new.data := (new.data - 'roles' - 'levels' - 'org')
      || case when old.data ? 'roles' then jsonb_build_object('roles', old.data -> 'roles') else '{}'::jsonb end
      || case when old.data ? 'levels' then jsonb_build_object('levels', old.data -> 'levels') else '{}'::jsonb end
      || case when old.data ? 'org' then jsonb_build_object('org', old.data -> 'org') else '{}'::jsonb end;
  elsif octet_length(coalesce(new.data -> 'roles', '[]')::text) > 60000 or octet_length(coalesce(new.data -> 'levels', '{}')::text) > 8000
     or octet_length(coalesce(new.data -> 'org', '{}')::text) > 60000 then
    raise exception 'organigramme : trop volumineux' using errcode = '22023';
  end if;
  if coalesce(lk ->> 'modules', 'false') = 'true' then
    new.data := (new.data - 'modulesOff') || case when old.data ? 'modulesOff' then jsonb_build_object('modulesOff', old.data -> 'modulesOff') else '{}'::jsonb end;
  end if;
  -- circuits et types de documents : administrateur de ce chantier, hors verrou
  if (new.data -> 'flows') is distinct from (old.data -> 'flows') or (new.data -> 'docTypes') is distinct from (old.data -> 'docTypes') then
    if not site_admin or coalesce(lk ->> 'flows', 'false') = 'true' then
      new.data := (new.data - 'flows' - 'docTypes')
        || case when old.data ? 'flows' then jsonb_build_object('flows', old.data -> 'flows') else '{}'::jsonb end
        || case when old.data ? 'docTypes' then jsonb_build_object('docTypes', old.data -> 'docTypes') else '{}'::jsonb end;
    else
      perform app_private.check_flows(new.data);
    end if;
  end if;
  if (new.data -> 'teamFam') is distinct from (old.data -> 'teamFam') then
    if not site_admin or coalesce(lk ->> 'org', 'false') = 'true' then
      new.data := (new.data - 'teamFam') || case when old.data ? 'teamFam' then jsonb_build_object('teamFam', old.data -> 'teamFam') else '{}'::jsonb end;
    elsif new.data ? 'teamFam' and (jsonb_typeof(new.data -> 'teamFam') <> 'object' or octet_length((new.data -> 'teamFam')::text) > 8000) then
      raise exception 'familles : format invalide' using errcode = '22023';
    end if;
  end if;
  if (new.data -> 'extraJobs') is distinct from (old.data -> 'extraJobs') or (new.data -> 'compOf') is distinct from (old.data -> 'compOf') then
    if not site_admin then
      new.data := (new.data - 'extraJobs' - 'compOf')
        || case when old.data ? 'extraJobs' then jsonb_build_object('extraJobs', old.data -> 'extraJobs') else '{}'::jsonb end
        || case when old.data ? 'compOf' then jsonb_build_object('compOf', old.data -> 'compOf') else '{}'::jsonb end;
    else
      if new.data ? 'extraJobs' and jsonb_typeof(new.data -> 'extraJobs') <> 'null' then
        if jsonb_typeof(new.data -> 'extraJobs') <> 'object' or octet_length((new.data -> 'extraJobs')::text) > 40000 then raise exception 'fonctions en plus : format invalide' using errcode = '22023'; end if;
        if exists (select 1 from jsonb_each(new.data -> 'extraJobs') e where jsonb_typeof(e.value) <> 'array' or jsonb_array_length(e.value) > 8
                   or exists (select 1 from jsonb_array_elements(e.value) j where jsonb_typeof(j) <> 'string' or length(j #>> '{}') not between 1 and 40)) then
          raise exception 'fonctions en plus : 8 au maximum par personne' using errcode = '22023';
        end if;
      end if;
      if new.data ? 'compOf' and jsonb_typeof(new.data -> 'compOf') <> 'null' then
        if jsonb_typeof(new.data -> 'compOf') <> 'object' or octet_length((new.data -> 'compOf')::text) > 40000
           or exists (select 1 from jsonb_each(new.data -> 'compOf') e where jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') not between 1 and 80) then
          raise exception 'entreprises des personnes : format invalide' using errcode = '22023';
        end if;
      end if;
    end if;
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_project() from public, anon, authenticated;
