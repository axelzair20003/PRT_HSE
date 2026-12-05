-- Atlas v4.96 — rappel du matin des levages (fonction « notify-lifts », séparée de « notify »)
-- Chaque matin, l'auteur du lifting plan, ceux qui l'ont validé et les lift directors du projet reçoivent une notification
-- si un levage validé commence aujourd'hui. Se coupe avec « Rappel du matin » dans les réglages de chacun.
create or replace function app_private.notify_lifts(force boolean default false)
returns void language plpgsql security definer set search_path = 'public'
as $$
declare url text; secret text;
begin
  -- 7 h, heure de Bruxelles, été comme hiver : la tâche passe à 5 h et 6 h UTC, seule celle qui tombe à 7 h locale envoie
  if not force and extract(hour from (now() at time zone 'Europe/Brussels')) <> 7 then return; end if;
  select value into url from app_private.settings where key = 'notify_url';
  select value into secret from app_private.settings where key = 'notify_secret';
  if url is null then return; end if;
  perform net.http_post(url := regexp_replace(url, '/notify/?$', '/notify-lifts'), headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', secret), body := '{}'::jsonb);
end $$;
revoke execute on function app_private.notify_lifts(boolean) from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'atlas-rappel-levages';
select cron.schedule('atlas-rappel-levages', '0 5,6 * * *', $cron$select app_private.notify_lifts()$cron$);
