-- v5.43 : un rôle par projet.
-- Un compte peut appartenir à plusieurs projets, avec dans chacun sa fonction, son entreprise, son niveau
-- (utilisateur ou admin du projet), ses droits et son N+1. Toutes les règles du serveur lisent l'appartenance
-- du projet concerné : être admin de son projet ne donne rien ailleurs.
-- Les créateurs (owner) et les administrateurs globaux (role = 'admin' sur le compte) restent au-dessus.
-- Les créateurs ne sont visibles des autres que sur les projets dont ils sont membres (ailleurs : « Équipe Atlas »).

-- =====================================================================================================
-- 1. Tables
-- =====================================================================================================
create table if not exists public.memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  project text not null,
  role text not null default 'inspector' check (role in ('admin', 'inspector')),
  job text check (job is null or length(job) <= 40),
  perms jsonb not null default '{}'::jsonb check (jsonb_typeof(perms) = 'object' and octet_length(perms::text) <= 4000),
  company text check (company is null or length(company) <= 120),
  manager uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, project)
);
create index if not exists memberships_project_idx on public.memberships (project);
alter table public.memberships enable row level security;

create table if not exists public.member_invites (
  email text not null check (email = lower(email) and length(email) <= 200),
  project text not null,
  role text not null default 'inspector' check (role in ('admin', 'inspector')),
  job text check (job is null or length(job) <= 40),
  perms jsonb not null default '{}'::jsonb check (jsonb_typeof(perms) = 'object' and octet_length(perms::text) <= 4000),
  company text check (company is null or length(company) <= 120),
  manager uuid references auth.users(id) on delete set null,
  invited_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (email, project)
);
create index if not exists member_invites_project_idx on public.member_invites (project);
alter table public.member_invites enable row level security;

-- =====================================================================================================
-- 2. Reprise des comptes existants (avant de changer les règles)
-- =====================================================================================================
-- comptes limités à des projets : une appartenance par projet, avec leur rôle actuel
insert into public.memberships (user_id, project, role, job, perms, company, manager, active)
select p.id, x, case when p.role = 'admin' and not p.owner then 'admin' else 'inspector' end, p.job, coalesce(p.perms, '{}'::jsonb), p.company, p.manager, true
from public.profiles p, unnest(p.projects) x
where cardinality(coalesce(p.projects, '{}')) > 0 and exists (select 1 from public.docs d where d.kind = 'project' and d.id = x)
on conflict do nothing;
-- les anciens administrateurs de chantier deviennent admins de leurs projets, plus administrateurs globaux
update public.profiles set role = 'inspector' where role = 'admin' and not owner and cardinality(coalesce(projects, '{}')) > 0;
-- comptes sans projet précis (ancien « tous les projets de l'entreprise ») : une appartenance par projet interne
insert into public.memberships (user_id, project, role, job, perms, company, manager, active)
select p.id, d.id, 'inspector', p.job, coalesce(p.perms, '{}'::jsonb), p.company, p.manager, true
from public.profiles p, public.docs d
where p.role <> 'admin' and cardinality(coalesce(p.projects, '{}')) = 0 and d.kind = 'project' and not d.deleted and coalesce(d.data ->> 'projOwnerEmail', '') = ''
on conflict do nothing;
-- les créateurs deviennent membres (admins) des projets internes : on les voit là où ils travaillent
insert into public.memberships (user_id, project, role, job, perms, company, active)
select p.id, d.id, 'admin', p.job, '{}'::jsonb, p.company, true
from public.profiles p, public.docs d
where p.owner and d.kind = 'project' and not d.deleted and coalesce(d.data ->> 'projOwnerEmail', '') = ''
on conflict do nothing;
-- propriétaires de projets créés par lien : admins de leur projet
insert into public.memberships (user_id, project, role, job, perms, company, active)
select p.id, d.id, 'admin', p.job, '{}'::jsonb, p.company, true
from public.profiles p join public.docs d on d.kind = 'project' and lower(d.data ->> 'projOwnerEmail') = lower(p.email)
on conflict (user_id, project) do update set role = 'admin';
-- invitations en attente : une invitation par projet
insert into public.member_invites (email, project, role, job, perms, company, manager)
select i.email, x, case when i.role = 'admin' then 'admin' else 'inspector' end, i.job, coalesce(i.perms, '{}'::jsonb), i.company, i.manager
from public.invites i, unnest(i.projects) x where cardinality(coalesce(i.projects, '{}')) > 0
on conflict do nothing;
insert into public.member_invites (email, project, role, job, perms, company, manager)
select i.email, d.id, 'inspector', i.job, coalesce(i.perms, '{}'::jsonb), i.company, i.manager
from public.invites i, public.docs d
where cardinality(coalesce(i.projects, '{}')) = 0 and i.role <> 'admin' and d.kind = 'project' and not d.deleted and coalesce(d.data ->> 'projOwnerEmail', '') = ''
on conflict do nothing;

-- profiles.projects devient une copie tenue à jour (lecture rapide, notifications) : la vérité est dans memberships
create or replace function app_private.sync_member_projects() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u uuid := coalesce(new.user_id, old.user_id); prev text := current_setting('atlas.rpc', true);
begin
  perform set_config('atlas.rpc', 'on', true);
  update public.profiles p set projects = nullif(array(select m.project from public.memberships m where m.user_id = u and m.active order by m.project), '{}'::text[])
  where p.id = u;
  perform set_config('atlas.rpc', coalesce(prev, 'off'), true);
  return null;
end $$;
drop trigger if exists memberships_sync on public.memberships;
create trigger memberships_sync after insert or update or delete on public.memberships for each row execute function app_private.sync_member_projects();
update public.profiles p set projects = nullif(array(select m.project from public.memberships m where m.user_id = p.id and m.active order by m.project), '{}'::text[]);

-- =====================================================================================================
-- 3. Fonctions d'accès, projet par projet
-- =====================================================================================================
create or replace function app_private.g_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.active and p.role = 'admin') and app_private.mfa_ok();
$$;
create or replace function app_private.member_of(p text, who uuid default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
                 where m.user_id = coalesce(who, (select auth.uid())) and m.project = p and m.active);
$$;
create or replace function app_private.can_project(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p is null
      or exists (select 1 from public.profiles pr where pr.id = (select auth.uid()) and pr.active and pr.owner)
      or (app_private.g_admin() and not app_private.ext_project(p))
      or app_private.member_of(p);
$$;
create or replace function app_private.admin_of(p text, who uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles pr where pr.id = who and pr.active and pr.role = 'admin' and (pr.owner or not app_private.ext_project(p)))
      or exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
                 where m.user_id = who and m.project = p and m.active and m.role = 'admin');
