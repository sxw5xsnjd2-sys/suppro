-- Free "add a missing product" recovery for barcode scans.
--
-- A barcode scan that the server itself confirms as a genuine miss (SUPPRO's
-- catalogue has no product with label text, and the product-data providers
-- have none either) does not cost a free scan. The scan's reservation is
-- converted to a 'recovery' operation, which the allowance never counts. The
-- photo-assisted addition of that product continues the same operation
-- without charge.
--
-- Rules:
--   * Only scan-barcode (service_role) grants a recovery, after its own lookup.
--     There is no client-controlled "skip allowance" flag: the app can only
--     ask, and the server decides from the reservation and the lookup.
--   * A recovery is bound to the operation's barcode and lasts at most an
--     hour (p_ttl_seconds). Releasing or abandoning it closes it.
--   * Each recovery allows a few photo attempts (record_scan_recovery_attempt),
--     and a member can be granted a limited number of recoveries a month
--     (p_monthly_limit). Past either limit nothing is charged. At the monthly
--     limit the failed scan's held unit is released (the allowance is left as
--     it was before the scan) and the operation can't continue, so neither the
--     failed scan nor its photo addition can become a charged scan.
--   * Rate limits, product verification and operation-id retry protection are
--     unchanged.
--
-- Rollback: restore admit_monthly_usage() and release_monthly_usage() from
-- 202611280001_add_monthly_allowances.sql, drop grant_scan_recovery() and
-- record_scan_recovery_attempt(), set any 'recovery' rows to 'released' and
-- restore the previous status check.

alter table public.monthly_usage_operations
  drop constraint if exists monthly_usage_operations_status_check;

alter table public.monthly_usage_operations
  add constraint monthly_usage_operations_status_check
  check (status in ('reserved', 'succeeded', 'released', 'expired', 'recovery'));

/* ----------------------------------------
   Admission (adds the 'recovery' outcome)
----------------------------------------- */
-- Unchanged from 202611280001 except that
--   recovery          the free recovery of a genuinely missing product is
--                     open; continue it without charge
--   recovery_limit    the miss was confirmed but the monthly limit for adding
--                     products was reached; the scan was released, nothing
--                     is charged and the operation can't continue
-- and an expired recovery is closed like an expired reservation.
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

    if v_op.status = 'recovery' and v_op.expires_at > v_now then
      return jsonb_build_object(
        'status', 'recovery',
        'expiresAt', v_op.expires_at,
        'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
      );
    end if;

    if v_op.status = 'released' and v_op.result ? 'recoveryLimit' then
      return jsonb_build_object(
        'status', 'recovery_limit',
        'recoveries', v_op.result -> 'recoveries',
        'usage', public.monthly_usage_summary(p_user_id, p_feature, p_limit, v_now)
      );
    end if;

    if v_op.status in ('reserved', 'recovery') then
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

/* ----------------------------------------
   Release (also closes recoveries)
----------------------------------------- */
-- released | already_succeeded | operation_closed | not_found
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
    and status in ('reserved', 'recovery')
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

/* ----------------------------------------
   Granting a recovery
----------------------------------------- */
-- Called by scan-barcode only after it has confirmed the miss itself. Converts
-- an open free-tier scan reservation for the same barcode into a recovery,
-- which no longer counts towards the allowance.
--
-- Returns jsonb with "status" and, for recovery and recovery_limit,
-- "recoveries" ({limit, used, remaining, resetsAt}) and the scan "usage":
--   recovery          granted now, or already granted (idempotent)
--   recovery_limit    the member has had p_monthly_limit recoveries this
--                     month. The failed scan's held unit is released, so the
--                     scan allowance is exactly as it was before this scan,
--                     and the operation is closed so photos can't be charged
--                     to it. Asking again returns the same answer.
--   already_succeeded the scan already succeeded; there is nothing to recover
--   operation_conflict the operation id belongs to another feature/barcode
--   operation_closed  the reservation was released or expired
--   not_found         no such operation (e.g. Premium, which isn't recorded)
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
  v_granted integer;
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

  -- Recoveries keep their marker in "result" after they are released, so the
  -- monthly limit can't be reset by abandoning them.
  select count(*)::integer
  into v_granted
  from public.monthly_usage_operations as op
  where op.user_id = p_user_id
    and op.feature = 'scan'
    and op.period_start = v_op.period_start
    and op.result ? 'recovery';

  if v_op.status = 'recovery' and v_op.expires_at > v_now then
    return jsonb_build_object(
      'status', 'recovery',
      'expiresAt', v_op.expires_at,
      'recoveries', jsonb_build_object(
        'limit', p_monthly_limit,
        'used', v_granted,
        'remaining', greatest(p_monthly_limit - v_granted, 0),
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

  if v_granted >= p_monthly_limit then
    -- Never charge a confirmed miss: return its held unit and close the
    -- operation so a photo addition can't be charged to it either.
    v_recoveries := jsonb_build_object(
      'limit', p_monthly_limit,
      'used', v_granted,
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
      'used', v_granted + 1,
      'remaining', greatest(p_monthly_limit - v_granted - 1, 0),
      'resetsAt', public.monthly_usage_resets_at(v_op.period_start)
    ),
    'usage', public.monthly_usage_summary(p_user_id, 'scan', p_scan_limit, v_now)
  );
end;
$$;

-- Counts one photo attempt against an open recovery before any OCR or model
-- work. recovery | recovery_exhausted | operation_conflict | operation_closed
-- | not_found
create or replace function public.record_scan_recovery_attempt(
  p_user_id uuid,
  p_operation_id uuid,
  p_resource_key text,
  p_max_attempts integer,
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
  v_attempts integer;
begin
  if p_user_id is null
    or p_operation_id is null
    or coalesce(p_max_attempts, 0) < 1 then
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

revoke all on function public.admit_monthly_usage(uuid, text, uuid, text, boolean, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.release_monthly_usage(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.grant_scan_recovery(uuid, uuid, text, text, integer, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.record_scan_recovery_attempt(uuid, uuid, text, integer, timestamptz)
  from public, anon, authenticated;

grant execute on function public.admit_monthly_usage(uuid, text, uuid, text, boolean, integer, integer, timestamptz)
  to service_role;
grant execute on function public.release_monthly_usage(uuid, uuid)
  to service_role;
grant execute on function public.grant_scan_recovery(uuid, uuid, text, text, integer, integer, integer, timestamptz)
  to service_role;
grant execute on function public.record_scan_recovery_attempt(uuid, uuid, text, integer, timestamptz)
  to service_role;
