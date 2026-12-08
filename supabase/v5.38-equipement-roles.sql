-- v5.38 : le sous-traitant enregistre ses machines, toujours au nom de son entreprise (les 3 feux verts restent au HSE)
do $mig$
declare d text; o text;
begin
  d := pg_get_functiondef('app_private.guard_equipment'::regproc); o := d;
  d := replace(d, $a$  if new.kind = 'equipment' then
    if tg_op = 'INSERT' then$a$, $a$  if new.kind = 'equipment' then
    if app_private.my_sub() is not null and (tg_op = 'INSERT' or (nd ->> 'subId') is distinct from (old.data ->> 'subId'))
       and coalesce(nd ->> 'subId', '') <> app_private.my_sub() then
      raise exception 'not allowed: a subcontractor registers only its own company equipment';
    end if;
    if tg_op = 'INSERT' then$a$);
  if d = o then raise exception 'guard_equipment : remplacement incomplet'; end if;
  execute d;
end $mig$;
