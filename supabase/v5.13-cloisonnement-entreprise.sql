-- v5.13 : cloisonnement par entreprise (comptes de sous-traitants)
-- Un compte dont les droits contiennent « ownSub » (choisi par un admin dans Équipe → la personne → « Limité à une entreprise »)
-- ne lit que : ses propres fiches, celles où il est participant, et celles de son entreprise.
-- Les autres comptes ne changent pas. Règle « restrictive » : elle s'ajoute aux règles existantes, elle n'en ouvre aucune.

create or replace function app_private.my_sub() returns text
language sql stable security definer set search_path = '' as $$
  select nullif(p.perms ->> 'ownSub', '') from public.profiles p where p.id = (select auth.uid()) and p.role <> 'admin'
$$;
revoke all on function app_private.my_sub() from public, anon;
grant execute on function app_private.my_sub() to authenticated;

drop policy if exists "entreprise: cloisonnement" on public.docs;
create policy "entreprise: cloisonnement" on public.docs as restrictive for select to authenticated using (
  (select app_private.my_sub()) is null
  or kind not in ('inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'lift', 'equipment', 'chemical', 'summary', 'staff')
  or owner = (select auth.uid())
  or (data -> 'participants') ? ((select auth.uid())::text)
  or data ->> 'subId' = (select app_private.my_sub())
  or (data -> 'subIds') ? (select app_private.my_sub())
);