$$;
create or replace function app_private.is_admin_in(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null and p is not null and app_private.mfa_ok() and app_private.admin_of(p, (select auth.uid()));
$$;
create or replace function app_private.perm_level_in(p text, k text) returns text
language sql stable security definer set search_path = '' as $$
  select case when app_private.is_admin_in(p) then 'all'
    else (select coalesce(m.perms ->> k, 'true') from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
          where m.user_id = (select auth.uid()) and m.project = p and m.active) end;
$$;
create or replace function app_private.may_in(p text, k text) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce(app_private.perm_level_in(p, k) in ('true', 'all'), false); $$;
create or replace function app_private.may_all_in(p text, k text) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce(app_private.perm_level_in(p, k) in ('view', 'all'), false); $$;
create or replace function app_private.may_read_in(p text, k text) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce(app_private.perm_level_in(p, k) <> 'false', false); $$;
create or replace function app_private.has_perm_in(p text, k text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
                 where m.user_id = (select auth.uid()) and m.project = p and m.active and coalesce(m.perms ->> k, 'false') = 'true');
$$;
create or replace function app_private.my_sub_in(p text) returns text
language sql stable security definer set search_path = '' as $$
  select nullif(m.perms ->> 'ownSub', '') from public.memberships m
  where m.user_id = (select auth.uid()) and m.project = p and m.active and m.role <> 'admin';
$$;
create or replace function app_private.my_comp_in(p text) returns text
language sql stable security definer set search_path = '' as $$
  select nullif(m.perms ->> 'ownSub', '') from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
  where m.user_id = (select auth.uid()) and m.project = p and m.active and m.role <> 'admin' and coalesce(m.perms ->> 'compAdmin', 'false') = 'true';
$$;
-- admin d'une entreprise dans au moins un projet (fiches du personnel, sans projet)
create or replace function app_private.comp_admin_of(sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select sid is not null and exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
    where m.user_id = (select auth.uid()) and m.active and m.role <> 'admin' and m.perms ->> 'ownSub' = sid and coalesce(m.perms ->> 'compAdmin', 'false') = 'true');
$$;
-- deux personnes partagent-elles un projet ? (qui voit qui)
create or replace function app_private.sees_person(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select target = (select auth.uid())
      or exists (select 1 from public.profiles me where me.id = (select auth.uid()) and me.active and me.owner)
      or (app_private.g_admin() and not exists (select 1 from public.profiles t where t.id = target and t.owner)
          and (exists (select 1 from public.memberships t where t.user_id = target and not app_private.ext_project(t.project))
               or not exists (select 1 from public.memberships t where t.user_id = target)))
      or exists (select 1 from public.memberships a join public.memberships b on b.project = a.project
                 where a.user_id = (select auth.uid()) and a.active and b.user_id = target and b.active);
$$;
-- ancien vocabulaire : réécrit sur les appartenances (plus aucun usage « tous projets confondus » pour les droits)
create or replace function app_private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$ select app_private.g_admin(); $$;
create or replace function app_private.full_admin() returns boolean
language sql stable security definer set search_path = '' as $$ select app_private.g_admin(); $$;
create or replace function app_private.my_scope() returns text[]
language sql stable security definer set search_path = '' as $$
  select case when app_private.g_admin() then null
    else array(select m.project from public.memberships m where m.user_id = (select auth.uid()) and m.active and m.role = 'admin') end;
$$;
create or replace function app_private.my_projects() returns text[]
language sql stable security definer set search_path = '' as $$
  select array(select m.project from public.memberships m where m.user_id = (select auth.uid()) and m.active);
$$;
create or replace function app_private.ext_only() returns boolean
language sql stable security definer set search_path = '' as $$
  select not app_private.g_admin()
     and exists (select 1 from public.memberships m where m.user_id = (select auth.uid()) and m.active)
     and not exists (select 1 from public.memberships m where m.user_id = (select auth.uid()) and m.active and not app_private.ext_project(m.project));
$$;
create or replace function app_private.in_my_projects(sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m join public.docs d on d.kind = 'project' and d.id = m.project
                 where m.user_id = (select auth.uid()) and m.active and (d.data -> 'companyIds') ? sid);
$$;
create or replace function app_private.is_proj_owner(pj text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_admin_in(pj) and exists (select 1 from public.docs d where d.kind = 'project' and d.id = pj
    and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(coalesce((select auth.jwt() ->> 'email'), '#')));
$$;
-- fonction et entreprise d'une personne sur un projet
create or replace function app_private.jobs_on(pj text, who uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select array_remove(array[coalesce(d.data -> 'jobs' ->> who::text, m.job)]
    || coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(d.data -> 'extraJobs' -> who::text) = 'array' then d.data -> 'extraJobs' -> who::text else '[]'::jsonb end)), '{}'::text[]), null)
  from public.profiles pr
  left join public.memberships m on m.user_id = pr.id and m.project = pj and m.active
  left join public.docs d on d.kind = 'project' and d.id = pj
  where pr.id = who and pr.active and (m.user_id is not null or pr.role = 'admin');
$$;
create or replace function app_private.comp_of(pj text, who uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    nullif((select d.data -> 'compOf' ->> who::text from public.docs d where d.kind = 'project' and d.id = pj), ''),
    (select case when m.job in ('client_cm', 'client_hse') then '@client' when coalesce(m.perms ->> 'ownSub', '') <> '' then m.perms ->> 'ownSub' else '@main' end
     from public.memberships m where m.user_id = who and m.project = pj),
    '@main');
$$;
create or replace function app_private.can_designate(pj text, k text, step integer, who uuid, req uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare f jsonb := app_private.flow(pj, k); n int; s text;
begin
  n := jsonb_array_length(f);
  if who is null or req is null or who = req or step is null or step < 0 or step >= n then return false; end if;
  if not (app_private.member_of(pj, who) or exists (select 1 from public.profiles pr where pr.id = who and pr.active and pr.role = 'admin')) then return false; end if;
  if app_private.holds_step(pj, k, step, who, req) then return true; end if;
  if app_private.admin_of(pj, who) then return true; end if;
  s := f ->> step;
  return step < n - 1 and s !~ '^@' and app_private.tier_of(pj, who) <= app_private.tier_of(pj, req)
    and not exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
                    where m.project = pj and m.active and m.user_id <> req and s = any(coalesce(app_private.jobs_on(pj, m.user_id), '{}'::text[])));
end $$;
-- gestion d'un compte (mot de passe, double authentification, blocage, suppression) : seulement si toutes
-- ses appartenances sont dans des projets que l'on administre
create or replace function app_private.can_manage(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_owner()
      or (app_private.g_admin() and not exists (select 1 from public.profiles t where t.id = target and (t.owner or t.role = 'admin')))
      or (not exists (select 1 from public.profiles t where t.id = target and (t.owner or t.role = 'admin'))
          and exists (select 1 from public.memberships m where m.user_id = target)
          and not exists (select 1 from public.memberships m where m.user_id = target and not app_private.is_admin_in(m.project)));
$$;

-- =====================================================================================================
-- 4. Règles d'accès des appartenances et invitations (écriture uniquement par les fonctions ci-dessous)
-- =====================================================================================================
drop policy if exists "appartenances: lecture" on public.memberships;
create policy "appartenances: lecture" on public.memberships for select to authenticated using (
  user_id = (select auth.uid()) or app_private.is_admin_in(project)
  or (app_private.my_comp_in(project) is not null and perms ->> 'ownSub' = app_private.my_comp_in(project)));
drop policy if exists "2fa: appartenances" on public.memberships;
create policy "2fa: appartenances" on public.memberships as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
drop policy if exists "invitations par projet: lecture" on public.member_invites;
create policy "invitations par projet: lecture" on public.member_invites for select to authenticated using (
  app_private.is_admin_in(project) or (app_private.my_comp_in(project) is not null and perms ->> 'ownSub' = app_private.my_comp_in(project)));
drop policy if exists "2fa: invitations par projet" on public.member_invites;
create policy "2fa: invitations par projet" on public.member_invites as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
revoke insert, update, delete on public.memberships, public.member_invites from anon, authenticated;
grant select on public.memberships, public.member_invites to authenticated;

-- comptes : on voit soi-même, les personnes de ses projets ; les créateurs seulement là où ils sont membres
drop policy if exists "profiles: lecture" on public.profiles;
create policy "profiles: lecture" on public.profiles for select to authenticated using (app_private.sees_person(id));
drop policy if exists "admin chantier: comptes" on public.profiles;
drop policy if exists "profiles: admin d'entreprise lit" on public.profiles;
drop policy if exists "profiles: admin d'entreprise modifie" on public.profiles;
drop policy if exists "profiles: admin modifie" on public.profiles;
create policy "profiles: créateurs et gestionnaires" on public.profiles for update to authenticated
  using (app_private.is_owner() or (id <> (select auth.uid()) and app_private.can_manage(id)))
  with check (app_private.is_owner() or (id <> (select auth.uid()) and app_private.can_manage(id)));
-- invitations (le « ticket » de création du compte, avec son code)
drop policy if exists "admin chantier: invitations" on public.invites;
drop policy if exists "invites: admin d'entreprise" on public.invites;
drop policy if exists "invites: admin" on public.invites;
create policy "invites: créateurs et projets gérés" on public.invites for select to authenticated using (
  app_private.is_owner() or app_private.g_admin()
  or exists (select 1 from public.member_invites mi where mi.email = invites.email
             and (app_private.is_admin_in(mi.project) or (app_private.my_comp_in(mi.project) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(mi.project)))));
create policy "invites: créateurs" on public.invites for all to authenticated using (app_private.is_owner()) with check (app_private.is_owner());

-- =====================================================================================================
-- 5. Gérer les personnes d'un projet
-- =====================================================================================================
-- règles communes : qui peut donner quel accès sur le projet p
create or replace function app_private.member_check(p text, nrole text, nperms jsonb, target uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare c text; mp jsonb; k text; v jsonb;
begin
  if p is null or not exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
  if nperms is null or jsonb_typeof(nperms) <> 'object' then raise exception 'droits invalides' using errcode = '22023'; end if;
  if app_private.is_owner() then return; end if;
  if exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and (d.data -> 'locks' ->> 'acces') = 'true') and app_private.is_proj_owner(p) and not app_private.g_admin() then
    raise exception 'not allowed: people and access of this project are set by the app creators' using errcode = '42501';
  end if;
  if target is not null and exists (select 1 from public.profiles t where t.id = target and (t.owner or t.role = 'admin')) then
    raise exception 'not allowed: only a creator changes a creator or global admin' using errcode = '42501';
  end if;
  if target = (select auth.uid()) then raise exception 'not allowed: you cannot change your own access' using errcode = '42501'; end if;
  if app_private.is_admin_in(p) then
    if nrole = 'admin' and not (app_private.g_admin() or app_private.is_proj_owner(p)) then
      raise exception 'not allowed: only a creator or the project owner names a project admin' using errcode = '42501';
    end if;
    return;
  end if;
  c := app_private.my_comp_in(p);
  if c is null then raise exception 'not allowed: you do not manage people on this project' using errcode = '42501'; end if;
  -- admin d'entreprise : seulement son entreprise, jamais admin, jamais plus que ses propres droits
  if nrole <> 'inspector' or (nperms ->> 'ownSub') is distinct from c or coalesce(nperms ->> 'compAdmin', 'false') = 'true' then
    raise exception 'not allowed: outside your company rights' using errcode = '42501';
  end if;
  if target is not null and not exists (select 1 from public.memberships m where m.user_id = target and m.project = p and m.perms ->> 'ownSub' = c)
     and exists (select 1 from public.memberships m where m.user_id = target and m.project = p) then
    raise exception 'not allowed: outside your company' using errcode = '42501';
  end if;
  select m.perms into mp from public.memberships m where m.user_id = (select auth.uid()) and m.project = p;
  for k, v in select * from jsonb_each(nperms) loop
    if k in ('ownSub', 'compAdmin') then continue; end if;
    if app_private.perm_rank(v) > app_private.perm_rank(mp -> k) then raise exception 'not allowed: more rights than yours' using errcode = '42501'; end if;
    if v = '"view"'::jsonb and coalesce(mp ->> k, 'false') not in ('view', 'all') then raise exception 'not allowed: more rights than yours' using errcode = '42501'; end if;
  end loop;
end $$;

-- ajouter une personne à un projet (compte existant : tout de suite ; sinon : invitation avec code)
create or replace function public.member_add(p text, mail text, person text, nrole text default 'inspector', njob text default null,
  nperms jsonb default '{}'::jsonb, ncompany text default null, nmanager uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, ''))); u uuid; ic text; c text;
