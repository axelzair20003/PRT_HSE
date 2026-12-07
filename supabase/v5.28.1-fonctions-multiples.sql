-- v5.28.1 : plusieurs fonctions par personne et entreprise choisie dans l'annuaire (FS-ORG-06, 07)
-- data.extraJobs = { uid: [fonction, …] } et data.compOf = { uid: entreprise } : réglés par l'administrateur du chantier (ou un créateur), contenu contrôlé.
-- Les accès aux modules restent ceux de la fonction principale ; une fonction en plus permet de signer à son étape.
create or replace function app_private.guard_project()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare k text; v jsonb; site_admin boolean;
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
  -- fonctions, hiérarchie et organigramme (niveaux, fonctions par niveau) : créateurs seulement
  new.data := (new.data - 'roles' - 'levels' - 'org')
    || case when old.data ? 'roles' then jsonb_build_object('roles', old.data -> 'roles') else '{}'::jsonb end
    || case when old.data ? 'levels' then jsonb_build_object('levels', old.data -> 'levels') else '{}'::jsonb end
    || case when old.data ? 'org' then jsonb_build_object('org', old.data -> 'org') else '{}'::jsonb end;
  site_admin := app_private.is_admin() and app_private.can_project(new.id);
  -- circuits de signature : administrateur de ce chantier, contenu contrôlé
  if (new.data -> 'flows') is distinct from (old.data -> 'flows') then
    if not site_admin then
      new.data := (new.data - 'flows') || case when old.data ? 'flows' then jsonb_build_object('flows', old.data -> 'flows') else '{}'::jsonb end;
    elsif new.data ? 'flows' then
      if jsonb_typeof(new.data -> 'flows') <> 'object' then raise exception 'circuits : format invalide' using errcode = '22023'; end if;
      for k, v in select * from jsonb_each(new.data -> 'flows') loop
        if k not in ('permit', 'rams', 'lift') then raise exception 'circuits : type inconnu' using errcode = '22023'; end if;
        if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) < 1 or jsonb_array_length(v) > 6 then raise exception 'circuits : 1 à 6 étapes' using errcode = '22023'; end if;
        if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') not between 1 and 40) then raise exception 'circuits : étape invalide' using errcode = '22023'; end if;
        if (select count(distinct e) from jsonb_array_elements_text(v) e) <> jsonb_array_length(v) then raise exception 'circuits : étape en double' using errcode = '22023'; end if;
      end loop;
    end if;
  end if;
  -- familles de l'équipe : même droit, taille bornée
  if (new.data -> 'teamFam') is distinct from (old.data -> 'teamFam') then
    if not site_admin then
      new.data := (new.data - 'teamFam') || case when old.data ? 'teamFam' then jsonb_build_object('teamFam', old.data -> 'teamFam') else '{}'::jsonb end;
    elsif new.data ? 'teamFam' and (jsonb_typeof(new.data -> 'teamFam') <> 'object' or octet_length((new.data -> 'teamFam')::text) > 8000) then
      raise exception 'familles : format invalide' using errcode = '22023';
    end if;
  end if;
  -- v5.28.1 : fonctions en plus et entreprise de chaque personne sur ce chantier — administrateur de ce chantier, contenu contrôlé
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

-- La dernière signature compte aussi la fonction propre au chantier (data.jobs) et les fonctions en plus (data.extraJobs)
create or replace function app_private.flow_final(pj text, k text, step int)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
declare f jsonb := app_private.flow(pj, k); last text; me uuid := (select auth.uid()); pd jsonb; base text; myjobs text[];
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
  return coalesce(last = any(myjobs), false);
end $$;
revoke execute on function app_private.flow_final(text, text, int) from public, anon, authenticated;
