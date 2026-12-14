-- v5.78 : base lisible et modifiable dans Supabase — une vraie table par type de fiche (schéma « atlas »), colonnes en français,
-- synchronisée dans les deux sens avec public.docs (la source de l'app, qui reste inchangée pour le hors-ligne).
-- Modifier une case dans le Table Editor corrige la fiche dans l'app ; chaque case modifiée est notée dans atlas.journal.
-- En lecture seule : colonnes calculées (projet, entreprise, auteur, nombre de photos…), statuts et étapes du circuit,
-- documents signés (permis, RAMS, levages, indicateurs). Ajouter ou supprimer une fiche se fait dans l'app.
-- Le schéma « atlas » n'est pas exposé par l'API : seuls les comptes du tableau de bord Supabase y ont accès.

create schema if not exists atlas;
revoke all on schema atlas from public, anon, authenticated;
comment on schema atlas is 'Atlas — tables lisibles et modifiables (copie synchronisée de public.docs). Modifier une case corrige la fiche dans l’app ; journal dans atlas.journal.';

-- journal des modifications faites dans les tables
create table if not exists app_private.edit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  by uuid,
  source text not null default 'supabase',
  doc_id text not null,
  kind text,
  project text,
  path text[] not null,
  before jsonb,
  after jsonb
);
create index if not exists edit_log_at on app_private.edit_log (at desc);
alter table app_private.edit_log enable row level security;
revoke all on app_private.edit_log from public, anon, authenticated;

