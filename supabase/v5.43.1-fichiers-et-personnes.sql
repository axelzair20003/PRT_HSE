-- v5.43.1 — suite de l'audit du 8 décembre 2026 (rôles par projet)
-- 1. Fichiers : les règles lisaient encore les anciens droits « généraux » → photos des autres invisibles et plans refusés
--    pour tout le monde sauf les créateurs. Elles suivent maintenant le projet de la fiche.
-- 2. Fichiers partagés (plans, logos, documents d'entreprise) : visibles seulement s'ils sont dans une fiche que je peux voir.
-- 3. Comptes : un simple membre ne lit plus la fiche compte (e-mail) de ses collègues ; un compte bloqué ne lit plus rien.
-- 4. Verrou « Personnes et accès » : il vaut pour tout le monde sauf les créateurs.
-- 5. Ménage des droits techniques.

create or replace function app_private.any_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select app_private.g_admin() or (app_private.mfa_ok() and exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id and p.active
    where m.user_id = (select auth.uid()) and m.active and m.role = 'admin'));
$$;
-- admin d'un projet où cette personne est membre (ou créateur)
create or replace function app_private.admin_over(who text) returns boolean language sql stable security definer set search_path = '' as $$
  select app_private.is_owner() or (app_private.mfa_ok() and exists (select 1 from public.memberships a join public.memberships b on b.project = a.project
    join public.profiles p on p.id = a.user_id and p.active
    where a.user_id = (select auth.uid()) and a.active and a.role = 'admin' and b.user_id::text = who));
$$;
revoke execute on function app_private.any_admin(), app_private.admin_over(text) from public, anon;
grant execute on function app_private.any_admin(), app_private.admin_over(text) to authenticated;

-- photos : réécriture mécanique des anciens droits vers les droits du projet de la fiche
do $mig$
declare r record; q text;
begin
  for r in select p.polname::text n, pg_get_expr(p.polqual, p.polrelid) q from pg_policy p
           where p.polrelid = 'storage.objects'::regclass and p.polname in ('photos: actions des autres', 'photos: communication', 'photos: lecture par module', 'photos: registres') loop
    q := r.q;
    q := replace(q, 'app_private.may_all(app_private.kind_perm(d.kind))', 'app_private.may_all_in(d.project, app_private.kind_perm(d.kind))');
    q := replace(q, 'app_private.may_read(''registers''::text)', 'app_private.may_read_in(d.project, ''registers''::text)');
    if r.n = 'photos: actions des autres' then
      q := replace(q, 'app_private.has_perm(''teamActions''::text) AND ', '');
      q := replace(q, 'app_private.can_project(d.project)', 'app_private.has_perm_in(d.project, ''teamActions''::text)');
    elsif r.n = 'photos: communication' then
      q := replace(q, 'app_private.may_read(''event''::text) AND ', '');
      q := replace(q, 'app_private.can_project(d.project)', 'app_private.may_read_in(d.project, ''event''::text)');
    end if;
    if q ~ 'app_private\.(has_perm|may|may_all|may_read|perm_level)\(' then raise exception 'règle % : ancien droit restant', r.n; end if;
    execute format('alter policy %I on storage.objects using (%s)', r.n, q);
  end loop;
end $mig$;
alter policy "photos: lecture" on storage.objects using (bucket_id = 'photos' and (select app_private.is_active())
  and ((storage.foldername(name))[1] = ((select auth.uid()))::text or (select app_private.is_owner())));
alter policy "photos: envoi" on storage.objects with check (bucket_id = 'photos' and (select app_private.is_active())
  and ((storage.foldername(name))[1] = ((select auth.uid()))::text or app_private.admin_over((storage.foldername(name))[1])));
alter policy "photos: remplacement" on storage.objects using (bucket_id = 'photos' and (select app_private.is_active())
  and ((storage.foldername(name))[1] = ((select auth.uid()))::text or app_private.admin_over((storage.foldername(name))[1])));
alter policy "photos: suppression" on storage.objects using (bucket_id = 'photos' and (select app_private.is_active())
  and ((storage.foldername(name))[1] = ((select auth.uid()))::text or app_private.admin_over((storage.foldername(name))[1])));
-- fichiers partagés : déposer = admin d'un projet ; lire = le fichier est dans une fiche que je vois (la lecture des fiches applique déjà mes droits)
alter policy "shared: admin envoi" on storage.objects with check (bucket_id = 'shared' and (select app_private.any_admin()));
alter policy "shared: admin remplacement" on storage.objects using (bucket_id = 'shared' and (select app_private.any_admin()));
alter policy "shared: lecture" on storage.objects using (bucket_id = 'shared' and (select app_private.is_active())
  and (owner_id = ((select auth.uid()))::text or (select app_private.is_owner())
    or exists (select 1 from public.docs d where d.kind in ('project', 'plan', 'sub') and not d.deleted and position(objects.name in d.data::text) > 0)));

-- comptes : la fiche compte (e-mail, droits) n'est lisible que par soi, les créateurs, les admins généraux, l'admin d'un projet commun
-- ou l'admin de la même entreprise ; l'annuaire (noms et fonctions, sans e-mail) reste le moyen normal de voir ses collègues
create or replace function app_private.sees_person(target uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select target = (select auth.uid())
    or exists (select 1 from public.profiles me where me.id = (select auth.uid()) and me.active and me.owner)
    or (app_private.g_admin() and not exists (select 1 from public.profiles t where t.id = target and t.owner)
        and (exists (select 1 from public.memberships t where t.user_id = target and not app_private.ext_project(t.project))
             or not exists (select 1 from public.memberships t where t.user_id = target)))
    or exists (select 1 from public.memberships a join public.memberships b on b.project = a.project
               join public.profiles me on me.id = a.user_id and me.active
               where a.user_id = (select auth.uid()) and a.active and b.user_id = target
                 and ((a.role = 'admin' and app_private.mfa_ok())
                   or (a.perms ->> 'compAdmin' = 'true' and nullif(a.perms ->> 'ownSub', '') is not null and b.perms ->> 'ownSub' = a.perms ->> 'ownSub')));
$$;

-- verrou « Personnes et accès » : seuls les créateurs passent (avant : seul le propriétaire du projet était arrêté)
do $mig$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and p.proname = 'member_check';
  if position('and app_private.is_proj_owner(p) and not app_private.g_admin() then' in d) = 0 then raise exception 'member_check : texte du verrou introuvable'; end if;
  execute replace(d, 'and app_private.is_proj_owner(p) and not app_private.g_admin() then', 'then');
end $mig$;

-- ménage : droits inutiles sur les tables, fonctions privées plus ouvertes « à tous » par défaut
revoke truncate, references, trigger on public.memberships, public.member_invites, public.project_links, public.push_subs from authenticated, anon;
do $mig$
declare f record;
begin
  for f in select p.oid::regprocedure s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private' and has_function_privilege('anon', p.oid, 'execute') loop
    execute format('revoke execute on function %s from public, anon', f.s);
    execute format('grant execute on function %s to authenticated, service_role', f.s);
  end loop;
end $mig$;
