-- SUPPRO free monthly allowances: successful scans (barcode and photo share
-- one allowance) and openings of other members' Stacks.
--
-- Access model:
--   * Every table here is server-only: RLS on, no policies, no grants to anon
--     or authenticated. Every function is executable by service_role only.
--     Edge Functions authenticate the caller, resolve their tier (RevenueCat,
--     cached in account_entitlement_cache) and pass the verified user id.
--   * Periods are calendar months in UTC. The period is pinned when an
--     operation is admitted, so an operation that finishes after midnight on
--     the 1st still counts in the month it started.
--   * Only operations admitted on the free tier count towards the allowance.
--     Premium operations are not recorded, so free usage earlier in the month
--     survives an upgrade/downgrade without being double counted.
--   * Admission takes a per-user advisory lock, so two devices racing for the
--     last unit cannot both be admitted. In-flight reservations count against
--     the allowance until they succeed, are released or expire.
--   * operation_id is chosen by the client and makes retries idempotent. It is
--     bound to one feature and resource (barcode, photo session or Stack);
--     reusing it for something else is rejected.
--
-- Rollback: drop the functions, then the three tables. No existing data is
-- changed except the widened supplement_products_master verification check.

create table if not exists public.account_entitlement_cache (
  user_id uuid primary key references auth.users (id) on delete cascade,
  is_premium boolean not null,
  entitlement_expires_at timestamptz,
  checked_at timestamptz not null default now()
);

create table if not exists public.monthly_usage_operations (
  user_id uuid not null references auth.users (id) on delete cascade,
  operation_id uuid not null,
  feature text not null,
  resource_key text not null,
  period_start date not null,
  status text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  finalized_at timestamptz,
  ended_at timestamptz,
  result jsonb,
  primary key (user_id, operation_id),
  constraint monthly_usage_operations_feature_check
    check (feature in ('scan', 'stack_view')),
  constraint monthly_usage_operations_status_check
    check (status in ('reserved', 'succeeded', 'released', 'expired')),
  constraint monthly_usage_operations_resource_key_check
    check (char_length(resource_key) between 1 and 200),
  constraint monthly_usage_operations_result_size_check
    check (result is null or pg_column_size(result) <= 262144)
);

create index if not exists monthly_usage_operations_counting_idx
  on public.monthly_usage_operations (user_id, feature, period_start)
  where status in ('reserved', 'succeeded');

alter table public.account_entitlement_cache enable row level security;
alter table public.monthly_usage_operations enable row level security;

revoke all on table public.account_entitlement_cache
  from public, anon, authenticated;
revoke all on table public.monthly_usage_operations
  from public, anon, authenticated;
grant all on table public.account_entitlement_cache to service_role;
grant all on table public.monthly_usage_operations to service_role;

/* ----------------------------------------
   Period helpers
----------------------------------------- */
create or replace function public.monthly_usage_period_start(p_now timestamptz)
returns date
language sql
immutable
set search_path = pg_catalog
as $$
  select date_trunc('month', p_now at time zone 'UTC')::date
$$;

create or replace function public.monthly_usage_resets_at(p_period_start date)
returns timestamptz
language sql
immutable
set search_path = pg_catalog
as $$
  select ((p_period_start + interval '1 month')::timestamp) at time zone 'UTC'
$$;

-- Free-tier usage for one feature in one period. Reservations that have
-- passed their expiry no longer count, even before they are swept.
create or replace function public.monthly_usage_counts(
  p_user_id uuid,
  p_feature text,
  p_period_start date,
  p_now timestamptz
)
returns table (used integer, reserved integer)
language sql
stable
set search_path = pg_catalog
as $$
  select
    count(*) filter (where op.status = 'succeeded')::integer,
    count(*) filter (
      where op.status = 'reserved' and op.expires_at > p_now
    )::integer
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.feature = p_feature
    and op.period_start = p_period_start
    and op.status in ('reserved', 'succeeded')
$$;

create or replace function public.monthly_usage_summary(
  p_user_id uuid,
  p_feature text,
  p_limit integer,
  p_now timestamptz
)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_period date := public.monthly_usage_period_start(p_now);
  v_used integer;
  v_reserved integer;
begin
  select counts.used, counts.reserved
  into v_used, v_reserved
  from public.monthly_usage_counts(p_user_id, p_feature, v_period, p_now) as counts;

  return jsonb_build_object(
    'limit', p_limit,
    'used', v_used,
    'reserved', v_reserved,
    'remaining', greatest(p_limit - v_used - v_reserved, 0),
    'periodStart', v_period,
    'resetsAt', public.monthly_usage_resets_at(v_period)
  );
end;
$$;

