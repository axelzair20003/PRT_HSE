-- v5.33 : contrôle serveur complet des circuits de signature (permis, types de documents, RAMS, plans de levage)
-- Corrige les 4 failles des tests 5.32 :
--  1. étapes du milieu : la personne désignée doit tenir la fonction de l'étape (relatif compris) ;
--  2. auto-approbation : on ne signe ni sa propre demande, ni deux fois le même document ;
--  3. « qui peut demander » (requesters) contrôlé à la création ;
--  4. type de document inexistant refusé.
-- Repli prévu par l'app quand personne ne tient la fonction : un administrateur, ou (étape du milieu à fonction fixe)
-- une personne d'un niveau égal ou supérieur au demandeur.

-- 0) texte → uuid sans erreur
create or replace function app_private.as_uuid(t text) returns uuid
language sql immutable set search_path = '' as $$
  select case when t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t::uuid end
$$;

-- 1) fonctions d'une personne sur un projet (fonction du projet ou du profil + fonctions en plus)
create or replace function app_private.jobs_on(pj text, who uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select array_remove(array[coalesce(d.data -> 'jobs' ->> who::text, pr.job)]
    || coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(d.data -> 'extraJobs' -> who::text) = 'array' then d.data -> 'extraJobs' -> who::text else '[]'::jsonb end)), '{}'::text[]), null)
  from public.profiles pr left join public.docs d on d.kind = 'project' and d.id = pj
  where pr.id = who and pr.active
$$;

