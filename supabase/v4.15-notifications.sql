-- =====================================================================
-- Audit HSE v4.15 — notifications sur le téléphone (Web Push, iPhone avec l'app installée sur l'écran d'accueil)
-- Réglages (adresse de la fonction, clés VAPID, secret) dans app_private.settings, lus par le déclencheur et par la fonction « notify ».
--   • push_subs : un abonnement par téléphone, chacun ne voit et ne gère que les siens
--   • un déclencheur sur docs envoie à la fonction « notify » les changements utiles
--     (incident déclaré / grave, permis-RAMS à approuver ou décidés, action assignée / à vérifier / refusée, metrics)
-- =====================================================================
create extension if not exists pg_net;

create table if not exists public.push_subs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  ua         text,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
drop policy if exists "push: les miens" on public.push_subs;
create policy "push: les miens" on public.push_subs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and (select app_private.is_active()));

-- adresse et secret de la fonction (lus par le déclencheur ; jamais visibles des utilisateurs)
create table if not exists app_private.settings (key text primary key, value text not null);
revoke all on app_private.settings from public, anon, authenticated;

create or replace function app_private.notify_docs() returns trigger
language plpgsql security definer set search_path = public as $$
declare url text; secret text; o jsonb := coalesce(old.data, '{}'::jsonb); n jsonb := new.data;
begin
  if new.kind not in ('incident', 'permit', 'rams', 'action', 'metric') or new.deleted then return new; end if;
  if tg_op = 'UPDATE' and (n ->> 'status') is not distinct from (o ->> 'status') and (n ->> 'stage') is not distinct from (o ->> 'stage')
     and (n ->> 'approver') is not distinct from (o ->> 'approver') and (n ->> 'assignee') is not distinct from (o ->> 'assignee')
     and (n ->> 'verifier') is not distinct from (o ->> 'verifier') and (n ->> 'validator') is not distinct from (o ->> 'validator') then
    return new;
  end if;
  select value into url from app_private.settings where key = 'notify_url';
  select value into secret from app_private.settings where key = 'notify_secret';
  if url is null then return new; end if;
  perform net.http_post(url := url, headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', secret),
    body := jsonb_build_object('op', tg_op, 'kind', new.kind, 'id', new.id, 'project', new.project, 'owner', new.owner, 'by', auth.uid(),
      'old', o - 'photos' - 'signatures' - 'checks' - 'log' - 'history', 'new', n - 'photos' - 'signatures' - 'checks' - 'log' - 'history'));
  return new;
exception when others then return new; -- une notification ratée ne bloque jamais l'enregistrement
end;
$$;
drop trigger if exists docs_notify on public.docs;
create trigger docs_notify after insert or update on public.docs for each row execute function app_private.notify_docs();

-- lecture des réglages par la fonction « notify » (rôle service uniquement)
create or replace function public.notify_config() returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from app_private.settings where key in ('vapid_public', 'vapid_private', 'notify_secret');
$$;
revoke all on function public.notify_config() from public, anon, authenticated;
grant execute on function public.notify_config() to service_role;

-- index des supérieurs directs (conseil Supabase)
create index if not exists profiles_manager_idx on public.profiles (manager);
create index if not exists invites_manager_idx on public.invites (manager);

-- à remplir une fois (remplacer les valeurs) :
-- insert into app_private.settings values ('notify_url', 'https://<ref>.supabase.co/functions/v1/notify'), ('notify_secret', '<secret>'), ('vapid_public', '<clé publique>'), ('vapid_private', '<clé privée>')
--   on conflict (key) do update set value = excluded.value;
