-- v5.45 : un seul réglage « Ajout des personnes » (3 choix), notifications des demandes et décisions, suivi des liens à envoyer.
--  • mode : 'free' (le projet ajoute lui-même, dans la limite des places) / 'validate' (l'équipe Atlas valide) / 'atlas' (l'équipe Atlas seule) ;
--    'atlas' et le verrou « Personnes et accès » sont la même chose : ils restent synchronisés dans les deux sens ;
--  • notifications téléphone : nouvelle demande → équipe Atlas ; décision → demandeur ; projet proposé à un compte existant → la personne ;
--  • invitation « à envoyer » tant que personne n'a partagé le lien (sent_at).

-- ---------- 1. Trois choix ----------
alter table public.project_plans drop constraint if exists project_plans_mode_check;
alter table public.project_plans add constraint project_plans_mode_check check (mode in ('validate', 'free', 'atlas'));
alter table public.project_links drop constraint if exists project_links_people_mode_check;
alter table public.project_links add constraint project_links_people_mode_check check (people_mode in ('validate', 'free', 'atlas'));
update public.project_plans pl set mode = 'atlas'
from public.docs d where d.kind = 'project' and d.id = pl.project and (d.data -> 'locks' ->> 'acces') = 'true';

-- mode → verrou
create or replace function app_private.plan_to_lock() returns trigger language plpgsql security definer set search_path = '' as $$
declare want boolean := new.mode = 'atlas'; prev text := current_setting('atlas.rpc', true);
begin
  if tg_op = 'UPDATE' and new.mode is not distinct from old.mode then return null; end if;
  if exists (select 1 from public.docs d where d.kind = 'project' and d.id = new.project and coalesce((d.data -> 'locks' ->> 'acces') = 'true', false) is distinct from want) then
    perform set_config('atlas.rpc', 'on', true);
    update public.docs set data = jsonb_set(data, '{locks}', coalesce(data -> 'locks', '{}'::jsonb) || jsonb_build_object('acces', want)), updated_at = now()
    where kind = 'project' and id = new.project;
    perform set_config('atlas.rpc', coalesce(prev, 'off'), true);
  end if;
  return null;
end $$;
drop trigger if exists project_plans_lock on public.project_plans;
create trigger project_plans_lock after insert or update of mode on public.project_plans for each row execute function app_private.plan_to_lock();
-- verrou → mode (un créateur qui coche ou décoche le verrou dans la configuration)
create or replace function app_private.lock_to_plan() returns trigger language plpgsql security definer set search_path = '' as $$
declare was boolean := coalesce((old.data -> 'locks' ->> 'acces') = 'true', false); now_ boolean := coalesce((new.data -> 'locks' ->> 'acces') = 'true', false);
begin
  if was = now_ or current_setting('atlas.rpc', true) = 'on' then return null; end if;
  update public.project_plans set mode = case when now_ then 'atlas' when mode = 'atlas' then 'validate' else mode end, updated_at = now() where project = new.id;
  return null;
end $$;
drop trigger if exists docs_lock_to_plan on public.docs;
create trigger docs_lock_to_plan after update on public.docs for each row when (new.kind = 'project') execute function app_private.lock_to_plan();
revoke execute on function app_private.plan_to_lock(), app_private.lock_to_plan() from public, anon, authenticated;

-- le contrôle des gestes : 'atlas' = personne d'autre que l'équipe Atlas
do $mig$
declare d text; a text := 'if exists (select 1 from public.docs d where d.kind = ''project'' and d.id = p and (d.data -> ''locks'' ->> ''acces'') = ''true'') then';
begin
  select pg_get_functiondef('app_private.member_check(text, text, jsonb, uuid)'::regprocedure) into d;
  if position(a in d) = 0 then raise exception 'member_check : repère introuvable'; end if;
  execute replace(d, a, 'if exists (select 1 from public.docs d where d.kind = ''project'' and d.id = p and (d.data -> ''locks'' ->> ''acces'') = ''true'') or exists (select 1 from public.project_plans pl where pl.project = p and pl.mode = ''atlas'') then');
end $mig$;

