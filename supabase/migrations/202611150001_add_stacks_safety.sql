-- SUPPRO Stacks, phase 2 (part 1): identity, community guidelines and
-- moderation storage for Premium discovery.
--
--   * public_profiles.public_id is a random, stable identifier for linking to a
--     profile. Auth user ids are never exposed to other users: they are also
--     RevenueCat app user ids. The id is generated and pinned server-side.
--   * community_terms_version / community_terms_accepted_at record acceptance
--     of the SUPPRO Community Guidelines. Making a profile or Stack public
--     requires acceptance; the timestamp is set by the server, not the client.
--     Profiles made public before this migration stay as they are but are left
--     out of discovery until their owner accepts.
--   * public_profile_blocked_terms filters clearly offensive or impersonating
--     usernames (refused on save, hidden in discovery) and custom supplement
--     names (replaced with "Custom supplement" before display).
--   * public_profile_blocks, public_profile_reports and
--     public_profile_moderation hold blocks, reports and administrator holds.
--     None of them is readable or writable by app users: the
--     stacks-discovery Edge Function reaches them through service-role-only
--     functions (202611150002), and administrators use the stacks_admin
--     schema from the SQL editor.
--
-- Rollback:
--   1. Drop schema stacks_admin cascade.
--   2. Restore preview_public_stack_items from 202611140001.
--   3. Drop trigger public_profiles_guard_row and functions
--      guard_public_profile_row(), moderate_public_stack_items(jsonb),
--      is_objectionable_public_text(text, text), stacks_moderation_key(text)
--      and current_stacks_community_terms_version().
--   4. Drop tables public_profile_moderation, public_profile_reports,
--      public_profile_blocks and public_profile_blocked_terms.
--   5. Drop columns public_profiles.community_terms_accepted_at,
--      community_terms_version and public_id.

/* ----------------------------------------
   Stable public identifier
----------------------------------------- */
alter table public.public_profiles
  add column if not exists public_id uuid not null default gen_random_uuid();

create unique index if not exists public_profiles_public_id_key
  on public.public_profiles (public_id);

/* ----------------------------------------
   Community guidelines acceptance
----------------------------------------- */
alter table public.public_profiles
  add column if not exists community_terms_version text,
  add column if not exists community_terms_accepted_at timestamptz;

-- Bump this (and COMMUNITY_TERMS_VERSION in features/stacks/stackPolicy.js)
-- when the guidelines change. Existing acceptances stay valid for profiles that
-- are already public; only new publishing needs the current version.
create or replace function public.current_stacks_community_terms_version()
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select '2026-11-15'::text
$$;

/* ----------------------------------------
   Objectionable text filter
----------------------------------------- */
create table if not exists public.public_profile_blocked_terms (
  term text primary key,
  match_mode text not null default 'contains',
  applies_to text not null default 'all',
  created_at timestamptz not null default timezone('utc', now()),
  constraint public_profile_blocked_terms_term_check
    check (term ~ '^[a-z]{2,40}$'),
  constraint public_profile_blocked_terms_match_mode_check
    check (match_mode in ('contains', 'token')),
  constraint public_profile_blocked_terms_applies_to_check
    check (applies_to in ('all', 'username'))
);

comment on table public.public_profile_blocked_terms is
  'Terms refused in public usernames and hidden in public custom supplement names. contains = anywhere after normalisation; token = a whole word (for terms that appear inside harmless words).';

-- Lowercases, maps common character substitutions (0 -> o, 1 -> i, $ -> s, ...)
-- and drops everything that is not a letter, so "F_u.c-k" and "fu(k" variants
-- are compared as plain letters.
create or replace function public.stacks_moderation_key(p_text text)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select regexp_replace(
    translate(lower(coalesce(p_text, '')), '013457@$!|', 'oieastasii'),
    '[^a-z]+',
    '',
    'g'
  )
$$;