-- 2) la personne tient-elle l'étape « step » du circuit (étapes relatives comprises) ?
create or replace function app_private.holds_step(pj text, k text, step integer, who uuid, req uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $function$
declare f jsonb := app_private.flow(pj, k); s text; jobs text[]; rel text; role text;
begin
  if who is null or step is null or step < 0 or step >= jsonb_array_length(f) then return false; end if;
  s := f ->> step;
  jobs := coalesce(app_private.jobs_on(pj, who), '{}'::text[]);
  if cardinality(jobs) = 0 then return false; end if;
  if s = '@client' then return jobs && array['client_cm', 'client_hse']; end if;
  if s = '@lift' then
    return coalesce((select (p.data -> 'liftDirectors') ? who::text from public.docs p where p.kind = 'project' and p.id = pj), false);
  end if;
  if s ~ '^@(up|same):' then
    rel := split_part(substr(s, 2), ':', 1); role := split_part(s, ':', 2);
    if not (role = any(jobs)) or req is null then return false; end if;
    if rel = 'same' then return app_private.comp_of(pj, who) = app_private.comp_of(pj, req); end if;
    return app_private.tier_of(pj, who) = greatest(1, app_private.tier_of(pj, req) - 1)
      and (app_private.tier_of(pj, req) > 1 or app_private.comp_of(pj, who) = app_private.comp_of(pj, req));
  end if;
  return s = any(jobs);
end $function$;

-- 3) signature finale : même règle, pour la personne connectée, à la dernière étape
create or replace function app_private.flow_final(pj text, k text, step integer, req uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select step = jsonb_array_length(app_private.flow(pj, k)) - 1 and app_private.holds_step(pj, k, step, (select auth.uid()), req)
$$;

-- 4) peut-on confier l'étape « step » à cette personne ?
create or replace function app_private.can_designate(pj text, k text, step integer, who uuid, req uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $function$
declare f jsonb := app_private.flow(pj, k); n int; s text;
begin
  n := jsonb_array_length(f);
  if who is null or req is null or who = req or step is null or step < 0 or step >= n then return false; end if;
  if not exists (select 1 from public.profiles pr where pr.id = who and pr.active) then return false; end if;
  if app_private.holds_step(pj, k, step, who, req) then return true; end if;
  -- personne d'autre ne tient la fonction : un administrateur en attendant
  if exists (select 1 from public.profiles pr where pr.id = who and pr.role = 'admin' and pr.active) then return true; end if;
  -- étape du milieu à fonction fixe et vacante : une personne d'un niveau égal ou supérieur au demandeur
  s := f ->> step;
  return step < n - 1 and s !~ '^@'
    and app_private.tier_of(pj, who) <= app_private.tier_of(pj, req)
    and not exists (select 1 from public.profiles pr where pr.active and pr.id <> req
          and (pr.projects is null or cardinality(pr.projects) = 0 or pj = any(pr.projects))
          and s = any(coalesce(app_private.jobs_on(pj, pr.id), '{}'::text[])));
end $function$;

revoke all on function app_private.as_uuid(text) from public, anon;
revoke all on function app_private.jobs_on(text, uuid) from public, anon;
revoke all on function app_private.holds_step(text, text, integer, uuid, uuid) from public, anon;
revoke all on function app_private.can_designate(text, text, integer, uuid, uuid) from public, anon;
grant execute on function app_private.as_uuid(text), app_private.jobs_on(text, uuid), app_private.holds_step(text, text, integer, uuid, uuid),
  app_private.can_designate(text, text, integer, uuid, uuid) to authenticated;

-- 5) garde des fiches
create or replace function app_private.guard_docs() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare me text := auth.uid()::text; os text; ns text; fk text; dt jsonb; ostep int; nstep int; nappr text;
  oa jsonb; na jsonb; signers text[]; signed boolean;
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
    -- v5.33 : le type doit exister sur le projet et la personne doit pouvoir le demander
    if new.kind = 'permit' and fk <> 'permit' then
      select t into dt from public.docs p, jsonb_array_elements(case when jsonb_typeof(p.data -> 'docTypes') = 'array' then p.data -> 'docTypes' else '[]'::jsonb end) t
        where p.kind = 'project' and p.id = new.project and t ->> 'id' = fk limit 1;
      if dt is null then raise exception 'not allowed: unknown document type'; end if;
      if jsonb_typeof(dt -> 'requesters') = 'array' and jsonb_array_length(dt -> 'requesters') > 0 and not exists (
           select 1 from jsonb_array_elements(dt -> 'requesters') r
           where (coalesce(r ->> 'tier', '') = '' or r ->> 'tier' = 't' || app_private.tier_of(new.project, auth.uid()))
             and (coalesce(r ->> 'role', '') = '' or (r ->> 'role') = any(coalesce(app_private.jobs_on(new.project, auth.uid()), '{}'::text[])))) then
        raise exception 'not allowed: you cannot request this document type';
      end if;
    end if;
    if new.kind in ('permit', 'rams') and ns = 'pending'
       and not app_private.can_designate(new.project, fk, 0, app_private.as_uuid(new.data ->> 'approver'), new.owner) then
      raise exception 'not allowed: this person cannot approve the first step';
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
    ostep := coalesce((old.data ->> 'step')::int, 0); nstep := coalesce((new.data ->> 'step')::int, 0); nappr := new.data ->> 'approver';
    oa := case when jsonb_typeof(old.data -> 'approvals') = 'array' then old.data -> 'approvals' else '[]'::jsonb end;
    na := case when jsonb_typeof(new.data -> 'approvals') = 'array' then new.data -> 'approvals' else '[]'::jsonb end;
    select coalesce(array_agg(a ->> 'by'), '{}'::text[]) into signers from jsonb_array_elements(oa) a;
    -- une seule signature ajoutée : la mienne, pour l'étape en cours, sans toucher aux précédentes
    signed := jsonb_array_length(na) = jsonb_array_length(oa) + 1 and na @> oa
      and na @> jsonb_build_array(jsonb_build_object('step', ostep, 'by', me));
    if not (
      ((old.data ->> 'approver') = me and os = 'pending' and new.owner <> auth.uid() and not (me = any(signers)) and (
         (ns = 'refused' and nstep = ostep and na = oa)
         or (ns = 'pending' and nstep = ostep + 1 and signed and nappr is not null and nappr <> me and not (nappr = any(signers))
             and app_private.can_designate(new.project, fk, nstep, app_private.as_uuid(nappr), new.owner))
         or (ns = 'approved' and nstep = ostep and signed and app_private.flow_final(new.project, fk, ostep, new.owner))))
      or (new.owner = auth.uid() and os = 'draft' and ns = 'draft' and jsonb_array_length(na) = 0)
      or (new.owner = auth.uid() and os = 'draft' and ns = 'pending' and nstep = 0 and jsonb_array_length(na) = 0
          and app_private.can_designate(new.project, fk, 0, app_private.as_uuid(nappr), new.owner))
      or (new.owner = auth.uid() and os in ('draft', 'pending') and ns = 'approved' and jsonb_array_length(app_private.flow(new.project, fk)) = 0
          and jsonb_array_length(na) = 0)
      or (new.owner = auth.uid() and os in ('draft', 'pending') and ns = 'cancelled')
      or (new.owner = auth.uid() and os = 'approved' and ns = 'closed' and na = oa)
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

-- 6) plans de levage : mêmes règles de désignation
create or replace function app_private.guard_lift() returns trigger
language plpgsql security definer set search_path to '' as $function$
declare me text := (select auth.uid())::text; os text := old.data ->> 'status'; ns text := new.data ->> 'status';
  ostep int := coalesce((old.data ->> 'step')::int, 0); nstep int := coalesce((new.data ->> 'step')::int, 0);
  nappr text := new.data ->> 'approver'; f jsonb; n int; signers text[];
  flow text[] := array['status', 'approval', 'refusal', 'approver', 'participants', 'updatedAt', 'step', 'approvals'];
