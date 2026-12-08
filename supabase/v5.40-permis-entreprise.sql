-- v5.40 : un compte d'entreprise (sous-traitant) voit en lecture les permis et RAMS établis pour son entreprise,
--         même s'il n'a pas le droit d'en demander (un gros sous-traitant peut aussi recevoir ce droit dans ses fonctions)
create policy "docs: permis et RAMS de mon entreprise" on public.docs for select to authenticated
  using ((select app_private.is_active()) and kind in ('permit', 'rams') and app_private.can_project(project)
         and (select app_private.my_sub()) is not null and (data ->> 'subId') = (select app_private.my_sub()));
