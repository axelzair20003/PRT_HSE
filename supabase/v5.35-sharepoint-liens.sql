-- v5.35 : SharePoint niveau 1
-- 1) un plan de levage approuvé reste verrouillé, sauf ses documents liés (liens SharePoint) ;
-- 2) le dossier SharePoint du projet (« sp ») fait partie de l'étape « Le projet » quand elle est verrouillée.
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
  elsif os = 'approved' and ns = 'approved' and (new.data - 'participants' - 'updatedAt' - 'closed' - 'links' - 'linksAt') is distinct from (old.data - 'participants' - 'updatedAt' - 'closed' - 'links' - 'linksAt') then
    raise exception 'not allowed: an approved lifting plan is locked (make a new revision)';
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_lift() from public, anon, authenticated;

create or replace function app_private.guard_project_locks() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare lk jsonb; k text; keys text[] := '{}'::text[];
begin
  if new.kind <> 'project' or tg_op <> 'UPDATE' or current_setting('atlas.rpc', true) = 'on'
     or (select auth.uid()) is null or app_private.is_owner() then return new; end if;
  lk := coalesce(old.data -> 'locks', '{}'::jsonb);
  if (lk ->> 'projet') = 'true' then
    keys := keys || array['name', 'code', 'site', 'client', 'helpEmail', 'emergency', 'assembly', 'muster', 'onCallName', 'onCallPhone',
                          'look', 'logoId', 'logo2Id', 'appName', 'appLogoId', 'color', 'startDate', 'endDate', 'sp'];
  end if;
  if (lk ->> 'acces') = 'true' then keys := keys || array['jobs', 'extraJobs', 'compOf', 'liftDirectors']; end if;
  foreach k in array keys loop
    new.data := (new.data - k) || case when old.data ? k then jsonb_build_object(k, old.data -> k) else '{}'::jsonb end;
  end loop;
  return new;
end $function$;
revoke execute on function app_private.guard_project_locks() from public, anon, authenticated;