create or replace function public.lock_monthly_usage(p_user_id uuid)
returns void
language sql
volatile
set search_path = pg_catalog
as $$
  select pg_advisory_xact_lock(
    hashtextextended('monthly_usage:' || p_user_id::text, 0)
  )
$$;

/* ----------------------------------------
   Admission, finalisation, release
----------------------------------------- */
-- Returns jsonb with "status":
--   reserved          newly admitted, or an existing unexpired reservation
--                     for the same operation (a retry)
--   already_succeeded the operation already succeeded; "result" is returned
--                     so a retry after a dropped response is not charged again
--   quota_exceeded    free allowance used up; nothing was recorded
--   operation_conflict the operation id is bound to another feature/resource
--   operation_closed  the operation was released or expired; use a new id
--   not_recorded      premium (nothing is metered)
create or replace function public.admit_monthly_usage(
  p_user_id uuid,
  p_feature text,
  p_operation_id uuid,
  p_resource_key text,
  p_is_premium boolean,
  p_limit integer,
  p_ttl_seconds integer default 900,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_op public.monthly_usage_operations%rowtype;
  v_period date := public.monthly_usage_period_start(v_now);
  v_used integer;
  v_reserved integer;
begin
  if p_user_id is null
    or p_operation_id is null
    or p_feature is null
    or p_feature not in ('scan', 'stack_view')
    or coalesce(char_length(p_resource_key), 0) not between 1 and 200
    or coalesce(p_limit, -1) < 0
    or coalesce(p_ttl_seconds, 0) not between 30 and 3600 then
    raise exception using errcode = '22023', message = 'invalid_usage_request';
  end if;

  perform public.lock_monthly_usage(p_user_id);

  select op.*
  into v_op
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.operation_id = p_operation_id
  for update;

  if found then
    if v_op.feature <> p_feature or v_op.resource_key <> p_resource_key then
      return jsonb_build_object('status', 'operation_conflict');
    end if;

    if v_op.status = 'succeeded' then
      return jsonb_build_object(
        'status', 'already_succeeded',
        'result', v_op.result,
        'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
      );
    end if;

    if v_op.status = 'reserved' and v_op.expires_at > v_now then
      return jsonb_build_object(
        'status', 'reserved',
        'expiresAt', v_op.expires_at,
        'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
      );
    end if;

    if v_op.status = 'reserved' then
      update public.monthly_usage_operations
      set status = 'expired'
      where user_id = p_user_id
        and operation_id = p_operation_id;
    end if;

    return jsonb_build_object('status', 'operation_closed');
  end if;

  if p_is_premium then
    return jsonb_build_object('status', 'not_recorded');
  end if;

  update public.monthly_usage_operations
  set status = 'expired'
  where user_id = p_user_id
    and feature = p_feature
    and status = 'reserved'
    and expires_at <= v_now;

  select counts.used, counts.reserved
  into v_used, v_reserved
  from public.monthly_usage_counts(p_user_id, p_feature, v_period, v_now) as counts;

  if v_used + v_reserved >= p_limit then
    return jsonb_build_object(
      'status', 'quota_exceeded',
      'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
    );
  end if;

  insert into public.monthly_usage_operations (
    user_id,
    operation_id,
    feature,
    resource_key,
    period_start,
    status,
    created_at,
    expires_at
  )
  values (
    p_user_id,
    p_operation_id,
    p_feature,
    p_resource_key,
    v_period,
    'reserved',
    v_now,
    v_now + make_interval(secs => p_ttl_seconds)
  );

  return jsonb_build_object(
    'status', 'reserved',
    'expiresAt', v_now + make_interval(secs => p_ttl_seconds),
    'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
  );
end;
$$;

-- Marks an admitted reservation as successful exactly once. A reservation that
-- was released or has expired cannot be finalised (a late worker must not
-- deliver a result it no longer has admission for).
--   succeeded | already_succeeded | operation_closed | operation_conflict | not_found
create or replace function public.finalize_monthly_usage(
  p_user_id uuid,
  p_operation_id uuid,
  p_resource_key text,
  p_result jsonb default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_op public.monthly_usage_operations%rowtype;
begin
  if p_user_id is null or p_operation_id is null then
    raise exception using errcode = '22023', message = 'invalid_usage_request';
  end if;

  perform public.lock_monthly_usage(p_user_id);

  select op.*
  into v_op
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.operation_id = p_operation_id
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_op.resource_key <> p_resource_key then
    return jsonb_build_object('status', 'operation_conflict');
  end if;

  if v_op.status = 'succeeded' then
    return jsonb_build_object('status', 'already_succeeded', 'result', v_op.result);
  end if;

  if v_op.status <> 'reserved' or v_op.expires_at <= v_now then
    if v_op.status = 'reserved' then
      update public.monthly_usage_operations
      set status = 'expired'
      where user_id = p_user_id
        and operation_id = p_operation_id;
    end if;
    return jsonb_build_object('status', 'operation_closed');
  end if;

  update public.monthly_usage_operations
  set status = 'succeeded',
      finalized_at = v_now,
      result = p_result
  where user_id = p_user_id
    and operation_id = p_operation_id;

  return jsonb_build_object('status', 'succeeded');
end;
$$;

-- Releases a reservation that did not succeed. Succeeded operations are never
-- released. released | already_succeeded | operation_closed | not_found
create or replace function public.release_monthly_usage(
  p_user_id uuid,
  p_operation_id uuid
)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog
as $$
declare
  v_status text;
begin
  if p_user_id is null or p_operation_id is null then
    raise exception using errcode = '22023', message = 'invalid_usage_request';
  end if;

  perform public.lock_monthly_usage(p_user_id);

  update public.monthly_usage_operations
  set status = 'released'
  where user_id = p_user_id
    and operation_id = p_operation_id
    and status = 'reserved'
  returning status into v_status;

  if v_status is not null then
    return jsonb_build_object('status', 'released');
  end if;

  select op.status
  into v_status
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.operation_id = p_operation_id;

  return jsonb_build_object(
    'status',
    case
      when v_status is null then 'not_found'
      when v_status = 'succeeded' then 'already_succeeded'
      else 'operation_closed'
    end
  );
end;
$$;

create or replace function public.get_monthly_usage(
  p_user_id uuid,
  p_scan_limit integer,
  p_stack_view_limit integer,
  p_now timestamptz default now()
)
returns jsonb
language sql
stable
set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'scans',
    public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, coalesce(p_now, now())),
    'stackViews',
    public.monthly_usage_summary(
      p_user_id,
      'stack_view',
      p_stack_view_limit,
      coalesce(p_now, now())
    ),
    'resetsAt',
    public.monthly_usage_resets_at(
      public.monthly_usage_period_start(coalesce(p_now, now()))
    )
  )
