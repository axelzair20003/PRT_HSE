-- v5.31 : types de documents et circuits modulables (FS-FLOW-01 à 10), projet vierge, co-admins du propriétaire, fonctions de l'entreprise par son admin
-- Un type de document personnalisé = une fiche « permit » avec data.flowKey = 'dt_…' ; son circuit est p.data.flows['dt_…'].
-- Étapes : fonction fixe ('hsem'), '@client', '@lift', relative '@up:<fonction>' (niveau au-dessus du demandeur) ou '@same:<fonction>' (entreprise du demandeur).
-- 0 étape = valable dès le dépôt.

-- 1) entreprise et niveau d'une personne sur un projet (même logique que l'app)
create or replace function app_private.comp_of(pj text, who uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    nullif((select d.data -> 'compOf' ->> who::text from public.docs d where d.kind = 'project' and d.id = pj), ''),
    (select case when p.job in ('client_cm', 'client_hse') then '@client'
                 when coalesce(p.perms ->> 'ownSub', '') <> '' then p.perms ->> 'ownSub' else '@main' end
       from public.profiles p where p.id = who))
$$;
create or replace function app_private.tier_of(pj text, who uuid) returns int
language sql stable security definer set search_path = '' as $$
  select case c when '@client' then 1 when '@main' then 2 else coalesce(
    (select nullif(substr(d.data -> 'org' -> 'comp' ->> c, 2), '')::int from public.docs d where d.kind = 'project' and d.id = pj and (d.data -> 'org' -> 'comp' ->> c) ~ '^t[1-4]$'), 3) end
  from (select app_private.comp_of(pj, who) as c) x
$$;
revoke all on function app_private.comp_of(text, uuid) from public, anon;
revoke all on function app_private.tier_of(text, uuid) from public, anon;
grant execute on function app_private.comp_of(text, uuid) to authenticated;
grant execute on function app_private.tier_of(text, uuid) to authenticated;

-- 2) circuit d'un type : un tableau présent (même vide) est pris tel quel
create or replace function app_private.flow(pj text, k text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' then p.data -> 'flows' -> k end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit' then '["cm","hsem","client_cm","client_hse"]'::jsonb when 'rams' then '["@client"]'::jsonb when 'lift' then '["@lift","@client"]'::jsonb
      else '["@client"]'::jsonb end);
$$;