begin
  if (select auth.uid()) is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if nrole not in ('admin', 'inspector') then raise exception 'Niveau inconnu' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  select id into u from public.profiles where lower(email) = e;
  perform app_private.member_check(p, nrole, coalesce(nperms, '{}'::jsonb), u);
  c := app_private.my_comp_in(p);
  if c is not null and not app_private.is_admin_in(p) and not app_private.is_owner() then
    select d.data ->> 'name' into ncompany from public.docs d where d.kind = 'sub' and d.id = c;
    nmanager := coalesce(nmanager, (select auth.uid()));
  end if;
  if u is not null then
    insert into public.memberships (user_id, project, role, job, perms, company, manager, active)
    values (u, p, nrole, nullif(njob, ''), coalesce(nperms, '{}'::jsonb), nullif(trim(coalesce(ncompany, '')), ''), nmanager, true)
    on conflict (user_id, project) do update set role = excluded.role, job = excluded.job, perms = excluded.perms, company = excluded.company,
      manager = excluded.manager, active = true, updated_at = now();
    return jsonb_build_object('account', true, 'id', u);
  end if;
  perform set_config('atlas.rpc', 'on', true);
  select code into ic from public.invites where email = e;
  if not found then
    ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
    insert into public.invites (email, name, role, perms, projects, code, job, company)
    values (e, left(trim(coalesce(person, '')), 80), 'inspector', coalesce(nperms, '{}'::jsonb), array[p], ic, nullif(njob, ''), nullif(trim(coalesce(ncompany, '')), ''));
  else
    update public.invites set name = coalesce(nullif(left(trim(coalesce(person, '')), 80), ''), name),
      projects = (select array(select distinct x from unnest(coalesce(projects, '{}') || array[p]) x)) where email = e;
  end if;
  insert into public.member_invites (email, project, role, job, perms, company, manager)
  values (e, p, nrole, nullif(njob, ''), coalesce(nperms, '{}'::jsonb), nullif(trim(coalesce(ncompany, '')), ''), nmanager)
  on conflict (email, project) do update set role = excluded.role, job = excluded.job, perms = excluded.perms, company = excluded.company, manager = excluded.manager;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('account', false, 'code', ic);
end $$;

