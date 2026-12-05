-- Atlas v4.94 — circuits d'approbation réglables par projet, fonctions réservées aux créateurs
--
-- data.flows du projet : { permit: [...], rams: [...], lift: [...] }, chaque étape = l'identifiant d'une fonction,
-- ou « @lift » (lift director du projet) ou « @client » (Construction Manager client ou HSE Manager client).
-- Sans réglage : permis = 4 étapes d'origine, RAMS = client, lifting plan = lift director puis client.
-- La dernière étape n'est validée que par une personne qui tient la fonction de cette étape (les admins ne sont pas bloqués).

create or replace function app_private.flow(pj text, k text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' and jsonb_array_length(p.data -> 'flows' -> k) > 0 then p.data -> 'flows' -> k end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit' then '["cm","hsem","client_cm","client_hse"]'::jsonb when 'rams' then '["@client"]'::jsonb else '["@lift","@client"]'::jsonb end);
$$;
revoke execute on function app_private.flow(text, text) from public, anon, authenticated;

create or replace function app_private.flow_final(pj text, k text, step int)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
declare f jsonb := app_private.flow(pj, k); last text; me uuid := (select auth.uid()); myjob text;
begin
  if step <> jsonb_array_length(f) - 1 then return false; end if;
  last := f ->> step;
  select job into myjob from public.profiles where id = me and active;
  if last = '@client' then return coalesce(myjob in ('client_cm', 'client_hse'), false); end if;
  if last = '@lift' then return coalesce((select (p.data -> 'liftDirectors') ? me::text from public.docs p where p.kind = 'project' and p.id = pj), false); end if;
  return coalesce(myjob = last, false);
end $$;
revoke execute on function app_private.flow_final(text, text, int) from public, anon, authenticated;

-- permis et RAMS : « approuvé » seulement à la dernière étape du circuit du projet, par la bonne fonction
do $do$
declare d text; old_frag text := $f$(ns <> 'approved' or (new.kind = 'permit' and (old.data ->> 'step') = '3') or (new.kind = 'rams' and app_private.is_client()))$f$;
  new_frag text := $f$(ns <> 'approved' or app_private.flow_final(new.project, new.kind, coalesce((old.data ->> 'step')::int, 0)))$f$;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and p.proname = 'guard_docs';
  if position(new_frag in d) > 0 then return; end if;
  if position(old_frag in d) = 0 then raise exception 'guard_docs : règle d''approbation introuvable'; end if;
  execute replace(d, old_frag, new_frag);
end $do$;

-- lifting plan : même principe, nombre d'étapes libre
create or replace function app_private.guard_lift()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare me text := (select auth.uid())::text; os text := old.data ->> 'status'; ns text := new.data ->> 'status';
  ostep int := coalesce((old.data ->> 'step')::int, 0); nstep int := coalesce((new.data ->> 'step')::int, 0);
  nappr text := new.data ->> 'approver'; dirs jsonb; f jsonb; n int;
  flow text[] := array['status', 'approval', 'refusal', 'approver', 'participants', 'updatedAt', 'step', 'approvals'];
begin
  if new.kind <> 'lift' or me is null or app_private.is_admin() then return new; end if;
  if tg_op = 'INSERT' and exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
  f := app_private.flow(new.project, 'lift'); n := jsonb_array_length(f);
  if ns = 'pending' and (tg_op = 'INSERT' or os is distinct from 'pending') then
    if nstep <> 0 or coalesce(jsonb_array_length(new.data -> 'approvals'), 0) > 0 then
      raise exception 'not allowed: a lifting plan starts at the first step';
    end if;
    if (f ->> 0) = '@lift' then
      select p.data -> 'liftDirectors' into dirs from public.docs p where p.kind = 'project' and p.id = new.project;
      if jsonb_typeof(dirs) = 'array' and jsonb_array_length(dirs) > 0 and not (dirs ? nappr)
         and not exists (select 1 from public.profiles pr where pr.id::text = nappr and pr.role = 'admin' and pr.active) then
        raise exception 'not allowed: the lift director of the project validates first';
      end if;
    end if;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(ns, 'draft') not in ('draft', 'pending') or coalesce(jsonb_typeof(new.data -> 'approval'), 'null') <> 'null' then
      raise exception 'not allowed: a lifting plan starts as a draft';
    end if;
    return new;
  end if;
  if new.owner::text <> me then
    if not ((old.data ->> 'approver') = me and os = 'pending' and (new.data - flow) = (old.data - flow)
      and (ns = 'refused'
        or (ns = 'pending' and nstep = ostep + 1 and ostep < n - 1 and nappr is not null and nappr <> me)
        or (ns = 'approved' and app_private.flow_final(new.project, 'lift', ostep)))) then
      raise exception 'not allowed: each step in order, the last one by the right function';
    end if;
  elsif ns is distinct from os and not ((os in ('draft', 'refused') and ns in ('draft', 'pending')) or (os in ('draft', 'pending', 'approved') and ns in ('cancelled', 'closed'))) then
    raise exception 'not allowed: only the approver validates a lifting plan';
  elsif os = 'pending' and ns = 'pending' and ((new.data ->> 'step') is distinct from (old.data ->> 'step') or nappr is distinct from (old.data ->> 'approver')
        or (new.data -> 'approvals') is distinct from (old.data -> 'approvals')) then
    if not ((old.data ->> 'approver') = me and nstep = ostep + 1 and ostep < n - 1 and nappr is not null and nappr <> me) then
      raise exception 'not allowed: the author cannot skip a step';
    end if;
  elsif os = 'approved' and ns = 'approved' and (new.data - 'participants' - 'updatedAt' - 'closed') is distinct from (old.data - 'participants' - 'updatedAt' - 'closed') then
    raise exception 'not allowed: an approved lifting plan is locked (make a new revision)';
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_lift() from public, anon, authenticated;

-- projets : fonctions, hiérarchie et circuits = créateurs. Si un admin envoie une autre valeur, la valeur du serveur est gardée
-- (pas de refus : un téléphone pas à jour ne bloque pas ses autres réglages).
create or replace function app_private.guard_project()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or app_private.is_owner() then return new; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
    raise exception 'not allowed: only a creator creates a project' using errcode = '42501';
  end if;
  if new.deleted is distinct from old.deleted
     or coalesce(new.data ->> 'archived', 'false') is distinct from coalesce(old.data ->> 'archived', 'false') then
    raise exception 'not allowed: only a creator archives or deletes a project' using errcode = '42501';
  end if;
  new.data := (new.data - 'roles' - 'levels' - 'flows')
    || case when old.data ? 'roles' then jsonb_build_object('roles', old.data -> 'roles') else '{}'::jsonb end
    || case when old.data ? 'levels' then jsonb_build_object('levels', old.data -> 'levels') else '{}'::jsonb end
    || case when old.data ? 'flows' then jsonb_build_object('flows', old.data -> 'flows') else '{}'::jsonb end;
  return new;
end $$;
revoke execute on function app_private.guard_project() from public, anon, authenticated;
