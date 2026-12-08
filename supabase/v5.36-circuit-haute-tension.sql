-- v5.36.4 : permis « Passage et travaux sous haute tension » = 3 signatures (formulaire Smartsheet SAM2A)
-- Clé de circuit « permit_hv » déduite du type du permis ; le type ne peut plus changer une fois la demande envoyée.
create or replace function app_private.flow(pj text, k text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when jsonb_typeof(p.data -> 'flows' -> k) = 'array' then p.data -> 'flows' -> k end
       from public.docs p where p.kind = 'project' and p.id = pj),
    case k when 'permit' then '["cm","hsem","client_cm","client_hse"]'::jsonb when 'permit_hv' then '["cm","hsem","client_cm"]'::jsonb
      when 'rams' then '["@client"]'::jsonb when 'lift' then '["@lift","@client"]'::jsonb
      else '["@client"]'::jsonb end);
$$;

-- guard_docs : clé « permit_hv » pour les permis de type hv, et type figé une fois la demande envoyée
do $mig$
declare d text := pg_get_functiondef('app_private.guard_docs'::regproc); n text;
begin
  n := replace(replace(replace(replace(d,
    $a$fk := coalesce(nullif(new.data ->> 'flowKey', ''), new.kind);$a$,
    $b$fk := coalesce(nullif(new.data ->> 'flowKey', ''), case when new.kind = 'permit' and (new.data ->> 'type') = 'hv' then 'permit_hv' else new.kind end);$b$),
    $a$if new.kind = 'permit' and fk <> 'permit' and fk !~$a$, $b$if new.kind = 'permit' and coalesce(new.data ->> 'flowKey', '') !~ '^(dt_[a-z0-9]{4,24})?$' then raise exception 'not allowed: unknown document type'; end if;
  if new.kind = 'permit' and fk not in ('permit', 'permit_hv') and fk !~$b$),
    $a$    if new.kind = 'permit' and fk <> 'permit' then$a$, $b$    if new.kind = 'permit' and fk not in ('permit', 'permit_hv') then$b$),
    $a$    raise exception 'not allowed: the document type cannot change';
  end if;$a$, $b$    raise exception 'not allowed: the document type cannot change';
  end if;
  if new.kind = 'permit' and (new.data ->> 'type') is distinct from (old.data ->> 'type') and coalesce(old.data ->> 'status', 'draft') <> 'draft' then
    raise exception 'not allowed: the permit type cannot change once requested';
  end if;$b$);
  if n = d or (length(n) - length(replace(n, 'permit_hv', ''))) / 9 <> 3 or position('permit type cannot change' in n) = 0 then
    raise exception 'v5.36 : guard_docs inattendu, migration annulée';
  end if;
  execute n;
end $mig$;

-- check_flows : le circuit « permit_hv » est réglable dans le Studio comme les autres
do $mig$
declare d text := pg_get_functiondef('app_private.check_flows(jsonb)'::regprocedure); n text;
begin
  n := replace(d, $a$k not in ('permit', 'rams', 'lift')$a$, $b$k not in ('permit', 'permit_hv', 'rams', 'lift')$b$);
  if n = d then raise exception 'v5.36 : check_flows inattendu, migration annulée'; end if;
  execute n;
end $mig$;
