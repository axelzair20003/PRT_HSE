-- v5.49 : deux personnes modifient la même fiche.
-- L'app envoie « _base » = la version du serveur qu'elle avait reçue. Si la fiche a changé depuis, la modification est refusée
-- (code AT409) : l'app garde alors la version de l'autre et met la sienne de côté. Sans « _base » (nouvelle fiche, ancien téléphone,
-- traitements du serveur) : comportement inchangé.
create or replace function app_private.docs_conflict() returns trigger
language plpgsql set search_path to '' as $$
declare b timestamptz;
begin
  if (select auth.uid()) is null or not (new.data ? '_base') then return new; end if;
  begin b := (new.data ->> '_base')::timestamptz; exception when others then return new; end;
  if old.updated_at > b then
    raise exception 'conflit : cette fiche a été modifiée par quelqu’un d’autre entre-temps' using errcode = 'AT409';
  end if;
  return new;
end $$;
revoke all on function app_private.docs_conflict() from public, anon, authenticated;
drop trigger if exists docs_aa_conflict on public.docs;
create trigger docs_aa_conflict before update on public.docs for each row execute function app_private.docs_conflict();