-- ---------- 2. Liens à envoyer ----------
alter table public.member_invites add column if not exists sent_at timestamptz;
update public.member_invites set sent_at = created_at where sent_at is null; -- les invitations d'avant : supposées envoyées
create or replace function public.invite_mark_sent(p text, mail text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not (app_private.is_owner() or app_private.is_admin_in(p)
          or exists (select 1 from public.member_invites mi where mi.project = p and mi.email = lower(trim(mail))
                     and app_private.my_comp_in(p) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(p))) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  update public.member_invites set sent_at = coalesce(sent_at, now()) where project = p and email = lower(trim(mail));
end $$;
revoke all on function public.invite_mark_sent(text, text) from public, anon; grant execute on function public.invite_mark_sent(text, text) to authenticated;

create or replace function public.project_usage(p text) returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app_private.is_owner() or app_private.member_of(p, null) then jsonb_build_object(
    'seats', pl.seats, 'used', app_private.seats_used(p), 'pending', app_private.seats_pending(p),
    'mode', coalesce(pl.mode, 'validate'), 'state', coalesce(pl.state, 'active'), 'ends_on', pl.ends_on, 'open', app_private.project_open(p),
    'to_send', case when app_private.is_owner() or app_private.is_admin_in(p) then (select count(*) from public.member_invites mi
        where mi.project = p and mi.sent_at is null and not exists (select 1 from public.profiles x where lower(x.email) = mi.email)) else 0 end,
    'note', case when app_private.is_owner() then pl.note end) end
  from (select 1) x left join public.project_plans pl on pl.project = p;
$$;

drop function if exists public.team_of(text);
create or replace function public.team_of(p text) returns table (id uuid, email text, name text, role text, perms jsonb, job text, company text,
  manager uuid, active boolean, owner boolean, account_active boolean, pending boolean, code text, created_at timestamptz, projects text[], global boolean,
  state text, request uuid, sent boolean)
language sql stable security definer set search_path = '' as $$
  select pr.id, pr.email, pr.name, m.role, m.perms, m.job, m.company, m.manager, m.active, pr.owner, pr.active, false, null::text, m.created_at, pr.projects,
    pr.role = 'admin', 'member', null::uuid, true
  from public.memberships m join public.profiles pr on pr.id = m.user_id
  where m.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and m.perms ->> 'ownSub' = app_private.my_comp_in(p)) or m.user_id = (select auth.uid()))
    and (not pr.owner or app_private.is_owner() or app_private.g_admin() or m.user_id = (select auth.uid()) or app_private.is_admin_in(p))
  union all
  select null::uuid, mi.email, coalesce(i.name, pp.name), mi.role, mi.perms, mi.job, mi.company, mi.manager, true, false, true, true, i.code, mi.created_at,
    array(select x.project from public.member_invites x where x.email = mi.email), false, case when pp.id is null then 'invite' else 'consent' end, null::uuid, mi.sent_at is not null
  from public.member_invites mi left join public.invites i on i.email = mi.email left join public.profiles pp on lower(pp.email) = mi.email
  where mi.project = p and app_private.can_project(p)
    and (app_private.is_admin_in(p) or (app_private.my_comp_in(p) is not null and mi.perms ->> 'ownSub' = app_private.my_comp_in(p)))
  union all
  select null::uuid, q.email, q.name, q.role, q.perms, q.job, q.company, q.manager, true, false, true, true, null::text, q.requested_at,
    array[]::text[], false, 'request', q.id, false
  from public.member_requests q
  where q.project = p and q.status = 'pending' and app_private.can_project(p)
    and (app_private.is_admin_in(p) or q.requested_by = (select auth.uid()))
  order by 3;
$$;
revoke all on function public.team_of(text) from public, anon; grant execute on function public.team_of(text) to authenticated;

-- vue des créateurs : + « à envoyer »
do $mig$
declare d text; a text := '''account'', pp.id is not null, ''at'', mi.created_at, ''code'', i.code)';
begin
  select pg_get_functiondef('public.people_overview()'::regprocedure) into d;
  if position(a in d) = 0 then raise exception 'people_overview : repère introuvable'; end if;
  execute replace(d, a, '''account'', pp.id is not null, ''at'', mi.created_at, ''code'', i.code, ''sent'', mi.sent_at is not null)');
end $mig$;

-- ---------- 3. Notifications téléphone des personnes ----------
create or replace function app_private.notify_people() returns trigger language plpgsql security definer set search_path = '' as $$
declare url text; secret text; body jsonb;
begin
  if tg_table_name = 'member_requests' then
    if tg_op = 'INSERT' and new.status = 'pending' then body := jsonb_build_object('op', 'people', 'ev', 'request', 'project', new.project, 'by', (select auth.uid()));
    elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('approved', 'refused') then
      body := jsonb_build_object('op', 'people', 'ev', new.status, 'project', new.project, 'to', new.requested_by, 'by', (select auth.uid()),
        'account', exists (select 1 from public.profiles x where lower(x.email) = new.email));
    else return null; end if;
  elsif tg_table_name = 'member_invites' and tg_op = 'INSERT' then
    if not exists (select 1 from public.profiles x where lower(x.email) = new.email) then return null; end if;
    body := jsonb_build_object('op', 'people', 'ev', 'invited', 'project', new.project, 'to', (select x.id from public.profiles x where lower(x.email) = new.email), 'by', (select auth.uid()));
  else return null; end if;
  select value into url from app_private.settings where key = 'notify_url';
  select value into secret from app_private.settings where key = 'notify_secret';
  if url is null then return null; end if;
  perform net.http_post(url := url, headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', secret), body := body);
  return null;
exception when others then return null; -- une notification ratée ne bloque jamais rien
end $$;
drop trigger if exists member_requests_notify on public.member_requests;
create trigger member_requests_notify after insert or update on public.member_requests for each row execute function app_private.notify_people();
drop trigger if exists member_invites_notify on public.member_invites;
create trigger member_invites_notify after insert on public.member_invites for each row execute function app_private.notify_people();
revoke execute on function app_private.notify_people() from public, anon, authenticated;
