-- v5.37 : chaque permis est un type de document à part (circuit propre, peut être retiré du projet)
-- 1) flow() : permit_<type> sans circuit propre → circuit commun « permit » du projet (sauf hv/access), puis défaut
create or replace function app_private.flow(pj text, k text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' then p.data -> 'flows' -> k
                 when k ~ '^permit_[a-z]{2,12}$' and k not in ('permit_hv', 'permit_access') and jsonb_typeof(p.data -> 'flows' -> 'permit') = 'array' then p.data -> 'flows' -> 'permit' end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit_hv' then '["cm","hsem","client_cm"]'::jsonb when 'permit_access' then '["cm","hsem"]'::jsonb
      when 'rams' then '["cm","hsem","@client"]'::jsonb when 'lift' then '["@lift","@client"]'::jsonb
      else case when k ~ '^permit(_[a-z]{2,12})?$' then '["cm","hsem","client_cm","client_hse"]'::jsonb else '["@client"]'::jsonb end end);
$function$;

-- 2) modèle vierge : aucun circuit, y compris HV et accès chantier
create or replace function app_private.blank_tpl() returns jsonb language sql immutable set search_path to ''
as $function$
  select '{"flows":{"permit":[],"permit_hv":[],"permit_access":[],"rams":[],"lift":[]}}'::jsonb $function$;

do $mig$
declare d text; o text;
begin
  -- 3) guard_docs : clé de circuit permit_<type> pour les 10 permis connus
  d := pg_get_functiondef('app_private.guard_docs'::regproc); o := d;
  d := replace(d, $a$case when new.kind = 'permit' and (new.data ->> 'type') in ('hv', 'access') then 'permit_' || (new.data ->> 'type') else new.kind end$a$,
                  $a$case when new.kind = 'permit' and (new.data ->> 'type') in ('hot', 'confined', 'hv', 'lifting', 'ladder', 'dig', 'roof', 'ope', 'special', 'access') then 'permit_' || (new.data ->> 'type') else new.kind end$a$);
  d := replace(d, $a$fk not in ('permit', 'permit_hv', 'permit_access')$a$, $a$fk !~ '^permit(_[a-z]{2,12})?$'$a$);
  if d = o or d ~ $a$\('permit', 'permit_hv', 'permit_access'\)$a$ or d !~ $a$'ope', 'special', 'access'\) then 'permit_'$a$ then raise exception 'guard_docs : remplacement incomplet'; end if;
  execute d;

  -- 4) check_flows : clés permit_<type> + liste des permis retirés
  d := pg_get_functiondef('app_private.check_flows'::regproc); o := d;
  d := replace(d, $a$k not in ('permit', 'permit_hv', 'permit_access', 'rams', 'lift') and k !~ '^dt_[a-z0-9]{4,24}$'$a$,
                  $a$k not in ('rams', 'lift') and k !~ '^permit(_[a-z]{2,12})?$' and k !~ '^dt_[a-z0-9]{4,24}$'$a$);
  d := replace(d, $a$  if d ? 'docTypes' and jsonb_typeof(d -> 'docTypes') <> 'null' then$a$,
                  $a$  if d ? 'permitsOff' and jsonb_typeof(d -> 'permitsOff') <> 'null' then
    if jsonb_typeof(d -> 'permitsOff') <> 'array' or jsonb_array_length(d -> 'permitsOff') > 20
       or exists (select 1 from jsonb_array_elements(d -> 'permitsOff') e where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^[a-z]{2,12}$') then
      raise exception 'permis retirés : format invalide' using errcode = '22023';
    end if;
  end if;
  if d ? 'docTypes' and jsonb_typeof(d -> 'docTypes') <> 'null' then$a$);
  if d = o or d !~ 'permitsOff' or d ~ $a$'permit_hv', 'permit_access', 'rams'$a$ then raise exception 'check_flows : remplacement incomplet'; end if;
  execute d;

  -- 5) guard_project : permitsOff suit le même verrou que circuits et types
  d := pg_get_functiondef('app_private.guard_project'::regproc); o := d;
  d := replace(d, $a$if (new.data -> 'flows') is distinct from (old.data -> 'flows') or (new.data -> 'docTypes') is distinct from (old.data -> 'docTypes') then$a$,
                  $a$if (new.data -> 'flows') is distinct from (old.data -> 'flows') or (new.data -> 'docTypes') is distinct from (old.data -> 'docTypes') or (new.data -> 'permitsOff') is distinct from (old.data -> 'permitsOff') then$a$);
  d := replace(d, $a$      new.data := (new.data - 'flows' - 'docTypes')$a$, $a$      new.data := (new.data - 'flows' - 'docTypes' - 'permitsOff')$a$);
  d := replace(d, $a$        || case when old.data ? 'docTypes' then jsonb_build_object('docTypes', old.data -> 'docTypes') else '{}'::jsonb end;$a$,
                  $a$        || case when old.data ? 'docTypes' then jsonb_build_object('docTypes', old.data -> 'docTypes') else '{}'::jsonb end
        || case when old.data ? 'permitsOff' then jsonb_build_object('permitsOff', old.data -> 'permitsOff') else '{}'::jsonb end;$a$);
  if (length(d) - length(replace(d, 'permitsOff', ''))) / 10 <> 6 then raise exception 'guard_project : remplacement incomplet'; end if;
  execute d;
end $mig$;
