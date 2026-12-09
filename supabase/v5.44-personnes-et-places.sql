-- v5.44 « Personnes et places » : Axel et Ahmed (créateurs) restent maîtres des personnes.
-- Règles (décidées le 9/12/2026) :
--  • une place = un compte actif ou une invitation en attente, sur un projet ; créateurs et admins généraux ne comptent pas ;
--    les identifiants sans e-mail comptent comme tout le monde ;
--  • par défaut, chaque ajout fait par quelqu'un d'autre qu'un créateur devient une DEMANDE que les créateurs valident ;
--    un projet peut être confié (« gère lui-même ») : son admin ajoute ses gens sans demander, dans la limite des places ;
--  • nommer un admin de projet, bloquer / supprimer un compte, mot de passe provisoire, remise à zéro 2FA : créateurs seulement ;
--  • rattacher un compte qui existe déjà : la personne accepte ou refuse ;
--  • gérer des personnes exige la double authentification (créateurs compris) ;
--  • une invitation sans fonction est refusée ;
--  • projet suspendu ou terminé (ou date de fin dépassée) : lecture seule pour tous sauf les créateurs ;
--  • tout est écrit dans un journal que personne ne peut modifier.

-- ---------- 1. Tables ----------
create table if not exists public.project_plans (
  project text primary key,
  seats integer check (seats is null or seats between 1 and 5000),
  mode text not null default 'validate' check (mode in ('validate', 'free')),
  state text not null default 'active' check (state in ('active', 'suspended', 'ended')),
  ends_on date,
  note text check (note is null or length(note) <= 300),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create table if not exists public.member_requests (
  id uuid primary key default gen_random_uuid(),
  project text not null,
  email text not null check (length(email) <= 200),
  name text check (name is null or length(name) <= 80),
  role text not null default 'inspector' check (role in ('admin', 'inspector')),
  job text, perms jsonb not null default '{}'::jsonb, company text,
  manager uuid references auth.users(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  requested_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'approved', 'refused', 'cancelled')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  note text check (note is null or length(note) <= 300)
);
create unique index if not exists member_requests_pending_uq on public.member_requests (project, email) where status = 'pending';
create index if not exists member_requests_status_idx on public.member_requests (status, requested_at);
create index if not exists member_requests_by_idx on public.member_requests (requested_by);
create index if not exists member_requests_manager_idx on public.member_requests (manager);
create index if not exists member_requests_decided_idx on public.member_requests (decided_by);
create table if not exists public.people_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  project text,
  actor uuid,
  target uuid,
  email text,
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists people_log_project_at on public.people_log (project, at desc);
create index if not exists people_log_at on public.people_log (at desc);
create index if not exists project_plans_by_idx on public.project_plans (updated_by);
alter table public.project_links add column if not exists seats integer check (seats is null or seats between 1 and 5000);
alter table public.project_links add column if not exists people_mode text not null default 'validate' check (people_mode in ('validate', 'free'));
alter table public.project_links add column if not exists ends_on date;
-- index conseillés (performance)
create index if not exists docs_project_kind_idx on public.docs (project, kind);
create index if not exists memberships_manager_idx on public.memberships (manager);
create index if not exists member_invites_manager_idx on public.member_invites (manager);
create index if not exists project_links_created_by_idx on public.project_links (created_by);

alter table public.project_plans enable row level security;
alter table public.member_requests enable row level security;
alter table public.people_log enable row level security;
revoke all on public.project_plans, public.member_requests, public.people_log from anon, authenticated;
grant select on public.project_plans, public.member_requests, public.people_log to authenticated;

-- projets existants : validation par les créateurs, places non limitées tant que vous ne fixez rien
insert into public.project_plans (project, mode) select d.id, 'validate' from public.docs d where d.kind = 'project' and not d.deleted on conflict do nothing;

-- ---------- 2. Petites fonctions ----------
-- double authentification réellement en place (pas seulement « pas encore activée »)
create or replace function app_private.mfa_strict() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
     and exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified');
$$;
create or replace function app_private.need_mfa() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not app_private.mfa_strict() then
    raise exception 'Activez la double authentification (Réglages) pour gérer les personnes' using errcode = '42501';
  end if;
end $$;
create or replace function app_private.project_open(p text) returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.project_plans pl where pl.project = p and (pl.state <> 'active' or pl.ends_on < current_date));
$$;
-- places prises : comptes actifs du projet + invitations en attente (créateurs et admins généraux exclus)
create or replace function app_private.seats_used(p text) returns integer language sql stable security definer set search_path = '' as $$
  select (select count(*) from public.memberships m join public.profiles pr on pr.id = m.user_id
           where m.project = p and m.active and pr.active and not pr.owner and pr.role <> 'admin')::int
       + (select count(*) from public.member_invites mi
           where mi.project = p
             and not exists (select 1 from public.profiles pr where lower(pr.email) = mi.email and (pr.owner or pr.role = 'admin'))
             and not exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id
                             where m.project = p and m.active and lower(pr.email) = mi.email))::int;
