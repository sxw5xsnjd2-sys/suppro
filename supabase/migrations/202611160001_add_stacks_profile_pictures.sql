-- SUPPRO Stacks: profile pictures.
--
-- Access model:
--   * Photos live in the private Storage bucket "profile-pictures". The bucket
--     has no storage.objects policies, so app users cannot list, read, upload
--     or delete any object directly. Only the profile-avatar Edge Function
--     (service role) writes, after authenticating the member, and only
--     stacks-discovery hands out short-lived signed URLs, after the same
--     Premium, visibility, moderation and blocking checks as the rest of the
--     profile. Making a profile private stops new URLs straight away.
--   * Objects are stored at <public_id>/<random uuid>.jpg. The folder is the
--     member's random public id, never their auth user id, because signed URLs
--     contain the path.
--   * public_profile_avatars records each member's current photo. It is
--     server-only (RLS on, no grants), so a member cannot point their profile
--     at someone else's file. Rows cascade with public_profiles.
--   * After a replace or removal the Edge Function deletes the previous
--     object, unless an open report captured it (kept as evidence until the
--     report is reviewed). Account deletion removes the member's folder.
--
-- Rollback: drop the functions and public_profile_avatars, drop the reports
-- column and restore the reason check from 202611150001, then empty and delete
-- the bucket from the Storage dashboard.

/* ----------------------------------------
   Private bucket (JPEG only, 1 MB maximum)
----------------------------------------- */
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-pictures', 'profile-pictures', false, 1048576, array['image/jpeg'])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

