-- A shared Stack requires a public profile.
--
-- Profile and Stack visibility were independent, so a profile could be
-- private while its Stack was still marked public ("hidden"). Viewers never
-- saw such a Stack (get_stacks_profile() only returns public profiles), but
-- the setting was misleading and the published copy stayed on the server.
--
-- From now on:
--   * Stack sharing can't be turned on while the profile is private. The
--     request is refused with check_violation 'stack_requires_public_profile';
--     the app explains that the profile must be made public first, and only
--     does that after the member chooses it.
--   * Making a profile private also turns Stack sharing off and deletes the
--     published copy in the same transaction. Shared links and open viewing
--     sessions stop working, because every view and refresh re-reads the live
--     settings.
--   * A public profile can still keep its Stack private.
--   * Nothing here ever makes a profile public.
--
-- Existing records that are already inconsistent are corrected separately by
-- 202612100003_disable_stacks_on_private_profiles.sql, for review.
--
-- Rollback: drop trigger public_profiles_enforce_visibility and function
-- enforce_public_profile_visibility(), restore the public_profiles_clear_private_stack
-- trigger and the two stacks policies from 202611140001.

create or replace function public.enforce_public_profile_visibility()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.profile_visibility = 'private' and new.stack_visibility = 'public' then
    -- Going private (or any later change to a row that predates this rule)
    -- turns sharing off rather than failing.
    if tg_op = 'UPDATE' and old.stack_visibility = 'public' then
      new.stack_visibility := 'private';
    else
      raise exception using
        errcode = '23514',
        message = 'stack_requires_public_profile';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_public_profile_visibility()
  from public, anon, authenticated;

drop trigger if exists public_profiles_enforce_visibility on public.public_profiles;
create trigger public_profiles_enforce_visibility
  before insert or update on public.public_profiles
  for each row execute function public.enforce_public_profile_visibility();

-- The published copy goes whenever the row ends up private, including when
-- the trigger above turned sharing off (a BEFORE trigger's change doesn't fire
-- an "update of stack_visibility" trigger).
drop trigger if exists public_profiles_clear_private_stack on public.public_profiles;
create trigger public_profiles_clear_private_stack
  after update on public.public_profiles
  for each row
  when (new.stack_visibility = 'private')
  execute function public.clear_private_stack();

-- A device that hasn't synchronised can't publish for a private profile.
drop policy if exists "Owners can publish their public stack" on public.stacks;
create policy "Owners can publish their public stack"
  on public.stacks
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.public_profiles as owner_profile
      where owner_profile.user_id = stacks.user_id
        and owner_profile.profile_visibility = 'public'
        and owner_profile.stack_visibility = 'public'
    )
  );

drop policy if exists "Owners can update their public stack" on public.stacks;
create policy "Owners can update their public stack"
  on public.stacks
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.public_profiles as owner_profile
      where owner_profile.user_id = stacks.user_id
        and owner_profile.profile_visibility = 'public'
        and owner_profile.stack_visibility = 'public'
    )
  );

notify pgrst, 'reload schema';