$$;
create or replace function app_private.seats_pending(p text) returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.member_requests q where q.project = p and q.status = 'pending';
$$;
revoke execute on function app_private.mfa_strict(), app_private.need_mfa(), app_private.project_open(text), app_private.seats_used(text), app_private.seats_pending(text) from public, anon;
grant execute on function app_private.mfa_strict(), app_private.need_mfa(), app_private.project_open(text), app_private.seats_used(text), app_private.seats_pending(text) to authenticated, service_role;

create policy "places : lecture" on public.project_plans for select to authenticated
  using ((select app_private.is_owner()) or app_private.member_of(project, null));
create policy "demandes : lecture" on public.member_requests for select to authenticated
  using ((select app_private.is_owner()) or requested_by = (select auth.uid()) or app_private.is_admin_in(project));
create policy "journal : lecture" on public.people_log for select to authenticated
  using ((select app_private.is_owner()) or (project is not null and app_private.is_admin_in(project)));
create policy "2fa: places" on public.project_plans as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
create policy "2fa: demandes" on public.member_requests as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));
create policy "2fa: journal" on public.people_log as restrictive for all to authenticated using ((select app_private.mfa_ok())) with check ((select app_private.mfa_ok()));

-- ---------- 3. Journal (écrit par le serveur seul) ----------
create or replace function app_private.log_people(p text, tgt uuid, mail text, act text, det jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.people_log (project, actor, target, email, action, detail)
  values (p, (select auth.uid()), tgt, coalesce(mail, (select email from public.profiles where id = tgt)), act, coalesce(det, '{}'::jsonb));
$$;
revoke execute on function app_private.log_people(text, uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function app_private.log_memberships() returns trigger language plpgsql security definer set search_path = '' as $$
declare ch jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    perform app_private.log_people(new.project, new.user_id, null,
      case when current_setting('atlas.why', true) = 'acceptée' then 'invitation acceptée' else 'ajouté au projet' end,
      jsonb_build_object('rôle', new.role, 'fonction', new.job, 'entreprise', new.company));
  elsif tg_op = 'DELETE' then
    perform app_private.log_people(old.project, old.user_id, null, 'retiré du projet', jsonb_build_object('rôle', old.role, 'fonction', old.job));
  else
    if new.role is distinct from old.role then ch := ch || jsonb_build_object('rôle', jsonb_build_array(old.role, new.role)); end if;
    if new.job is distinct from old.job then ch := ch || jsonb_build_object('fonction', jsonb_build_array(old.job, new.job)); end if;
    if new.company is distinct from old.company then ch := ch || jsonb_build_object('entreprise', jsonb_build_array(old.company, new.company)); end if;
    if new.manager is distinct from old.manager then ch := ch || jsonb_build_object('N+1', 'changé'); end if;
    if new.perms is distinct from old.perms then ch := ch || jsonb_build_object('droits', 'changés'); end if;
    if new.active is distinct from old.active then ch := ch || jsonb_build_object('actif', jsonb_build_array(old.active, new.active)); end if;
    if ch <> '{}'::jsonb then perform app_private.log_people(new.project, new.user_id, null, 'modifié sur le projet', ch); end if;
  end if;
  return null;
end $$;
drop trigger if exists memberships_log on public.memberships;
create trigger memberships_log after insert or update or delete on public.memberships for each row execute function app_private.log_memberships();

create or replace function app_private.log_member_invites() returns trigger language plpgsql security definer set search_path = '' as $$
declare why text := coalesce(current_setting('atlas.why', true), '');
begin
  if tg_op = 'INSERT' then
    perform app_private.log_people(new.project, (select id from public.profiles where lower(email) = new.email), new.email,
      case when exists (select 1 from public.profiles where lower(email) = new.email) then 'invité (compte existant, à accepter)' else 'invité' end,
      jsonb_build_object('rôle', new.role, 'fonction', new.job, 'entreprise', new.company));
  elsif tg_op = 'DELETE' then
    if why = 'acceptée' then return null; end if;                                -- la ligne « invitation acceptée » vient de l'appartenance
    if why = '' and exists (select 1 from public.memberships m join public.profiles pr on pr.id = m.user_id
                            where m.project = old.project and lower(pr.email) = old.email) then return null; end if; -- inscription faite
    perform app_private.log_people(old.project, null, old.email, case when why = 'refusée' then 'invitation refusée' else 'invitation retirée' end, '{}'::jsonb);
  elsif row(new.role, new.job, new.company, new.perms) is distinct from row(old.role, old.job, old.company, old.perms) then
    perform app_private.log_people(new.project, null, new.email, 'invitation modifiée', jsonb_build_object('rôle', new.role, 'fonction', new.job));
  end if;
  return null;
end $$;
drop trigger if exists member_invites_log on public.member_invites;
create trigger member_invites_log after insert or update or delete on public.member_invites for each row execute function app_private.log_member_invites();

create or replace function app_private.log_member_requests() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform app_private.log_people(new.project, null, new.email, 'demande d’ajout', jsonb_build_object('rôle', new.role, 'fonction', new.job, 'entreprise', new.company));
  elsif new.status is distinct from old.status then
    perform app_private.log_people(new.project, null, new.email,
      case new.status when 'approved' then 'demande acceptée' when 'refused' then 'demande refusée' else 'demande annulée' end,
      case when new.note is not null then jsonb_build_object('motif', new.note) else '{}'::jsonb end);
  elsif new.status = 'pending' then
    perform app_private.log_people(new.project, null, new.email, 'demande modifiée', jsonb_build_object('rôle', new.role, 'fonction', new.job));
  end if;
  return null;
end $$;
drop trigger if exists member_requests_log on public.member_requests;
create trigger member_requests_log after insert or update on public.member_requests for each row execute function app_private.log_member_requests();

create or replace function app_private.log_project_plans() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or row(new.seats, new.mode, new.state, new.ends_on) is distinct from row(old.seats, old.mode, old.state, old.ends_on) then
    perform app_private.log_people(new.project, null, null, 'places et règles du projet',
      jsonb_build_object('places', coalesce(new.seats::text, 'sans limite'), 'mode', case new.mode when 'free' then 'gère lui-même' else 'validé par l’équipe Atlas' end,
        'état', case new.state when 'active' then 'actif' when 'suspended' then 'suspendu' else 'terminé' end, 'fin', new.ends_on));
  end if;
  return null;
end $$;
drop trigger if exists project_plans_log on public.project_plans;
create trigger project_plans_log after insert or update on public.project_plans for each row execute function app_private.log_project_plans();

create or replace function app_private.log_profiles() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.active is distinct from old.active then perform app_private.log_people(null, new.id, new.email, case when new.active then 'compte débloqué' else 'compte bloqué' end, '{}'::jsonb); end if;
  if new.role is distinct from old.role then perform app_private.log_people(null, new.id, new.email, 'rôle général changé', jsonb_build_object('avant', old.role, 'après', new.role)); end if;
  if new.owner is distinct from old.owner then perform app_private.log_people(null, new.id, new.email, case when new.owner then 'devient créateur' else 'n’est plus créateur' end, '{}'::jsonb); end if;
  return null;
end $$;
drop trigger if exists profiles_log on public.profiles;
create trigger profiles_log after update on public.profiles for each row execute function app_private.log_profiles();
revoke execute on function app_private.log_memberships(), app_private.log_member_invites(), app_private.log_member_requests(), app_private.log_project_plans(), app_private.log_profiles() from public, anon, authenticated;

-- ---------- 4. Contrôle des gestes sur les personnes ----------
create or replace function app_private.member_check(p text, nrole text, nperms jsonb, target uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare c text; mp jsonb; k text; v jsonb;
begin
  if p is null or not exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and not d.deleted) then
    raise exception 'Projet introuvable' using errcode = '22023'; end if;
  if nperms is null or jsonb_typeof(nperms) <> 'object' then raise exception 'droits invalides' using errcode = '22023'; end if;
  perform app_private.need_mfa();
  if app_private.is_owner() then return; end if;
  if not app_private.project_open(p) then
    raise exception 'Projet suspendu ou terminé : les personnes ne changent plus. Contactez l’équipe Atlas' using errcode = '42501'; end if;
  if exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and (d.data -> 'locks' ->> 'acces') = 'true') then
    raise exception 'not allowed: people and access of this project are set by the app creators' using errcode = '42501'; end if;
  if target is not null and exists (select 1 from public.profiles t where t.id = target and (t.owner or t.role = 'admin')) then
    raise exception 'not allowed: only a creator changes a creator or global admin' using errcode = '42501'; end if;
  if target = (select auth.uid()) then raise exception 'not allowed: you cannot change your own access' using errcode = '42501'; end if;
  if target is not null and exists (select 1 from public.memberships m where m.user_id = target and m.project = p and m.role = 'admin') then
    raise exception 'Seule l’équipe Atlas change ou retire un admin de projet' using errcode = '42501'; end if;
  if app_private.is_admin_in(p) then
    if nrole = 'admin' and coalesce((select pl.mode from public.project_plans pl where pl.project = p), 'validate') = 'free' then
      raise exception 'Seule l’équipe Atlas nomme un admin de projet' using errcode = '42501'; end if;
    return;
  end if;
  c := app_private.my_comp_in(p);
  if c is null then raise exception 'not allowed: you do not manage people on this project' using errcode = '42501'; end if;
  if nrole <> 'inspector' or (nperms ->> 'ownSub') is distinct from c or coalesce(nperms ->> 'compAdmin', 'false') = 'true' then
    raise exception 'not allowed: outside your company rights' using errcode = '42501'; end if;
  if target is not null and not exists (select 1 from public.memberships m where m.user_id = target and m.project = p and m.perms ->> 'ownSub' = c)
     and exists (select 1 from public.memberships m where m.user_id = target and m.project = p) then
    raise exception 'not allowed: outside your company' using errcode = '42501'; end if;
  select m.perms into mp from public.memberships m where m.user_id = (select auth.uid()) and m.project = p;
  for k, v in select * from jsonb_each(nperms) loop
    if k in ('ownSub', 'compAdmin') then continue; end if;
    if app_private.perm_rank(v) > app_private.perm_rank(mp -> k) then raise exception 'not allowed: more rights than yours' using errcode = '42501'; end if;
    if v = '"view"'::jsonb and coalesce(mp ->> k, 'false') not in ('view', 'all') then raise exception 'not allowed: more rights than yours' using errcode = '42501'; end if;
  end loop;
end $$;

-- ajout effectif : un compte existant reçoit une invitation à accepter, une nouvelle personne une invitation avec code
create or replace function app_private.do_add(p text, e text, person text, nrole text, njob text, nperms jsonb, ncompany text, nmanager uuid, inviter uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid; ic text;
begin
  select id into u from public.profiles where lower(email) = e;
  if u is not null and exists (select 1 from public.memberships m where m.user_id = u and m.project = p and m.active) then
    update public.memberships set role = nrole, job = nullif(njob, ''), perms = coalesce(nperms, '{}'::jsonb), company = nullif(trim(coalesce(ncompany, '')), ''),
      manager = coalesce(nmanager, manager), updated_at = now() where user_id = u and project = p;
    return jsonb_build_object('account', true, 'id', u, 'member', true);
  end if;
  perform set_config('atlas.rpc', 'on', true);
  if u is null then
    select code into ic from public.invites where email = e;
    if not found then
      ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
      insert into public.invites (email, name, role, perms, projects, code, job, company)
      values (e, left(trim(coalesce(person, '')), 80), 'inspector', coalesce(nperms, '{}'::jsonb), array[p], ic, nullif(njob, ''), nullif(trim(coalesce(ncompany, '')), ''));
    else
      update public.invites set name = coalesce(nullif(left(trim(coalesce(person, '')), 80), ''), name),
        projects = (select array(select distinct x from unnest(coalesce(projects, '{}') || array[p]) x)) where email = e;
    end if;
  end if;
  insert into public.member_invites (email, project, role, job, perms, company, manager, invited_by)
  values (e, p, nrole, nullif(njob, ''), coalesce(nperms, '{}'::jsonb), nullif(trim(coalesce(ncompany, '')), ''), nmanager, inviter)
  on conflict (email, project) do update set role = excluded.role, job = excluded.job, perms = excluded.perms, company = excluded.company,
    manager = excluded.manager, invited_by = excluded.invited_by;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('account', u is not null, 'consent', u is not null, 'code', ic);
end $$;
revoke execute on function app_private.do_add(text, text, text, text, text, jsonb, text, uuid, uuid) from public, anon, authenticated;

create or replace function public.member_add(p text, mail text, person text, nrole text default 'inspector', njob text default null,
  nperms jsonb default '{}'::jsonb, ncompany text default null, nmanager uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, ''))); u uuid; c text; pl public.project_plans; rid uuid; known boolean;