create or replace function public.is_objectionable_public_text(
  p_text text,
  p_kind text
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from public.public_profile_blocked_terms as blocked
    where (blocked.applies_to = 'all' or (blocked.applies_to = 'username' and p_kind = 'username'))
      and (
        (
          blocked.match_mode = 'contains'
          and strpos(public.stacks_moderation_key(p_text), blocked.term) > 0
        )
        or (
          blocked.match_mode = 'token'
          and exists (
            select 1
            from regexp_split_to_table(lower(coalesce(p_text, '')), '[^a-z0-9@$!|]+') as token
            where public.stacks_moderation_key(token) = blocked.term
          )
        )
      )
  )
$$;

-- Starter list: clearly offensive terms and staff impersonation. Extend it from
-- the SQL editor (see stacks_admin); changes apply to discovery immediately.
insert into public.public_profile_blocked_terms (term, match_mode, applies_to)
values
  ('fuck', 'contains', 'all'),
  ('cunt', 'contains', 'all'),
  ('nigger', 'contains', 'all'),
  ('nigga', 'contains', 'all'),
  ('faggot', 'contains', 'all'),
  ('whore', 'contains', 'all'),
  ('bitch', 'contains', 'all'),
  ('porn', 'contains', 'all'),
  ('hitler', 'contains', 'all'),
  ('nazi', 'token', 'all'),
  ('wetback', 'contains', 'all'),
  ('jizz', 'contains', 'all'),
  ('retard', 'contains', 'all'),
  ('shit', 'token', 'all'),
  ('ass', 'token', 'all'),
  ('arse', 'token', 'all'),
  ('dick', 'token', 'all'),
  ('cock', 'token', 'all'),
  ('cum', 'token', 'all'),
  ('rape', 'token', 'all'),
  ('rapist', 'token', 'all'),
  ('slut', 'token', 'all'),
  ('twat', 'token', 'all'),
  ('wank', 'token', 'all'),
  ('wanker', 'token', 'all'),
  ('pussy', 'token', 'all'),
  ('fag', 'token', 'all'),
  ('kike', 'token', 'all'),
  ('chink', 'token', 'all'),
  ('spic', 'token', 'all'),
  ('paki', 'token', 'all'),
  ('tranny', 'token', 'all'),
  ('dyke', 'token', 'all'),
  ('coon', 'token', 'all'),
  ('gook', 'token', 'all'),
  ('heil', 'token', 'all'),
  ('kys', 'token', 'all'),
  ('nonce', 'token', 'all'),
  ('pedo', 'token', 'all'),
  ('paedo', 'token', 'all'),
  ('suppro', 'contains', 'username'),
  ('official', 'contains', 'username'),
  ('moderator', 'contains', 'username'),
  ('administrator', 'contains', 'username'),
  ('admin', 'token', 'username'),
  ('mod', 'token', 'username'),
  ('staff', 'token', 'username'),
  ('support', 'token', 'username'),
  ('team', 'token', 'username'),
  ('help', 'token', 'username')
on conflict (term) do nothing;

-- Public Stack items with an objectionable custom name keep their place but
-- show a neutral name. Catalogue names are never altered.
create or replace function public.moderate_public_stack_items(p_items jsonb)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select coalesce(
    jsonb_agg(
      case
        when entry.item ->> 'type' = 'custom'
          and public.is_objectionable_public_text(entry.item ->> 'name', 'supplement_name')
        then jsonb_set(entry.item, '{name}', to_jsonb('Custom supplement'::text))
        else entry.item
      end
      order by entry.ord
    ),
    '[]'::jsonb
  )
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as entry(item, ord)
$$;

