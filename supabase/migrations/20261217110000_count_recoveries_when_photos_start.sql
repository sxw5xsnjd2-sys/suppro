-- A photo recovery counts when photo processing begins, not when a barcode
-- isn't found.
--
-- 202612100001_add_scan_recovery.sql counted a recovery as soon as a scan
-- confirmed a missing product, so a member who never took a photo still used
-- one of the month's recoveries. Now:
--   * Finding a product missing opens a recovery without using one. Leaving,
--     abandoning or letting it expire uses nothing.
--   * The first photo attempt, recorded by scan-supplement-photos after its
--     checks and before any OCR or model work, uses one. Retrying the same
--     product doesn't use another, and one that was started still counts
--     after it is closed.
--   * The monthly limit is checked when a missing product is found, as before,
--     and again at that first attempt, because several recoveries can be open
--     at once. Past it no photo is processed and no scan is charged.
--
-- The count is read from each operation's recorded attempts, so recoveries
-- opened earlier without photos stop counting straight away. No rows change.
--
-- Deploy before scan-supplement-photos, which passes p_monthly_limit. The
-- version already deployed leaves it out and gets the same limit (10).
--
-- Rollback: drop record_scan_recovery_attempt(uuid, uuid, text, integer,
-- timestamptz, integer), restore it and grant_scan_recovery() from
-- 202612100001_add_scan_recovery.sql, then drop started_scan_recoveries().

-- Recoveries whose photo processing has begun in the month starting
-- p_period_start, whatever happened to them afterwards.
create function public.started_scan_recoveries(
  p_user_id uuid,
  p_period_start date
)
returns integer
language sql
stable
set search_path = pg_catalog
as $$
  select count(*)::integer
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.feature = 'scan'
    and op.period_start = p_period_start
    and op.result ? 'recovery'
    and coalesce((op.result ->> 'attempts')::integer, 0) > 0;
$$;

-- Unchanged from 202612100001 except that "recoveries" counts only started
-- ones, so granting a recovery doesn't use one.
create or replace function public.grant_scan_recovery(
  p_user_id uuid,
  p_operation_id uuid,
  p_resource_key text,
  p_reason text,
  p_monthly_limit integer,
  p_scan_limit integer,
  p_ttl_seconds integer default 3600,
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
  v_started integer;
  v_recoveries jsonb;
begin
  if p_user_id is null
    or p_operation_id is null
    or coalesce(char_length(p_resource_key), 0) not between 1 and 200
    or p_reason is null
    or p_reason not in ('not_found', 'no_label_text')
    or coalesce(p_monthly_limit, -1) < 0
    or coalesce(p_scan_limit, -1) < 0
    or coalesce(p_ttl_seconds, 0) not between 60 and 3600 then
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

  if v_op.feature <> 'scan' or v_op.resource_key <> p_resource_key then
    return jsonb_build_object('status', 'operation_conflict');
  end if;

  if v_op.status = 'succeeded' then
    return jsonb_build_object('status', 'already_succeeded');
  end if;

  if v_op.status = 'released' and v_op.result ? 'recoveryLimit' then
    return jsonb_build_object(
      'status', 'recovery_limit',
      'recoveries', v_op.result -> 'recoveries',
      'usage', public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, v_now)
    );
  end if;

  v_started := public.started_scan_recoveries(p_user_id, v_op.period_start);

  if v_op.status = 'recovery' and v_op.expires_at > v_now then
    return jsonb_build_object(
      'status', 'recovery',
      'expiresAt', v_op.expires_at,
      'recoveries', jsonb_build_object(
        'limit', p_monthly_limit,
        'used', v_started,
        'remaining', greatest(p_monthly_limit - v_started, 0),
        'resetsAt', public.monthly_usage_resets_at(v_op.period_start)
      ),
      'usage', public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, v_now)
    );
  end if;

  if v_op.status <> 'reserved' or v_op.expires_at <= v_now then
    if v_op.status in ('reserved', 'recovery') then
      update public.monthly_usage_operations
      set status = 'expired'
      where user_id = p_user_id
        and operation_id = p_operation_id;
    end if;
    return jsonb_build_object('status', 'operation_closed');
  end if;

  if v_started >= p_monthly_limit then
    -- Never charge a confirmed miss: return its held unit and close the
    -- operation so a photo addition can't be charged to it either.
    v_recoveries := jsonb_build_object(
      'limit', p_monthly_limit,
      'used', v_started,
      'remaining', 0,
      'resetsAt', public.monthly_usage_resets_at(v_op.period_start)
    );
    update public.monthly_usage_operations
    set status = 'released',
        result = jsonb_build_object(
          'recoveryLimit', p_reason,
          'recoveries', v_recoveries
        )
    where user_id = p_user_id
      and operation_id = p_operation_id;

    return jsonb_build_object(
      'status', 'recovery_limit',
      'recoveries', v_recoveries,
      'usage', public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, v_now)
    );
  end if;

  update public.monthly_usage_operations
  set status = 'recovery',
      expires_at = v_now + make_interval(secs => p_ttl_seconds),
      result = jsonb_build_object(
        'recovery', p_reason,
        'attempts', 0,
        'grantedAt', v_now
      )
  where user_id = p_user_id
    and operation_id = p_operation_id;

  return jsonb_build_object(
    'status', 'recovery',
    'expiresAt', v_now + make_interval(secs => p_ttl_seconds),
    'recoveries', jsonb_build_object(
      'limit', p_monthly_limit,
      'used', v_started,
      'remaining', greatest(p_monthly_limit - v_started, 0),
      'resetsAt', public.monthly_usage_resets_at(v_op.period_start)
    ),
    'usage', public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, v_now)
  );