begin
  if (select auth.uid()) is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if nrole not in ('admin', 'inspector') then raise exception 'Niveau inconnu' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  if nrole = 'inspector' and coalesce(trim(njob), '') = '' then raise exception 'Choisissez une fonction' using errcode = '22023'; end if;
  select id into u from public.profiles where lower(email) = e;
  perform app_private.member_check(p, nrole, coalesce(nperms, '{}'::jsonb), u);
  c := app_private.my_comp_in(p);
  if c is not null and not app_private.is_admin_in(p) and not app_private.is_owner() then
    select d.data ->> 'name' into ncompany from public.docs d where d.kind = 'sub' and d.id = c;
    nmanager := coalesce(nmanager, (select auth.uid()));
  end if;
  select * into pl from public.project_plans where project = p;
  -- places : quelqu'un qui occupe déjà une place sur ce projet (membre, invité, demande en cours) n'en prend pas une deuxième
  known := (u is not null and exists (select 1 from public.memberships m where m.user_id = u and m.project = p and m.active))
        or exists (select 1 from public.member_invites mi where mi.email = e and mi.project = p)
        or exists (select 1 from public.member_requests q where q.email = e and q.project = p and q.status = 'pending')
        or exists (select 1 from public.profiles pr where lower(pr.email) = e and (pr.owner or pr.role = 'admin'));
  if pl.seats is not null and not known and app_private.seats_used(p) + app_private.seats_pending(p) >= pl.seats then
    raise exception 'Plus de place sur ce projet (% sur %) : contactez l’équipe Atlas', app_private.seats_used(p) + app_private.seats_pending(p), pl.seats using errcode = 'P0001';
  end if;
  if not app_private.is_owner() and coalesce(pl.mode, 'validate') = 'validate' then
    insert into public.member_requests (project, email, name, role, job, perms, company, manager, requested_by)
    values (p, e, left(trim(coalesce(person, '')), 80), nrole, nullif(njob, ''), coalesce(nperms, '{}'::jsonb), nullif(trim(coalesce(ncompany, '')), ''), nmanager, (select auth.uid()))
    on conflict (project, email) where status = 'pending' do update set name = excluded.name, role = excluded.role, job = excluded.job, perms = excluded.perms,
      company = excluded.company, manager = excluded.manager, requested_by = excluded.requested_by, requested_at = now()
    returning id into rid;
    return jsonb_build_object('request', true, 'id', rid, 'account', u is not null);
  end if;
  return app_private.do_add(p, e, person, nrole, njob, nperms, ncompany, nmanager, (select auth.uid()));