-- modifier l'accès d'une personne sur un projet (champs null = inchangés)
create or replace function public.member_set(p text, target uuid, nrole text default null, njob text default null, nperms jsonb default null,
  ncompany text default null, nmanager uuid default null, nactive boolean default null, clear_manager boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.memberships;
begin
  select * into m from public.memberships where user_id = target and project = p;
  if not found then raise exception 'Cette personne n’est pas sur ce projet' using errcode = '22023'; end if;
  perform app_private.member_check(p, coalesce(nrole, m.role), coalesce(nperms, m.perms), target);
  -- un admin de projet ne retire pas le propriétaire du projet
  if not app_private.is_owner() and exists (select 1 from public.docs d join public.profiles t on t.id = target
       where d.kind = 'project' and d.id = p and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(t.email))
     and (coalesce(nrole, m.role) <> 'admin' or nactive is false) then
    raise exception 'not allowed: the project owner stays admin of the project' using errcode = '42501';
  end if;
  update public.memberships set role = coalesce(nrole, role), job = case when njob is null then job else nullif(njob, '') end,
    perms = coalesce(nperms, perms), company = case when ncompany is null then company else nullif(trim(ncompany), '') end,
    manager = case when clear_manager then null else coalesce(nmanager, manager) end, active = coalesce(nactive, active), updated_at = now()
  where user_id = target and project = p;
end $$;

-- retirer une personne d'un projet (compte ou invitation) ; ses fiches restent
create or replace function public.member_remove(p text, target uuid default null, mail text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.memberships; e text := lower(trim(coalesce(mail, '')));
begin
  if target is not null then
    select * into m from public.memberships where user_id = target and project = p;
    if not found then return; end if;
    perform app_private.member_check(p, m.role, m.perms, target);
    if exists (select 1 from public.docs d join public.profiles t on t.id = target
               where d.kind = 'project' and d.id = p and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(t.email)) and not app_private.is_owner() then
      raise exception 'not allowed: the project owner stays on the project' using errcode = '42501';
    end if;
    delete from public.memberships where user_id = target and project = p;
  elsif e <> '' then
    perform app_private.member_check(p, coalesce((select role from public.member_invites where email = e and project = p), 'inspector'),
      coalesce((select perms from public.member_invites where email = e and project = p), '{}'::jsonb), null);
    if app_private.my_comp_in(p) is not null and not app_private.is_admin_in(p) and not app_private.is_owner()
       and not exists (select 1 from public.member_invites where email = e and project = p and perms ->> 'ownSub' = app_private.my_comp_in(p)) then
      raise exception 'not allowed: outside your company' using errcode = '42501';
    end if;
    delete from public.member_invites where email = e and project = p;
    perform set_config('atlas.rpc', 'on', true);
    update public.invites set projects = array_remove(projects, p) where email = e;
    delete from public.invites i where i.email = e and not exists (select 1 from public.member_invites mi where mi.email = e);
    perform set_config('atlas.rpc', 'off', true);
  end if;
end $$;

-- l'équipe d'un projet, telle que la voit la personne qui la gère
create or replace function public.team_of(p text) returns table (id uuid, email text, name text, role text, perms jsonb, job text, company text,
  manager uuid, active boolean, owner boolean, account_active boolean, pending boolean, code text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select pr.id, pr.email, pr.name, m.role, m.perms, m.job, m.company, m.manager, m.active, pr.owner, pr.active, false, null::text, m.created_at
  from public.memberships m join public.profiles pr on pr.id = m.user_id
  where m.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and m.perms ->> 'ownSub' = app_private.my_comp_in(p)) or m.user_id = (select auth.uid()))
    and (not pr.owner or app_private.is_owner() or app_private.g_admin() or m.user_id = (select auth.uid()) or app_private.is_admin_in(p))
  union all
  select null::uuid, mi.email, i.name, mi.role, mi.perms, mi.job, mi.company, mi.manager, true, false, true, true, i.code, mi.created_at
  from public.member_invites mi join public.invites i on i.email = mi.email
  where mi.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(p)))
  order by 3;
$$;
-- toutes les appartenances d'une personne (fiche « Personne » des créateurs, ou ses propres projets)
create or replace function public.member_projects(target uuid) returns table (project text, role text, job text, company text, perms jsonb, active boolean)
language sql stable security definer set search_path = '' as $$
  select m.project, m.role, m.job, m.company, m.perms, m.active from public.memberships m
  where m.user_id = target and (target = (select auth.uid()) or app_private.is_owner() or app_private.is_admin_in(m.project));
$$;
-- annuaire : une ligne par personne et par projet visible (à qui assigner, qui signe)
drop function if exists public.directory();
drop function if exists app_private.directory();
create or replace function app_private.directory() returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid, project text)
language sql stable security definer set search_path = '' as $$
  select pr.id, coalesce(nullif(pr.name, ''), split_part(pr.email, '@', 1)), coalesce(d.data -> 'jobs' ->> pr.id::text, m.job), m.company, m.role,
    array[m.project], m.manager, m.project
  from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
  left join public.docs d on d.kind = 'project' and d.id = m.project
  where m.active and app_private.can_project(m.project)
    and (not pr.owner or app_private.is_owner() or app_private.member_of(m.project))
  order by 2;
$$;
create or replace function public.directory() returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid, project text)
language sql stable security definer set search_path = '' as $$ select * from app_private.directory(); $$;
revoke execute on function public.directory() from public, anon;
grant execute on function public.directory() to authenticated;
grant execute on function public.member_add(text, text, text, text, text, jsonb, text, uuid) to authenticated;
grant execute on function public.member_set(text, uuid, text, text, jsonb, text, uuid, boolean, boolean) to authenticated;
grant execute on function public.member_remove(text, uuid, text) to authenticated;
grant execute on function public.team_of(text) to authenticated;
grant execute on function public.member_projects(uuid) to authenticated;
revoke execute on function public.member_add(text, text, text, text, text, jsonb, text, uuid), public.member_set(text, uuid, text, text, jsonb, text, uuid, boolean, boolean),
  public.member_remove(text, uuid, text), public.team_of(text), public.member_projects(uuid) from anon, public;

-- =====================================================================================================
-- 6. Gardes des fiches : chaque contrôle lit l'appartenance du projet de la fiche
-- =====================================================================================================
do $mig$
declare fn text; d text; o text; pj constant text := 'coalesce(new.project, old.project)';
begin
  foreach fn in array array['guard_docs', 'guard_equipment', 'guard_equipment_holder', 'guard_event_rsvp', 'guard_lift', 'guard_modules', 'guard_project'] loop
    d := pg_get_functiondef(('app_private.' || fn)::regproc); o := d;
    d := replace(d, 'app_private.is_admin()', 'app_private.is_admin_in(' || pj || ')');
    d := replace(d, 'app_private.my_sub()', 'app_private.my_sub_in(' || pj || ')');
    d := replace(d, 'app_private.has_perm(', 'app_private.has_perm_in(' || pj || ', ');
    d := regexp_replace(d, 'app_private\.may\(', 'app_private.may_in(' || pj || ', ', 'g');
    if d ~ 'app_private\.(is_admin|my_sub|my_comp|has_perm|may|may_all|may_read|perm_level)\(' then raise exception 'reste un appel global dans %', fn; end if;
    if d = o and fn not in ('guard_event_rsvp') then raise exception 'rien remplacé dans %', fn; end if;
    execute d;
  end loop;
end $mig$;

-- règles des fiches : même réécriture, avec la colonne project de la ligne
do $mig$
declare r record; q text; w text;
  function_rx constant text := '\( SELECT app_private\.(may|may_all|may_read|has_perm)\(([^()]*)\) AS \w+\)';