/* ----------------------------------------
   Current photo per member (server-only)
----------------------------------------- */
create table if not exists public.public_profile_avatars (
  user_id uuid primary key
    references public.public_profiles(user_id) on delete cascade,
  object_path text not null unique,
  updated_at timestamptz not null default timezone('utc', now()),
  constraint public_profile_avatars_object_path_check
    check (object_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$')
);

comment on table public.public_profile_avatars is
  'Current profile picture object in the private profile-pictures bucket. Server-only; written by the profile-avatar Edge Function.';

alter table public.public_profile_avatars enable row level security;
revoke all on table public.public_profile_avatars from public, anon, authenticated;

/* ----------------------------------------
   Reports can cover the profile picture
----------------------------------------- */
alter table public.public_profile_reports
  add column if not exists reported_avatar_path text;

alter table public.public_profile_reports
  drop constraint if exists public_profile_reports_reason_check;
alter table public.public_profile_reports
  add constraint public_profile_reports_reason_check
  check (reason in (
    'offensive_username',
    'offensive_supplement_name',
    'inappropriate_photo',
    'impersonation',
    'spam',
    'other'
  ));

/* ----------------------------------------
   Owner photo management (profile-avatar)
----------------------------------------- */
-- The member's photo folder, current object and the objects that must not be
-- deleted yet (current, or captured by an open report). Null when the member
-- has no public profile (no username).
create or replace function public.stacks_profile_avatar_state(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'public_id', profile.public_id,
    'object_path', avatar.object_path,
    'keep_paths', coalesce(
      (
        select jsonb_agg(distinct kept.path)
        from (
          select avatar.object_path as path
          where avatar.object_path is not null
          union
          select report.reported_avatar_path
          from public.public_profile_reports as report
          where report.reported_user_id = profile.user_id
            and report.status = 'open'
            and report.reported_avatar_path is not null
        ) as kept
      ),
      '[]'::jsonb
    )
  )
  from public.public_profiles as profile
  left join public.public_profile_avatars as avatar
    on avatar.user_id = profile.user_id
  where p_user is not null
    and profile.user_id = p_user
$$;

-- Sets (or with null, removes) the member's photo. The object must sit in the
-- member's own folder. Returns the new state plus the replaced object.
create or replace function public.set_stacks_profile_avatar(
  p_user uuid,
  p_object_path text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $$
declare
  v_public_id uuid;
  v_previous_path text;
begin
  select profile.public_id
  into v_public_id
  from public.public_profiles as profile
  where p_user is not null
    and profile.user_id = p_user
  for update;

  if v_public_id is null then
    raise exception using
      errcode = 'P0002',
      message = 'public_profile_required';
  end if;

  select avatar.object_path
  into v_previous_path
  from public.public_profile_avatars as avatar
  where avatar.user_id = p_user;

  if p_object_path is null then
    delete from public.public_profile_avatars
    where user_id = p_user;
  else
    if split_part(p_object_path, '/', 1) <> v_public_id::text then
      raise exception using
        errcode = '22023',
        message = 'invalid_avatar_path';
    end if;

    insert into public.public_profile_avatars (user_id, object_path, updated_at)
    values (p_user, p_object_path, timezone('utc', now()))
    on conflict (user_id) do update
    set object_path = excluded.object_path,
        updated_at = excluded.updated_at;
  end if;

  return public.stacks_profile_avatar_state(p_user)
    || jsonb_build_object(
      'previous_path',
      case when v_previous_path is distinct from p_object_path then v_previous_path end
    );
end;
$$;

/* ----------------------------------------
   Discovery returns the photo reference
----------------------------------------- */
-- Same checks as 202611150002; adds avatar_path, which stacks-discovery turns
-- into a short-lived signed URL and never returns itself.
drop function if exists public.search_stacks_profiles(uuid, text, integer);
create function public.search_stacks_profiles(
  p_viewer uuid,
  p_query text,
  p_limit integer default 20
)
returns table (
  public_id uuid,
  username text,
  has_public_stack boolean,
  avatar_path text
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
    ) as has_public_stack,
    avatar.object_path as avatar_path
  from public.stacks_discoverable_profiles(p_viewer) as found_profile
  left join public.public_profile_avatars as avatar
    on avatar.user_id = found_profile.user_id
  where found_profile.user_id <> p_viewer
    and starts_with(found_profile.username, v_query)
  order by
    (found_profile.username = v_query) desc,
    char_length(found_profile.username),
    found_profile.username
  limit v_limit;
end;
$$;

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
  v_avatar_path text := null;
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

  select avatar.object_path
  into v_avatar_path
  from public.public_profile_avatars as avatar
  where avatar.user_id = v_profile.user_id;

  return jsonb_build_object(
    'public_id', v_profile.public_id,
    'username', v_profile.username,
    'is_self', v_profile.user_id = p_viewer,
    'avatar_path', v_avatar_path,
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

-- Same as 202611150002, plus the inappropriate_photo reason and a reference to
-- the photo shown at the time, which is kept until the report is reviewed.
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
  v_avatar_path text := null;
  v_report_id uuid;
begin
  if p_viewer is null or p_public_id is null then
    return 'unavailable';
  end if;

  if p_reason is null or p_reason not in (
    'offensive_username',
    'offensive_supplement_name',
    'inappropriate_photo',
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

  select avatar.object_path
  into v_avatar_path
  from public.public_profile_avatars as avatar
  where avatar.user_id = v_target.user_id;

  insert into public.public_profile_reports (
    reporter_id,
    reported_user_id,
    reason,
    details,
    reported_username,
    reported_stack_items,
    reported_avatar_path
  )
  values (
    p_viewer,
    v_target.user_id,
    p_reason,
    v_details,
    v_target.username,
    coalesce(v_items, '[]'::jsonb),
    v_avatar_path
  )
  on conflict (reporter_id, reported_user_id) where status = 'open'
  do nothing
  returning id into v_report_id;

  return case when v_report_id is null then 'already_reported' else 'reported' end;
end;
$$;

revoke all on function public.stacks_profile_avatar_state(uuid)
  from public, anon, authenticated;
revoke all on function public.set_stacks_profile_avatar(uuid, text)
  from public, anon, authenticated;
revoke all on function public.search_stacks_profiles(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.get_stacks_profile(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.report_stacks_profile(uuid, uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.stacks_profile_avatar_state(uuid)
  to service_role;
grant execute on function public.set_stacks_profile_avatar(uuid, text)
  to service_role;
grant execute on function public.search_stacks_profiles(uuid, text, integer)
  to service_role;

/* ----------------------------------------
   Administrator review (SQL editor only)
----------------------------------------- */
-- New columns are appended, as create or replace view requires.
create or replace view stacks_admin.open_reports as
select
  report.id as report_id,
  report.created_at,
  report.reason,
  report.details,
  report.reported_username,
  profile.username as current_username,
  profile.public_id as reported_public_id,
  profile.profile_visibility,
  profile.stack_visibility,
  exists (
    select 1
    from public.public_profile_moderation as hold
    where hold.user_id = report.reported_user_id
  ) as hidden_by_moderator,
  count(*) over (partition by report.reported_user_id) as open_reports_for_member,
  report.reported_stack_items,
  report.reported_avatar_path,
  avatar.object_path as current_avatar_path
from public.public_profile_reports as report
left join public.public_profiles as profile
  on profile.user_id = report.reported_user_id
left join public.public_profile_avatars as avatar
  on avatar.user_id = report.reported_user_id
where report.status = 'open'
order by open_reports_for_member desc, report.created_at;

-- Takes down the reported member's current photo and closes their open photo
-- reports (and this report). Returns the objects to delete from Storage.
create or replace function stacks_admin.remove_profile_photo(
  p_report_id uuid,
  p_note text default null
)
returns text[]
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user_id uuid;
  v_paths text[];
begin
  select reported_user_id into v_user_id
  from public.public_profile_reports
  where id = p_report_id;

  if v_user_id is null then
    raise exception 'report % not found', p_report_id;
  end if;

  select array_remove(array_agg(distinct path), null)
  into v_paths
  from (
    select object_path as path
    from public.public_profile_avatars
    where user_id = v_user_id
    union
    select reported_avatar_path
    from public.public_profile_reports
    where reported_user_id = v_user_id
      and (id = p_report_id or (status = 'open' and reason = 'inappropriate_photo'))
  ) as photos;

  delete from public.public_profile_avatars
  where user_id = v_user_id;

  update public.public_profile_reports
  set status = 'actioned',
      reviewer_note = nullif(btrim(p_note), ''),
      reviewed_at = timezone('utc', now())
  where reported_user_id = v_user_id
    and status = 'open'
    and (id = p_report_id or reason = 'inappropriate_photo');

  return coalesce(v_paths, '{}');
end;
$$;

revoke all on all tables in schema stacks_admin from public, anon, authenticated;
revoke all on all functions in schema stacks_admin from public, anon, authenticated;

notify pgrst, 'reload schema';