end $$;

create or replace function public.member_set(p text, target uuid, nrole text default null, njob text default null, nperms jsonb default null,
  ncompany text default null, nmanager uuid default null, nactive boolean default null, clear_manager boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.memberships;
begin
  select * into m from public.memberships where user_id = target and project = p;
  if not found then raise exception 'Cette personne n’est pas sur ce projet' using errcode = '22023'; end if;
  perform app_private.member_check(p, coalesce(nrole, m.role), coalesce(nperms, m.perms), target);
  if not app_private.is_owner() and coalesce(nrole, m.role) = 'admin' and m.role <> 'admin' then
    raise exception 'Seule l’équipe Atlas nomme un admin de projet' using errcode = '42501'; end if;
  if not app_private.is_owner() and nactive is true and not m.active then
    raise exception 'Seule l’équipe Atlas remet une personne sur le projet' using errcode = '42501'; end if;
  if not app_private.is_owner() and exists (select 1 from public.docs d join public.profiles t on t.id = target where d.kind = 'project' and d.id = p
     and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(t.email)) and (coalesce(nrole, m.role) <> 'admin' or nactive is false) then
    raise exception 'not allowed: the project owner stays admin of the project' using errcode = '42501'; end if;
  update public.memberships set role = coalesce(nrole, role), job = case when njob is null then job else nullif(njob, '') end, perms = coalesce(nperms, perms),
    company = case when ncompany is null then company else nullif(trim(ncompany), '') end,
    manager = case when clear_manager then null else coalesce(nmanager, manager) end, active = coalesce(nactive, active), updated_at = now()
  where user_id = target and project = p;
end $$;

create or replace function public.member_remove(p text, target uuid default null, mail text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.memberships; e text := lower(trim(coalesce(mail, '')));
begin
  if target is not null then
    select * into m from public.memberships where user_id = target and project = p;
    if not found then return; end if;
    perform app_private.member_check(p, m.role, m.perms, target);
    if exists (select 1 from public.docs d join public.profiles t on t.id = target where d.kind = 'project' and d.id = p
       and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(t.email)) and not app_private.is_owner() then
      raise exception 'not allowed: the project owner stays on the project' using errcode = '42501'; end if;
    delete from public.memberships where user_id = target and project = p;
  elsif e <> '' then
    -- une demande en cours : le demandeur, un admin du projet ou un créateur l'annule
    if exists (select 1 from public.member_requests q where q.project = p and q.email = e and q.status = 'pending') then
      if not (app_private.is_owner() or app_private.is_admin_in(p)
              or exists (select 1 from public.member_requests q where q.project = p and q.email = e and q.status = 'pending' and q.requested_by = (select auth.uid()))) then
        raise exception 'not allowed' using errcode = '42501'; end if;
      update public.member_requests set status = 'cancelled', decided_by = (select auth.uid()), decided_at = now() where project = p and email = e and status = 'pending';
    end if;
    if exists (select 1 from public.member_invites where email = e and project = p) then
      perform app_private.member_check(p, coalesce((select role from public.member_invites where email = e and project = p), 'inspector'),
        coalesce((select perms from public.member_invites where email = e and project = p), '{}'::jsonb), null);
      if app_private.my_comp_in(p) is not null and not app_private.is_admin_in(p) and not app_private.is_owner()
         and not exists (select 1 from public.member_invites where email = e and project = p and perms ->> 'ownSub' = app_private.my_comp_in(p)) then
        raise exception 'not allowed: outside your company' using errcode = '42501'; end if;
      delete from public.member_invites where email = e and project = p;
      perform set_config('atlas.rpc', 'on', true);
      update public.invites set projects = array_remove(projects, p) where email = e;
      delete from public.invites i where i.email = e and not exists (select 1 from public.member_invites mi where mi.email = e);
      perform set_config('atlas.rpc', 'off', true);
    end if;
  end if;
end $$;

-- ---------- 5. Demandes : les créateurs décident ----------
create or replace function public.request_decide(rid uuid, accept boolean, why text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare q public.member_requests; pl public.project_plans; out jsonb := '{}'::jsonb;
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas' using errcode = '42501'; end if;
  perform app_private.need_mfa();
  select * into q from public.member_requests where id = rid for update;
  if not found or q.status <> 'pending' then raise exception 'Demande introuvable ou déjà traitée' using errcode = '22023'; end if;
  if accept then
    if not exists (select 1 from public.docs d where d.kind = 'project' and d.id = q.project and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
    select * into pl from public.project_plans where project = q.project;
    if pl.seats is not null and app_private.seats_used(q.project) >= pl.seats
       and not exists (select 1 from public.member_invites mi where mi.email = q.email and mi.project = q.project) then
      raise exception 'Plus de place sur ce projet (% sur %) : augmentez le nombre de places d’abord', app_private.seats_used(q.project), pl.seats using errcode = 'P0001'; end if;
    out := app_private.do_add(q.project, q.email, q.name, q.role, q.job, q.perms, q.company, q.manager, q.requested_by);
  end if;
  update public.member_requests set status = case when accept then 'approved' else 'refused' end, decided_by = (select auth.uid()), decided_at = now(),
    note = nullif(left(trim(coalesce(why, '')), 300), '') where id = rid;
  return out || jsonb_build_object('status', case when accept then 'approved' else 'refused' end, 'email', q.email, 'project', q.project);
end $$;

-- ---------- 6. Compte existant : la personne accepte ou refuse ----------
create or replace function public.my_invitations() returns table (project text, project_name text, role text, job text, company text, invited_by_name text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select mi.project, d.data ->> 'name', mi.role, mi.job, mi.company,
    case when ib.owner then 'Équipe Atlas' else coalesce(nullif(ib.name, ''), 'Un admin du projet') end, mi.created_at
  from public.member_invites mi
  join public.profiles me on me.id = (select auth.uid()) and me.active and lower(me.email) = mi.email
  join public.docs d on d.kind = 'project' and d.id = mi.project and not d.deleted
  left join public.profiles ib on ib.id = mi.invited_by
  order by mi.created_at;
$$;
create or replace function public.invite_answer(p text, accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare e text; mi public.member_invites;
begin
  select lower(email) into e from public.profiles where id = (select auth.uid()) and active;
  if e is null then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into mi from public.member_invites where email = e and project = p for update;
  if not found then raise exception 'Invitation introuvable ou retirée' using errcode = '22023'; end if;
  if accept then
    if not app_private.project_open(p) then raise exception 'Projet suspendu ou terminé' using errcode = '42501'; end if;
    perform set_config('atlas.why', 'acceptée', true);
    insert into public.memberships (user_id, project, role, job, perms, company, manager, active)
    values ((select auth.uid()), p, mi.role, mi.job, mi.perms, mi.company, mi.manager, true)
    on conflict (user_id, project) do update set role = excluded.role, job = excluded.job, perms = excluded.perms, company = excluded.company,
      manager = excluded.manager, active = true, updated_at = now();
  else
    perform set_config('atlas.why', 'refusée', true);
  end if;
  delete from public.member_invites where email = e and project = p;
  perform set_config('atlas.why', '', true);
end $$;

-- ---------- 7. Places et règles d'un projet (créateurs) ----------
create or replace function public.plan_set(p text, nseats integer default null, nmode text default null, nstate text default null,
  nends date default null, nnote text default null, clear_ends boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas' using errcode = '42501'; end if;
  perform app_private.need_mfa();
  if not exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
  if nseats is not null and nseats < 0 then raise exception 'Nombre de places invalide' using errcode = '22023'; end if;
  insert into public.project_plans (project) values (p) on conflict do nothing;
  update public.project_plans set
    seats = case when nseats is null then seats when nseats = 0 then null else nseats end,
    mode = coalesce(nmode, mode), state = coalesce(nstate, state),
    ends_on = case when clear_ends then null else coalesce(nends, ends_on) end,
    note = case when nnote is null then note else nullif(left(trim(nnote), 300), '') end,
    updated_by = (select auth.uid()), updated_at = now()
  where project = p;
end $$;
create or replace function public.project_usage(p text) returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app_private.is_owner() or app_private.member_of(p, null) then jsonb_build_object(
    'seats', pl.seats, 'used', app_private.seats_used(p), 'pending', app_private.seats_pending(p),
    'mode', coalesce(pl.mode, 'validate'), 'state', coalesce(pl.state, 'active'), 'ends_on', pl.ends_on, 'open', app_private.project_open(p)) end
  from (select 1) x left join public.project_plans pl on pl.project = p;
$$;

-- ---------- 8. Vue d'ensemble et journal ----------
create or replace function public.people_overview() returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not app_private.is_owner() then null else jsonb_build_object(
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', pr.id, 'email', pr.email, 'name', pr.name, 'active', pr.active, 'owner', pr.owner,
        'global', pr.role = 'admin', 'last', u.last_sign_in_at, 'created', pr.created_at,
        'mfa', exists (select 1 from auth.mfa_factors f where f.user_id = pr.id and f.status = 'verified'),
        'projects', coalesce((select jsonb_agg(jsonb_build_object('p', m.project, 'role', m.role, 'job', m.job, 'company', m.company, 'active', m.active) order by m.project)
                              from public.memberships m where m.user_id = pr.id), '[]'::jsonb)) order by lower(coalesce(pr.name, pr.email)))
      from public.profiles pr left join auth.users u on u.id = pr.id), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('email', mi.email, 'name', coalesce(i.name, pp.name), 'p', mi.project, 'role', mi.role, 'job', mi.job,
        'company', mi.company, 'account', pp.id is not null, 'at', mi.created_at, 'code', i.code) order by mi.created_at)
      from public.member_invites mi left join public.invites i on i.email = mi.email left join public.profiles pp on lower(pp.email) = mi.email), '[]'::jsonb),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'p', q.project, 'email', q.email, 'name', q.name, 'role', q.role, 'job', q.job,
        'company', q.company, 'byName', coalesce(b.name, 'Inconnu'), 'at', q.requested_at,
        'account', exists (select 1 from public.profiles x where lower(x.email) = q.email)) order by q.requested_at)
      from public.member_requests q left join public.profiles b on b.id = q.requested_by where q.status = 'pending'), '[]'::jsonb),
    'projects', coalesce((select jsonb_agg(jsonb_build_object('p', d.id, 'name', d.data ->> 'name', 'ownerEmail', nullif(d.data ->> 'projOwnerEmail', ''),
        'archived', coalesce((d.data ->> 'archived')::boolean, false), 'seats', pl.seats, 'used', app_private.seats_used(d.id),
        'pending', app_private.seats_pending(d.id), 'mode', coalesce(pl.mode, 'validate'), 'state', coalesce(pl.state, 'active'),
        'ends_on', pl.ends_on, 'note', pl.note, 'open', app_private.project_open(d.id)) order by lower(d.data ->> 'name'))
      from public.docs d left join public.project_plans pl on pl.project = d.id where d.kind = 'project' and not d.deleted), '[]'::jsonb)) end;