begin
  for r in select p.polname, pg_get_expr(p.polqual, p.polrelid) q, pg_get_expr(p.polwithcheck, p.polrelid) w
           from pg_policy p where p.polrelid = 'public.docs'::regclass
             and p.polname not in ('docs: personnel de mon entreprise (création)', 'docs: personnel de mon entreprise (lecture)',
                                   'docs: personnel de mon entreprise (modification)', 'admin chantier: périmètre') loop
    q := r.q; w := r.w;
    q := replace(q, '( SELECT app_private.is_admin() AS is_admin)', 'app_private.is_admin_in(project)');
    w := replace(w, '( SELECT app_private.is_admin() AS is_admin)', 'app_private.is_admin_in(project)');
    q := replace(q, '( SELECT app_private.my_sub() AS my_sub)', 'app_private.my_sub_in(project)');
    q := regexp_replace(q, function_rx, 'app_private.\1_in(project, \2)', 'g');
    w := regexp_replace(w, function_rx, 'app_private.\1_in(project, \2)', 'g');
    q := regexp_replace(q, 'app_private\.(may|may_all|may_read)\(', 'app_private.\1_in(project, ', 'g');
    w := regexp_replace(w, 'app_private\.(may|may_all|may_read)\(', 'app_private.\1_in(project, ', 'g');
    if coalesce(q, '') ~ 'app_private\.(is_admin|my_sub|my_comp|has_perm|may|may_all|may_read)\(\)' or coalesce(w, '') ~ 'app_private\.(is_admin|my_sub|my_comp|has_perm|may|may_all|may_read)\(\)'
       or coalesce(q, '') ~ 'app_private\.(may|may_all|may_read|has_perm)\(''' or coalesce(w, '') ~ 'app_private\.(may|may_all|may_read|has_perm)\(''' then
      raise exception 'reste un appel global dans la règle %', r.polname;
    end if;
    if r.q is not null and r.w is not null then execute format('alter policy %I on public.docs using (%s) with check (%s)', r.polname, q, w);
    elsif r.q is not null then execute format('alter policy %I on public.docs using (%s)', r.polname, q);
    elsif r.w is not null then execute format('alter policy %I on public.docs with check (%s)', r.polname, w); end if;
  end loop;
end $mig$;
-- périmètre : toute fiche d'un projet n'est lisible et modifiable que par les membres du projet
alter policy "admin chantier: périmètre" on public.docs using ((project is null) or app_private.can_project(project)) with check ((project is null) or app_private.can_project(project));
-- fiches du personnel d'une entreprise (sans projet)
alter policy "docs: personnel de mon entreprise (création)" on public.docs with check (
  (select app_private.is_active()) and kind = 'staff' and app_private.comp_admin_of(data ->> 'subId') and id = 'staff-' || (data ->> 'subId'));
alter policy "docs: personnel de mon entreprise (lecture)" on public.docs using (
  (select app_private.is_active()) and kind = 'staff' and app_private.comp_admin_of(data ->> 'subId'));
alter policy "docs: personnel de mon entreprise (modification)" on public.docs using (
  (select app_private.is_active()) and kind = 'staff' and app_private.comp_admin_of(data ->> 'subId'))
  with check ((select app_private.is_active()) and kind = 'staff' and app_private.comp_admin_of(data ->> 'subId') and id = 'staff-' || (data ->> 'subId'));

-- =====================================================================================================
-- 7. Comptes, invitations, gardes
-- =====================================================================================================
create or replace function app_private.guard_profiles() returns trigger
language plpgsql security definer set search_path = 'public' as $$
declare me uuid := (select auth.uid());
begin
  if me is null or current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if app_private.is_owner() then
    if old.id = me and (not new.owner or new.role <> 'admin' or not new.active) then
      raise exception 'not allowed: a creator cannot remove their own access' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.role is distinct from old.role or new.owner is distinct from old.owner then
    raise exception 'not allowed: only a creator names admins and creators' using errcode = '42501';
  end if;
  if new.projects is distinct from old.projects then raise exception 'not allowed: projects are managed person by person, project by project' using errcode = '42501'; end if;
  if old.id = me and (new.active is distinct from old.active or new.perms is distinct from old.perms or new.job is distinct from old.job
       or new.company is distinct from old.company or new.manager is distinct from old.manager) then
    raise exception 'not allowed: you cannot change your own access' using errcode = '42501';
  end if;
  if old.id <> me and not app_private.can_manage(old.id) then raise exception 'not allowed: outside your projects' using errcode = '42501'; end if;
  return new;
end $$;
create or replace function app_private.guard_invites() returns trigger
language plpgsql security definer set search_path = 'public' as $$
begin
  if current_setting('atlas.rpc', true) = 'on' or (select auth.uid()) is null or app_private.is_owner() then return coalesce(new, old); end if;
  raise exception 'not allowed: invitations go through the project people screen' using errcode = '42501';
end $$;
create or replace function app_private.guard_people_lock() returns trigger
language plpgsql security definer set search_path = 'public' as $$
begin
  return coalesce(new, old); -- remplacé par member_check (verrou « Personnes et accès » vérifié projet par projet)
end $$;

create or replace function app_private.delete_user(target uuid) returns void
language plpgsql security definer set search_path = 'public' as $$
begin
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers, ou vous n''en avez pas le droit'; end if;
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'réservé aux créateurs'; end if;
  if target = auth.uid() then raise exception 'impossible de supprimer son propre compte'; end if;
  update public.docs set owner = auth.uid(), data = data || jsonb_build_object('formerOwner', 'compte supprimé', 'formerOwnerAt', now()), updated_at = now() where owner = target;
  update public.profiles set manager = null where manager = target;
  delete from public.invites where email = (select email from auth.users where id = target);
  delete from auth.users where id = target;
end $$;
create or replace function app_private.reset_mfa(target uuid) returns void
language plpgsql security definer set search_path = 'public' as $$
begin
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Double authentification'; end if;
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner'; end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers, ou vous n''en avez pas le droit'; end if;
  if not exists (select 1 from auth.users where id = target) then raise exception 'compte introuvable'; end if;
  delete from auth.mfa_factors where user_id = target; delete from auth.sessions where user_id = target;
end $$;
create or replace function app_private.set_access(target uuid, allowed boolean) returns void
language plpgsql security definer set search_path = 'public' as $$
begin
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'réservé aux créateurs'; end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers : retirez-la seulement de votre projet'; end if;
  if target = (select auth.uid()) then raise exception 'impossible de bloquer son propre compte'; end if;
  perform set_config('atlas.rpc', 'on', true);
  update public.profiles set active = allowed where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  perform set_config('atlas.rpc', 'off', true);
  update auth.users set banned_until = case when allowed then null else 'infinity'::timestamptz end, updated_at = now() where id = target;
  if not allowed then delete from auth.refresh_tokens where user_id = target::text; delete from auth.sessions where user_id = target; end if;
end $$;
create or replace function app_private.set_password(target uuid, new_password text) returns void
language plpgsql security definer set search_path = 'public' as $$
begin
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Changer mon mot de passe'; end if;
  if length(coalesce(new_password, '')) < 8 then raise exception 'mot de passe trop court'; end if;
  if exists (select 1 from public.profiles where id = target and (role = 'admin' or owner)) and not app_private.is_owner() then raise exception 'compte administrateur : seul un créateur de l''app peut le dépanner'; end if;
  if not app_private.can_manage(target) then raise exception 'cette personne travaille aussi sur d''autres chantiers, ou vous n''en avez pas le droit'; end if;
  update auth.users set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')), updated_at = now() where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  delete from auth.sessions where user_id = target;
