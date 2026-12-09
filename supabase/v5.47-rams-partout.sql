-- v5.47 : la RAMS suit le même circuit sur tous les projets : CM → HSE Manager → client (CM ou HSE).
--  • flow() ignore tout circuit « rams » propre à un projet (même vide : plus de RAMS approuvée sans signature).
--  • Le modèle vierge ne contient plus de circuit RAMS vide.
create or replace function app_private.flow(pj text, k text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$
  select case when k = 'rams' then '["cm","hsem","@client"]'::jsonb else coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' then p.data -> 'flows' -> k
                 when k ~ '^permit_[a-z]{2,12}$' and k not in ('permit_hv', 'permit_access', 'permit_coshh') and jsonb_typeof(p.data -> 'flows' -> 'permit') = 'array' then p.data -> 'flows' -> 'permit' end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit_hv' then '["cm","hsem","client_cm"]'::jsonb when 'permit_access' then '["cm","hsem"]'::jsonb when 'permit_coshh' then '["hsem","client_hse"]'::jsonb
      when 'lift' then '["@lift","@client"]'::jsonb
      else case when k ~ '^permit(_[a-z]{2,12})?$' then '["cm","hsem","client_cm","client_hse"]'::jsonb else '["@client"]'::jsonb end end) end;
$function$;

create or replace function app_private.blank_tpl() returns jsonb language sql immutable set search_path to ''
as $function$
  select '{"flows":{"permit":[],"permit_hv":[],"permit_access":[],"lift":[]}}'::jsonb $function$;

-- projets existants : on retire un éventuel circuit RAMS propre (aucun aujourd'hui)
update public.docs set data = data #- '{flows,rams}' where kind = 'project' and data -> 'flows' ? 'rams';