end;
$$;

-- Replaced rather than overloaded, so calls without p_monthly_limit aren't
-- ambiguous.
drop function public.record_scan_recovery_attempt(uuid, uuid, text, integer, timestamptz);

-- Counts one photo attempt against an open recovery before any OCR or model
-- work. recovery | recovery_exhausted | recovery_limit (with "recoveries")
-- | operation_conflict | operation_closed | not_found
create function public.record_scan_recovery_attempt(
  p_user_id uuid,
  p_operation_id uuid,
  p_resource_key text,
  p_max_attempts integer,
  p_now timestamptz default now(),
  p_monthly_limit integer default 10
)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_op public.monthly_usage_operations%rowtype;
  v_attempts integer;
  v_started integer;
  v_recoveries jsonb;
begin
  if p_user_id is null
    or p_operation_id is null
    or coalesce(p_max_attempts, 0) < 1
    or coalesce(p_monthly_limit, -1) < 0 then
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

  if v_op.feature <> 'scan' or v_op.resource_key <> p_resource_key then
    return jsonb_build_object('status', 'operation_conflict');
  end if;

  if v_op.status <> 'recovery' or v_op.expires_at <= v_now then
    if v_op.status = 'recovery' then
      update public.monthly_usage_operations
      set status = 'expired'
      where user_id = p_user_id
        and operation_id = p_operation_id;
    end if;
    return jsonb_build_object('status', 'operation_closed');
  end if;

  v_attempts := coalesce((v_op.result ->> 'attempts')::integer, 0);
  if v_attempts >= p_max_attempts then
    return jsonb_build_object('status', 'recovery_exhausted', 'attempts', v_attempts);
  end if;

  -- The first attempt is what uses one of the month's recoveries. Several
  -- missing products can be open at once without using any, so the limit is
  -- decided here, under the member's lock.
  if v_attempts = 0 then
    v_started := public.started_scan_recoveries(p_user_id, v_op.period_start);
    if v_started >= p_monthly_limit then
      v_recoveries := jsonb_build_object(
        'limit', p_monthly_limit,
        'used', v_started,
        'remaining', 0,
        'resetsAt', public.monthly_usage_resets_at(v_op.period_start)
      );
      update public.monthly_usage_operations
      set status = 'released',
          result = jsonb_build_object(
            'recoveryLimit', coalesce(v_op.result ->> 'recovery', 'not_found'),
            'recoveries', v_recoveries
          )
      where user_id = p_user_id
        and operation_id = p_operation_id;

      return jsonb_build_object('status', 'recovery_limit', 'recoveries', v_recoveries);
    end if;
  end if;

  update public.monthly_usage_operations
  set result = jsonb_set(
        coalesce(v_op.result, '{}'::jsonb),
        '{attempts}',
        to_jsonb(v_attempts + 1)
      )
  where user_id = p_user_id
    and operation_id = p_operation_id;

  return jsonb_build_object('status', 'recovery', 'attempts', v_attempts + 1);
end;
$$;

revoke all on function public.started_scan_recoveries(uuid, date)
  from public, anon, authenticated;
revoke all on function public.record_scan_recovery_attempt(uuid, uuid, text, integer, timestamptz, integer)
  from public, anon, authenticated;

grant execute on function public.started_scan_recoveries(uuid, date)
  to service_role;
grant execute on function public.record_scan_recovery_attempt(uuid, uuid, text, integer, timestamptz, integer)
  to service_role;
