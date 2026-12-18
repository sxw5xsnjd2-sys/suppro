-- Username availability for the onboarding username screen.
--
-- public_profiles is owner-only, so the app could only learn that a username
-- is taken by trying to claim it. This adds one read-only question a
-- signed-in member can ask while typing: "could I claim this username?"
--
-- Returns true or false, or null when the question isn't answered (the member
-- has asked too often; the app then simply shows no tick). Nothing about the
-- owner, their profile or its visibility is returned. A failed claim already
-- reveals that a username is in use, so the answer itself isn't new; the
-- limit stops it being used to list usernames in bulk.
--
-- This never reserves a username. public_profiles_username_key still decides
-- who gets it, and every rule on the table still applies to the claim.
--
-- Security definer because members can't read other rows or write quota
-- counters. The app works without this function (it shows no tick), so it can
-- be deployed before or after the app.
--
-- Rollback: drop function public.is_username_available(text).

create function public.is_username_available(p_username text)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
declare
  v_user_id uuid := auth.uid();
  v_allowed boolean;
begin
  if v_user_id is null
    or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception using errcode = '42501', message = 'sign_in_required';
  end if;

  -- The same rules as the table's checks and guard_public_profile_row(),
  -- answered before anything is counted or looked up.
  if p_username is null
    or p_username !~ '^[a-z0-9_]{3,20}$'
    or p_username ~ 'suppro'
    or p_username = any (array[
      'admin', 'administrator', 'help', 'moderator',
      'official', 'staff', 'support', 'team'
    ])
    or public.is_objectionable_public_text(p_username, 'username') then
    return false;
  end if;

  select q.allowed
  into v_allowed
  from public.enforce_edge_function_quota(
    v_user_id, 'username_availability', 60, 30, 300
  ) q;
  if not coalesce(v_allowed, false) then
    return null;
  end if;

  -- A member's own username counts as available to them.
  return not exists (
    select 1
    from public.public_profiles p
    where p.username = p_username
      and p.user_id <> v_user_id
  );
end;
$$;

comment on function public.is_username_available(text) is
  'Whether the signed-in member could claim this username: true, false, or null when asked too often. Reveals nothing else and reserves nothing.';

revoke all on function public.is_username_available(text) from public, anon, authenticated, service_role;
grant execute on function public.is_username_available(text) to authenticated;
