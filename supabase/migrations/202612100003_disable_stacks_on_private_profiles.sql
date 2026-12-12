-- One-off correction for review: profiles that are private but still have Stack
-- sharing switched on ("hidden" Stacks) get sharing switched off, and their
-- published copy is deleted (public_profiles_clear_private_stack).
--
-- Profiles are never made public here. Members who want to share again choose
-- it in Profile & Privacy.
--
-- To see the affected records before applying (read-only):
--   select user_id, public_id, username, updated_at
--   from public.public_profiles
--   where profile_visibility = 'private' and stack_visibility = 'public';
--
-- Rollback: not needed for viewers (these Stacks were never visible). The
-- previous setting isn't restored, because it is no longer allowed.

update public.public_profiles
set stack_visibility = 'private'
where profile_visibility = 'private'
  and stack_visibility = 'public';

-- Stack copies left behind by any earlier inconsistency.
delete from public.stacks as stack
using public.public_profiles as owner_profile
where owner_profile.user_id = stack.user_id
  and (
    owner_profile.profile_visibility = 'private'
    or owner_profile.stack_visibility = 'private'
  );
