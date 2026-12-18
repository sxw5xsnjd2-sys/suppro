-- A photo recovery counts when photo processing begins, not when a barcode
-- isn't found (20261217110000_count_recoveries_when_photos_start.sql).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(30);

insert into auth.users (id, email)
values
  ('c3000000-0000-4000-8000-000000000001'::uuid, 'recovery-count@example.test'),
  ('c3000000-0000-4000-8000-000000000002'::uuid, 'recovery-other@example.test')
on conflict (id) do nothing;

-- Short forms. n picks the operation; its barcode follows from n.
create function pg_temp.op(n integer) returns uuid language sql immutable as
$$ select ('f3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.miss(n integer, p_at timestamptz, p_limit integer default 2) returns jsonb language plpgsql as $$
begin
  perform public.admit_monthly_usage('c3000000-0000-4000-8000-000000000001', 'scan', pg_temp.op(n), 'barcode:' || n, false, 3, 900, p_at);
  return public.grant_scan_recovery('c3000000-0000-4000-8000-000000000001', pg_temp.op(n), 'barcode:' || n, 'not_found', p_limit, 3, 3600, p_at + interval '1 second');
end $$;
create function pg_temp.photos(n integer, p_at timestamptz, p_limit integer default 2) returns jsonb language sql as
$$ select public.record_scan_recovery_attempt('c3000000-0000-4000-8000-000000000001', pg_temp.op(n), 'barcode:' || n, 5, p_at, p_limit) $$;
create function pg_temp.started(p_period date default '2026-12-01') returns integer language sql as
$$ select public.started_scan_recoveries('c3000000-0000-4000-8000-000000000001', p_period) $$;
create function pg_temp.scans(p_key text, p_at timestamptz) returns integer language sql as
$$ select (public.get_monthly_usage('c3000000-0000-4000-8000-000000000001', 3, 1, p_at) #>> array['scans', p_key])::integer $$;

-- Members can't call the counting functions -----------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$select public.started_scan_recoveries('c3000000-0000-4000-8000-000000000001', '2026-12-01')$$,
  '42501', null, 'members cannot read recovery counts directly');
select throws_ok(
  $$select public.record_scan_recovery_attempt('c3000000-0000-4000-8000-000000000001', gen_random_uuid(), 'barcode:1', 5, now(), 1000)$$,
  '42501', null, 'members cannot record attempts or choose their own limit');
reset role;

-- A missing product uses nothing until photos are processed --------------------
select is(pg_temp.miss(1, '2026-12-10 10:00+00') #>> '{recoveries,used}', '0', 'finding a product missing uses no recovery');
select is(pg_temp.started(), 0, 'the open recovery is not counted');
select is(pg_temp.scans('remaining', '2026-12-10 10:01+00'), 3, 'and no scan is held or used');
select is(public.release_monthly_usage('c3000000-0000-4000-8000-000000000001', pg_temp.op(1)) ->> 'status',
  'released', 'the member leaves without taking photos');
select is(pg_temp.started(), 0, 'leaving without photos uses no recovery');
select is(
  (select count(*)::int from generate_series(2, 9) as n
   where pg_temp.miss(n, '2026-12-10 11:00+00'::timestamptz + n * interval '1 minute') ->> 'status' = 'recovery'),
  8, 'misses without photos never reach the monthly limit');
select is(pg_temp.started(), 0, 'none of them is counted');

-- The first processed photos use one; retries don't -----------------------------
select is(pg_temp.photos(2, '2026-12-10 11:20+00') ->> 'status', 'recovery', 'photo processing begins');
select is(pg_temp.started(), 1, 'the first attempt uses one recovery');
select is(pg_temp.photos(2, '2026-12-10 11:21+00') ->> 'attempts', '2', 'a retry for the same product is another attempt');
select is(pg_temp.started(), 1, 'but not another recovery');
select is(public.grant_scan_recovery('c3000000-0000-4000-8000-000000000001', pg_temp.op(2), 'barcode:2', 'not_found', 2, 3, 3600, '2026-12-10 11:22+00') #>> '{recoveries,used}',
  '1', 'asking again reports the started recovery once');
select is(pg_temp.photos(3, '2026-12-10 11:23+00') ->> 'status', 'recovery', 'photos for a second product');
select is(pg_temp.started(), 2, 'use a second recovery');

-- The limit holds even with several recoveries already open ---------------------
select is(pg_temp.photos(4, '2026-12-10 11:24+00') ->> 'status', 'recovery_limit', 'past the limit an open recovery cannot start');
select is(pg_temp.photos(2, '2026-12-10 11:25+00') ->> 'status', 'recovery', 'a product already started can still be retried at the limit');
select is(
  public.admit_monthly_usage('c3000000-0000-4000-8000-000000000001', 'scan', pg_temp.op(4), 'barcode:4', false, 3, 900, '2026-12-10 11:26+00')
    - 'usage',
  jsonb_build_object('status', 'recovery_limit', 'recoveries',
    jsonb_build_object('limit', 2, 'used', 2, 'remaining', 0, 'resetsAt', '2027-01-01 00:00+00'::timestamptz)),
  'sending its photos again gets the same answer, with the allowance');
select is(public.finalize_monthly_usage('c3000000-0000-4000-8000-000000000001', pg_temp.op(4), 'barcode:4', '{"source":"photo"}', '2026-12-10 11:27+00') ->> 'status',
  'operation_closed', 'and it can never become a charged scan');
select is(pg_temp.started(), 2, 'the refused product is not counted');
select is(pg_temp.miss(20, '2026-12-10 11:28+00') ->> 'status', 'recovery_limit', 'a new missing product is told about the limit straight away');
select is(pg_temp.scans('remaining', '2026-12-10 11:29+00'), 3, 'no scan was used by any of this');

-- Started recoveries keep counting; the limit can't be reset ---------------------
select is(public.release_monthly_usage('c3000000-0000-4000-8000-000000000001', pg_temp.op(2)) ->> 'status', 'released', 'a started product is closed');
select is(pg_temp.started(), 2, 'and still counts');

-- Other months and accounts are separate -----------------------------------------
select is(pg_temp.miss(30, '2027-01-02 10:00+00') #>> '{recoveries,used}', '0', 'a new month starts from zero');
select is(public.started_scan_recoveries('c3000000-0000-4000-8000-000000000002', '2026-12-01'), 0, 'another account is unaffected');

-- The scan-supplement-photos version already deployed calls without a limit -------
select is(
  public.record_scan_recovery_attempt(p_user_id => 'c3000000-0000-4000-8000-000000000001', p_operation_id => pg_temp.op(5),
    p_resource_key => 'barcode:5', p_max_attempts => 5) ->> 'status',
  'operation_closed', 'the earlier call form still works (this recovery has expired by now)');
select is(
  (select count(*)::int from pg_proc where proname = 'record_scan_recovery_attempt' and pronamespace = 'public'::regnamespace),
  1, 'there is one version of the function');
select throws_ok(
  $$select pg_temp.photos(6, '2026-12-10 11:30+00', -1)$$,
  '22023', 'invalid_usage_request', 'a negative limit is refused');

select * from finish();
rollback;
