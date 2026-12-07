-- v5.25 : zones d'exclusion sur le plan (FS-PLAN-23, FS-PLAN-24)
-- Lecture : tout le chantier (information de sécurité). Création / modification : droit « permis » (HSE, conducteurs) ou admin.
alter table public.docs drop constraint docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind = any (array['inspection','action','observation','incident','permit','rams','event','equipment','chemical','metric','article','sub','plan','project','summary','catalog','staff','lift','eqreq','feedback','exzone']));

create policy "docs: zone d'exclusion lecture" on public.docs for select to authenticated
  using ((select app_private.is_active()) and kind = 'exzone' and app_private.can_project(project));

create policy "docs: zone d'exclusion création" on public.docs for insert to authenticated
  with check ((select app_private.is_active()) and kind = 'exzone' and owner = (select auth.uid()) and app_private.can_project(project)
    and ((select app_private.may('permit')) or (select app_private.is_admin())));

create policy "docs: zone d'exclusion modification" on public.docs for update to authenticated
  using ((select app_private.is_active()) and kind = 'exzone' and app_private.can_project(project)
    and ((owner = (select auth.uid()) and (select app_private.may('permit'))) or (select app_private.may_all('permit')) or (select app_private.is_admin())))
  with check ((select app_private.is_active()) and kind = 'exzone' and app_private.can_project(project)
    and ((owner = (select auth.uid()) and (select app_private.may('permit'))) or (select app_private.may_all('permit')) or (select app_private.is_admin())));

-- contenu vérifié au serveur : forme, motif, nombre de points, textes courts, balisage déclaré
create or replace function app_private.guard_exzone() returns trigger language plpgsql security definer set search_path to '' as $$
declare d jsonb := new.data; shp text := d ->> 'shape'; n int;
begin
  if new.kind <> 'exzone' or new.deleted then return new; end if;
  if shp is null or shp not in ('rect', 'poly', 'circle') then raise exception 'zone d''exclusion : forme invalide'; end if;
  if shp = 'circle' then
    if jsonb_typeof(d -> 'circle') <> 'object' then raise exception 'zone d''exclusion : cercle invalide'; end if;
  else
    n := coalesce(jsonb_array_length(case when jsonb_typeof(d -> 'pts') = 'array' then d -> 'pts' else '[]'::jsonb end), 0);
    if n < 3 or n > 60 then raise exception 'zone d''exclusion : 3 à 60 points'; end if;
  end if;
  if coalesce(d ->> 'reason', '') not in ('lift', 'dig', 'barrier', 'clean', 'other') then raise exception 'zone d''exclusion : motif invalide'; end if;
  if length(coalesce(d ->> 'note', '')) > 200 or length(coalesce(d ->> 'resp', '')) > 80 then raise exception 'zone d''exclusion : texte trop long'; end if;
  if coalesce(d ->> 'permanent', 'false') <> 'true' and (d ->> 'from' is null or d ->> 'to' is null or (d ->> 'to') < (d ->> 'from')) then
    raise exception 'zone d''exclusion : période invalide';
  end if;
  if coalesce(d ->> 'marked', 'false') <> 'true' then raise exception 'zone d''exclusion : balisage sur place à confirmer'; end if;
  return new;
end $$;
revoke execute on function app_private.guard_exzone() from public, anon, authenticated;
create trigger docs_exzone_guard before insert or update on public.docs for each row execute function app_private.guard_exzone();