end $$;

-- création du compte avec le code reçu : le profil, puis une appartenance par projet
create or replace function app_private.handle_new_user() returns trigger
language plpgsql security definer set search_path = 'public' as $$
declare inv invites; glob boolean;
begin
  select * into inv from invites where email = lower(new.email);
  if not found then raise exception 'not invited'; end if;
  if inv.code is not null and upper(coalesce(new.raw_user_meta_data ->> 'code', '')) <> upper(inv.code) then raise exception 'bad invite code'; end if;
  glob := inv.role = 'admin' and cardinality(coalesce(inv.projects, '{}')) = 0;
  insert into profiles (id, email, name, role, perms, projects, job, company, manager)
  values (new.id, lower(new.email), coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), inv.name), case when glob then 'admin' else 'inspector' end,
          coalesce(inv.perms, '{}'::jsonb), null, inv.job, inv.company, inv.manager);
  insert into memberships (user_id, project, role, job, perms, company, manager)
  select new.id, mi.project, mi.role, mi.job, mi.perms, mi.company, mi.manager from member_invites mi
  where mi.email = lower(new.email) and exists (select 1 from docs d where d.kind = 'project' and d.id = mi.project)
  on conflict do nothing;
  -- anciennes invitations (sans détail par projet) : même rôle partout
  if not glob and not exists (select 1 from member_invites mi where mi.email = lower(new.email)) then
    insert into memberships (user_id, project, role, job, perms, company, manager)
    select new.id, x, case when inv.role = 'admin' then 'admin' else 'inspector' end, inv.job, coalesce(inv.perms, '{}'::jsonb), inv.company, inv.manager
    from unnest(coalesce(inv.projects, '{}')) x where exists (select 1 from docs d where d.kind = 'project' and d.id = x)
    on conflict do nothing;
  end if;
  delete from member_invites where email = lower(new.email);
  delete from invites where email = lower(new.email);
  return new;
end $$;

-- un créateur ou admin global qui crée un projet en devient membre (on le voit sur ce projet)
create or replace function app_private.project_creator_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'project' and current_setting('atlas.rpc', true) is distinct from 'on' and (select auth.uid()) is not null then
    insert into public.memberships (user_id, project, role) values ((select auth.uid()), new.id, 'admin') on conflict do nothing;
  end if;
  return null;
end $$;
drop trigger if exists docs_project_creator_member on public.docs;
create trigger docs_project_creator_member after insert on public.docs for each row when (new.kind = 'project') execute function app_private.project_creator_member();

-- sauvegarde hebdomadaire : les appartenances voyagent avec les comptes
create or replace function app_private.weekly_backup() returns void
language sql security definer set search_path = 'public' as $$
  insert into app_private.backups (docs, profiles)
  select coalesce((select jsonb_agg(to_jsonb(d)) from docs d), '[]'),
         coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('memberships', coalesce((select jsonb_agg(to_jsonb(m)) from memberships m where m.user_id = p.id), '[]'::jsonb))) from profiles p), '[]');
  delete from app_private.backups where taken_at not in (select taken_at from app_private.backups order by taken_at desc limit 8);
$$;

-- =====================================================================================================
-- 8. Créer un projet avec un lien, remettre un projet : un compte existant garde son compte
-- =====================================================================================================
create or replace function public.claim_link(c text, project_name text, tier text, company text, person text, mail text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.project_links; pid text; sid text; e text := lower(trim(coalesce(mail, ''))); ic text; d jsonb := '{}'::jsonb; src jsonb; acc uuid; nj text;
begin
  select * into l from public.project_links where code = left(coalesce(c, ''), 64) for update;
  if not found or l.revoked or l.used_at is not null or l.expires_at < now() then
    raise exception 'Lien de création invalide, expiré ou déjà utilisé' using errcode = '22023';
  end if;
  if length(trim(coalesce(project_name, ''))) not between 2 and 80 or length(trim(coalesce(company, ''))) not between 2 and 80
     or length(trim(coalesce(person, ''))) not between 2 and 80 then
    raise exception 'Nom du projet, de l’entreprise ou de la personne : 2 à 80 caractères' using errcode = '22023';
  end if;
  if tier not in ('client', 'eg', 'sub') then raise exception 'Maillon inconnu' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  select id into acc from public.profiles where lower(email) = e;
  if acc is not null and acc is distinct from (select auth.uid()) then
    raise exception 'Cette adresse a déjà un compte Atlas : connectez-vous dans Atlas avec cette adresse, puis rouvrez le lien' using errcode = '23505';
  end if;
  if acc is not null and exists (select 1 from public.profiles where id = acc and owner) then
    raise exception 'Un créateur ne peut pas être propriétaire d’un projet' using errcode = '22023';
  end if;
  if acc is null and exists (select 1 from auth.users u where lower(u.email) = e) then
    raise exception 'Cette adresse a déjà un compte Atlas : connectez-vous dans Atlas avec cette adresse, puis rouvrez le lien' using errcode = '23505';
  end if;
  pid := 'proj-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  sid := 'sub-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  nj := case when tier = 'client' then 'client_hse' else 'pm' end;
  if l.template = 'blank' then d := app_private.blank_tpl(); end if;
  if l.template like 'copy:%' then
    select p.data into src from public.docs p where p.kind = 'project' and p.id = substr(l.template, 6) and not p.deleted;
    if src is not null then
      select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into d from jsonb_each(src) as t(k, v)
        where k in ('roles', 'levels', 'org', 'flows', 'modulesOff', 'teamFam', 'look', 'ramsDays');
      d := d - 'org' || case when d ? 'org' then jsonb_build_object('org', (d -> 'org') - 'comp' - 'hide' - 'add') else '{}'::jsonb end;
    end if;
  end if;
  d := d || jsonb_build_object('id', pid, 'name', trim(project_name), 'code', '', 'site', '', 'color', '#0B2D5B', 'archived', false, 'deleted', false,
    'createdAt', now(), 'updatedAt', now(), 'owner', l.created_by, 'projOwnerEmail', e, 'tier', tier, 'locks', l.locks, 'fromLink', l.id,
    'companyIds', case when tier = 'sub' then jsonb_build_array(sid) else '[]'::jsonb end,
    'mainCompany', case when tier = 'eg' then trim(company) else '' end,
    'client', case when tier = 'client' then trim(company) else '' end);
  perform set_config('atlas.rpc', 'on', true);
  insert into public.docs (id, kind, owner, project, data) values (pid, 'project', l.created_by, pid, d);
  if tier = 'sub' then
    insert into public.docs (id, kind, owner, project, data) values (sid, 'sub', l.created_by, pid,
      jsonb_build_object('id', sid, 'name', trim(company), 'type', 'entreprise', 'color', '#E65100', 'projectId', pid, 'archived', false, 'deleted', false, 'createdAt', now(), 'updatedAt', now()));
  end if;
  if acc is not null then
    insert into public.memberships (user_id, project, role, job, perms, company) values (acc, pid, 'admin', nj, '{}'::jsonb, trim(company))
    on conflict (user_id, project) do update set role = 'admin', active = true;
  else
    ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
    insert into public.invites (email, name, role, perms, projects, code, job, company) values (e, trim(person), 'inspector', '{}'::jsonb, array[pid], ic, nj, trim(company));
    insert into public.member_invites (email, project, role, job, perms, company) values (e, pid, 'admin', nj, '{}'::jsonb, trim(company));
  end if;
  update public.project_links set used_at = now(), used_email = e, project_id = pid where id = l.id;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('email', e, 'name', trim(person), 'code', ic, 'project', pid, 'account', acc is not null);
end $$;
grant execute on function public.claim_link(text, text, text, text, text, text) to anon, authenticated;

create or replace function public.hand_over(pid text, mail text, person text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, ''))); pr public.profiles; ic text;
begin
  if not app_private.is_owner() then raise exception 'Réservé aux créateurs' using errcode = '42501'; end if;
  if not exists (select 1 from public.docs d where d.kind = 'project' and d.id = pid and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  perform set_config('atlas.rpc', 'on', true);
  select * into pr from public.profiles where lower(email) = e;
  if found then
    if pr.owner then raise exception 'Un créateur ne peut pas être propriétaire d’un projet' using errcode = '22023'; end if;
    insert into public.memberships (user_id, project, role, job) values (pr.id, pid, 'admin', coalesce(pr.job, 'pm'))
    on conflict (user_id, project) do update set role = 'admin', active = true, updated_at = now();
  else
    select code into ic from public.invites where email = e;
    if not found then
      ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
      insert into public.invites (email, name, role, perms, projects, code, job, company) values (e, left(trim(coalesce(person, '')), 80), 'inspector', '{}'::jsonb, array[pid], ic, 'pm', '');
    else
      update public.invites set projects = (select array(select distinct x from unnest(coalesce(projects, '{}') || array[pid]) x)) where email = e;
    end if;
    insert into public.member_invites (email, project, role, job) values (e, pid, 'admin', 'pm')
    on conflict (email, project) do update set role = 'admin';
  end if;
  update public.docs set data = data || jsonb_build_object('projOwnerEmail', e, 'handedAt', now(), 'handedBy', (select auth.uid())), updated_at = now()
    where kind = 'project' and id = pid;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('email', e, 'code', ic, 'account', pr.id is not null);
end $$;

-- rôles d'entreprise (admin d'entreprise) : lu sur le projet concerné
do $mig$
declare d text; o text;
begin
  d := pg_get_functiondef('public.set_comp_roles(text, text[], text[], jsonb)'::regprocedure); o := d;
  d := replace(d, 'app_private.my_comp()', 'app_private.my_comp_in(pid)');
  if d = o then raise exception 'set_comp_roles : rien remplacé'; end if;
  execute d;
  d := pg_get_functiondef('app_private.guard_client_roles'::regproc); o := d;
  d := regexp_replace(d, 'from public\.profiles p\s+where p\.id::text = e\.key', 'from public.memberships p where p.user_id::text = e.key and p.project = new.id');
  if d = o then raise exception 'guard_client_roles : rien remplacé'; end if;
  execute d;
