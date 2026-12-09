-- v5.56 : résumé du matin pour l'équipe Atlas (créateurs) — seulement des nombres, rien de nominatif.
-- Appelé par la fonction serveur « notify » (clé de service) ; aucun utilisateur ne peut l'appeler.
create or replace function public.creator_digest() returns jsonb
language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'requests', (select count(*) from public.member_requests r where r.status = 'pending'),
    'unpaid', (select count(*) from public.project_billing b join public.docs d on d.id = b.project and d.kind = 'project' and not d.deleted where b.paid_until < app_private.today_be()),
    'soon', (select count(*) from public.project_billing b join public.docs d on d.id = b.project and d.kind = 'project' and not d.deleted where b.paid_until between app_private.today_be() and app_private.today_be() + 3),
    'nomfa', (select count(distinct p.id) from public.profiles p
       where p.active and (p.owner or exists (select 1 from public.memberships m where m.user_id = p.id and m.role = 'admin' and m.active is not false))
         and not exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified')));
$$;
revoke all on function public.creator_digest() from public, anon, authenticated;
grant execute on function public.creator_digest() to service_role;
