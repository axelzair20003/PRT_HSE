-- v4.41 : durcissement après l'audit de sécurité
-- 1) le visiteur non connecté n'a aucun droit sur les abonnements aux notifications
revoke all on table public.push_subs from anon;

-- 2) la suppression de compte passe dans le schéma privé ; la fonction publique n'est plus qu'un relais sans privilège
create or replace function app_private.delete_user(target uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé aux administrateurs'; end if;
  if target = auth.uid() then raise exception 'impossible de supprimer son propre compte'; end if;
  update public.docs set owner = auth.uid(), data = data || jsonb_build_object('formerOwner', 'compte supprimé', 'formerOwnerAt', now()), updated_at = now() where owner = target;
  update public.profiles set manager = null where manager = target;
  delete from public.invites where email = (select email from auth.users where id = target);
  delete from auth.users where id = target; -- profil et abonnements supprimés en cascade
end $$;
revoke all on function app_private.delete_user(uuid) from public, anon;
grant execute on function app_private.delete_user(uuid) to authenticated;

drop function if exists public.admin_delete_user(uuid);
create function public.admin_delete_user(target uuid)
returns void language sql security invoker set search_path = '' as $$ select app_private.delete_user(target); $$;
revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;

-- 3) une invitation utilisée est effacée dès la création du compte (plus de codes qui traînent)
create or replace function app_private.handle_new_user()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare inv invites;
begin
  select * into inv from invites where email = lower(new.email);
  if not found then raise exception 'not invited'; end if;
  if inv.code is not null and upper(coalesce(new.raw_user_meta_data ->> 'code', '')) <> upper(inv.code) then
    raise exception 'bad invite code';
  end if;
  insert into profiles (id, email, name, role, perms, projects, job, company, manager)
  values (new.id, lower(new.email), coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), inv.name), inv.role, inv.perms, inv.projects, inv.job, inv.company, inv.manager);
  delete from invites where email = lower(new.email);
  return new;
end;
$function$;
delete from public.invites i where exists (select 1 from auth.users u where lower(u.email) = lower(i.email));