-- The owner's preview shows exactly what other members would see.
create or replace function public.preview_public_stack_items(p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if auth.uid() is null
    or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception using
      errcode = '42501',
      message = 'sign in to preview your stack';
  end if;

  return public.moderate_public_stack_items(public.build_public_stack_items(p_items));
end;
$$;

/* ----------------------------------------
   Profile row guard
----------------------------------------- */
-- Runs before public_profiles_prepare_row (triggers fire in name order).
-- SECURITY DEFINER only to read the blocked terms; it touches nothing but the
-- row being written.
create or replace function public.guard_public_profile_row()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_old_terms_version text := null;
  v_old_terms_accepted_at timestamptz := null;
  v_profile_published boolean;
  v_stack_published boolean;
begin
  if tg_op = 'INSERT' then
    new.public_id := gen_random_uuid();
  else
    new.public_id := old.public_id;
    v_old_terms_version := old.community_terms_version;
    v_old_terms_accepted_at := old.community_terms_accepted_at;
  end if;

  -- Acceptance can be recorded, never withdrawn or backdated by the client.
  if new.community_terms_version is null then
    new.community_terms_version := v_old_terms_version;
  end if;
  if new.community_terms_version is distinct from v_old_terms_version then
    if new.community_terms_version <> public.current_stacks_community_terms_version() then
      raise exception using
        errcode = '23514',
        message = 'community_terms_version_invalid';
    end if;
    new.community_terms_accepted_at := timezone('utc', now());
  else
    new.community_terms_accepted_at := v_old_terms_accepted_at;
  end if;

  v_profile_published := new.profile_visibility = 'public'
    and (tg_op = 'INSERT' or old.profile_visibility is distinct from 'public');
  v_stack_published := new.stack_visibility = 'public'
    and (tg_op = 'INSERT' or old.stack_visibility is distinct from 'public');
  if (v_profile_published or v_stack_published)
    and new.community_terms_accepted_at is null then
    raise exception using
      errcode = '23514',
      message = 'community_terms_required';
  end if;

  if (tg_op = 'INSERT' or new.username is distinct from old.username)
    and public.is_objectionable_public_text(new.username, 'username') then
    raise exception using
      errcode = '23514',
      message = 'username_not_allowed';
  end if;

  return new;
end;
$$;

drop trigger if exists public_profiles_guard_row on public.public_profiles;
create trigger public_profiles_guard_row
  before insert or update on public.public_profiles
  for each row execute function public.guard_public_profile_row();

/* ----------------------------------------
   Blocks, reports and administrator holds
----------------------------------------- */
create table if not exists public.public_profile_blocks (
  blocker_id uuid not null
    references public.profiles(id) on delete cascade,
  blocked_id uuid not null
    references public.profiles(id) on delete cascade,
  created_at timestamptz not null default timezone('utc', now()),
  primary key (blocker_id, blocked_id),
  constraint public_profile_blocks_not_self_check
    check (blocker_id <> blocked_id)
);

create index if not exists public_profile_blocks_blocked_idx
  on public.public_profile_blocks (blocked_id, blocker_id);

comment on table public.public_profile_blocks is
  'Blocks hide both members from each other in discovery. Server-only.';

create table if not exists public.public_profile_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid
    references public.profiles(id) on delete set null,
  reported_user_id uuid not null
    references public.profiles(id) on delete cascade,
  reason text not null,
  details text,
  reported_username text not null,
  reported_stack_items jsonb not null default '[]'::jsonb,
  status text not null default 'open',
  reviewer_note text,
  created_at timestamptz not null default timezone('utc', now()),
  reviewed_at timestamptz,
  constraint public_profile_reports_reason_check
    check (reason in (
      'offensive_username',
      'offensive_supplement_name',
      'impersonation',
      'spam',
      'other'
    )),
  constraint public_profile_reports_details_check
    check (details is null or pg_catalog.char_length(details) between 1 and 500),
  constraint public_profile_reports_status_check
    check (status in ('open', 'actioned', 'dismissed'))
);

create unique index if not exists public_profile_reports_open_pair_key
  on public.public_profile_reports (reporter_id, reported_user_id)
  where status = 'open';

create index if not exists public_profile_reports_queue_idx
  on public.public_profile_reports (status, created_at);

comment on table public.public_profile_reports is
  'Member reports with a snapshot of the reported username and public Stack. Server-only; reviewed through stacks_admin.';

