-- v5.78 : écran « Base de données » des créateurs — modifier une valeur simple d'une fiche, avec journal avant / après et annulation.
-- Règles : créateur actif + double authentification vérifiée (aal2) ; raison obligatoire ; valeur simple (texte, nombre, oui/non, vide) ;
-- jamais les signatures, approbations, historiques, statuts et étapes du circuit, personnes désignées, auteur, photos ni documents (traçabilité ISO 45001) ;
-- la valeur ne doit pas avoir changé entre l'affichage et l'enregistrement (pas d'écrasement silencieux).

create table if not exists app_private.edit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  by uuid not null,
  doc_id text not null,
  kind text,
  project text,
  path text[] not null,
  before jsonb,
  after jsonb,
  reason text not null,
  undo_of bigint references app_private.edit_log(id),
  undone_at timestamptz,
  undone_by uuid
);
create index if not exists edit_log_at on app_private.edit_log (at desc);
create index if not exists edit_log_doc on app_private.edit_log (doc_id);
alter table app_private.edit_log enable row level security;
revoke all on app_private.edit_log from public, anon, authenticated;

-- créateur + double authentification réellement active sur ce compte et utilisée pour cette session
create or replace function app_private.can_edit_base() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app_private.is_owner()
     and coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
     and exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified');
$$;
revoke all on function app_private.can_edit_base() from public, anon, authenticated;

create or replace function app_private.edit_locked(p text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p && array['approvals', 'history', 'signatures', 'signs', 'signature', 'refusal', 'validation', 'express', 'participants',
                    'readers', 'reads', 'owner', 'createdAt', 'photos', 'photosAfter', 'photoBy', 'docFile', 'links', 'linksAt', '_base', 'id', 'projectId',
                    'status', 'stage', 'step', 'approver', 'approvedAt', 'submittedAt', 'closedAt', 'verifier', 'verifiedAt', 'reportedAt', 'leader', 'manager', 'qhse', 'supervisor', 'deleted']
      or exists (select 1 from unnest(p) k where k !~ '^[A-Za-z0-9_]{1,60}$');
$$;
revoke all on function app_private.edit_locked(text[]) from public, anon, authenticated;

create or replace function public.creator_doc_edit(d text, p text[], expected jsonb, val jsonb, why text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.docs; cur jsonb; v jsonb := coalesce(val, 'null'::jsonb); lid bigint; ts timestamptz;
begin
  if not app_private.can_edit_base() then raise exception 'not allowed: creators with two-step verification only'; end if;
  if p is null or coalesce(array_length(p, 1), 0) not between 1 and 6 or app_private.edit_locked(p) then raise exception 'not allowed: this field is locked'; end if;
  if jsonb_typeof(v) not in ('string', 'number', 'boolean', 'null') or length(v::text) > 5000 then raise exception 'not allowed: simple values only'; end if;
  if length(coalesce(btrim(why), '')) < 3 then raise exception 'not allowed: reason required'; end if;
  select * into r from public.docs where id = d for update;
  if not found or r.deleted then raise exception 'not found'; end if;
  cur := r.data #> p;
  if cur is not null and jsonb_typeof(cur) in ('object', 'array') then raise exception 'not allowed: simple values only'; end if;
  if coalesce(cur, 'null'::jsonb) is distinct from coalesce(expected, 'null'::jsonb) then raise exception 'changed: the value was modified meanwhile'; end if;
  if coalesce(cur, 'null'::jsonb) is not distinct from v then raise exception 'not allowed: same value'; end if;
  update public.docs set data = jsonb_set(data, p, v, true) where id = d returning updated_at into ts;
  if (select data #> p from public.docs where id = d) is distinct from v then raise exception 'not allowed: field'; end if;
  insert into app_private.edit_log (by, doc_id, kind, project, path, before, after, reason)
    values (auth.uid(), d, r.kind, r.project, p, cur, v, left(btrim(why), 300)) returning id into lid;
  return jsonb_build_object('ok', true, 'id', lid, 'updated_at', ts);
end $$;

create or replace function public.creator_edit_log(n int default 200)
returns table (id bigint, at timestamptz, by_name text, doc_id text, kind text, project text, path text[], before jsonb, after jsonb, reason text, undo_of bigint, undone_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not app_private.can_edit_base() then raise exception 'not allowed: creators with two-step verification only'; end if;
  return query select l.id, l.at, coalesce(pr.name, 'Compte supprimé'), l.doc_id, l.kind, l.project, l.path, l.before, l.after, l.reason, l.undo_of, l.undone_at
    from app_private.edit_log l left join public.profiles pr on pr.id = l.by order by l.at desc limit least(greatest(coalesce(n, 200), 1), 1000);
end $$;

create or replace function public.creator_edit_undo(i bigint, why text default 'Annulation')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare l app_private.edit_log; res jsonb;
begin
  if not app_private.can_edit_base() then raise exception 'not allowed: creators with two-step verification only'; end if;
  select * into l from app_private.edit_log where id = i for update;
  if not found then raise exception 'not found'; end if;
  if l.undone_at is not null then raise exception 'not allowed: already undone'; end if;
  res := public.creator_doc_edit(l.doc_id, l.path, l.after, coalesce(l.before, 'null'::jsonb), coalesce(nullif(btrim(why), ''), 'Annulation') || ' (modification n° ' || i || ')');
  update app_private.edit_log set undone_at = now(), undone_by = auth.uid() where id = i;
  update app_private.edit_log set undo_of = i where id = (res ->> 'id')::bigint;
  return res;
end $$;

revoke all on function public.creator_doc_edit(text, text[], jsonb, jsonb, text) from public, anon;
revoke all on function public.creator_edit_log(int) from public, anon;
revoke all on function public.creator_edit_undo(bigint, text) from public, anon;
grant execute on function public.creator_doc_edit(text, text[], jsonb, jsonb, text) to authenticated;
grant execute on function public.creator_edit_log(int) to authenticated;
grant execute on function public.creator_edit_undo(bigint, text) to authenticated;