begin
  if new.kind <> 'lift' or me is null or app_private.is_admin() then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
  f := app_private.flow(new.project, 'lift'); n := jsonb_array_length(f);
  if ns = 'pending' and (tg_op = 'INSERT' or os is distinct from 'pending') then
    if nstep <> 0 or coalesce(jsonb_array_length(new.data -> 'approvals'), 0) > 0 then
      raise exception 'not allowed: a lifting plan starts at the first step';
    end if;
    if not app_private.can_designate(new.project, 'lift', 0, app_private.as_uuid(nappr), new.owner) then
      raise exception 'not allowed: this person cannot validate the first step';
    end if;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(ns, 'draft') not in ('draft', 'pending') or coalesce(jsonb_typeof(new.data -> 'approval'), 'null') <> 'null' then
      raise exception 'not allowed: a lifting plan starts as a draft';
    end if;
    return new;
  end if;
  select coalesce(array_agg(a ->> 'by'), '{}'::text[]) into signers
    from jsonb_array_elements(case when jsonb_typeof(old.data -> 'approvals') = 'array' then old.data -> 'approvals' else '[]'::jsonb end) a;
  if new.owner::text <> me then
    if not ((old.data ->> 'approver') = me and os = 'pending' and (new.data - flow) = (old.data - flow) and not (me = any(signers))
      and (ns = 'refused'
        or (ns = 'pending' and nstep = ostep + 1 and ostep < n - 1 and nappr is not null and nappr <> me and not (nappr = any(signers))
            and app_private.can_designate(new.project, 'lift', nstep, app_private.as_uuid(nappr), new.owner))
        or (ns = 'approved' and app_private.flow_final(new.project, 'lift', ostep, new.owner)))) then
      raise exception 'not allowed: each step in order, by the right function';
    end if;
  elsif ns is distinct from os and not ((os in ('draft', 'refused') and ns in ('draft', 'pending')) or (os in ('draft', 'pending', 'approved') and ns in ('cancelled', 'closed'))) then
    raise exception 'not allowed: only the approver validates a lifting plan';
  elsif os = 'pending' and ns = 'pending' and ((new.data ->> 'step') is distinct from (old.data ->> 'step') or nappr is distinct from (old.data ->> 'approver')
        or (new.data -> 'approvals') is distinct from (old.data -> 'approvals')) then
    raise exception 'not allowed: the author cannot sign his own lifting plan';
  elsif os = 'approved' and ns = 'approved' and (new.data - 'participants' - 'updatedAt' - 'closed') is distinct from (old.data - 'participants' - 'updatedAt' - 'closed') then
    raise exception 'not allowed: an approved lifting plan is locked (make a new revision)';
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_lift() from public, anon, authenticated;

