-- v5.26 : circuits réordonnables et familles d'équipe par l'administrateur du chantier ; zones d'exclusion par entreprise
-- FS-ADM-23 : seuls les créateurs et l'administrateur DU chantier (rôle admin, périmètre = ce projet) modifient les circuits
-- FS-ADM-24..27 : rangement des fonctions par famille (data.teamFam), même droit
-- FS-PLAN-46..48 : data.companies = { <id entreprise du projet> : 'allow' } — zone interdite à tous, sauf les entreprises autorisées (avec l'accord du responsable)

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
  -- fonctions et hiérarchie : créateurs seulement (inchangé)
  new.data := (new.data - 'roles' - 'levels')
    || case when old.data ? 'roles' then jsonb_build_object('roles', old.data -> 'roles') else '{}'::jsonb end
    || case when old.data ? 'levels' then jsonb_build_object('levels', old.data -> 'levels') else '{}'::jsonb end;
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

create or replace function app_private.guard_exzone()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare d jsonb := new.data; shp text := d ->> 'shape'; n int;
begin
  if new.kind <> 'exzone' or new.deleted then return new; end if;
  if shp is null or shp not in ('rect', 'poly', 'circle') then raise exception 'zone d''exclusion : forme invalide'; end if;
  if shp = 'circle' then
    if jsonb_typeof(d -> 'circle') <> 'object' then raise exception 'zone d''exclusion : cercle invalide'; end if;
  else
    n := coalesce(jsonb_array_length(case when jsonb_typeof(d -> 'pts') = 'array' then d -> 'pts' else '[]'::jsonb end), 0);
    if n < 3 or n > 60 then raise exception 'zone d''exclusion : 3 à 60 points'; end if;
  end if;
  if coalesce(d ->> 'reason', '') not in ('lift', 'dig', 'barrier', 'clean', 'other') then raise exception 'zone d''exclusion : motif invalide'; end if;
  if length(coalesce(d ->> 'note', '')) > 200 or length(coalesce(d ->> 'resp', '')) > 80 then raise exception 'zone d''exclusion : texte trop long'; end if;
  if coalesce(d ->> 'permanent', 'false') <> 'true' and (d ->> 'from' is null or d ->> 'to' is null or (d ->> 'to') < (d ->> 'from')) then
    raise exception 'zone d''exclusion : période invalide';
  end if;
  if coalesce(d ->> 'marked', 'false') <> 'true' then raise exception 'zone d''exclusion : balisage sur place à confirmer'; end if;
  -- v5.26 : entreprises autorisées à entrer, uniquement parmi les entreprises du projet
  if d ? 'companies' and jsonb_typeof(d -> 'companies') <> 'null' then
    if jsonb_typeof(d -> 'companies') <> 'object' then raise exception 'zone d''exclusion : entreprises invalides'; end if;
    if (select count(*) from jsonb_object_keys(d -> 'companies')) > 200 then raise exception 'zone d''exclusion : trop d''entreprises'; end if;
    if exists (select 1 from jsonb_each(d -> 'companies') e where e.value <> '"allow"'::jsonb) then raise exception 'zone d''exclusion : statut d''entreprise invalide'; end if;
    if exists (select 1 from jsonb_object_keys(d -> 'companies') k
               where not exists (select 1 from public.docs p where p.id = new.project and p.kind = 'project' and jsonb_typeof(p.data -> 'companyIds') = 'array' and (p.data -> 'companyIds') ? k)) then
      raise exception 'zone d''exclusion : entreprise hors du projet';
    end if;
  end if;
  return new;
end $function$;

revoke execute on function app_private.guard_project() from public, anon, authenticated;
revoke execute on function app_private.guard_exzone() from public, anon, authenticated;