$$;
create or replace function public.people_log_list(p text default null, lim integer default 500)
returns table (at timestamptz, project text, project_name text, actor_name text, email text, target_name text, action text, detail jsonb)
language sql stable security definer set search_path = '' as $$
  select l.at, l.project, d.data ->> 'name',
    case when l.actor is null then 'Atlas (automatique)' when a.owner and not app_private.is_owner() then 'Équipe Atlas'
         else coalesce(nullif(a.name, ''), split_part(a.email, '@', 1), 'Compte supprimé') end,
    case when t.owner and not app_private.is_owner() then null else l.email end,
    case when t.owner and not app_private.is_owner() then 'Équipe Atlas' else t.name end, l.action, l.detail
  from public.people_log l
  left join public.profiles a on a.id = l.actor left join public.profiles t on t.id = l.target
  left join public.docs d on d.kind = 'project' and d.id = l.project
  where (p is null or l.project = p) and (app_private.is_owner() or (p is not null and app_private.is_admin_in(p)))
  order by l.at desc limit least(greatest(coalesce(lim, 500), 1), 5000);
$$;

-- équipe d'un projet : + comptes existants à accepter, + demandes en attente
drop function if exists public.team_of(text);
create or replace function public.team_of(p text) returns table (id uuid, email text, name text, role text, perms jsonb, job text, company text,
  manager uuid, active boolean, owner boolean, account_active boolean, pending boolean, code text, created_at timestamptz, projects text[], global boolean,
  state text, request uuid)