-- correspondance colonne ↔ champ de la fiche (typ : text, date, num, int, bool = valeur ; projet, entreprise, auteur, count, minnext, modifie = calculées)
create table if not exists app_private.base_cols (tbl text, kind text, ord int, col text, typ text, key text[], edit boolean, primary key (tbl, col));
truncate app_private.base_cols;
insert into app_private.base_cols (tbl, kind, ord, col, typ, key, edit) values
  ('projets', 'project', 1, 'nom', 'text', '{name}', true), ('projets', 'project', 2, 'code', 'text', '{code}', true), ('projets', 'project', 3, 'site', 'text', '{site}', true),
  ('projets', 'project', 4, 'client', 'text', '{client}', true), ('projets', 'project', 5, 'numeros_urgence', 'text', '{emergency}', true), ('projets', 'project', 6, 'archive', 'bool', '{archived}', false),
  ('projets', 'project', 7, 'cree_le', 'date', '{createdAt}', false),
  ('entreprises', 'sub', 1, 'projet', 'projet', null, false), ('entreprises', 'sub', 2, 'nom', 'text', '{name}', true), ('entreprises', 'sub', 3, 'type', 'text', '{type}', true),
  ('entreprises', 'sub', 4, 'contact', 'text', '{contact}', true), ('entreprises', 'sub', 5, 'telephone', 'text', '{phone}', true), ('entreprises', 'sub', 6, 'email', 'text', '{email}', true),
  ('entreprises', 'sub', 7, 'archivee', 'bool', '{archived}', false),
  ('observations', 'observation', 1, 'projet', 'projet', null, false), ('observations', 'observation', 2, 'date', 'date', '{date}', true), ('observations', 'observation', 3, 'type', 'text', '{type}', true),
  ('observations', 'observation', 4, 'description', 'text', '{description}', true), ('observations', 'observation', 5, 'mesure_immediate', 'text', '{immediate}', true),
  ('observations', 'observation', 6, 'zone', 'text', '{zone}', true), ('observations', 'observation', 7, 'risque', 'text', '{risk}', true), ('observations', 'observation', 8, 'entreprise', 'entreprise', null, false),
  ('observations', 'observation', 9, 'auteur', 'auteur', null, false), ('observations', 'observation', 10, 'photos', 'count', '{photos}', false),
  ('actions', 'action', 1, 'projet', 'projet', null, false), ('actions', 'action', 2, 'constat', 'text', '{observation}', true), ('actions', 'action', 3, 'action_corrective', 'text', '{corrective}', true),
  ('actions', 'action', 4, 'responsable', 'text', '{responsibility}', true), ('actions', 'action', 5, 'priorite', 'text', '{priority}', true), ('actions', 'action', 6, 'statut', 'text', '{status}', false),
  ('actions', 'action', 7, 'echeance', 'date', '{dueDate}', true), ('actions', 'action', 8, 'cloturee_le', 'date', '{closedAt}', false), ('actions', 'action', 9, 'zone', 'text', '{zone}', true),
  ('actions', 'action', 10, 'entreprise', 'entreprise', null, false), ('actions', 'action', 11, 'auteur', 'auteur', null, false),
  ('incidents', 'incident', 1, 'projet', 'projet', null, false), ('incidents', 'incident', 2, 'ref', 'text', '{ref}', false), ('incidents', 'incident', 3, 'date', 'date', '{date}', true),
  ('incidents', 'incident', 4, 'heure', 'text', '{time}', true), ('incidents', 'incident', 5, 'titre', 'text', '{title}', true), ('incidents', 'incident', 6, 'ce_qui_s_est_passe', 'text', '{what}', true),
  ('incidents', 'incident', 7, 'mesure_immediate', 'text', '{immediate}', true), ('incidents', 'incident', 8, 'gravite', 'text', '{severity}', true), ('incidents', 'incident', 9, 'gravite_potentielle', 'text', '{potential}', true),
  ('incidents', 'incident', 10, 'etape', 'text', '{stage}', false), ('incidents', 'incident', 11, 'lieu', 'text', '{location}', true), ('incidents', 'incident', 12, 'entreprise', 'entreprise', null, false),
  ('incidents', 'incident', 13, 'declare_par', 'auteur', null, false),
  ('permis', 'permit', 1, 'projet', 'projet', null, false), ('permis', 'permit', 2, 'ref', 'text', '{ref}', false), ('permis', 'permit', 3, 'type', 'text', '{type}', false),
  ('permis', 'permit', 4, 'statut', 'text', '{status}', false), ('permis', 'permit', 5, 'debut', 'date', '{startDate}', false), ('permis', 'permit', 6, 'fin', 'date', '{endDate}', false),
  ('permis', 'permit', 7, 'description', 'text', '{description}', false), ('permis', 'permit', 8, 'zone', 'text', '{zone}', false), ('permis', 'permit', 9, 'titulaire', 'text', '{holderName}', false),
  ('permis', 'permit', 10, 'entreprise', 'entreprise', null, false), ('permis', 'permit', 11, 'demandeur', 'auteur', null, false), ('permis', 'permit', 12, 'approuve_le', 'date', '{approvedAt}', false),
  ('rams', 'rams', 1, 'projet', 'projet', null, false), ('rams', 'rams', 2, 'ref', 'text', '{ref}', false), ('rams', 'rams', 3, 'nom', 'text', '{name}', false), ('rams', 'rams', 4, 'statut', 'text', '{status}', false),
  ('rams', 'rams', 5, 'valide_jusqu_au', 'date', '{validUntil}', false), ('rams', 'rams', 6, 'entreprise', 'entreprise', null, false), ('rams', 'rams', 7, 'auteur', 'auteur', null, false),
  ('rams', 'rams', 8, 'risques', 'count', '{risks}', false),
  ('levages', 'lift', 1, 'projet', 'projet', null, false), ('levages', 'lift', 2, 'ref', 'text', '{ref}', false), ('levages', 'lift', 3, 'revision', 'text', '{rev}', false), ('levages', 'lift', 4, 'titre', 'text', '{title}', false),
  ('levages', 'lift', 5, 'statut', 'text', '{status}', false), ('levages', 'lift', 6, 'debut', 'date', '{startDate}', false), ('levages', 'lift', 7, 'fin', 'date', '{endDate}', false),
  ('levages', 'lift', 8, 'grue', 'text', '{crane,model}', false), ('levages', 'lift', 9, 'charge_max_t', 'num', '{maxLoad}', false), ('levages', 'lift', 10, 'rayon_m', 'num', '{radius}', false),
  ('levages', 'lift', 11, 'vent_max_kmh', 'num', '{windMax}', false), ('levages', 'lift', 12, 'entreprise', 'entreprise', null, false),
  ('materiel', 'equipment', 1, 'projet', 'projet', null, false), ('materiel', 'equipment', 2, 'nom', 'text', '{name}', true), ('materiel', 'equipment', 3, 'categorie', 'text', '{cat}', false),
  ('materiel', 'equipment', 4, 'type', 'text', '{sub}', false), ('materiel', 'equipment', 5, 'numero_serie', 'text', '{serial}', true), ('materiel', 'equipment', 6, 'zone', 'text', '{zone}', true),
  ('materiel', 'equipment', 7, 'proprietaire', 'text', '{ownership}', true), ('materiel', 'equipment', 8, 'hors_service', 'bool', '{outOfService}', false),
  ('materiel', 'equipment', 9, 'prochain_controle', 'minnext', null, false), ('materiel', 'equipment', 10, 'entreprise', 'entreprise', null, false),
  ('produits', 'chemical', 1, 'projet', 'projet', null, false), ('produits', 'chemical', 2, 'nom', 'text', '{name}', true), ('produits', 'chemical', 3, 'fournisseur', 'text', '{supplier}', true),
  ('produits', 'chemical', 4, 'etape', 'text', '{stage}', false), ('produits', 'chemical', 5, 'quantite', 'text', '{quantity}', true), ('produits', 'chemical', 6, 'unite', 'text', '{unit}', true),
  ('produits', 'chemical', 7, 'stockage', 'text', '{storage}', true), ('produits', 'chemical', 8, 'zone', 'text', '{zone}', true), ('produits', 'chemical', 9, 'date_fds', 'date', '{sdsDate}', true),
  ('produits', 'chemical', 10, 'entreprise', 'entreprise', null, false),
  ('audits', 'inspection', 1, 'projet', 'projet', null, false), ('audits', 'inspection', 2, 'ref', 'text', '{ref}', false), ('audits', 'inspection', 3, 'date', 'date', '{date}', false),
  ('audits', 'inspection', 4, 'titre', 'text', '{title}', true), ('audits', 'inspection', 5, 'zone', 'text', '{zone}', true), ('audits', 'inspection', 6, 'inspecteurs', 'text', '{inspectors}', true),
  ('audits', 'inspection', 7, 'entreprise', 'entreprise', null, false),
  ('communication', 'event', 1, 'projet', 'projet', null, false), ('communication', 'event', 2, 'type', 'text', '{type}', false), ('communication', 'event', 3, 'titre', 'text', '{title}', true),
  ('communication', 'event', 4, 'date', 'date', '{date}', true), ('communication', 'event', 5, 'lieu', 'text', '{place}', true), ('communication', 'event', 6, 'presentateur', 'text', '{presenter}', true),
  ('communication', 'event', 7, 'participants', 'count', '{attendees}', false),
  ('indicateurs', 'metric', 1, 'projet', 'projet', null, false), ('indicateurs', 'metric', 2, 'annee', 'int', '{year}', false), ('indicateurs', 'metric', 3, 'mois', 'int', '{month}', false),
  ('indicateurs', 'metric', 4, 'statut', 'text', '{status}', false), ('indicateurs', 'metric', 5, 'declare_par', 'text', '{reporterName}', false);
