-- Atlas v4.95 — retours et idées (amélioration continue)
-- Chaque personne active peut envoyer un retour (kind = 'feedback') ; elle relit les siens (règle « lecture » existante),
-- les admins et créateurs lisent tout et sont les seuls à pouvoir le modifier (statut, réponse).
drop policy if exists "docs: retour création" on public.docs;
create policy "docs: retour création" on public.docs for insert to authenticated
  with check ((select app_private.is_active()) and kind = 'feedback' and owner = (select auth.uid())
    and coalesce(data ->> 'status', 'new') = 'new' and coalesce(data ->> 'reply', '') = ''
    and length(coalesce(data ->> 'text', '')) between 1 and 2000);

-- le type « feedback » doit aussi être autorisé par la contrainte de la table
alter table public.docs drop constraint docs_kind_check;
alter table public.docs add constraint docs_kind_check check (kind = any (array['inspection', 'action', 'observation', 'incident', 'permit', 'rams', 'event', 'equipment', 'chemical', 'metric', 'article', 'sub', 'plan', 'project', 'summary', 'catalog', 'staff', 'lift', 'eqreq', 'feedback']));
