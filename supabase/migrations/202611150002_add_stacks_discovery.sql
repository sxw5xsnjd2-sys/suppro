-- SUPPRO Stacks, phase 2 (part 2): discovery functions for the
-- stacks-discovery Edge Function.
--
-- Access model:
--   * public_profiles and stacks stay owner-only under RLS. No policy in this
--     migration grants cross-user reads.
--   * Every function here is executable by service_role only. The Edge
--     Function authenticates the caller (signed in, not anonymous), verifies
--     Premium with RevenueCat for search and profile views, applies rate
--     limits and then passes the verified user id as p_viewer.
--   * A member is discoverable only while, at the moment of the request:
--     profile_visibility = 'public', the Community Guidelines are accepted,
--     no administrator hold exists, the username passes the blocked-terms
--     filter, and neither member has blocked the other. A Stack is shown only
--     while stack_visibility = 'public' as well. Private, hidden, blocked and
--     missing profiles all return the same empty result.
--   * Results carry only public_id, username and the public Stack shape
--     (type, catalogue id, name, brand, image, evidence score). Auth user ids,
--     timestamps, profiles data, Tracker data and adherence are never returned.
--
-- Rollback: drop the functions below (they own no data).

create or replace function public.stacks_discoverable_profiles(p_viewer uuid)
returns table (
  user_id uuid,
  public_id uuid,
  username text,
  stack_visibility text
)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select
    profile.user_id,
    profile.public_id,
    profile.username,
    profile.stack_visibility
  from public.public_profiles as profile
  where p_viewer is not null
    and profile.profile_visibility = 'public'
    and profile.community_terms_accepted_at is not null
    and not exists (
      select 1
      from public.public_profile_moderation as hold
      where hold.user_id = profile.user_id
    )
    and not exists (
      select 1
      from public.public_profile_blocks as block
      where (block.blocker_id = p_viewer and block.blocked_id = profile.user_id)
        or (block.blocker_id = profile.user_id and block.blocked_id = p_viewer)
    )
    and not public.is_objectionable_public_text(profile.username, 'username')
$$;

-- Case-insensitive username prefix search. starts_with() treats "_" and "%"
-- literally, unlike LIKE. Exact matches first, then shorter usernames.
create or replace function public.search_stacks_profiles(
  p_viewer uuid,
  p_query text,
  p_limit integer default 20
)
returns table (
  public_id uuid,
  username text,
  has_public_stack boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_query text := ltrim(lower(btrim(coalesce(p_query, ''))), '@');
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 20);
begin
  if p_viewer is null or v_query !~ '^[a-z0-9_]{2,20}$' then
    raise exception using
      errcode = '22023',
      message = 'invalid_search_query';
  end if;

  return query
  select
    found_profile.public_id,
    found_profile.username,
    (
      found_profile.stack_visibility = 'public'
      and exists (
        select 1
        from public.stacks as stack
        where stack.user_id = found_profile.user_id
      )
    ) as has_public_stack
  from public.stacks_discoverable_profiles(p_viewer) as found_profile
  where found_profile.user_id <> p_viewer
    and starts_with(found_profile.username, v_query)
  order by
    (found_profile.username = v_query) desc,
    char_length(found_profile.username),
    found_profile.username
  limit v_limit;
end;
$$;