create table if not exists public.public_profile_moderation (
  user_id uuid primary key
    references public.profiles(id) on delete cascade,
  reason text,
  created_at timestamptz not null default timezone('utc', now())
);

comment on table public.public_profile_moderation is
  'Administrator holds. A row hides the member from discovery whatever their own settings. Server-only.';

alter table public.public_profile_blocked_terms enable row level security;
alter table public.public_profile_blocks enable row level security;
alter table public.public_profile_reports enable row level security;
alter table public.public_profile_moderation enable row level security;

revoke all on table public.public_profile_blocked_terms from public, anon, authenticated;
revoke all on table public.public_profile_blocks from public, anon, authenticated;
revoke all on table public.public_profile_reports from public, anon, authenticated;
revoke all on table public.public_profile_moderation from public, anon, authenticated;

revoke all on function public.current_stacks_community_terms_version()
  from public, anon, authenticated;
revoke all on function public.stacks_moderation_key(text)
  from public, anon, authenticated;
revoke all on function public.is_objectionable_public_text(text, text)
  from public, anon, authenticated;
revoke all on function public.moderate_public_stack_items(jsonb)
  from public, anon, authenticated;
revoke all on function public.guard_public_profile_row()
  from public, anon, authenticated;
revoke all on function public.preview_public_stack_items(jsonb)
  from public, anon, authenticated;
grant execute on function public.preview_public_stack_items(jsonb)
  to authenticated;

/* ----------------------------------------
   Administrator review (SQL editor only)
----------------------------------------- */
-- Not exposed through the Data API. Typical review:
--   select * from stacks_admin.open_reports;
--   select stacks_admin.hide_profile('<report id>', 'Offensive username');
--   select stacks_admin.dismiss_report('<report id>', 'Not a violation');
--   select stacks_admin.restore_profile('<public id>');
--   insert into public.public_profile_blocked_terms (term, match_mode) values ('word', 'token');
create schema if not exists stacks_admin;
revoke all on schema stacks_admin from public, anon, authenticated;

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
  report.reported_stack_items
from public.public_profile_reports as report
left join public.public_profiles as profile
  on profile.user_id = report.reported_user_id
where report.status = 'open'
order by open_reports_for_member desc, report.created_at;

-- Hides the reported member from discovery and closes their open reports.
create or replace function stacks_admin.hide_profile(
  p_report_id uuid,
  p_note text default null
)
returns integer
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_user_id uuid;
  v_closed integer;
begin
  select reported_user_id into v_user_id
  from public.public_profile_reports
  where id = p_report_id;

  if v_user_id is null then
    raise exception 'report % not found', p_report_id;
  end if;

  insert into public.public_profile_moderation (user_id, reason)
  values (v_user_id, nullif(btrim(p_note), ''))
  on conflict (user_id) do update set reason = excluded.reason;

  update public.public_profile_reports
  set status = 'actioned',
      reviewer_note = nullif(btrim(p_note), ''),
      reviewed_at = timezone('utc', now())
  where reported_user_id = v_user_id
    and status = 'open';
  get diagnostics v_closed = row_count;
  return v_closed;
end;
$$;

create or replace function stacks_admin.dismiss_report(
  p_report_id uuid,
  p_note text default null
)
returns boolean
language plpgsql
set search_path = pg_catalog
as $$
begin
  update public.public_profile_reports
  set status = 'dismissed',
      reviewer_note = nullif(btrim(p_note), ''),
      reviewed_at = timezone('utc', now())
  where id = p_report_id
    and status = 'open';
  return found;
end;
$$;

create or replace function stacks_admin.restore_profile(p_public_id uuid)
returns boolean
language plpgsql
set search_path = pg_catalog
as $$
begin
  delete from public.public_profile_moderation
  where user_id = (
    select user_id from public.public_profiles where public_id = p_public_id
  );
  return found;
end;
$$;

revoke all on all tables in schema stacks_admin from public, anon, authenticated;
revoke all on all functions in schema stacks_admin from public, anon, authenticated;
