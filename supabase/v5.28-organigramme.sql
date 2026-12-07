-- v5.28 : organigramme du projet (FS-ORG-01 à 05) — data.org = niveaux, fonctions par niveau, noms, fonctions propres à une entreprise
-- Seuls les créateurs modifient data.org ; pour un administrateur de chantier, la valeur précédente est remise (comme roles et levels).
-- Les droits d'accès ne changent pas : l'organigramme décrit l'organisation, il n'ouvre aucun module.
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
  return new;
end $function$;

revoke execute on function app_private.guard_project() from public, anon, authenticated;