-- 3) la signature finale : la personne tient la dernière étape (étapes relatives comprises)
create or replace function app_private.flow_final(pj text, k text, step integer, req uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $function$
declare f jsonb := app_private.flow(pj, k); last text; me uuid := (select auth.uid()); pd jsonb; base text; myjobs text[]; rel text; role text;
begin
  if step <> jsonb_array_length(f) - 1 then return false; end if;
  last := f ->> step;
  select job into base from public.profiles where id = me and active;
  if not found then return false; end if;
  select p.data into pd from public.docs p where p.kind = 'project' and p.id = pj;
  myjobs := array[coalesce(pd -> 'jobs' ->> me::text, base)];
  if jsonb_typeof(pd -> 'extraJobs' -> me::text) = 'array' then
    myjobs := myjobs || array(select jsonb_array_elements_text(pd -> 'extraJobs' -> me::text));
  end if;
  if last = '@client' then return coalesce(myjobs && array['client_cm', 'client_hse'], false); end if;
  if last = '@lift' then return coalesce((pd -> 'liftDirectors') ? me::text, false); end if;
  if last ~ '^@(up|same):' then
    rel := split_part(substr(last, 2), ':', 1); role := split_part(last, ':', 2);
    if not (role = any(myjobs)) or req is null then return false; end if;
    if rel = 'same' then return app_private.comp_of(pj, me) = app_private.comp_of(pj, req); end if;
    return app_private.tier_of(pj, me) = greatest(1, app_private.tier_of(pj, req) - 1)
      and (app_private.tier_of(pj, req) > 1 or app_private.comp_of(pj, me) = app_private.comp_of(pj, req));
  end if;
  return coalesce(last = any(myjobs), false);
end $function$;
create or replace function app_private.flow_final(pj text, k text, step integer) returns boolean
language sql stable security definer set search_path = '' as $$ select app_private.flow_final(pj, k, step, null::uuid) $$;
revoke all on function app_private.flow_final(text, text, integer, uuid) from public, anon;
grant execute on function app_private.flow_final(text, text, integer, uuid) to authenticated;

-- 4) garde des fiches : circuit du type (flowKey), type figé, 0 étape = validé au dépôt
create or replace function app_private.guard_docs() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare me text := auth.uid()::text; os text; ns text; fk text;
begin
  if auth.uid() is null or app_private.is_admin() then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
  ns := new.data ->> 'status';
  fk := coalesce(nullif(new.data ->> 'flowKey', ''), new.kind);
  if new.kind = 'permit' and fk <> 'permit' and fk !~ '^dt_[a-z0-9]{4,24}$' then raise exception 'not allowed: unknown document type'; end if;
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
  if (new.data ->> 'flowKey') is distinct from (old.data ->> 'flowKey') then
    raise exception 'not allowed: the document type cannot change';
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
      ((old.data ->> 'approver') = me and os = 'pending' and ns in ('pending', 'approved', 'refused')
        and coalesce((new.data ->> 'step')::int, 0) <= coalesce((old.data ->> 'step')::int, 0) + 1
        and (ns <> 'approved' or app_private.flow_final(new.project, fk, coalesce((old.data ->> 'step')::int, 0), new.owner)))
      or (new.owner = auth.uid() and os = 'draft' and ns in ('draft', 'pending') and coalesce(jsonb_array_length(new.data -> 'approvals'), 0) = 0)
      or (new.owner = auth.uid() and os in ('draft', 'pending') and ns = 'approved' and jsonb_array_length(app_private.flow(new.project, fk)) = 0
          and coalesce(jsonb_array_length(new.data -> 'approvals'), 0) = 0)
      or (new.owner = auth.uid() and os in ('draft', 'pending') and ns = 'cancelled')
      or (new.owner = auth.uid() and os = 'approved' and ns = 'closed' and (new.data -> 'approvals') = (old.data -> 'approvals'))
    ) then
      raise exception 'not allowed: approval step';
    end if;
  end if;
  if new.kind = 'rams' then
    if new.owner <> auth.uid() and (old.data ->> 'approver') is distinct from me
       and (new.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') is distinct from (old.data - 'signatures' - 'photoBy' - 'participants' - 'editors' - 'updatedAt') then
      raise exception 'not allowed: only worker signatures can be added';
    end if;
  end if;
  if new.kind = 'article' then
    if (new.data - 'acks' - 'updatedAt') is distinct from (old.data - 'acks' - 'updatedAt')
       or not (coalesce(new.data -> 'acks', '[]'::jsonb) @> coalesce(old.data -> 'acks', '[]'::jsonb))
       or exists (select 1 from jsonb_array_elements(coalesce(new.data -> 'acks', '[]'::jsonb)) e
                  where (e ->> 'by') is distinct from me and not (coalesce(old.data -> 'acks', '[]'::jsonb) @> jsonb_build_array(e))) then
      raise exception 'not allowed: readers can only confirm their own reading';
    end if;
  end if;
  if new.kind = 'metric' then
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
$function$;

-- 5) garde du projet : circuits 0 à 6 étapes, types personnalisés, étapes relatives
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
    if not site_admin then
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

