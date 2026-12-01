-- v4.34 : choix des notifications par téléphone + rappel quotidien des actions en retard (7h30)
alter table public.push_subs add column if not exists prefs jsonb not null default '{}'::jsonb;
create extension if not exists pg_cron;
-- app_private.notify_daily() appelle la fonction notify avec {op:'daily'} ; tâche cron 'audit-hse-rappel-actions' à 6h30 UTC
