-- v5.30 : propriétaires de projet, liens de création, remise en réunion, passages des créateurs (fiche 23, FS-DIST-01 à 16)
-- Un projet « détenu » (data.projOwnerEmail renseigné) est cloisonné : seuls ses membres déclarés et les créateurs y accèdent.
-- Son propriétaire est un admin limité à ce projet ; il règle aussi l'organigramme et les fonctions, sauf ce que le lien a verrouillé.

-- 1) liens de création (créateurs seulement)
create table if not exists public.project_links (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  note text not null default '' check (length(note) <= 200),
  template text not null default 'standard' check (length(template) <= 80),
  locks jsonb not null default '{}'::jsonb check (jsonb_typeof(locks) = 'object' and octet_length(locks::text) <= 400),
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days' check (expires_at <= now() + interval '91 days'),
  revoked boolean not null default false,
  used_at timestamptz, used_email text, project_id text
);
-- la règle d'accès aux liens appelle is_owner() avec les droits de la personne connectée
grant execute on function app_private.is_owner() to authenticated;
alter table public.project_links enable row level security;
revoke all on table public.project_links from anon;
grant select, insert, update, delete on table public.project_links to authenticated;
drop policy if exists "liens de création : créateurs" on public.project_links;
create policy "liens de création : créateurs" on public.project_links for all to authenticated
  using ((select app_private.is_owner())) with check ((select app_private.is_owner()));

-- 2) projet détenu, membres, propriétaire
create or replace function app_private.ext_project(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.docs d where d.kind = 'project' and d.id = p and coalesce(d.data ->> 'projOwnerEmail', '') <> '')
$$;
revoke all on function app_private.ext_project(text) from public, anon;
grant execute on function app_private.ext_project(text) to authenticated;

-- « tous les projets » (liste vide) ne couvre plus les projets détenus : il faut y être nommé
create or replace function app_private.can_project(p text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from profiles where id = auth.uid() and active
    and (owner or p is null or p = any(projects)
         or ((projects is null or cardinality(projects) = 0) and not app_private.ext_project(p))));
$$;

-- compte dont tous les projets sont des projets détenus (il ne voit rien du reste de l'app)
create or replace function app_private.ext_only() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select not p.owner and cardinality(coalesce(p.projects, '{}')) > 0
      and not exists (select 1 from unnest(p.projects) x where not app_private.ext_project(x))
    from public.profiles p where p.id = (select auth.uid())), false)
$$;
revoke all on function app_private.ext_only() from public, anon;
grant execute on function app_private.ext_only() to authenticated;

create or replace function app_private.in_my_projects(sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles me join public.docs d on d.kind = 'project' and d.id = any(me.projects)
    where me.id = (select auth.uid()) and (d.data -> 'companyIds') ? sid)
$$;
revoke all on function app_private.in_my_projects(text) from public, anon;
grant execute on function app_private.in_my_projects(text) to authenticated;

create or replace function app_private.is_proj_owner(pj text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.is_admin() and app_private.can_project(pj) and exists (select 1 from public.docs d where d.kind = 'project' and d.id = pj
    and lower(coalesce(d.data ->> 'projOwnerEmail', '')) = lower(coalesce((select auth.jwt() ->> 'email'), '#')))
$$;
revoke all on function app_private.is_proj_owner(text) from public, anon;
grant execute on function app_private.is_proj_owner(text) to authenticated;

-- 3) cloisonnement des projets détenus (fiches) et de l'annuaire des entreprises pour leurs membres
drop policy if exists "projets détenus : cloisonnement" on public.docs;
create policy "projets détenus : cloisonnement" on public.docs as restrictive for all to authenticated
  using ((project is null or not app_private.ext_project(project) or app_private.can_project(project))
    and (project is not null or kind not in ('sub', 'staff') or owner = (select auth.uid()) or not (select app_private.ext_only())
         or app_private.in_my_projects(case when kind = 'sub' then id else data ->> 'subId' end)))
  with check (project is null or not app_private.ext_project(project) or app_private.can_project(project));

