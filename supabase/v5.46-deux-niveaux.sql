-- v5.46 : deux niveaux seulement — l'équipe Atlas (créateurs) et les rôles par projet.
--  • Plus d'« admin général » (rôle admin sans être créateur) : il voyait tous les projets et ne comptait dans aucune place.
--  • Le rôle global suit la case « équipe Atlas » : créateur = admin, sinon utilisateur ; les droits viennent des projets (memberships).
--  • S'applique aussi aux comptes créés depuis une ancienne invitation « admin ».

create or replace function app_private.profiles_levels() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.owner, false) then new.role := 'admin';
  elsif new.role = 'admin' then new.role := 'inspector';
  end if;
  return new;
end $$;
revoke all on function app_private.profiles_levels() from public, anon, authenticated;

-- après profiles_guard (ordre alphabétique) : le contrôle des droits voit la demande telle quelle, puis le rôle est remis en cohérence
drop trigger if exists profiles_guard_levels on public.profiles;
create trigger profiles_guard_levels before insert or update of role, owner on public.profiles
  for each row execute function app_private.profiles_levels();

-- comptes existants (aucun aujourd'hui) : un admin qui n'est pas créateur redevient utilisateur ; ses projets ne changent pas
update public.profiles set role = 'inspector' where role = 'admin' and not coalesce(owner, false);
