-- v5.27 : prévenir les entreprises d'une zone d'exclusion (FS-PLAN-47)
-- Le déclencheur docs_notify envoie aussi les zones d'exclusion à la fonction « notify » :
--   • à la création ;
--   • quand la forme, la période, le motif ou les entreprises autorisées changent (pas pour une simple consigne ou un responsable).
-- La fonction « notify » choisit les destinataires : les comptes actifs du chantier rattachés à une entreprise du projet.
-- Textes neutres sur l'écran verrouillé ; catégorie « zone » que chacun peut couper dans Réglages → Notifications.
create or replace function app_private.notify_docs()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare url text; secret text; o jsonb := coalesce(old.data, '{}'::jsonb); n jsonb := new.data;
begin
  if new.kind not in ('incident', 'permit', 'rams', 'action', 'metric', 'event', 'lift', 'eqreq', 'exzone') or new.deleted then return new; end if;
  if new.kind = 'event' and (n -> 'participants') is not distinct from (o -> 'participants') then return new; end if;
  if new.kind = 'exzone' then
    if tg_op = 'UPDATE' and (n -> 'pts') is not distinct from (o -> 'pts') and (n -> 'circle') is not distinct from (o -> 'circle')
       and (n ->> 'from') is not distinct from (o ->> 'from') and (n ->> 'to') is not distinct from (o ->> 'to')
       and (n ->> 'permanent') is not distinct from (o ->> 'permanent') and (n ->> 'reason') is not distinct from (o ->> 'reason')
       and (n -> 'companies') is not distinct from (o -> 'companies') then
      return new;
    end if;
    -- zone levée maintenant (fin avancée à aujourd'hui, rien d'autre) : pas de notification
    if tg_op = 'UPDATE' and (n ->> 'to') is distinct from (o ->> 'to') and (n ->> 'to') <= to_char(now() at time zone 'Europe/Brussels', 'YYYY-MM-DD"T"HH24:MI')
       and (n -> 'pts') is not distinct from (o -> 'pts') and (n -> 'companies') is not distinct from (o -> 'companies') then
      return new;
    end if;
  elsif new.kind <> 'event' and tg_op = 'UPDATE' and (n ->> 'status') is not distinct from (o ->> 'status') and (n ->> 'stage') is not distinct from (o ->> 'stage')
     and (n ->> 'approver') is not distinct from (o ->> 'approver') and (n ->> 'assignee') is not distinct from (o ->> 'assignee')
     and (n ->> 'verifier') is not distinct from (o ->> 'verifier') and (n ->> 'validator') is not distinct from (o ->> 'validator') then
    return new;
  end if;
  select value into url from app_private.settings where key = 'notify_url';
  select value into secret from app_private.settings where key = 'notify_secret';
  if url is null then return new; end if;
  perform net.http_post(url := url, headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', secret),
    body := jsonb_build_object('op', tg_op, 'kind', new.kind, 'id', new.id, 'project', new.project, 'owner', new.owner, 'by', auth.uid(),
      'old', o - 'photos' - 'signatures' - 'checks' - 'log' - 'history' - 'attendees' - 'invitees' - 'loads' - 'team' - 'pts' - 'circle',
      'new', n - 'photos' - 'signatures' - 'checks' - 'log' - 'history' - 'attendees' - 'invitees' - 'loads' - 'team' - 'pts' - 'circle'));
  return new;
exception when others then return new; -- une notification ratée ne bloque jamais l'enregistrement
end;
$function$;
revoke execute on function app_private.notify_docs() from public, anon, authenticated;