language sql stable security definer set search_path = '' as $$
  select pr.id, pr.email, pr.name, m.role, m.perms, m.job, m.company, m.manager, m.active, pr.owner, pr.active, false, null::text, m.created_at, pr.projects,
    pr.role = 'admin', 'member', null::uuid
  from public.memberships m join public.profiles pr on pr.id = m.user_id
  where m.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and m.perms ->> 'ownSub' = app_private.my_comp_in(p)) or m.user_id = (select auth.uid()))
    and (not pr.owner or app_private.is_owner() or app_private.g_admin() or m.user_id = (select auth.uid()) or app_private.is_admin_in(p))
  union all
  select null::uuid, mi.email, coalesce(i.name, pp.name), mi.role, mi.perms, mi.job, mi.company, mi.manager, true, false, true, true, i.code, mi.created_at,
    array(select x.project from public.member_invites x where x.email = mi.email), false, case when pp.id is null then 'invite' else 'consent' end, null::uuid
  from public.member_invites mi left join public.invites i on i.email = mi.email left join public.profiles pp on lower(pp.email) = mi.email
  where mi.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(p)))
  union all
  select null::uuid, q.email, q.name, q.role, q.perms, q.job, q.company, q.manager, true, false, true, true, null::text, q.requested_at,
    array[]::text[], false, 'request', q.id
  from public.member_requests q
  where q.project = p and q.status = 'pending' and app_private.can_project(p)
    and (app_private.is_admin_in(p) or q.requested_by = (select auth.uid()))
  order by 3;
