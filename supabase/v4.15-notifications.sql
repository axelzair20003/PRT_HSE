-- =====================================================================
-- Audit HSE v4.15 — notifications sur le téléphone (Web Push, iPhone avec l'app installée sur l'écran d'accueil)
-- À appliquer APRÈS le déploiement de la fonction « notify » et de ses secrets (VAPID_PUBLIC, VAPID_PRIVATE, NOTIFY_SECRET).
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

-- à remplir une fois (remplacer les valeurs) :
-- insert into app_private.settings values ('notify_url', 'https://<ref>.supabase.co/functions/v1/notify'), ('notify_secret', '<NOTIFY_SECRET>')
--   on conflict (key) do update set value = excluded.value;