create or replace function app_private.check_flows(d jsonb) returns void
language plpgsql immutable set search_path = '' as $function$
declare k text; v jsonb;
begin
  if d ? 'flows' and jsonb_typeof(d -> 'flows') <> 'null' then
    if jsonb_typeof(d -> 'flows') <> 'object' or octet_length((d -> 'flows')::text) > 20000 then raise exception 'circuits : format invalide' using errcode = '22023'; end if;
    for k, v in select * from jsonb_each(d -> 'flows') loop
      if k not in ('permit', 'rams', 'lift') and k !~ '^dt_[a-z0-9]{4,24}$' then raise exception 'circuits : type inconnu' using errcode = '22023'; end if;
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 6 then raise exception 'circuits : 0 à 6 étapes' using errcode = '22023'; end if;
      if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') not between 1 and 60
                 or ((e #>> '{}') like '@%' and (e #>> '{}') not in ('@client', '@lift') and (e #>> '{}') !~ '^@(up|same):[A-Za-z0-9_-]{1,40}$')) then
        raise exception 'circuits : étape invalide' using errcode = '22023';
      end if;
      if (select count(distinct e) from jsonb_array_elements_text(v) e) <> jsonb_array_length(v) then raise exception 'circuits : étape en double' using errcode = '22023'; end if;
    end loop;
  end if;
  if d ? 'docTypes' and jsonb_typeof(d -> 'docTypes') <> 'null' then
    if jsonb_typeof(d -> 'docTypes') <> 'array' or jsonb_array_length(d -> 'docTypes') > 30 or octet_length((d -> 'docTypes')::text) > 30000
       or exists (select 1 from jsonb_array_elements(d -> 'docTypes') t where jsonb_typeof(t) <> 'object' or coalesce(t ->> 'id', '') !~ '^dt_[a-z0-9]{4,24}$'
                  or length(coalesce(t ->> 'name', '')) not between 1 and 60) then
      raise exception 'types de documents : format invalide' using errcode = '22023';
    end if;
  end if;
end $function$;
revoke all on function app_private.check_flows(jsonb) from public, anon;
grant execute on function app_private.check_flows(jsonb) to authenticated;

-- 6) co-admins : le propriétaire nomme des admins limités à son projet (jamais des créateurs ni des propriétaires)
drop policy if exists "admin chantier: invitations" on public.invites;
create policy "admin chantier: invitations" on public.invites as restrictive for all to authenticated
  using ((select app_private.my_scope()) is null or (cardinality(coalesce(projects, '{}')) > 0 and projects <@ (select app_private.my_scope())
    and (role <> 'admin' or (cardinality(projects) = 1 and app_private.is_proj_owner(projects[1])))))
  with check ((select app_private.my_scope()) is null or (cardinality(coalesce(projects, '{}')) > 0 and projects <@ (select app_private.my_scope())
    and (role <> 'admin' or (cardinality(projects) = 1 and app_private.is_proj_owner(projects[1])))));
create or replace function app_private.guard_invites() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare c text;
begin
  if current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if (select auth.uid()) is not null and new.role = 'admin' and not app_private.is_owner()
     and not (cardinality(coalesce(new.projects, '{}')) = 1 and app_private.is_proj_owner(new.projects[1])) then
    raise exception 'not allowed: only a creator or the project owner invites an admin' using errcode = '42501';
  end if;
  c := app_private.my_comp();
  if c is not null and not app_private.is_admin() then
    select d.data ->> 'name' into new.company from public.docs d where d.kind = 'sub' and d.id = c;
    new.manager := coalesce(new.manager, (select auth.uid()));
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_invites() from public, anon, authenticated;

-- 7) l'admin d'entreprise règle les fonctions de SON entreprise dans l'organigramme (ajouter, masquer, renommer), hors verrou
create or replace function public.set_comp_roles(pid text, add_roles text[], hide_roles text[], names jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare c text := app_private.my_comp(); d jsonb; ids text[];
begin
  if c is null then raise exception 'Réservé à l’admin d’une entreprise' using errcode = '42501'; end if;
  select data into d from public.docs where kind = 'project' and id = pid and not deleted;
  if d is null or not app_private.can_project(pid) or not ((d -> 'companyIds') ? c) then raise exception 'Votre entreprise ne travaille pas sur ce projet' using errcode = '42501'; end if;
  if coalesce(d -> 'locks' ->> 'org', 'false') = 'true' then raise exception 'L’organigramme de ce projet est verrouillé' using errcode = '42501'; end if;
  if cardinality(coalesce(add_roles, '{}')) > 30 or cardinality(coalesce(hide_roles, '{}')) > 30 or exists (select 1 from unnest(coalesce(add_roles, '{}') || coalesce(hide_roles, '{}')) r where r !~ '^[A-Za-z0-9_-]{1,40}$') then
    raise exception 'Fonctions invalides' using errcode = '22023';
  end if;
  if names is not null and (jsonb_typeof(names) <> 'object' or octet_length(names::text) > 4000
     or exists (select 1 from jsonb_each(names) e where e.key !~ '^[A-Za-z0-9_-]{1,40}$' or jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') > 60)) then
    raise exception 'Noms invalides' using errcode = '22023';
  end if;
  d := jsonb_set(d, '{org}', coalesce(d -> 'org', '{}'::jsonb), true);
  d := jsonb_set(d, array['org', 'add'], coalesce(d -> 'org' -> 'add', '{}'::jsonb) || jsonb_build_object(c, to_jsonb(coalesce(add_roles, '{}'))), true);
  d := jsonb_set(d, array['org', 'hide'], coalesce(d -> 'org' -> 'hide', '{}'::jsonb) || jsonb_build_object(c, to_jsonb(coalesce(hide_roles, '{}'))), true);
  d := jsonb_set(d, array['org', 'cnames'], coalesce(d -> 'org' -> 'cnames', '{}'::jsonb) || jsonb_build_object(c, coalesce(names, '{}'::jsonb)), true);
  perform set_config('atlas.rpc', 'on', true);
  update public.docs set data = d || jsonb_build_object('updatedAt', now()), updated_at = now() where kind = 'project' and id = pid;
  perform set_config('atlas.rpc', 'off', true);
end $$;
revoke all on function public.set_comp_roles(text, text[], text[], jsonb) from public, anon;
grant execute on function public.set_comp_roles(text, text[], text[], jsonb) to authenticated;

-- 8) projet vierge par lien : aucune signature sur les circuits d'origine
create or replace function app_private.blank_tpl() returns jsonb language sql immutable set search_path = '' as $$
  select '{"flows":{"permit":[],"rams":[],"lift":[]}}'::jsonb $$;
create or replace function public.claim_link(c text, project_name text, tier text, company text, person text, mail text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.project_links; pid text; sid text; e text := lower(trim(coalesce(mail, ''))); ic text; d jsonb := '{}'::jsonb; src jsonb;
begin
  select * into l from public.project_links where code = left(coalesce(c, ''), 64) for update;
  if not found or l.revoked or l.used_at is not null or l.expires_at < now() then
    raise exception 'Lien de création invalide, expiré ou déjà utilisé' using errcode = '22023';
  end if;
  if length(trim(coalesce(project_name, ''))) not between 2 and 80 or length(trim(coalesce(company, ''))) not between 2 and 80
     or length(trim(coalesce(person, ''))) not between 2 and 80 then
    raise exception 'Nom du projet, de l’entreprise ou de la personne : 2 à 80 caractères' using errcode = '22023';
  end if;
  if tier not in ('client', 'eg', 'sub') then raise exception 'Maillon inconnu' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = e) or exists (select 1 from public.invites i where i.email = e) then
    raise exception 'Cette adresse a déjà un compte Atlas : utilisez une autre adresse ou demandez au créateur de vous remettre le projet' using errcode = '23505';
  end if;
  pid := 'proj-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  sid := 'sub-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
  if l.template = 'blank' then d := app_private.blank_tpl(); end if;
  if l.template like 'copy:%' then
    select p.data into src from public.docs p where p.kind = 'project' and p.id = substr(l.template, 6) and not p.deleted;
    if src is not null then
      select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into d from jsonb_each(src) as t(k, v)
        where k in ('roles', 'levels', 'org', 'flows', 'modulesOff', 'teamFam', 'look', 'ramsDays');
      d := d - 'org' || case when d ? 'org' then jsonb_build_object('org', (d -> 'org') - 'comp' - 'hide' - 'add') else '{}'::jsonb end;
    end if;
  end if;
  d := d || jsonb_build_object('id', pid, 'name', trim(project_name), 'code', '', 'site', '', 'color', '#0B2D5B', 'archived', false, 'deleted', false,
    'createdAt', now(), 'updatedAt', now(), 'owner', l.created_by, 'projOwnerEmail', e, 'tier', tier, 'locks', l.locks, 'fromLink', l.id,
    'companyIds', case when tier = 'sub' then jsonb_build_array(sid) else '[]'::jsonb end,
    'mainCompany', case when tier = 'eg' then trim(company) else '' end,
    'client', case when tier = 'client' then trim(company) else '' end);
  perform set_config('atlas.rpc', 'on', true);
  insert into public.docs (id, kind, owner, project, data) values (pid, 'project', l.created_by, pid, d);
  if tier = 'sub' then
    insert into public.docs (id, kind, owner, project, data) values (sid, 'sub', l.created_by, pid,
      jsonb_build_object('id', sid, 'name', trim(company), 'type', 'entreprise', 'color', '#E65100', 'projectId', pid, 'archived', false, 'deleted', false, 'createdAt', now(), 'updatedAt', now()));
  end if;
  insert into public.invites (email, name, role, perms, projects, code, job, company)
    values (e, trim(person), 'admin', '{}'::jsonb, array[pid], ic, case when tier = 'client' then 'client_hse' else 'pm' end, trim(company));
  update public.project_links set used_at = now(), used_email = e, project_id = pid where id = l.id;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('email', e, 'name', trim(person), 'code', ic, 'project', pid);
end $$;
revoke all on function public.claim_link(text, text, text, text, text, text) from public;
grant execute on function public.claim_link(text, text, text, text, text, text) to anon, authenticated;