$$;

/* ----------------------------------------
   Viewing other members' Stacks
----------------------------------------- */
-- One viewing session = one continuous opening of one member's Stack. The
-- session id is the operation id. Within an active session, refreshes are free;
-- after the viewer closes it (end_stack_view) or it expires, the same id can't
-- reopen it, and a new opening needs a new admission.
--
-- Returns jsonb with "status":
--   ok               "profile" holds the full permitted Stack
--   preview_only     the profile is visible but has no shared items (nothing
--                    was charged; "profile" has no items)
--   unavailable      private, hidden, blocked or missing (nothing charged)
--   quota_exceeded   free allowance used; nothing returned or charged
--   session_conflict the session id belongs to another Stack
--   session_closed   the session was ended or expired; open a new one
create or replace function public.open_stack_view(
  p_viewer uuid,
  p_public_id uuid,
  p_session_id uuid,
  p_is_premium boolean,
  p_limit integer,
  p_ttl_seconds integer default 900,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_profile jsonb;
  v_items jsonb;
  v_resource text;
  v_op public.monthly_usage_operations%rowtype;
  v_period date := public.monthly_usage_period_start(v_now);
  v_used integer;
  v_reserved integer;
begin
  if p_viewer is null
    or p_public_id is null
    or p_session_id is null
    or coalesce(p_limit, -1) < 0
    or coalesce(p_ttl_seconds, 0) not between 30 and 3600 then
    raise exception using errcode = '22023', message = 'invalid_usage_request';
  end if;

  v_profile := public.get_stacks_profile(p_viewer, p_public_id);
  if v_profile is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  v_items := v_profile #> '{stack,items}';
  if (v_profile ->> 'is_self')::boolean then
    return jsonb_build_object('status', 'ok', 'charged', false, 'profile', v_profile);
  end if;

  if v_items is null
    or jsonb_typeof(v_items) <> 'array'
    or jsonb_array_length(v_items) = 0 then
    return jsonb_build_object(
      'status', 'preview_only',
      'charged', false,
      'profile', v_profile - 'stack'
    );
  end if;

  if p_is_premium then
    return jsonb_build_object('status', 'ok', 'charged', false, 'profile', v_profile);
  end if;

  v_resource := 'stack:' || p_public_id::text;
  perform public.lock_monthly_usage(p_viewer);

  select op.*
  into v_op
  from public.monthly_usage_operations as op
  where op.user_id = p_viewer
    and op.operation_id = p_session_id
  for update;

  if found then
    if v_op.feature <> 'stack_view' or v_op.resource_key <> v_resource then
      return jsonb_build_object('status', 'session_conflict');
    end if;
    if v_op.status = 'succeeded' and v_op.ended_at is null and v_op.expires_at > v_now then
      return jsonb_build_object(
        'status', 'ok',
        'charged', false,
        'sessionExpiresAt', v_op.expires_at,
        'profile', v_profile
      );
    end if;
    return jsonb_build_object('status', 'session_closed');
  end if;

  select counts.used, counts.reserved
  into v_used, v_reserved
  from public.monthly_usage_counts(p_viewer, 'stack_view', v_period, v_now) as counts;

  if v_used + v_reserved >= p_limit then
    return jsonb_build_object(
      'status', 'quota_exceeded',
      'usage', public.monthly_usage_summary(p_viewer, 'stack_view', p_limit, v_now),
      'profile', v_profile - 'stack'
    );
  end if;

  insert into public.monthly_usage_operations (
    user_id,
    operation_id,
    feature,
    resource_key,
    period_start,
    status,
    created_at,
    expires_at,
    finalized_at
  )
  values (
    p_viewer,
    p_session_id,
    'stack_view',
    v_resource,
    v_period,
    'succeeded',
    v_now,
    v_now + make_interval(secs => p_ttl_seconds),
    v_now
  );

  return jsonb_build_object(
    'status', 'ok',
    'charged', true,
    'sessionExpiresAt', v_now + make_interval(secs => p_ttl_seconds),
    'usage', public.monthly_usage_summary(p_viewer, 'stack_view', p_limit, v_now),
    'profile', v_profile
  );
end;
$$;

-- Ends a viewing session (the viewer left the Stack). Idempotent.
create or replace function public.end_stack_view(
  p_viewer uuid,
  p_session_id uuid,
  p_now timestamptz default now()
)
returns text
language plpgsql
volatile
set search_path = pg_catalog
as $$
begin
  if p_viewer is null or p_session_id is null then
    return 'not_found';
  end if;

  update public.monthly_usage_operations
  set ended_at = coalesce(p_now, now())
  where user_id = p_viewer
    and operation_id = p_session_id
    and feature = 'stack_view'
    and ended_at is null;

  return 'ended';
end;
$$;

revoke all on function public.monthly_usage_period_start(timestamptz)
  from public, anon, authenticated;
revoke all on function public.monthly_usage_resets_at(date)
  from public, anon, authenticated;
revoke all on function public.monthly_usage_counts(uuid, text, date, timestamptz)
  from public, anon, authenticated;
revoke all on function public.monthly_usage_summary(uuid, text, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.lock_monthly_usage(uuid)
  from public, anon, authenticated;
revoke all on function public.admit_monthly_usage(uuid, text, uuid, text, boolean, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.finalize_monthly_usage(uuid, uuid, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke all on function public.release_monthly_usage(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.get_monthly_usage(uuid, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.open_stack_view(uuid, uuid, uuid, boolean, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.end_stack_view(uuid, uuid, timestamptz)
  from public, anon, authenticated;

grant execute on function public.monthly_usage_period_start(timestamptz)
  to service_role;
grant execute on function public.monthly_usage_resets_at(date)
  to service_role;
grant execute on function public.monthly_usage_counts(uuid, text, date, timestamptz)
  to service_role;
grant execute on function public.monthly_usage_summary(uuid, text, integer, timestamptz)
  to service_role;
grant execute on function public.lock_monthly_usage(uuid)
  to service_role;
grant execute on function public.admit_monthly_usage(uuid, text, uuid, text, boolean, integer, integer, timestamptz)
  to service_role;
grant execute on function public.finalize_monthly_usage(uuid, uuid, text, jsonb, timestamptz)
  to service_role;
grant execute on function public.release_monthly_usage(uuid, uuid)
  to service_role;
grant execute on function public.get_monthly_usage(uuid, integer, integer, timestamptz)
  to service_role;
grant execute on function public.open_stack_view(uuid, uuid, uuid, boolean, integer, integer, timestamptz)
  to service_role;
grant execute on function public.end_stack_view(uuid, uuid, timestamptz)
  to service_role;

/* ----------------------------------------
   Healthcare API products
----------------------------------------- */
-- Products first found through Healthcare API are provisional, like Go-UPC
-- and EAN-Search ones. NOT VALID keeps any row the deployed constraint already
-- tolerates; new and updated rows are checked.
alter table public.supplement_products_master
  drop constraint if exists supplement_products_master_verification_status_check;

alter table public.supplement_products_master
  add constraint supplement_products_master_verification_status_check
  check (
    verification_status is null
    or verification_status in (
      'verified',
      'go_upc_unverified',
      'ean_search_unverified',
      'open_food_facts_unverified',
      'healthcare_api_unverified',
      'photo_verified',
      'dsld_verified'
    )
  ) not valid;
