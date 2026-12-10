-- SUPPRO Stacks: usernames can be changed once every 30 days.
--
-- Rules (enforced here, whatever the app sends):
--   * The first username is free to choose. Saving it, and every later
--     successful change, records public_profiles.username_changed_at from the
--     database clock (now(), an absolute UTC instant; never the device clock).
--   * A member's change is refused with 23514 'username_change_cooldown' until
--     30 x 24 hours have passed since username_changed_at.
--   * Members can't set username_changed_at themselves: inserts always use
--     now(), and updates keep the stored value unless the username really
--     changes. Visibility, Community Guidelines and profile picture changes
--     therefore never reset the cooldown (pictures live in another table).
--   * Administrators (SQL editor, no member session) may rename a member or
--     adjust the timestamp; see docs/stacks-moderation.md.
--   * Members can no longer delete their public_profiles row directly. The
--     app never did this, and it would otherwise reset the cooldown (and
--     orphan their profile picture). Account deletion is unaffected: it
--     removes public.profiles with the service role, which cascades.
--
-- Existing members: username_changed_at is backfilled from created_at, the
-- only timestamp that is certain to be a username selection (updated_at also
-- moves on visibility changes). Stacks launched on 14 November 2026, so
-- existing usernames unlock 30 days after the profile was created. A member who
-- renamed after creating their profile gets the shorter wait, never a longer
-- one. The backfill doesn't touch updated_at or any other column.
--
-- Unchanged: usernames, uniqueness and validation, public_id, Stacks, blocks,
-- reports and profile pictures (all keyed by user_id).
--
-- Rollback: drop trigger public_profiles_guard_username and function
-- guard_public_profile_username(), drop column username_changed_at, and
-- restore the delete grant and "Owners can delete their public profile"
-- policy from 202611140001.

/* ----------------------------------------
   Last username selection or change
----------------------------------------- */
alter table public.public_profiles
  add column if not exists username_changed_at timestamptz;

alter table public.public_profiles disable trigger public_profiles_prepare_row;
alter table public.public_profiles disable trigger public_profiles_guard_row;

update public.public_profiles
set username_changed_at = created_at
where username_changed_at is null;

alter table public.public_profiles enable trigger public_profiles_prepare_row;
alter table public.public_profiles enable trigger public_profiles_guard_row;

alter table public.public_profiles
  alter column username_changed_at set default now(),
  alter column username_changed_at set not null;

comment on column public.public_profiles.username_changed_at is
  'When the username was last chosen or changed (server time). Members can change it again 30 x 24 hours later. Set by guard_public_profile_username().';

/* ----------------------------------------
   Cooldown guard
----------------------------------------- */
-- Runs after public_profiles_guard_row (triggers fire in name order), so an
-- offensive username is still reported as username_not_allowed.
create or replace function public.guard_public_profile_username()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  -- Any request with a member's session (authenticated or anon). The SQL
  -- editor has no JWT; Edge Functions use service_role and never rename.
  v_is_member boolean :=
    coalesce(auth.jwt() ->> 'role', '') not in ('', 'service_role');
  v_available_at timestamptz;
begin
  if tg_op = 'INSERT' then
    if v_is_member or new.username_changed_at is null then
      new.username_changed_at := now();
    end if;
    return new;
  end if;

  if new.username is distinct from old.username then
    if v_is_member then
      v_available_at := old.username_changed_at + interval '720 hours';
      if now() < v_available_at then
        raise exception using
          errcode = '23514',
          message = 'username_change_cooldown',
          hint = to_char(v_available_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
      end if;
      new.username_changed_at := now();
    elsif new.username_changed_at is not distinct from old.username_changed_at then
      new.username_changed_at := now();
    end if;
  elsif v_is_member or new.username_changed_at is null then
    new.username_changed_at := old.username_changed_at;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_public_profile_username()
  from public, anon, authenticated;

drop trigger if exists public_profiles_guard_username on public.public_profiles;
create trigger public_profiles_guard_username
  before insert or update on public.public_profiles
  for each row execute function public.guard_public_profile_username();

/* ----------------------------------------
   No self-service deletion of the profile row
----------------------------------------- */
drop policy if exists "Owners can delete their public profile"
  on public.public_profiles;
revoke delete on table public.public_profiles from authenticated;

notify pgrst, 'reload schema';
