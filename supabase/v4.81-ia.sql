-- v4.81 : IA — compteur d'usage par personne et par jour (plafond de coût). Réservé au service (fonction « ai »).
create table if not exists app_private.ai_usage (user_id uuid not null, day date not null default current_date, n int not null default 0, primary key (user_id, day));
alter table app_private.ai_usage enable row level security;
create or replace function public.ai_take(p_user uuid, p_max int) returns boolean language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  insert into app_private.ai_usage as a (user_id, day, n) values (p_user, current_date, 1)
  on conflict (user_id, day) do update set n = a.n + 1 returning n into v;
  return v <= p_max;
end $$;
revoke all on function public.ai_take(uuid, int) from public, anon, authenticated;
grant execute on function public.ai_take(uuid, int) to service_role;