$$;

-- ---------- 9. Comptes : créateurs seulement, avec double authentification ----------
create or replace function app_private.set_access(target uuid, allowed boolean) returns void language plpgsql security definer set search_path = 'public' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas : demandez-lui de bloquer ce compte, ou retirez la personne de votre projet'; end if;
  perform app_private.need_mfa();
  if target = (select auth.uid()) then raise exception 'impossible de bloquer son propre compte'; end if;
  perform set_config('atlas.rpc', 'on', true);
  update public.profiles set active = allowed where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  perform set_config('atlas.rpc', 'off', true);
  update auth.users set banned_until = case when allowed then null else 'infinity'::timestamptz end, updated_at = now() where id = target;
  if not allowed then delete from auth.refresh_tokens where user_id = target::text; delete from auth.sessions where user_id = target; end if;
end $$;
create or replace function app_private.set_password(target uuid, new_password text) returns void language plpgsql security definer set search_path = 'public' as $$
begin
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Changer mon mot de passe'; end if;
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas : demandez-lui un mot de passe provisoire'; end if;
  perform app_private.need_mfa();
  if length(coalesce(new_password, '')) < 8 then raise exception 'mot de passe trop court'; end if;
  update auth.users set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')), updated_at = now() where id = target;
  if not found then raise exception 'compte introuvable'; end if;
  delete from auth.sessions where user_id = target;
  perform app_private.log_people(null, target, null, 'mot de passe provisoire donné', '{}'::jsonb);
end $$;
create or replace function app_private.reset_mfa(target uuid) returns void language plpgsql security definer set search_path = 'public' as $$
begin
  if target = (select auth.uid()) then raise exception 'pour votre compte : Réglages → Double authentification'; end if;
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas'; end if;
  perform app_private.need_mfa();
  if not exists (select 1 from auth.users where id = target) then raise exception 'compte introuvable'; end if;
  delete from auth.mfa_factors where user_id = target;
  delete from auth.sessions where user_id = target;
  perform app_private.log_people(null, target, null, 'double authentification remise à zéro', '{}'::jsonb);