end $mig$;

-- plus aucune fonction ne doit lire les droits « tous projets confondus » dans le compte
do $mig$
declare r record;
begin
  for r in select n.nspname || '.' || p.proname f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('app_private', 'public') and p.prokind = 'f'
             and p.proname not in ('perm_level', 'may', 'may_all', 'may_read', 'has_perm', 'my_sub', 'my_comp', 'perms_within', 'is_client')
             and pg_get_functiondef(p.oid) ~ 'app_private\.(perm_level|may|may_all|may_read|has_perm|my_sub|my_comp|perms_within|is_client)\(' loop
    raise exception 'appel global restant : %', r.f;
  end loop;
end $mig$;
-- anciennes fonctions globales : désormais sans usage, elles refusent tout (au lieu de donner un droit d'un autre projet)
create or replace function app_private.perm_level(p text) returns text language sql stable security definer set search_path = '' as $$ select 'false'::text $$;
create or replace function app_private.has_perm(p text) returns boolean language sql stable security definer set search_path = '' as $$ select false $$;
create or replace function app_private.my_sub() returns text language sql stable security definer set search_path = '' as $$ select null::text $$;
create or replace function app_private.my_comp() returns text language sql stable security definer set search_path = '' as $$ select null::text $$;

-- =====================================================================================================
-- 9. Vitesse (1000 personnes, des dizaines de projets) : les règles des fiches lisent un « contexte » calculé
--    une seule fois par requête (projets, rôle, droits de la personne), au lieu d'une recherche par fiche.
-- =====================================================================================================
create or replace function app_private.my_ctx() returns jsonb
language sql stable security definer set search_path = '' as $$
  with me as (select pr.id, pr.owner, pr.role = 'admin' as ga, app_private.mfa_ok() as mfa from public.profiles pr where pr.id = (select auth.uid()) and pr.active)
  select case when not exists (select 1 from me) then '{"p":{}}'::jsonb else jsonb_build_object(
    'o', (select owner from me),
    'g', (select ga and mfa from me),
    'x', case when (select ga and not owner from me) then coalesce((select jsonb_agg(d.id) from public.docs d where d.kind = 'project' and coalesce(d.data ->> 'projOwnerEmail', '') <> ''), '[]'::jsonb) else '[]'::jsonb end,
    'p', coalesce((select jsonb_object_agg(m.project, jsonb_build_object('a', m.role = 'admin' and (select mfa from me), 'l', m.perms,
            's', case when m.role <> 'admin' then nullif(m.perms ->> 'ownSub', '') end))
          from public.memberships m where m.user_id = (select id from me) and m.active), '{}'::jsonb)) end;
$$;
create or replace function app_private.c_in(c jsonb, p text) returns boolean language sql immutable as $$
  select p is null or coalesce((c ->> 'o')::boolean, false) or (coalesce((c ->> 'g')::boolean, false) and not (coalesce(c -> 'x', '[]'::jsonb) ? p)) or (coalesce(c -> 'p', '{}'::jsonb) ? p) $$;
create or replace function app_private.c_admin(c jsonb, p text) returns boolean language sql immutable as $$
  select p is not null and ((coalesce((c ->> 'g')::boolean, false) and (coalesce((c ->> 'o')::boolean, false) or not (coalesce(c -> 'x', '[]'::jsonb) ? p)))
    or coalesce((c -> 'p' -> p ->> 'a')::boolean, false)) $$;
create or replace function app_private.c_lvl(c jsonb, p text, k text) returns text language sql immutable as $$
  select case when app_private.c_admin(c, p) then 'all' when coalesce(c -> 'p', '{}'::jsonb) ? p then coalesce(c -> 'p' -> p -> 'l' ->> k, 'true') end $$;
create or replace function app_private.c_may(c jsonb, p text, k text) returns boolean language sql immutable as $$ select coalesce(app_private.c_lvl(c, p, k) in ('true', 'all'), false) $$;
create or replace function app_private.c_may_all(c jsonb, p text, k text) returns boolean language sql immutable as $$ select coalesce(app_private.c_lvl(c, p, k) in ('view', 'all'), false) $$;
create or replace function app_private.c_may_read(c jsonb, p text, k text) returns boolean language sql immutable as $$ select coalesce(app_private.c_lvl(c, p, k) <> 'false', false) $$;
create or replace function app_private.c_has_perm(c jsonb, p text, k text) returns boolean language sql immutable as $$ select coalesce(c -> 'p' -> p -> 'l' ->> k, 'false') = 'true' $$;
create or replace function app_private.c_sub(c jsonb, p text) returns text language sql immutable as $$ select c -> 'p' -> p ->> 's' $$;
grant execute on function app_private.my_ctx(), app_private.c_in(jsonb, text), app_private.c_admin(jsonb, text), app_private.c_lvl(jsonb, text, text),
  app_private.c_may(jsonb, text, text), app_private.c_may_all(jsonb, text, text), app_private.c_may_read(jsonb, text, text),
  app_private.c_has_perm(jsonb, text, text), app_private.c_sub(jsonb, text) to authenticated;
do $mig$
declare r record; q text; w text; ctx constant text := '(SELECT app_private.my_ctx())';
begin
  for r in select p.polname, pg_get_expr(p.polqual, p.polrelid) q, pg_get_expr(p.polwithcheck, p.polrelid) w
           from pg_policy p where p.polrelid = 'public.docs'::regclass and p.polname <> 'projets détenus : cloisonnement' loop
    q := r.q; w := r.w;
    q := replace(q, 'app_private.is_admin_in(project)', 'app_private.c_admin(' || ctx || ', project)');
    w := replace(w, 'app_private.is_admin_in(project)', 'app_private.c_admin(' || ctx || ', project)');
    q := replace(q, 'app_private.can_project(project)', 'app_private.c_in(' || ctx || ', project)');
    w := replace(w, 'app_private.can_project(project)', 'app_private.c_in(' || ctx || ', project)');
    q := replace(q, 'app_private.can_project(p.value)', 'app_private.c_in(' || ctx || ', p.value)');
    q := replace(q, 'app_private.my_sub_in(project)', 'app_private.c_sub(' || ctx || ', project)');
    q := regexp_replace(q, 'app_private\.(may|may_all|may_read|has_perm)_in\(project, ', 'app_private.c_\1(' || ctx || ', project, ', 'g');
    w := regexp_replace(w, 'app_private\.(may|may_all|may_read|has_perm)_in\(project, ', 'app_private.c_\1(' || ctx || ', project, ', 'g');
    if coalesce(q, '') ~ '_in\(project' or coalesce(w, '') ~ '_in\(project' or coalesce(q, '') ~ 'can_project\(' or coalesce(w, '') ~ 'can_project\(' then
      raise exception 'règle % : appel par fiche restant', r.polname;
    end if;
    if r.q is not null and r.w is not null then execute format('alter policy %I on public.docs using (%s) with check (%s)', r.polname, q, w);
    elsif r.q is not null then execute format('alter policy %I on public.docs using (%s)', r.polname, q);
    elsif r.w is not null then execute format('alter policy %I on public.docs with check (%s)', r.polname, w); end if;
  end loop;
end $mig$;
-- le périmètre projet est déjà garanti par « admin chantier: périmètre » ; reste la règle des fiches sans projet
alter policy "projets détenus : cloisonnement" on public.docs
  using ((project is not null) or (kind <> all (array['sub', 'staff'])) or (owner = (select auth.uid())) or (not (select app_private.ext_only()))
         or app_private.in_my_projects(case when kind = 'sub' then id else data ->> 'subId' end))
  with check ((project is null) or app_private.c_in((select app_private.my_ctx()), project));
-- annuaire : même contexte (une lecture par requête)
create or replace function app_private.directory() returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid, project text)
language sql stable security definer set search_path = '' as $$
  select pr.id, coalesce(nullif(pr.name, ''), split_part(pr.email, '@', 1)), coalesce(d.data -> 'jobs' ->> pr.id::text, m.job), m.company, m.role,
    array[m.project], m.manager, m.project
  from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
  left join public.docs d on d.kind = 'project' and d.id = m.project
  where m.active and app_private.c_in((select app_private.my_ctx()), m.project)
    and (not pr.owner or app_private.is_owner() or ((select app_private.my_ctx()) -> 'p') ? m.project)
  order by 2;
