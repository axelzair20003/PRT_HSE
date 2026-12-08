-- v5.39 : demande de stockage COSHH (permis à part, circuit HSE M. → HSE client), validation des produits réservée au HSE,
--         produits du sous-traitant toujours à son entreprise
do $mig$
declare d text; o text;
begin
  -- 1) flow() : circuit par défaut de la demande de stockage, jamais le circuit commun des permis
  d := pg_get_functiondef('app_private.flow'::regproc); o := d;
  d := replace(d, $a$k not in ('permit_hv', 'permit_access')$a$, $a$k not in ('permit_hv', 'permit_access', 'permit_coshh')$a$);
  d := replace(d, $a$when 'permit_access' then '["cm","hsem"]'::jsonb$a$, $a$when 'permit_access' then '["cm","hsem"]'::jsonb when 'permit_coshh' then '["hsem","client_hse"]'::jsonb$a$);
  if d = o or d !~ 'permit_coshh.*permit_coshh' then raise exception 'flow : remplacement incomplet'; end if;
  execute d;
  -- 2) guard_docs : type « coshh » reconnu (clé de circuit permit_coshh)
  d := pg_get_functiondef('app_private.guard_docs'::regproc); o := d;
  d := replace(d, $a$'special', 'access') then 'permit_'$a$, $a$'special', 'coshh', 'access') then 'permit_'$a$);
  if d = o then raise exception 'guard_docs : remplacement incomplet'; end if;
  execute d;
  -- 3) guard_equipment : produits dangereux
  d := pg_get_functiondef('app_private.guard_equipment'::regproc); o := d;
  d := replace(d, $a$  if new.kind = 'eqreq' then$a$, $a$  if new.kind = 'chemical' then
    if app_private.my_sub() is not null and (tg_op = 'INSERT' or (nd ->> 'subId') is distinct from (old.data ->> 'subId'))
       and coalesce(nd ->> 'subId', '') <> app_private.my_sub() then
      raise exception 'not allowed: a subcontractor registers only its own company products';
    end if;
    if not ehs and coalesce(nd ->> 'stage', '') in ('Validated', 'Rejected For Use')
       and (tg_op = 'INSERT' or (nd ->> 'stage') is distinct from (old.data ->> 'stage'))
       and not (coalesce(nd ->> 'catalog', '') = 'true' and (tg_op = 'INSERT' or coalesce(old.data ->> 'catalog', '') <> 'true') and coalesce(nd ->> 'stage', '') = 'Validated') then
      raise exception 'not allowed: only EHS validates or rejects a hazardous product';
    end if;
    return new;
  end if;
  if new.kind = 'eqreq' then$a$);
  if d = o then raise exception 'guard_equipment : remplacement incomplet'; end if;
  execute d;
end $mig$;