insert into app_private.base_cols (tbl, kind, ord, col, typ, key, edit)
  select distinct tbl, kind, 99, 'modifie_le', 'modifie', null::text[], false from app_private.base_cols on conflict do nothing;
revoke all on app_private.base_cols from public, anon, authenticated;

-- une ligne de table à partir d'une fiche
create or replace function app_private.base_row(d public.docs, t text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_object_agg(c.col, case c.typ
      when 'text' then to_jsonb(nullif(d.data #>> c.key, ''))
      when 'date' then to_jsonb(case when d.data #>> c.key ~ '^\d{4}-\d{2}-\d{2}' then left(d.data #>> c.key, 10) end)
      when 'num' then to_jsonb(case when d.data #>> c.key ~ '^-?\d+(\.\d+)?$' then (d.data #>> c.key)::numeric end)
      when 'int' then to_jsonb(case when d.data #>> c.key ~ '^-?\d{1,9}$' then (d.data #>> c.key)::int end)
      when 'bool' then to_jsonb(case when d.data #>> c.key in ('true', 'false') then (d.data #>> c.key)::boolean end)
      when 'count' then to_jsonb(case when jsonb_typeof(d.data #> c.key) = 'array' then jsonb_array_length(d.data #> c.key) else 0 end)
      when 'projet' then to_jsonb((select p.data ->> 'name' from public.docs p where p.kind = 'project' and p.id = d.project))
      when 'entreprise' then to_jsonb(coalesce((select s.data ->> 'name' from public.docs s where s.kind = 'sub' and s.id = d.data ->> 'subId'), nullif(d.data ->> 'company', '')))
      when 'auteur' then to_jsonb((select pr.name from public.profiles pr where pr.id = d.owner))
      when 'minnext' then to_jsonb((select min(left(e.value, 10)) from jsonb_each_text(case when jsonb_typeof(d.data -> 'next') = 'object' then d.data -> 'next' else '{}'::jsonb end) e where e.value ~ '^\d{4}-\d{2}-\d{2}'))
      when 'modifie' then to_jsonb(d.updated_at) end), '{}'::jsonb) || jsonb_build_object('id', d.id)
  from app_private.base_cols c where c.tbl = t;
$$;
revoke all on function app_private.base_row(public.docs, text) from public, anon, authenticated;

-- écrire / effacer la ligne d'une fiche dans sa table
create or replace function app_private.base_put(d public.docs) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t text; sets text;
begin
  select tbl into t from app_private.base_cols where kind = d.kind limit 1;
  if t is null then return; end if;
  perform set_config('atlas.from_docs', '1', true);
  if d.deleted then execute format('delete from atlas.%I where id = $1', t) using d.id;
  else
    select string_agg(format('%I = excluded.%I', col, col), ', ') into sets from app_private.base_cols where tbl = t;
    execute format('insert into atlas.%I select * from jsonb_populate_record(null::atlas.%I, $1) on conflict (id) do update set %s', t, t, sets) using app_private.base_row(d, t);
  end if;
  perform set_config('atlas.from_docs', '', true);
end $$;
revoke all on function app_private.base_put(public.docs) from public, anon, authenticated;

-- création des tables (colonnes typées, dans l'ordre), droits fermés
do $$ declare t record; cols text; begin
  for t in select tbl from app_private.base_cols group by tbl loop
    select string_agg(format('%I %s', col, case typ when 'date' then 'date' when 'minnext' then 'date' when 'num' then 'numeric' when 'int' then 'integer' when 'count' then 'integer'
      when 'bool' then 'boolean' when 'modifie' then 'timestamptz' else 'text' end), ', ' order by ord) into cols from app_private.base_cols where tbl = t.tbl;
    execute format('create table if not exists atlas.%I (%s, id text primary key)', t.tbl, cols);
    execute format('alter table atlas.%I enable row level security', t.tbl);
    execute format('revoke all on atlas.%I from public, anon, authenticated', t.tbl);
  end loop;
end $$;

-- fiche modifiée dans l'app → ligne à jour ; renommage d'un projet ou d'une entreprise → nom à jour partout
create or replace function app_private.base_sync() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare t text;
begin
  if current_setting('atlas.from_base', true) = '1' then return null; end if;
  if tg_op = 'DELETE' then
    select tbl into t from app_private.base_cols where kind = old.kind limit 1;
    if t is not null then perform set_config('atlas.from_docs', '1', true); execute format('delete from atlas.%I where id = $1', t) using old.id; perform set_config('atlas.from_docs', '', true); end if;
    return null;
  end if;
  perform app_private.base_put(new);
  if tg_op = 'UPDATE' and new.kind in ('project', 'sub') and (new.data ->> 'name') is distinct from (old.data ->> 'name') then
    perform set_config('atlas.from_docs', '1', true);
    for t in select distinct tbl from app_private.base_cols where typ = case new.kind when 'project' then 'projet' else 'entreprise' end loop
      if new.kind = 'project' then execute format('update atlas.%I set projet = $1 where id in (select id from public.docs where project = $2)', t) using new.data ->> 'name', new.id;
      else execute format('update atlas.%I set entreprise = $1 where id in (select id from public.docs where project = $2 and data ->> ''subId'' = $3)', t) using new.data ->> 'name', new.project, new.id; end if;
    end loop;
    perform set_config('atlas.from_docs', '', true);
  end if;
  return null;
end $$;
revoke all on function app_private.base_sync() from public, anon, authenticated;
drop trigger if exists docs_zz_atlas_tables on public.docs;
create trigger docs_zz_atlas_tables after insert or update or delete on public.docs for each row execute function app_private.base_sync();

-- case modifiée dans une table → fiche corrigée dans l'app (et notée dans le journal)
create or replace function app_private.base_edit() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare c record; o jsonb; n jsonb; d public.docs; nd jsonb; v jsonb; changed boolean := false;
begin
  if current_setting('atlas.from_docs', true) = '1' then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then raise exception 'Ajouter une fiche se fait dans l’app Atlas : cette table est la copie lisible des fiches.'; end if;
  if tg_op = 'DELETE' then raise exception 'Supprimer une fiche se fait dans l’app Atlas (traçabilité).'; end if;
  o := to_jsonb(old); n := to_jsonb(new);
  if (n ->> 'id') is distinct from (o ->> 'id') then raise exception 'La colonne « id » ne se modifie pas.'; end if;
  select * into d from public.docs where id = old.id for update;
  if not found or d.deleted then raise exception 'Cette fiche n’existe plus dans Atlas.'; end if;
  nd := d.data;
  for c in select * from app_private.base_cols where tbl = tg_table_name order by ord loop
    if (n -> c.col) is distinct from (o -> c.col) then
      if not c.edit then
        raise exception 'Colonne « % » en lecture seule : %.', c.col, case when c.typ in ('projet', 'entreprise', 'auteur', 'count', 'minnext', 'modifie') then 'elle est calculée par Atlas'
          when tg_table_name in ('permis', 'rams', 'levages', 'indicateurs') then 'document signé ou validé, à modifier dans l’app' else 'circuit de validation, à modifier dans l’app' end;
      end if;
      v := coalesce(case when c.typ = 'text' then to_jsonb(nullif(n ->> c.col, '')) when c.typ = 'date' then to_jsonb(n ->> c.col) else n -> c.col end, 'null'::jsonb);
      insert into app_private.edit_log (by, source, doc_id, kind, project, path, before, after)
        values (auth.uid(), 'tableau Supabase (' || current_user || ')', d.id, d.kind, d.project, c.key, d.data #> c.key, v);
      nd := jsonb_set(nd, c.key, v, true);
      changed := true;
    end if;
  end loop;
  if changed then
    nd := nd || jsonb_build_object('updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    perform set_config('atlas.from_base', '1', true);
    update public.docs set data = nd where id = d.id;
    perform set_config('atlas.from_base', '', true);
    new.modifie_le := now();
  end if;
  return new;
end $$;
revoke all on function app_private.base_edit() from public, anon, authenticated;
do $$ declare t record; begin
  for t in select distinct tbl from app_private.base_cols loop
    execute format('drop trigger if exists atlas_edit on atlas.%I', t.tbl);
    execute format('create trigger atlas_edit before insert or update or delete on atlas.%I for each row execute function app_private.base_edit()', t.tbl);
  end loop;
end $$;

-- tout recalculer (remplissage initial, puis chaque nuit : noms et prochains contrôles toujours justes)
create or replace function app_private.base_rebuild() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare t record; d public.docs; n int := 0;
begin
  perform set_config('atlas.from_docs', '1', true);
  for t in select distinct tbl from app_private.base_cols loop execute format('delete from atlas.%I', t.tbl); end loop;
  for d in select * from public.docs where not deleted and kind in (select kind from app_private.base_cols) loop perform app_private.base_put(d); n := n + 1; end loop;
  perform set_config('atlas.from_docs', '', true);
  return n;
end $$;
revoke all on function app_private.base_rebuild() from public, anon, authenticated;
select app_private.base_rebuild();
select cron.unschedule(jobid) from cron.job where jobname = 'atlas-tables-nuit';
select cron.schedule('atlas-tables-nuit', '20 3 * * *', 'select app_private.base_rebuild()');

-- résumé et journal lisibles
create or replace view atlas.resume with (security_invoker = true) as
  select kind as module, count(*) filter (where not deleted) as fiches, count(*) filter (where deleted) as supprimees, max(updated_at) as derniere_modif
  from public.docs group by kind order by 2 desc;
create or replace view atlas.journal with (security_invoker = true) as
  select l.at as quand, l.source as ou, coalesce(pr.name, '—') as par, b.tbl as tableau, b.col as colonne, l.before as avant, l.after as apres, l.doc_id as fiche
  from app_private.edit_log l left join public.profiles pr on pr.id = l.by
  left join app_private.base_cols b on b.kind = l.kind and b.key = l.path order by l.at desc;
revoke all on atlas.resume, atlas.journal from public, anon, authenticated;

-- les anciennes vues en lecture seule (v5.72) sont remplacées par ces tables
drop schema if exists vues cascade;
