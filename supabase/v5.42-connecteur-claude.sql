-- v5.42 : connecteur Atlas pour Claude — la double authentification reste obligatoire.
-- Un jeton OAuth (Claude) naît toujours en « aal1 ». Il n'est accepté que si la personne a autorisé Claude depuis une
-- session Atlas déjà validée par la double authentification (aal2), et si la session OAuth a été créée dans les 15 minutes
-- qui suivent cette autorisation. Un mot de passe volé seul ne suffit donc toujours pas.
create table if not exists app_private.oauth_trust (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id uuid not null,
  at timestamptz not null default now(),
  primary key (user_id, client_id, at)
);
alter table app_private.oauth_trust enable row level security;

create or replace function public.oauth_attest(p_client uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  if (auth.jwt() ->> 'client_id') is not null then raise exception 'not allowed: from Atlas only'; end if;
  if not (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
          or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')) then
    raise exception 'not allowed: two-factor authentication required';
  end if;
  if not exists (select 1 from auth.oauth_clients c where c.id = p_client and c.deleted_at is null) then raise exception 'unknown client'; end if;
  delete from app_private.oauth_trust where user_id = auth.uid() and at < now() - interval '30 days';
  insert into app_private.oauth_trust (user_id, client_id) values (auth.uid(), p_client);
  return true;
end $$;
revoke all on function public.oauth_attest(uuid) from public, anon;
grant execute on function public.oauth_attest(uuid) to authenticated;

create or replace function app_private.mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified')
      or exists (select 1 from auth.sessions s join app_private.oauth_trust t on t.user_id = s.user_id and t.client_id = s.oauth_client_id
                 where s.id = nullif((select auth.jwt() ->> 'session_id'), '')::uuid and s.user_id = (select auth.uid())
                   and s.oauth_client_id is not null and s.created_at between t.at and t.at + interval '15 minutes');
$$;
