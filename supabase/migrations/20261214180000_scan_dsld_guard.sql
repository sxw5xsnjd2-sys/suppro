-- NIH DSLD safeguards for scan-barcode (see supabase/functions/_shared/dsld-guard.js).
-- NIH allows 1,000 requests per hour per IP address and Edge Function
-- instances share outgoing addresses, so the shared request budget and the
-- circuit breaker live here, where every instance sees the same state.
--
-- One row per external API. No barcode, account, product, request or event
-- columns: this is operational state, not a log, and it is never joined to
-- measurement. Independent of the measurement migrations.

create table public.external_api_guards (
  api text primary key check (api in ('nih_dsld')),
  open_until timestamptz,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  bucket_start timestamptz,
  bucket_requests integer not null default 0 check (bucket_requests >= 0),
  updated_at timestamptz not null default now()
);

alter table public.external_api_guards enable row level security;
revoke all on public.external_api_guards from public, anon, authenticated, service_role;

-- Reserves p_requests in the current bucket, or refuses: 'circuit_open'
-- while NIH is being rested, 'budget_exhausted' when the bucket is full.
-- The row lock serialises concurrent instances.
create function public.reserve_external_api_requests(
  p_api text,
  p_requests integer,
  p_bucket_seconds integer,
  p_bucket_limit integer,
  p_now timestamptz default now()
)
returns table (allowed boolean, reason text, retry_after_seconds integer, consecutive_failures integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_row public.external_api_guards;
  v_bucket timestamptz;
  v_used integer;
begin
  if p_api is distinct from 'nih_dsld'
    or coalesce(p_requests, 0) not between 1 and 50
    or coalesce(p_bucket_seconds, 0) not between 60 and 3600
    or coalesce(p_bucket_limit, 0) not between 1 and 1000 then
    raise exception 'Invalid external API reservation.';
  end if;

  insert into public.external_api_guards (api) values (p_api) on conflict (api) do nothing;
  select * into v_row from public.external_api_guards g where g.api = p_api for update;

  if v_row.open_until is not null and v_row.open_until > v_now then
    return query select false, 'circuit_open',
      greatest(1, ceil(extract(epoch from (v_row.open_until - v_now))))::integer,
      v_row.consecutive_failures;
    return;
  end if;

  v_bucket := to_timestamp(floor(extract(epoch from v_now) / p_bucket_seconds) * p_bucket_seconds);
  v_used := case when v_row.bucket_start = v_bucket then v_row.bucket_requests else 0 end;

  if v_used + p_requests > p_bucket_limit then
    update public.external_api_guards g
      set bucket_start = v_bucket, bucket_requests = v_used, updated_at = v_now
      where g.api = p_api;
    return query select false, 'budget_exhausted',
      greatest(1, ceil(extract(epoch from (v_bucket + make_interval(secs => p_bucket_seconds) - v_now))))::integer,
      v_row.consecutive_failures;
    return;
  end if;

  update public.external_api_guards g
    set bucket_start = v_bucket, bucket_requests = v_used + p_requests, updated_at = v_now
    where g.api = p_api;
  return query select true, 'ok', null::integer, v_row.consecutive_failures;
end
$$;

-- p_outcome:
--   throttled  NIH refused (429/403): rest it for Retry-After, clamped to
--              30 s .. 1 h, or 10 minutes without one
--   failed     a lookup failed (timeout, network error, 5xx); the
--              p_failure_threshold-th consecutive failure rests NIH for
--              p_failure_cooldown_seconds
--   succeeded  resets the failure count
-- An open circuit is only ever extended here, never shortened.
create function public.record_external_api_outcome(
  p_api text,
  p_outcome text,
  p_retry_after_seconds integer default null,
  p_failure_threshold integer default 3,
  p_failure_cooldown_seconds integer default 120,
  p_now timestamptz default now()
)
returns table (open_until timestamptz, consecutive_failures integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_row public.external_api_guards;
  v_rest integer;
begin
  if p_api is distinct from 'nih_dsld'
    or p_outcome is null or p_outcome not in ('throttled', 'failed', 'succeeded')
    or coalesce(p_failure_threshold, 0) not between 1 and 20
    or coalesce(p_failure_cooldown_seconds, 0) not between 10 and 3600 then
    raise exception 'Invalid external API outcome.';
  end if;

  insert into public.external_api_guards (api) values (p_api) on conflict (api) do nothing;
  select * into v_row from public.external_api_guards g where g.api = p_api for update;

  if p_outcome = 'throttled' then
    v_rest := least(3600, greatest(30, coalesce(p_retry_after_seconds, 600)));
    v_row.open_until := greatest(coalesce(v_row.open_until, v_now), v_now + make_interval(secs => v_rest));
    v_row.consecutive_failures := 0;
  elsif p_outcome = 'failed' then
    v_row.consecutive_failures := v_row.consecutive_failures + 1;
    if v_row.consecutive_failures >= p_failure_threshold then
      v_row.open_until := greatest(coalesce(v_row.open_until, v_now),
        v_now + make_interval(secs => p_failure_cooldown_seconds));
      v_row.consecutive_failures := 0;
    end if;
  else
    v_row.consecutive_failures := 0;
  end if;

  update public.external_api_guards g
    set open_until = v_row.open_until, consecutive_failures = v_row.consecutive_failures, updated_at = v_now
    where g.api = p_api;
  return query select v_row.open_until, v_row.consecutive_failures;
end
$$;

revoke all on function public.reserve_external_api_requests(text, integer, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.record_external_api_outcome(text, text, integer, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.reserve_external_api_requests(text, integer, integer, integer, timestamptz)
  to service_role;
grant execute on function public.record_external_api_outcome(text, text, integer, integer, integer, timestamptz)
  to service_role;

-- Rollback: drop both functions and the table. scan-barcode treats a missing
-- guard as unavailable and skips NIH (providers still answer).
