-- v5.36.4 : circuits propres à certains permis (formulaires Smartsheet SAM2A)
--   haute tension (type hv)  → clé « permit_hv »     : CM → HSE M. → CM client
--   accès / transport (access) → clé « permit_access » : CM → HSE M.
--   RAMS (par défaut, si le projet n'a pas réglé son circuit) : CM → HSE M. → client (formulaire SAM2A RAMS Request)
-- La clé est déduite du type du permis ; le type ne peut plus changer une fois la demande envoyée ;
-- une clé « permit_* » ne peut jamais être imposée par flowKey. Circuits réglables dans le Studio.
create or replace function app_private.flow(pj text, k text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' then p.data -> 'flows' -> k end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit' then '["cm","hsem","client_cm","client_hse"]'::jsonb
      when 'permit_hv' then '["cm","hsem","client_cm"]'::jsonb when 'permit_access' then '["cm","hsem"]'::jsonb
      when 'rams' then '["cm","hsem","@client"]'::jsonb when 'lift' then '["@lift","@client"]'::jsonb
      else '["@client"]'::jsonb end);
$$;

do $mig$
declare d text := pg_get_functiondef('app_private.guard_docs'::regproc); n text;
begin
  n := replace(replace(replace(replace(d,
    $a$fk := coalesce(nullif(new.data ->> 'flowKey', ''), new.kind);$a$,
    $b$fk := coalesce(nullif(new.data ->> 'flowKey', ''), case when new.kind = 'permit' and (new.data ->> 'type') in ('hv', 'access') then 'permit_' || (new.data ->> 'type') else new.kind end);$b$),
    $a$if new.kind = 'permit' and fk <> 'permit' and fk !~$a$, $b$if new.kind = 'permit' and coalesce(new.data ->> 'flowKey', '') !~ '^(dt_[a-z0-9]{4,24})?$' then raise exception 'not allowed: unknown document type'; end if;
  if new.kind = 'permit' and fk not in ('permit', 'permit_hv', 'permit_access') and fk !~$b$),
    $a$    if new.kind = 'permit' and fk <> 'permit' then$a$, $b$    if new.kind = 'permit' and fk not in ('permit', 'permit_hv', 'permit_access') then$b$),
    $a$    raise exception 'not allowed: the document type cannot change';
  end if;$a$, $b$    raise exception 'not allowed: the document type cannot change';
  end if;
  if new.kind = 'permit' and (new.data ->> 'type') is distinct from (old.data ->> 'type') and coalesce(old.data ->> 'status', 'draft') <> 'draft' then
    raise exception 'not allowed: the permit type cannot change once requested';
  end if;$b$);
  if position($x$'permit_' || (new.data ->> 'type')$x$ in n) = 0 or position('^(dt_[a-z0-9]{4,24})?$' in n) = 0
     or (length(n) - length(replace(n, $x$fk not in ('permit', 'permit_hv', 'permit_access')$x$, ''))) / length($x$fk not in ('permit', 'permit_hv', 'permit_access')$x$) <> 2
     or position('permit type cannot change' in n) = 0 then
    raise exception 'v5.36 : guard_docs inattendu, migration annulée';
  end if;
  execute n;
end $mig$;

do $mig$
declare d text := pg_get_functiondef('app_private.check_flows(jsonb)'::regprocedure); n text;
begin
  n := replace(d, $a$k not in ('permit', 'rams', 'lift')$a$, $b$k not in ('permit', 'permit_hv', 'permit_access', 'rams', 'lift')$b$);
  if n = d then raise exception 'v5.36 : check_flows inattendu, migration annulée'; end if;
  execute n;
end $mig$;
