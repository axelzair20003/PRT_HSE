-- v5.48 : sauvegarde complète et restauration testée.
--  • backup_export() : toutes les tables utiles (fiches, comptes, appartenances, places, invitations, demandes, liens, journal)
--    + la liste de tous les fichiers stockés (photos, documents). Réservé à l'équipe Atlas, avec double authentification.
--  • app_private.backup_restore(b, complet) : remet les données d'une sauvegarde. Jamais appelable depuis l'app :
--    seulement par l'équipe technique, en SQL. complet = false → ne remet que ce qui manque ; true → remplace tout.
--  • Les déclencheurs (notifications, contrôles, dates) sont coupés pendant la restauration : on remet les données telles quelles.

create or replace function app_private.backup_tables() returns text[] language sql immutable set search_path to '' as $$
  select array['profiles', 'project_plans', 'docs', 'memberships', 'invites', 'member_invites', 'member_requests', 'project_links', 'people_log'] $$;

create or replace function app_private.backup_data() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare t text; tabs jsonb := '{}'; v jsonb;
begin
  foreach t in array app_private.backup_tables() loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t) into v;
    tabs := tabs || jsonb_build_object(t, v);
  end loop;
  return jsonb_build_object('app', 'Atlas-serveur', 'format', 2, 'exportedAt', now(), 'tables', tabs,
    'files', (select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'path', o.name, 'size', (o.metadata ->> 'size')::bigint, 'type', o.metadata ->> 'mimetype') order by o.bucket_id, o.name), '[]'::jsonb) from storage.objects o));
end $$;
revoke all on function app_private.backup_tables() from public, anon, authenticated;
revoke all on function app_private.backup_data() from public, anon, authenticated;

create or replace function public.backup_export() returns jsonb
language plpgsql security definer set search_path to '' as $$
begin
  if not app_private.is_owner() then raise exception 'Réservé à l’équipe Atlas' using errcode = '42501'; end if;
  perform app_private.need_mfa();
  return app_private.backup_data();
end $$;
revoke all on function public.backup_export() from public, anon;
grant execute on function public.backup_export() to authenticated;

create or replace function app_private.backup_restore(b jsonb, complet boolean default false) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare t text; n int; out jsonb := '{}'; tabs text[] := app_private.backup_tables();
begin
  if b ->> 'app' <> 'Atlas-serveur' or coalesce((b ->> 'format')::int, 0) < 2 then raise exception 'Ce fichier n’est pas une sauvegarde serveur Atlas (format 2)'; end if;
  foreach t in array tabs loop execute format('alter table public.%I disable trigger user', t); end loop;
  if complet then
    for i in reverse array_length(tabs, 1) .. 1 loop execute format('delete from public.%I', tabs[i]); end loop;
  end if;
  foreach t in array tabs loop
    execute format('insert into public.%I overriding system value select * from jsonb_populate_recordset(null::public.%I, $1) on conflict do nothing', t, t) using coalesce(b -> 'tables' -> t, '[]'::jsonb);
    get diagnostics n = row_count; out := out || jsonb_build_object(t, n);
  end loop;
  foreach t in array tabs loop execute format('alter table public.%I enable trigger user', t); end loop;
  return out;
end $$;
revoke all on function app_private.backup_restore(jsonb, boolean) from public, anon, authenticated;