-- 7) verrous de la remise du projet : 6 étapes (projet, org, acces, modules, flows, plan)
--    org / modules / flows sont déjà tenus par guard_project (v5.32). Ici : projet, acces, plan.
create or replace function app_private.guard_project_locks() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare lk jsonb; k text; keys text[] := '{}'::text[];
begin
  if new.kind <> 'project' or tg_op <> 'UPDATE' or current_setting('atlas.rpc', true) = 'on'
     or (select auth.uid()) is null or app_private.is_owner() then return new; end if;
  lk := coalesce(old.data -> 'locks', '{}'::jsonb);
  if (lk ->> 'projet') = 'true' then
    keys := keys || array['name', 'code', 'site', 'client', 'helpEmail', 'emergency', 'assembly', 'muster', 'onCallName', 'onCallPhone',
                          'look', 'logoId', 'logo2Id', 'appName', 'appLogoId', 'color', 'startDate', 'endDate'];
  end if;
  if (lk ->> 'acces') = 'true' then keys := keys || array['jobs', 'extraJobs', 'compOf', 'liftDirectors']; end if;
  foreach k in array keys loop
    new.data := (new.data - k) || case when old.data ? k then jsonb_build_object(k, old.data -> k) else '{}'::jsonb end;
  end loop;
  return new;
end $function$;
revoke execute on function app_private.guard_project_locks() from public, anon, authenticated;
drop trigger if exists docs_guard_project_locks on public.docs;
create trigger docs_guard_project_locks before update on public.docs for each row execute function app_private.guard_project_locks();

-- plans du chantier : lecture seule hors créateurs quand l'étape « Plan et zones » est verrouillée
create or replace function app_private.guard_plan_lock() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare pj text;
begin
  if current_setting('atlas.rpc', true) = 'on' or (select auth.uid()) is null then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if old.kind <> 'plan' then return old; end if; pj := old.project;
  else
    if new.kind <> 'plan' then return new; end if; pj := coalesce(new.project, case when tg_op = 'UPDATE' then old.project end);
  end if;
  if app_private.is_owner() then return coalesce(new, old); end if;
  if exists (select 1 from public.docs d where d.kind = 'project' and d.id = pj and (d.data -> 'locks' ->> 'plan') = 'true') then
    raise exception 'not allowed: the plans of this project are set by the app creators' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $function$;
revoke execute on function app_private.guard_plan_lock() from public, anon, authenticated;
drop trigger if exists docs_plan_lock on public.docs;
create trigger docs_plan_lock before insert or update or delete on public.docs for each row execute function app_private.guard_plan_lock();

-- personnes et accès : le propriétaire du projet n'invite ni ne modifie les comptes quand l'étape est verrouillée
-- (les créateurs gardent la main ; un admin d'entreprise gère toujours son personnel)
create or replace function app_private.guard_people_lock() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare pr text[] := '{}'::text[];
begin
  if current_setting('atlas.rpc', true) = 'on' or (select auth.uid()) is null or app_private.is_owner() then return coalesce(new, old); end if;
  if tg_table_name = 'profiles' and tg_op = 'UPDATE' then
    if new.id = (select auth.uid()) then return new; end if; -- son propre profil
  end if;
  if tg_op <> 'DELETE' then pr := pr || coalesce(new.projects, '{}'::text[]); end if;
  if tg_op <> 'INSERT' then pr := pr || coalesce(old.projects, '{}'::text[]); end if;
  if exists (select 1 from public.docs d where d.kind = 'project' and d.id = any(pr) and (d.data -> 'locks' ->> 'acces') = 'true'
             and app_private.is_proj_owner(d.id)) then
    raise exception 'not allowed: people and access of this project are set by the app creators' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $function$;
revoke execute on function app_private.guard_people_lock() from public, anon, authenticated;
drop trigger if exists invites_people_lock on public.invites;
create trigger invites_people_lock before insert or update or delete on public.invites for each row execute function app_private.guard_people_lock();
drop trigger if exists profiles_people_lock on public.profiles;
create trigger profiles_people_lock before update or delete on public.profiles for each row execute function app_private.guard_people_lock();
