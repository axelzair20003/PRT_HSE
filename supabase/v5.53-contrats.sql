-- v5.53 : contrat de chaque projet (équipe Atlas seulement). Règle simple : « payé jusqu'au ».
-- Le lendemain de cette date (heure belge), le projet passe en lecture seule, sans délai. Il se rouvre dès qu'un paiement prolonge la date.
-- Rien ici n'est lisible par un utilisateur : tables sans politique RLS, accès uniquement par les fonctions réservées aux créateurs.
-- Lecture seule : données gardées, consultables et exportables, jamais supprimées.

create table if not exists public.project_billing (
  project text primary key,
  payer_company text, payer_name text, payer_email text,
  amount numeric(12,2) check (amount is null or (amount >= 0 and amount <= 10000000)),
  period text not null default 'month' check (period in ('month', 'once', 'tbd')),
  training_sessions int not null default 0 check (training_sessions between 0 and 100),
  setup boolean not null default false,
  included text, note text,
  starts_on date, paid_until date,
  updated_by uuid, updated_at timestamptz not null default now()
);
create table if not exists public.project_billing_log (
  id bigint generated always as identity primary key,
  project text not null, at timestamptz not null default now(), actor uuid,
  action text not null, detail jsonb not null default '{}'
);
create index if not exists project_billing_log_project on public.project_billing_log (project, at desc);
alter table public.project_billing enable row level security;
alter table public.project_billing_log enable row level security;
revoke all on public.project_billing, public.project_billing_log from anon, authenticated;

-- la date du jour en Belgique (le projet s'arrête à minuit, heure belge)
create or replace function app_private.today_be() returns date
language sql stable set search_path to '' as $$ select (now() at time zone 'Europe/Brussels')::date $$;

create or replace function app_private.billing_log(p text, act text, det jsonb default '{}') returns void
language sql security definer set search_path to '' as $$
  insert into public.project_billing_log (project, actor, action, detail) values (p, (select auth.uid()), act, coalesce(det, '{}'));
$$;

create or replace function app_private.billing_check(p text) returns void
language plpgsql stable security definer set search_path to '' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas' using errcode = '42501'; end if;
  if not exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
end $$;

create or replace function app_private.billing_json(b public.project_billing) returns jsonb
language sql stable security definer set search_path to '' as $$
  select to_jsonb(b) - 'updated_by' || jsonb_build_object(
    'closed', coalesce(b.paid_until < app_private.today_be(), false),
    'days_left', case when b.paid_until is not null then b.paid_until - app_private.today_be() end);
$$;

create or replace function public.billing_get(p text) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare b public.project_billing;
begin
  perform app_private.billing_check(p);
  select * into b from public.project_billing where project = p;
  return (case when b.project is null then jsonb_build_object('project', p, 'period', 'month', 'training_sessions', 0, 'setup', false, 'closed', false)
    else app_private.billing_json(b) end)
    || jsonb_build_object('exists', b.project is not null, 'log', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'action', l.action, 'detail', l.detail, 'by', coalesce(pr.name, pr.email, '—')) order by l.at desc, l.id desc), '[]')
      from (select * from public.project_billing_log where project = p order by at desc, id desc limit 100) l left join public.profiles pr on pr.id = l.actor));
end $$;

create or replace function public.billing_overview() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(app_private.billing_json(b)), '[]') from public.project_billing b);
end $$;

create or replace function public.billing_set(p text, j jsonb) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare old jsonb; neu jsonb; diff jsonb := '{}'; k text; mail text := nullif(lower(trim(j ->> 'payer_email')), '');
begin
  perform app_private.billing_check(p); perform app_private.need_mfa();
  if mail is not null and mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail du payeur invalide' using errcode = '22023'; end if;
  if (j ->> 'amount') is not null and (j ->> 'amount') !~ '^\d{1,8}(\.\d{1,2})?$' then raise exception 'Montant invalide' using errcode = '22023'; end if;
  select to_jsonb(b) into old from public.project_billing b where project = p;
  insert into public.project_billing (project) values (p) on conflict do nothing;
  update public.project_billing set
    payer_company = nullif(left(trim(j ->> 'payer_company'), 120), ''), payer_name = nullif(left(trim(j ->> 'payer_name'), 80), ''), payer_email = mail,
    amount = (j ->> 'amount')::numeric, period = coalesce(nullif(j ->> 'period', ''), 'month'),
    training_sessions = coalesce((j ->> 'training_sessions')::int, 0), setup = coalesce((j ->> 'setup')::boolean, false),
    included = nullif(left(trim(j ->> 'included'), 300), ''), note = nullif(left(trim(j ->> 'note'), 500), ''),
    starts_on = nullif(j ->> 'starts_on', '')::date, paid_until = nullif(j ->> 'paid_until', '')::date,
    updated_by = (select auth.uid()), updated_at = now()
  where project = p;
  select to_jsonb(b) into neu from public.project_billing b where project = p;
  foreach k in array array['payer_company', 'payer_name', 'payer_email', 'amount', 'period', 'training_sessions', 'setup', 'included', 'note', 'starts_on', 'paid_until'] loop
    if (old -> k) is distinct from (neu -> k) and not (old is null and coalesce(neu ->> k, '') in ('', '0', 'false', 'month')) then
      diff := diff || jsonb_build_object(k, jsonb_build_array(old -> k, neu -> k));
    end if;
  end loop;
  if diff <> '{}' then perform app_private.billing_log(p, case when old is null then 'Contrat créé' else 'Contrat modifié' end, diff); end if;
  return public.billing_get(p);
