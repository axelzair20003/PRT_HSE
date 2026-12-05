-- Atlas v4.91 — qui approuve quoi, contrôlé par le serveur
--   RAMS         : approuvée par le client (Construction Manager client ou HSE Manager client)
--   Lifting plan : 1) lift director du projet (data.liftDirectors du projet)  2) client
--   Permis       : inchangé (4 étapes)
-- Les administrateurs ne sont pas bloqués.
create or replace function app_private.is_client()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and active and job in ('client_cm', 'client_hse'));
$$;
revoke execute on function app_private.is_client() from public, anon, authenticated;

-- RAMS : « approuvée » seulement par un compte client (les permis gardent leur 4e étape)
do $do$
declare d text; old_frag text := $f$and (ns <> 'approved' or (old.data ->> 'step') = '3'))$f$;
  new_frag text := $f$and (ns <> 'approved' or (new.kind = 'permit' and (old.data ->> 'step') = '3') or (new.kind = 'rams' and app_private.is_client())))$f$;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and p.proname = 'guard_docs';
  if position(new_frag in d) > 0 then return; end if;
  if position(old_frag in d) = 0 then raise exception 'guard_docs : règle d''approbation introuvable'; end if;
  execute replace(d, old_frag, new_frag);
end $do$;

create or replace function app_private.guard_lift()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare me text := (select auth.uid())::text; os text := old.data ->> 'status'; ns text := new.data ->> 'status';
  ostep int := coalesce((old.data ->> 'step')::int, 0); nstep int := coalesce((new.data ->> 'step')::int, 0);
  nappr text := new.data ->> 'approver'; dirs jsonb;
  flow text[] := array['status', 'approval', 'refusal', 'approver', 'participants', 'updatedAt', 'step', 'approvals'];
begin
  if new.kind <> 'lift' or me is null or app_private.is_admin() then return new; end if;
  -- envoi en validation : toujours à l'étape 1, sans approbation, vers un lift director du projet (ou un admin)
  if ns = 'pending' and (tg_op = 'INSERT' or os is distinct from 'pending') then
    if nstep <> 0 or coalesce(jsonb_array_length(new.data -> 'approvals'), 0) > 0 then
      raise exception 'not allowed: a lifting plan starts with the lift director';
    end if;
    select p.data -> 'liftDirectors' into dirs from public.docs p where p.kind = 'project' and p.id = new.project;
    if jsonb_typeof(dirs) = 'array' and jsonb_array_length(dirs) > 0 and not (dirs ? nappr)
       and not exists (select 1 from public.profiles pr where pr.id::text = nappr and pr.role = 'admin' and pr.active) then
      raise exception 'not allowed: the lift director of the project validates first';
    end if;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(ns, 'draft') not in ('draft', 'pending') or coalesce(jsonb_typeof(new.data -> 'approval'), 'null') <> 'null' then
      raise exception 'not allowed: a lifting plan starts as a draft';
    end if;
    return new;
  end if;
  if new.owner::text <> me then
    -- la personne dont c'est le tour : refuse, transmet au client (étape 1 → 2) ou, si elle est le client à l'étape 2, valide
    if not ((old.data ->> 'approver') = me and os = 'pending' and (new.data - flow) = (old.data - flow)
      and (ns = 'refused'
        or (ns = 'pending' and ostep = 0 and nstep = 1 and nappr is not null and nappr <> me)
        or (ns = 'approved' and ostep >= 1 and app_private.is_client()))) then
      raise exception 'not allowed: lift director first, then the client';
    end if;
  elsif ns is distinct from os and not ((os in ('draft', 'refused') and ns in ('draft', 'pending')) or (os in ('draft', 'pending', 'approved') and ns in ('cancelled', 'closed'))) then
    raise exception 'not allowed: only the approver validates a lifting plan';
  elsif os = 'pending' and ns = 'pending' and ((new.data ->> 'step') is distinct from (old.data ->> 'step') or nappr is distinct from (old.data ->> 'approver')
        or (new.data -> 'approvals') is distinct from (old.data -> 'approvals')) then
    -- l'auteur ne saute pas d'étape ; s'il est lui-même le lift director choisi, il peut seulement transmettre au client
    if not ((old.data ->> 'approver') = me and ostep = 0 and nstep = 1 and nappr is not null and nappr <> me) then
      raise exception 'not allowed: the author cannot skip a step';
    end if;
  elsif os = 'approved' and ns = 'approved' and (new.data - 'participants' - 'updatedAt' - 'closed') is distinct from (old.data - 'participants' - 'updatedAt' - 'closed') then
    raise exception 'not allowed: an approved lifting plan is locked (make a new revision)';
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_lift() from public, anon, authenticated;
