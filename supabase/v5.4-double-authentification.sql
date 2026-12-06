-- v5.4 : double authentification (code à 6 chiffres) et dépannage des comptes
-- 1) Un compte qui a activé la double authentification doit avoir donné son code (jeton « aal2 ») pour lire ou écrire quoi que ce soit.
create or replace function app_private.mfa_ok() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified');
$$;
revoke execute on function app_private.mfa_ok() from public, anon;
grant execute on function app_private.mfa_ok() to authenticated;

-- 2) Les droits d'administrateur et de créateur ne comptent qu'avec le code (si le compte a la double authentification)
create or replace function app_private.is_admin() returns boolean language sql stable security definer set search_path = 'public' as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin' and active) and app_private.mfa_ok();
$$;
create or replace function app_private.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin' and owner and active) and app_private.mfa_ok();
$$;

-- 3) Règle « barrière » sur toutes les tables de l'app et sur les fichiers
drop policy if exists "2fa: docs" on public.docs;
create policy "2fa: docs" on public.docs as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
drop policy if exists "2fa: profiles" on public.profiles;
create policy "2fa: profiles" on public.profiles as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
drop policy if exists "2fa: invites" on public.invites;
create policy "2fa: invites" on public.invites as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
drop policy if exists "2fa: push" on public.push_subs;
create policy "2fa: push" on public.push_subs as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
drop policy if exists "2fa: fichiers" on storage.objects;
create policy "2fa: fichiers" on storage.objects as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));

-- 4) Mot de passe provisoire : un admin dépanne les comptes simples, un créateur dépanne aussi les administrateurs ; les sessions ouvertes sont fermées
create or replace function app_private.set_password(target uuid, new_password text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé à l''administrateur'; end if;
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Changer mon mot de passe'; end if;
  if length(coalesce(new_password, '')) < 8 then raise exception 'mot de passe trop court'; end if;
  if exists (select 1 from public.profiles where id = target and role = 'admin') and not app_private.is_owner() then
    raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner';
  end if;
  update auth.users set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')), updated_at = now() where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  delete from auth.sessions where user_id = target;
end;
$$;

-- 5) Retirer la double authentification d'une personne qui a perdu son téléphone (mêmes règles)
create or replace function app_private.reset_mfa(target uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_admin() then raise exception 'réservé à l''administrateur'; end if;
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Double authentification'; end if;
  if exists (select 1 from public.profiles where id = target and role = 'admin') and not app_private.is_owner() then
    raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner';
  end if;
  if not exists (select 1 from auth.users where id = target) then raise exception 'compte introuvable'; end if;
  delete from auth.mfa_factors where user_id = target;
  delete from auth.sessions where user_id = target;
end;
$$;
revoke execute on function app_private.reset_mfa(uuid) from public, anon;
grant execute on function app_private.reset_mfa(uuid) to authenticated;
create or replace function public.admin_reset_mfa(target uuid) returns void language sql set search_path = '' as $$ select app_private.reset_mfa(target); $$;
revoke execute on function public.admin_reset_mfa(uuid) from public, anon;
grant execute on function public.admin_reset_mfa(uuid) to authenticated;