end $$;

-- paiement reçu (virement, etc.) : le projet est payé jusqu'à la date choisie, et rouvert tout de suite si elle est dans le futur
create or replace function public.billing_paid(p text, amt numeric, until date) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare b public.project_billing;
begin
  perform app_private.billing_check(p); perform app_private.need_mfa();
  select * into b from public.project_billing where project = p for update;
  if b.project is null then raise exception 'Enregistrez d’abord le contrat' using errcode = '22023'; end if;
  if until is null then raise exception 'Indiquez jusqu’à quand le projet est payé' using errcode = '22023'; end if;
  if amt is not null and (amt < 0 or amt > 10000000) then raise exception 'Montant invalide' using errcode = '22023'; end if;
  update public.project_billing set paid_until = until, updated_by = (select auth.uid()), updated_at = now() where project = p;
  perform app_private.billing_log(p, 'Paiement reçu', jsonb_build_object('amount', coalesce(amt, b.amount), 'paid_until', jsonb_build_array(b.paid_until, until)));
  return public.billing_get(p);
end $$;

-- un projet non payé est fermé (lecture seule), exactement comme un projet suspendu ou terminé
create or replace function app_private.project_open(p text) returns boolean
language sql stable security definer set search_path to '' as $$
  select not exists (select 1 from public.project_plans pl where pl.project = p and (pl.state <> 'active' or pl.ends_on < current_date))
     and not exists (select 1 from public.project_billing b where b.project = p and b.paid_until < app_private.today_be());
$$;

-- information des admins du projet (sans montant) : fin de la période payée, dans les 7 jours ou dépassée
create or replace function public.project_usage(p text) returns jsonb
language sql stable security definer set search_path to '' as $$
  select case when app_private.is_owner() or app_private.member_of(p, null) then jsonb_build_object(
    'seats', pl.seats, 'used', app_private.seats_used(p), 'pending', app_private.seats_pending(p),
    'mode', coalesce(pl.mode, 'validate'), 'state', coalesce(pl.state, 'active'), 'ends_on', pl.ends_on, 'open', app_private.project_open(p),
    'to_send', case when app_private.is_owner() or app_private.is_admin_in(p) then (select count(*) from public.member_invites mi
        where mi.project = p and mi.sent_at is null and not exists (select 1 from public.profiles x where lower(x.email) = mi.email)) else 0 end,
    'note', case when app_private.is_owner() then pl.note end,
    'pay', case when app_private.admin_of(p, (select auth.uid())) then (select jsonb_build_object('until', b.paid_until, 'closed', b.paid_until < app_private.today_be())
      from public.project_billing b where b.project = p and b.paid_until <= app_private.today_be() + 7) end) end
  from (select 1) x left join public.project_plans pl on pl.project = p;
$$;

revoke all on function app_private.billing_log(text, text, jsonb), app_private.billing_check(text), app_private.billing_json(public.project_billing) from public, anon, authenticated;
revoke all on function public.billing_get(text), public.billing_overview(), public.billing_set(text, jsonb), public.billing_paid(text, numeric, date) from public, anon;
grant execute on function public.billing_get(text), public.billing_overview(), public.billing_set(text, jsonb), public.billing_paid(text, numeric, date) to authenticated;

-- sauvegardes : les contrats en font partie
create or replace function app_private.backup_tables() returns text[]
language sql immutable set search_path to '' as $$
  select array['profiles', 'project_plans', 'docs', 'memberships', 'invites', 'member_invites', 'member_requests', 'project_links', 'people_log', 'project_billing', 'project_billing_log'] $$;