-- comptes : un membre d'un projet détenu ne voit que les gens de ses projets et les créateurs
drop policy if exists "admin chantier: comptes" on public.profiles;
create policy "admin chantier: comptes" on public.profiles as restrictive for select to authenticated
  using (((select app_private.my_scope()) is null and not (select app_private.ext_only()))
    or id = (select auth.uid()) or projects && (select app_private.my_projects())
    or ((projects is null or cardinality(projects) = 0) and (owner or not (select app_private.ext_only()))));

create or replace function app_private.directory()
returns table(id uuid, name text, job text, company text, role text, projects text[], manager uuid)
language sql stable security definer set search_path to 'public' as $$
  select p.id, coalesce(nullif(p.name, ''), split_part(p.email, '@', 1)), p.job, p.company, p.role, p.projects, p.manager
  from profiles p, profiles me
  where me.id = auth.uid() and me.active and p.active
    and (me.owner or p.id = me.id or p.owner or p.projects && me.projects
      or (not app_private.ext_only() and (p.projects is null or cardinality(p.projects) = 0
          or exists (select 1 from unnest(p.projects) x where not app_private.ext_project(x)))))
  order by 2;
$$;

-- 4) garde du projet : propriétaire, verrous, clés protégées
create or replace function app_private.guard_project() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare k text; v jsonb; site_admin boolean; po boolean; lk jsonb;
begin
  if current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if (select auth.uid()) is null or app_private.is_owner() then return new; end if;
  if tg_op = 'INSERT' then
    if exists (select 1 from public.docs d0 where d0.id = new.id) then return new; end if;
    raise exception 'not allowed: only a creator creates a project' using errcode = '42501';
  end if;
  if new.deleted is distinct from old.deleted
     or coalesce(new.data ->> 'archived', 'false') is distinct from coalesce(old.data ->> 'archived', 'false') then
    raise exception 'not allowed: only a creator archives or deletes a project' using errcode = '42501';
  end if;
  -- v5.30 : propriétaire, verrous, lien d'origine et passages des créateurs : créateurs seulement
  foreach k in array array['projOwnerEmail', 'locks', 'creatorLog', 'fromLink', 'handedAt', 'handedBy'] loop
    new.data := (new.data - k) || case when old.data ? k then jsonb_build_object(k, old.data -> k) else '{}'::jsonb end;
  end loop;
  lk := coalesce(old.data -> 'locks', '{}'::jsonb);
  site_admin := app_private.is_admin() and app_private.can_project(new.id);
  po := app_private.is_proj_owner(new.id);
  -- fonctions, hiérarchie et organigramme : créateurs, ou propriétaire du projet si le lien ne l'a pas verrouillé
  if not po or coalesce(lk ->> 'org', 'false') = 'true' then
    new.data := (new.data - 'roles' - 'levels' - 'org')
      || case when old.data ? 'roles' then jsonb_build_object('roles', old.data -> 'roles') else '{}'::jsonb end
      || case when old.data ? 'levels' then jsonb_build_object('levels', old.data -> 'levels') else '{}'::jsonb end
      || case when old.data ? 'org' then jsonb_build_object('org', old.data -> 'org') else '{}'::jsonb end;
  elsif octet_length(coalesce(new.data -> 'roles', '[]')::text) > 60000 or octet_length(coalesce(new.data -> 'levels', '{}')::text) > 8000
     or octet_length(coalesce(new.data -> 'org', '{}')::text) > 60000 then
    raise exception 'organigramme : trop volumineux' using errcode = '22023';
  end if;
  -- modules : verrouillables par le lien
  if coalesce(lk ->> 'modules', 'false') = 'true' then
    new.data := (new.data - 'modulesOff') || case when old.data ? 'modulesOff' then jsonb_build_object('modulesOff', old.data -> 'modulesOff') else '{}'::jsonb end;
  end if;
  -- circuits de signature : administrateur de ce chantier (hors verrou), contenu contrôlé
  if (new.data -> 'flows') is distinct from (old.data -> 'flows') then
    if not site_admin or coalesce(lk ->> 'flows', 'false') = 'true' then
      new.data := (new.data - 'flows') || case when old.data ? 'flows' then jsonb_build_object('flows', old.data -> 'flows') else '{}'::jsonb end;
    elsif new.data ? 'flows' then
      if jsonb_typeof(new.data -> 'flows') <> 'object' then raise exception 'circuits : format invalide' using errcode = '22023'; end if;
      for k, v in select * from jsonb_each(new.data -> 'flows') loop
        if k not in ('permit', 'rams', 'lift') then raise exception 'circuits : type inconnu' using errcode = '22023'; end if;
        if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) < 1 or jsonb_array_length(v) > 6 then raise exception 'circuits : 1 à 6 étapes' using errcode = '22023'; end if;
        if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') not between 1 and 40) then raise exception 'circuits : étape invalide' using errcode = '22023'; end if;
        if (select count(distinct e) from jsonb_array_elements_text(v) e) <> jsonb_array_length(v) then raise exception 'circuits : étape en double' using errcode = '22023'; end if;
      end loop;
    end if;
  end if;
  if (new.data -> 'teamFam') is distinct from (old.data -> 'teamFam') then
    if not site_admin then
      new.data := (new.data - 'teamFam') || case when old.data ? 'teamFam' then jsonb_build_object('teamFam', old.data -> 'teamFam') else '{}'::jsonb end;
    elsif new.data ? 'teamFam' and (jsonb_typeof(new.data -> 'teamFam') <> 'object' or octet_length((new.data -> 'teamFam')::text) > 8000) then
      raise exception 'familles : format invalide' using errcode = '22023';
    end if;
  end if;
  if (new.data -> 'extraJobs') is distinct from (old.data -> 'extraJobs') or (new.data -> 'compOf') is distinct from (old.data -> 'compOf') then
    if not site_admin then
      new.data := (new.data - 'extraJobs' - 'compOf')
        || case when old.data ? 'extraJobs' then jsonb_build_object('extraJobs', old.data -> 'extraJobs') else '{}'::jsonb end
        || case when old.data ? 'compOf' then jsonb_build_object('compOf', old.data -> 'compOf') else '{}'::jsonb end;
    else
      if new.data ? 'extraJobs' and jsonb_typeof(new.data -> 'extraJobs') <> 'null' then
        if jsonb_typeof(new.data -> 'extraJobs') <> 'object' or octet_length((new.data -> 'extraJobs')::text) > 40000 then raise exception 'fonctions en plus : format invalide' using errcode = '22023'; end if;
        if exists (select 1 from jsonb_each(new.data -> 'extraJobs') e where jsonb_typeof(e.value) <> 'array' or jsonb_array_length(e.value) > 8
                   or exists (select 1 from jsonb_array_elements(e.value) j where jsonb_typeof(j) <> 'string' or length(j #>> '{}') not between 1 and 40)) then
          raise exception 'fonctions en plus : 8 au maximum par personne' using errcode = '22023';
        end if;
      end if;
      if new.data ? 'compOf' and jsonb_typeof(new.data -> 'compOf') <> 'null' then
        if jsonb_typeof(new.data -> 'compOf') <> 'object' or octet_length((new.data -> 'compOf')::text) > 40000
           or exists (select 1 from jsonb_each(new.data -> 'compOf') e where jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') not between 1 and 80) then
          raise exception 'entreprises des personnes : format invalide' using errcode = '22023';
        end if;
      end if;
    end if;
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_project() from public, anon, authenticated;

-- l'invitation du propriétaire est créée par le serveur (lien ou remise)
create or replace function app_private.guard_invites() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare c text;
begin
  if current_setting('atlas.rpc', true) = 'on' then return new; end if;
  if (select auth.uid()) is not null and new.role = 'admin' and not app_private.is_owner() then
    raise exception 'not allowed: only a creator invites an admin' using errcode = '42501';
  end if;
  c := app_private.my_comp();
  if c is not null and not app_private.is_admin() then
    select d.data ->> 'name' into new.company from public.docs d where d.kind = 'sub' and d.id = c;
    new.manager := coalesce(new.manager, (select auth.uid()));
  end if;
  return new;
end $function$;
revoke execute on function app_private.guard_invites() from public, anon, authenticated;

-- 5) lien de création : ce que voit la personne avant de créer son compte
create or replace function public.link_info(c text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when l.id is null then jsonb_build_object('ok', false, 'why', 'unknown')
    when l.revoked then jsonb_build_object('ok', false, 'why', 'revoked')
    when l.used_at is not null then jsonb_build_object('ok', false, 'why', 'used')
    when l.expires_at < now() then jsonb_build_object('ok', false, 'why', 'expired')
    else jsonb_build_object('ok', true, 'note', l.note, 'locks', l.locks, 'expires', l.expires_at, 'copy', l.template <> 'standard') end
  from (select 1) x left join public.project_links l on l.code = left(coalesce(c, ''), 64)
$$;
revoke all on function public.link_info(text) from public;
grant execute on function public.link_info(text) to anon, authenticated;

create or replace function public.claim_link(c text, project_name text, tier text, company text, person text, mail text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare l public.project_links; pid text; sid text; e text := lower(trim(coalesce(mail, ''))); ic text; d jsonb := '{}'::jsonb; src jsonb;
begin
  select * into l from public.project_links where code = left(coalesce(c, ''), 64) for update;
  if not found or l.revoked or l.used_at is not null or l.expires_at < now() then
    raise exception 'Lien de création invalide, expiré ou déjà utilisé' using errcode = '22023';
  end if;
  if length(trim(coalesce(project_name, ''))) not between 2 and 80 or length(trim(coalesce(company, ''))) not between 2 and 80
     or length(trim(coalesce(person, ''))) not between 2 and 80 then
    raise exception 'Nom du projet, de l’entreprise ou de la personne : 2 à 80 caractères' using errcode = '22023';
  end if;
  if tier not in ('client', 'eg', 'sub') then raise exception 'Maillon inconnu' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = e) or exists (select 1 from public.invites i where i.email = e) then
    raise exception 'Cette adresse a déjà un compte Atlas : utilisez une autre adresse ou demandez au créateur de vous remettre le projet' using errcode = '23505';
  end if;
  pid := 'proj-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  sid := 'sub-' || left(replace(gen_random_uuid()::text, '-', ''), 12);
  ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
  if l.template like 'copy:%' then
    select p.data into src from public.docs p where p.kind = 'project' and p.id = substr(l.template, 6) and not p.deleted;
    if src is not null then
      select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into d from jsonb_each(src) as t(k, v)
        where k in ('roles', 'levels', 'org', 'flows', 'modulesOff', 'teamFam', 'look', 'ramsDays');
      d := d - 'org' || case when d ? 'org' then jsonb_build_object('org', (d -> 'org') - 'comp' - 'hide' - 'add') else '{}'::jsonb end;
    end if;
  end if;
  d := d || jsonb_build_object('id', pid, 'name', trim(project_name), 'code', '', 'site', '', 'color', '#0B2D5B', 'archived', false, 'deleted', false,
    'createdAt', now(), 'updatedAt', now(), 'owner', l.created_by, 'projOwnerEmail', e, 'tier', tier, 'locks', l.locks, 'fromLink', l.id,
    'companyIds', case when tier = 'sub' then jsonb_build_array(sid) else '[]'::jsonb end,
    'mainCompany', case when tier = 'eg' then trim(company) else '' end,
    'client', case when tier = 'client' then trim(company) else '' end);
  perform set_config('atlas.rpc', 'on', true);
  insert into public.docs (id, kind, owner, project, data) values (pid, 'project', l.created_by, pid, d);
  if tier = 'sub' then
    insert into public.docs (id, kind, owner, project, data) values (sid, 'sub', l.created_by, pid,
      jsonb_build_object('id', sid, 'name', trim(company), 'type', 'entreprise', 'color', '#E65100', 'projectId', pid, 'archived', false, 'deleted', false, 'createdAt', now(), 'updatedAt', now()));
  end if;
  insert into public.invites (email, name, role, perms, projects, code, job, company)
    values (e, trim(person), 'admin', '{}'::jsonb, array[pid], ic, case when tier = 'client' then 'client_hse' else 'pm' end, trim(company));
  update public.project_links set used_at = now(), used_email = e, project_id = pid where id = l.id;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('email', e, 'name', trim(person), 'code', ic, 'project', pid);
end $$;
revoke all on function public.claim_link(text, text, text, text, text, text) from public;
grant execute on function public.claim_link(text, text, text, text, text, text) to anon, authenticated;

-- 6) mode réunion : un créateur remet un projet à une personne
create or replace function public.hand_over(pid text, mail text, person text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e text := lower(trim(coalesce(mail, ''))); pr public.profiles; inv public.invites; ic text;
begin
  if not app_private.is_owner() then raise exception 'Réservé aux créateurs' using errcode = '42501'; end if;
  if not exists (select 1 from public.docs d where d.kind = 'project' and d.id = pid and not d.deleted) then raise exception 'Projet introuvable' using errcode = '22023'; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 200 then raise exception 'Adresse e-mail invalide' using errcode = '22023'; end if;
  perform set_config('atlas.rpc', 'on', true);
  select * into pr from public.profiles where lower(email) = e;
  if found then
    if pr.owner then raise exception 'Un créateur ne peut pas être propriétaire d’un projet' using errcode = '22023'; end if;
    if cardinality(coalesce(pr.projects, '{}')) = 0 or not (pr.projects <@ array[pid]) then
      raise exception 'Cette personne travaille aussi sur d’autres projets : retirez-les-lui d’abord, ou remettez le projet à une autre adresse' using errcode = '22023';
    end if;
    update public.profiles set role = 'admin', projects = array[pid], perms = '{}'::jsonb where id = pr.id;
  else
    select * into inv from public.invites where email = e;
    if found then
      if cardinality(coalesce(inv.projects, '{}')) = 0 or not (inv.projects <@ array[pid]) then
        raise exception 'Cette adresse est déjà invitée sur d’autres projets' using errcode = '22023';
      end if;
      update public.invites set role = 'admin', projects = array[pid], perms = '{}'::jsonb where email = e returning code into ic;
    else
      ic := upper(left(replace(gen_random_uuid()::text, '-', ''), 8));
      insert into public.invites (email, name, role, perms, projects, code, job, company)
        values (e, left(trim(coalesce(person, '')), 80), 'admin', '{}'::jsonb, array[pid], ic, 'pm', '');
    end if;
  end if;
  update public.docs set data = data || jsonb_build_object('projOwnerEmail', e, 'handedAt', now(), 'handedBy', (select auth.uid())), updated_at = now()
    where kind = 'project' and id = pid;
  perform set_config('atlas.rpc', 'off', true);
  return jsonb_build_object('email', e, 'code', ic, 'account', pr.id is not null);
end $$;
revoke all on function public.hand_over(text, text, text) from public, anon;
grant execute on function public.hand_over(text, text, text) to authenticated;

-- 7) passage d'un créateur dans un projet détenu : noté pour le propriétaire (une fois toutes les 6 heures)
create or replace function public.log_creator_visit(pid text) returns void
language plpgsql security definer set search_path = '' as $$
declare d jsonb; me uuid := (select auth.uid()); nm text;
begin
  if not app_private.is_owner() then return; end if;
  select data into d from public.docs where kind = 'project' and id = pid;
  if d is null or coalesce(d ->> 'projOwnerEmail', '') = '' or lower(d ->> 'projOwnerEmail') = lower(coalesce((select auth.jwt() ->> 'email'), '')) then return; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(d -> 'creatorLog', '[]'::jsonb)) x
             where x ->> 'by' = me::text and (x ->> 'at')::timestamptz > now() - interval '6 hours') then return; end if;
  select coalesce(nullif(name, ''), email) into nm from public.profiles where id = me;
  update public.docs set data = jsonb_set(data, '{creatorLog}', (
      select coalesce(jsonb_agg(x order by n), '[]'::jsonb) from jsonb_array_elements(
        jsonb_build_array(jsonb_build_object('by', me, 'name', nm, 'at', now())) || coalesce(data -> 'creatorLog', '[]'::jsonb)) with ordinality as t(x, n) where n <= 100)),
    updated_at = now()
  where kind = 'project' and id = pid;
end $$;
revoke all on function public.log_creator_visit(text) from public, anon;
grant execute on function public.log_creator_visit(text) to authenticated;
