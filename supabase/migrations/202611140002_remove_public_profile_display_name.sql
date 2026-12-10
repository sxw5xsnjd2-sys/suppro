-- SUPPRO Stacks: the username becomes the only public identity.
--
-- Drops public.public_profiles.display_name and its check constraint.
-- Existing public profiles keep their user_id, username, both visibility
-- settings and timestamps, and published Stacks are untouched. Usernames stay
-- unique and lowercase-only (public_profiles_username_format_check), so
-- uniqueness is case-insensitive. public.profiles, including profiles.name, is
-- neither read nor changed, and is never used as a public identity.
--
-- Dependencies: no policy, trigger, function or view from 202611140001 reads
-- the column (build_public_stack_items reads the unrelated
-- supplement_products_master.display_name). The guard below re-checks function
-- bodies on the live database, and the drop is not CASCADE, so a dependent
-- view or policy aborts the migration instead of being removed with it.
--
-- Deploy order: apply this before shipping the app build that no longer sends
-- display_name. Builds from before this change still request the column, so
-- their profile screens stop loading once it is applied.
--
-- Rollback (display names are discarded and cannot be restored):
--   alter table public.public_profiles add column display_name text;

do $$
declare
  v_dependents text;
begin
  select pg_catalog.string_agg(fn.oid::regprocedure::text, ', ')
  into v_dependents
  from pg_catalog.pg_proc as fn
  join pg_catalog.pg_namespace as ns on ns.oid = fn.pronamespace
  where ns.nspname not in ('pg_catalog', 'information_schema')
    and fn.prosrc ~* 'public_profiles'
    and fn.prosrc ~* 'display_name';

  if v_dependents is not null then
    raise exception using
      errcode = '2BP01',
      message = 'public_profiles.display_name may still be used by: ' || v_dependents;
  end if;
end;
$$;

alter table public.public_profiles
  drop constraint if exists public_profiles_display_name_check;

alter table public.public_profiles
  drop column if exists display_name;

comment on table public.public_profiles is
  'Opt-in public identity for SUPPRO Stacks: a unique username plus independent profile and Stack visibility. Separate from profiles so health profile data and real names are never exposed. Owner-only until phase 2 viewer policies.';

notify pgrst, 'reload schema';