$$;
revoke all on public.memberships, public.member_invites from anon;
-- équipe : + projets du compte et rôle général (pour savoir qui gère quoi)
drop function if exists public.team_of(text);
create or replace function public.team_of(p text) returns table (id uuid, email text, name text, role text, perms jsonb, job text, company text,
  manager uuid, active boolean, owner boolean, account_active boolean, pending boolean, code text, created_at timestamptz, projects text[], global boolean)
language sql stable security definer set search_path = '' as $$
  select pr.id, pr.email, pr.name, m.role, m.perms, m.job, m.company, m.manager, m.active, pr.owner, pr.active, false, null::text, m.created_at, pr.projects, pr.role = 'admin'
  from public.memberships m join public.profiles pr on pr.id = m.user_id
  where m.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and m.perms ->> 'ownSub' = app_private.my_comp_in(p)) or m.user_id = (select auth.uid()))
    and (not pr.owner or app_private.is_owner() or app_private.g_admin() or m.user_id = (select auth.uid()) or app_private.is_admin_in(p))
  union all
  select null::uuid, mi.email, i.name, mi.role, mi.perms, mi.job, mi.company, mi.manager, true, false, true, true, i.code, mi.created_at,
    array(select x.project from public.member_invites x where x.email = mi.email), false
  from public.member_invites mi join public.invites i on i.email = mi.email
  where mi.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(p)))
  order by 3;
$$;
revoke all on function public.team_of(text) from public, anon; grant execute on function public.team_of(text) to authenticated;
-- appartenances d'une personne : + supérieur direct
drop function if exists public.member_projects(uuid);
create or replace function public.member_projects(target uuid) returns table (project text, role text, job text, company text, perms jsonb, active boolean, manager uuid)
language sql stable security definer set search_path = '' as $$
  select m.project, m.role, m.job, m.company, m.perms, m.active, m.manager from public.memberships m
  where m.user_id = target and (target = (select auth.uid()) or app_private.is_owner() or app_private.is_admin_in(m.project));
$$;
revoke all on function public.member_projects(uuid) from public, anon; grant execute on function public.member_projects(uuid) to authenticated;
-- annuaire : les créateurs hors de mes projets restent anonymes (« Équipe Atlas »), sans fonction ni entreprise
create or replace function app_private.directory() returns table (id uuid, name text, job text, company text, role text, projects text[], manager uuid, project text)
language sql stable security definer set search_path = '' as $$
  select * from (
    select pr.id, coalesce(nullif(pr.name, ''), split_part(pr.email, '@', 1)) as name, coalesce(d.data -> 'jobs' ->> pr.id::text, m.job), m.company, m.role,
      array[m.project], m.manager, m.project
    from public.memberships m join public.profiles pr on pr.id = m.user_id and pr.active
    left join public.docs d on d.kind = 'project' and d.id = m.project
    where m.active and app_private.c_in((select app_private.my_ctx()), m.project)
      and (not pr.owner or app_private.is_owner() or ((select app_private.my_ctx()) -> 'p') ? m.project)
    union all
    select pr.id, 'Équipe Atlas', null, null, null, array[]::text[], null::uuid, null::text
    from public.profiles pr
    where pr.owner and pr.active and not app_private.is_owner()
      and not exists (select 1 from public.memberships m where m.user_id = pr.id and m.active and ((select app_private.my_ctx()) -> 'p') ? m.project)
  ) z order by 2;
$$;
