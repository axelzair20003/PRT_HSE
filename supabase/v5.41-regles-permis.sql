-- v5.41 : règles des permis
--  * le contenu d'un permis est figé dès l'envoi (seuls le circuit, la météo du HSE, les mesures de gaz, la surveillance incendie et la clôture s'ajoutent ensuite)
--  * permis feu : clôture seulement après 1 h de surveillance et un contrôle final ; OPE : couvercles remis ; toiture : jamais approuvé avec une météo STOP
--  * levage : vent prévu au-dessus de la limite du lifting plan → envoi refusé
do $mig$
declare d text; o text;
begin
  d := pg_get_functiondef('app_private.guard_docs'::regproc); o := d;
  d := replace(d, $a$  if new.kind = 'rams' then
    if new.owner <> auth.uid()$a$, $a$  if new.kind = 'permit' then
    if coalesce(os, 'draft') <> 'draft'
       and (new.data - array['status','step','approver','approvals','refusal','submittedAt','approvedAt','closedAt','participants','editors','updatedAt','photos','photoBy','links','weather','gas','fire','closeChk','express','noSign','ref'])
           is distinct from (old.data - array['status','step','approver','approvals','refusal','submittedAt','approvedAt','closedAt','participants','editors','updatedAt','photos','photoBy','links','weather','gas','fire','closeChk','express','noSign','ref']) then
      raise exception 'not allowed: a permit cannot be changed once sent';
    end if;
    if (new.data ->> 'ref') is distinct from (old.data ->> 'ref') and (old.data ->> 'ref') is not null then
      raise exception 'not allowed: the permit reference cannot change';
    end if;
    if (new.data -> 'weather') is distinct from (old.data -> 'weather') and not (os = 'pending' and (old.data ->> 'approver') = me) then
      raise exception 'not allowed: the weather is recorded by the signatory';
    end if;
    if (new.data ->> 'type') = 'roof' and ns in ('pending', 'approved') and (new.data -> 'approvals') is distinct from (old.data -> 'approvals')
       and exists (select 1 from jsonb_each_text(coalesce(new.data -> 'weather', '{}'::jsonb)) w where w.key in ('fc', 'wind', 'roof', 'dec') and w.value ~* '(prohibited|stop|rejected)') then
      raise exception 'not allowed: adverse weather, the roof access cannot be approved';
    end if;
    if ((new.data -> 'gas') is distinct from (old.data -> 'gas') or (new.data -> 'fire') is distinct from (old.data -> 'fire') or (new.data -> 'closeChk') is distinct from (old.data -> 'closeChk'))
       and coalesce(os, 'draft') <> 'approved' then
      raise exception 'not allowed: field records are added once the permit is approved';
    end if;
    if (new.data #>> '{fire,endAt}') is distinct from (old.data #>> '{fire,endAt}') and ((old.data #>> '{fire,endAt}') is not null
        or abs(extract(epoch from ((new.data #>> '{fire,endAt}')::timestamptz - now()))) > 300) then
      raise exception 'not allowed: the end of hot work is stamped once, at the real time';
    end if;
    if ns = 'closed' and coalesce(os, '') <> 'closed' then
      if (new.data ->> 'type') = 'hot' and not (nullif(new.data #>> '{fire,endAt}', '') is not null and nullif(new.data #>> '{fire,checkAt}', '') is not null
          and (new.data #>> '{fire,endAt}')::timestamptz <= now() - interval '60 minutes') then
        raise exception 'not allowed: a hot work permit closes after 1 hour of fire watch and a final check';
      end if;
      if (new.data ->> 'type') = 'ope' and coalesce(new.data #>> '{closeChk,covers}', '') <> 'true' then
        raise exception 'not allowed: covers must be back in place before closing';
      end if;
    end if;
    if (new.data ->> 'type') = 'lifting' and coalesce(os, 'draft') = 'draft' and ns in ('pending', 'approved') then
      if exists (select 1 from public.docs l where l.id = new.data ->> 'liftId' and l.kind = 'lift' and nullif(l.data ->> 'windMax', '') is not null
                 and nullif(new.data #>> '{x,windFc}', '') is not null and (new.data #>> '{x,windFc}')::numeric > (l.data ->> 'windMax')::numeric) then
        raise exception 'not allowed: forecast wind above the lifting plan limit';
      end if;
    end if;
  end if;
  if new.kind = 'rams' then
    if new.owner <> auth.uid()$a$);
  if d = o then raise exception 'guard_docs : remplacement incomplet'; end if;
  execute d;
end $mig$;