end $$;
create or replace function app_private.delete_user(target uuid) returns void language plpgsql security definer set search_path = 'public' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas'; end if;
  perform app_private.need_mfa();
  if target = auth.uid() then raise exception 'impossible de supprimer son propre compte'; end if;
  perform app_private.log_people(null, target, null, 'compte supprimé', '{}'::jsonb);
  update public.docs set owner = auth.uid(), data = data || jsonb_build_object('formerOwner', 'compte supprimé', 'formerOwnerAt', now()), updated_at = now() where owner = target;
  update public.profiles set manager = null where manager = target;
  delete from public.invites where email = (select email from auth.users where id = target);
  delete from auth.users where id = target;
end $$;

-- ---------- 10. Projet suspendu ou terminé : lecture seule (sauf créateurs) ----------
create or replace function app_private.guard_project_open() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.project is null or (select auth.uid()) is null or app_private.project_open(new.project) or app_private.is_owner() then return new; end if;
  raise exception 'Projet suspendu ou terminé : lecture seule. Contactez l’équipe Atlas' using errcode = '42501';
end $$;
drop trigger if exists docs_project_open on public.docs;
create trigger docs_project_open before insert or update on public.docs for each row execute function app_private.guard_project_open();
revoke execute on function app_private.guard_project_open() from public, anon, authenticated;

-- ---------- 11. Lien de création : places, mode et date de fin passent au projet ----------
do $mig$
declare d text;
begin
  select pg_get_functiondef('public.claim_link(text, text, text, text, text, text)'::regprocedure) into d;
  if position('update public.project_links set used_at = now()' in d) = 0 then raise exception 'claim_link : repère introuvable'; end if;
  execute replace(d, 'update public.project_links set used_at = now()',
    'insert into public.project_plans (project, seats, mode, ends_on, updated_by) values (pid, l.seats, coalesce(l.people_mode, ''validate''), l.ends_on, l.created_by) on conflict (project) do update set seats = excluded.seats, mode = excluded.mode, ends_on = excluded.ends_on; update public.project_links set used_at = now()');
end $mig$;
-- un projet créé dans l'app par un créateur reçoit aussi ses règles (validation, sans limite)
create or replace function app_private.project_plan_default() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.project_plans (project, updated_by) values (new.id, (select auth.uid())) on conflict do nothing;
  return null;
end $$;
drop trigger if exists docs_project_plan on public.docs;
create trigger docs_project_plan after insert on public.docs for each row when (new.kind = 'project') execute function app_private.project_plan_default();
revoke execute on function app_private.project_plan_default() from public, anon, authenticated;

-- ---------- 12. Droits d'appel ----------
revoke all on function public.request_decide(uuid, boolean, text), public.my_invitations(), public.invite_answer(text, boolean), public.plan_set(text, integer, text, text, date, text, boolean),
  public.project_usage(text), public.people_overview(), public.people_log_list(text, integer), public.team_of(text) from public, anon;
grant execute on function public.request_decide(uuid, boolean, text), public.my_invitations(), public.invite_answer(text, boolean), public.plan_set(text, integer, text, text, date, text, boolean),
  public.project_usage(text), public.people_overview(), public.people_log_list(text, integer), public.team_of(text) to authenticated;
revoke all on function public.member_add(text, text, text, text, text, jsonb, text, uuid), public.member_set(text, uuid, text, text, jsonb, text, uuid, boolean, boolean),
  public.member_remove(text, uuid, text) from public, anon;
grant execute on function public.member_add(text, text, text, text, text, jsonb, text, uuid), public.member_set(text, uuid, text, text, jsonb, text, uuid, boolean, boolean),
  public.member_remove(text, uuid, text) to authenticated;

-- ---------- 13. Remise d'un projet à un compte existant : la personne accepte (sauf si elle est déjà dans l'équipe) ----------
do $mig$
declare d text; a text := 'insert into public.memberships (user_id, project, role, job) values (pr.id, pid, ''admin'', coalesce(pr.job, ''pm'')) on conflict (user_id, project) do update set role = ''admin'', active = true, updated_at = now();';
  r text := 'return jsonb_build_object(''email'', e, ''code'', ic, ''account'', pr.id is not null);';
begin
  select pg_get_functiondef('public.hand_over(text, text, text)'::regprocedure) into d;
  d := regexp_replace(d, '\s+', ' ', 'g');
  if position(a in d) = 0 or position(r in d) = 0 then raise exception 'hand_over : repère introuvable'; end if;
  d := replace(d, a, 'if exists (select 1 from public.memberships m where m.user_id = pr.id and m.project = pid and m.active) then update public.memberships set role = ''admin'', updated_at = now() where user_id = pr.id and project = pid; else insert into public.member_invites (email, project, role, job, invited_by) values (e, pid, ''admin'', coalesce(pr.job, ''pm''), (select auth.uid())) on conflict (email, project) do update set role = ''admin'', invited_by = excluded.invited_by; end if;');
  d := replace(d, r, 'return jsonb_build_object(''email'', e, ''code'', ic, ''account'', pr.id is not null, ''consent'', pr.id is not null and exists (select 1 from public.member_invites mi where mi.email = e and mi.project = pid));');
  execute d;
end $mig$;