-- Returns null when the profile is private, hidden, blocked or missing, so the
-- caller cannot tell these apart. The Stack is rebuilt from the catalogue on
-- every read (current names, brands, images and scores) and moderated.
create or replace function public.get_stacks_profile(
  p_viewer uuid,
  p_public_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_profile record;
  v_items jsonb := null;
begin
  if p_viewer is null or p_public_id is null then
    return null;
  end if;

  select found_profile.*
  into v_profile
  from public.stacks_discoverable_profiles(p_viewer) as found_profile
  where found_profile.public_id = p_public_id;

  if not found then
    return null;
  end if;

  if v_profile.stack_visibility = 'public' then
    select stack.items
    into v_items
    from public.stacks as stack
    where stack.user_id = v_profile.user_id;
  end if;

  return jsonb_build_object(
    'public_id', v_profile.public_id,
    'username', v_profile.username,
    'is_self', v_profile.user_id = p_viewer,
    'stack',
    case
      when v_items is null then null
      else jsonb_build_object(
        'items',
        public.moderate_public_stack_items(public.build_public_stack_items(v_items))
      )
    end
  );
end;
$$;

-- Reports a member the viewer can currently see (or has blocked). One open
-- report per reporter and member; repeats return 'already_reported'.
create or replace function public.report_stacks_profile(
  p_viewer uuid,
  p_public_id uuid,
  p_reason text,
  p_details text default null
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
declare
  v_target record;
  v_details text;
  v_items jsonb := '[]'::jsonb;
  v_report_id uuid;
begin
  if p_viewer is null or p_public_id is null then
    return 'unavailable';
  end if;

  if p_reason is null or p_reason not in (
    'offensive_username',
    'offensive_supplement_name',
    'impersonation',
    'spam',
    'other'
  ) then
    raise exception using
      errcode = '22023',
      message = 'invalid_report_reason';
  end if;

  select profile.user_id, profile.username, profile.stack_visibility
  into v_target
  from public.public_profiles as profile
  where profile.public_id = p_public_id
    and profile.user_id <> p_viewer
    and (
      exists (
        select 1
        from public.stacks_discoverable_profiles(p_viewer) as found_profile
        where found_profile.user_id = profile.user_id
      )
      or exists (
        select 1
        from public.public_profile_blocks as block
        where block.blocker_id = p_viewer
          and block.blocked_id = profile.user_id
      )
    );

  if not found then
    return 'unavailable';
  end if;

  v_details := nullif(
    left(btrim(regexp_replace(coalesce(p_details, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), 500),
    ''
  );

  if v_target.stack_visibility = 'public' then
    select coalesce(stack.items, '[]'::jsonb)
    into v_items
    from public.stacks as stack
    where stack.user_id = v_target.user_id;
  end if;

  insert into public.public_profile_reports (
    reporter_id,
    reported_user_id,
    reason,
    details,
    reported_username,
    reported_stack_items
  )
  values (
    p_viewer,
    v_target.user_id,
    p_reason,
    v_details,
    v_target.username,
    coalesce(v_items, '[]'::jsonb)
  )
  on conflict (reporter_id, reported_user_id) where status = 'open'
  do nothing
  returning id into v_report_id;

  return case when v_report_id is null then 'already_reported' else 'reported' end;
end;
$$;

-- Blocking works whatever the other member's current visibility, so a member
-- can block someone who has since gone private.
create or replace function public.block_stacks_profile(
  p_viewer uuid,
  p_public_id uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
declare
  v_target_id uuid;
begin
  if p_viewer is null or p_public_id is null then
    return 'unavailable';
  end if;

  select profile.user_id
  into v_target_id
  from public.public_profiles as profile
  where profile.public_id = p_public_id;

  if v_target_id is null or v_target_id = p_viewer then
    return 'unavailable';
  end if;

  if (
    select count(*)
    from public.public_profile_blocks as block
    where block.blocker_id = p_viewer
  ) >= 1000 then
    raise exception using
      errcode = '22023',
      message = 'block_limit_reached';
  end if;

  insert into public.public_profile_blocks (blocker_id, blocked_id)
  values (p_viewer, v_target_id)
  on conflict do nothing;

  return 'blocked';
end;
$$;

create or replace function public.unblock_stacks_profile(
  p_viewer uuid,
  p_public_id uuid
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
begin
  if p_viewer is null or p_public_id is null then
    return 'unavailable';
  end if;

  delete from public.public_profile_blocks as block
  using public.public_profiles as profile
  where block.blocker_id = p_viewer
    and block.blocked_id = profile.user_id
    and profile.public_id = p_public_id;

  return 'unblocked';
end;
$$;

-- The viewer's own block list. Usernames are shown only while that member's
-- profile is public, so the list never reveals a private profile's username.
create or replace function public.list_stacks_blocks(p_viewer uuid)
returns table (
  public_id uuid,
  username text
)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select
    profile.public_id,
    case when profile.profile_visibility = 'public' then profile.username end
  from public.public_profile_blocks as block
  join public.public_profiles as profile
    on profile.user_id = block.blocked_id
  where p_viewer is not null
    and block.blocker_id = p_viewer
  order by block.created_at desc
  limit 1000
$$;

revoke all on function public.stacks_discoverable_profiles(uuid)
  from public, anon, authenticated;
revoke all on function public.search_stacks_profiles(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.get_stacks_profile(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.report_stacks_profile(uuid, uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.block_stacks_profile(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.unblock_stacks_profile(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.list_stacks_blocks(uuid)
  from public, anon, authenticated;

grant execute on function public.search_stacks_profiles(uuid, text, integer)
  to service_role;
grant execute on function public.get_stacks_profile(uuid, uuid)
  to service_role;
grant execute on function public.report_stacks_profile(uuid, uuid, text, text)
  to service_role;
grant execute on function public.block_stacks_profile(uuid, uuid)
  to service_role;
grant execute on function public.unblock_stacks_profile(uuid, uuid)
  to service_role;
grant execute on function public.list_stacks_blocks(uuid)
  to service_role;
