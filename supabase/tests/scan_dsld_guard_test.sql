-- NIH DSLD safeguards: the shared request budget and the circuit breaker
-- (migration 20261214180000_scan_dsld_guard.sql).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

/* ---------- Access ---------- */
select ok(not has_function_privilege('authenticated', 'public.reserve_external_api_requests(text,integer,integer,integer,timestamptz)', 'EXECUTE'), 'members cannot reserve NIH requests');
select ok(not has_function_privilege('anon', 'public.reserve_external_api_requests(text,integer,integer,integer,timestamptz)', 'EXECUTE'), 'anonymous callers cannot reserve NIH requests');
select ok(not has_function_privilege('authenticated', 'public.record_external_api_outcome(text,text,integer,integer,integer,timestamptz)', 'EXECUTE'), 'members cannot open or close the circuit');
select ok(has_function_privilege('service_role', 'public.reserve_external_api_requests(text,integer,integer,integer,timestamptz)', 'EXECUTE'), 'the Edge Functions can reserve');
select ok(has_function_privilege('service_role', 'public.record_external_api_outcome(text,text,integer,integer,integer,timestamptz)', 'EXECUTE'), 'the Edge Functions can record outcomes');
select ok(not has_table_privilege('authenticated', 'public.external_api_guards', 'SELECT'), 'members cannot read the guard');
select ok(not has_table_privilege('service_role', 'public.external_api_guards', 'UPDATE'), 'the guard changes only through its functions');
select ok((select relrowsecurity from pg_class where oid = 'public.external_api_guards'::regclass), 'row level security is on');

/* ---------- No personal or request data ---------- */
select is(
  (select array_agg(column_name::text order by column_name) from information_schema.columns
    where table_schema = 'public' and table_name = 'external_api_guards'),
  array['api', 'bucket_requests', 'bucket_start', 'consecutive_failures', 'open_until', 'updated_at'],
  'one row per API: no barcode, account, product or request columns'
);

reset role;
set local role service_role;

/* ---------- Shared budget ---------- */
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 7, 600, 20, '2026-12-14 10:00:05+00')), true, 'a lookup inside the budget is admitted');
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 14, 600, 20, '2026-12-14 10:03:00+00')), false, 'beyond the bucket it is refused');
select is((select reason from public.reserve_external_api_requests('nih_dsld', 14, 600, 20, '2026-12-14 10:03:00+00')), 'budget_exhausted', 'as budget exhausted');
select is((select retry_after_seconds from public.reserve_external_api_requests('nih_dsld', 14, 600, 20, '2026-12-14 10:09:00+00')), 60, 'until the next 10-minute bucket');
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 13, 600, 20, '2026-12-14 10:09:59+00')), true, 'what is left of the bucket can still be used');
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 1, 600, 20, '2026-12-14 10:09:59+00')), false, 'a full bucket refuses even one request');
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 20, 600, 20, '2026-12-14 10:10:00+00')), true, 'the next bucket starts empty');
reset role;
select is((select bucket_requests from public.external_api_guards where api = 'nih_dsld'), 20, 'refusals reserve nothing');
set local role service_role;
select throws_ok($$select * from public.reserve_external_api_requests('other_api', 1, 600, 116)$$, 'P0001', 'Invalid external API reservation.', 'only NIH DSLD is guarded');
select throws_ok($$select * from public.reserve_external_api_requests('nih_dsld', 0, 600, 116)$$, 'P0001', 'Invalid external API reservation.', 'a reservation needs at least one request');
select throws_ok($$select * from public.reserve_external_api_requests('nih_dsld', 1, 600, 5000)$$, 'P0001', 'Invalid external API reservation.', 'a bucket can never exceed NIH''s hourly limit');
select throws_ok($$select * from public.reserve_external_api_requests('nih_dsld', 51, 600, 116)$$, 'P0001', 'Invalid external API reservation.', 'no single lookup reserves more than 50 requests');

/* ---------- Circuit breaker: throttling ---------- */
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'throttled', 120, 3, 120, '2026-12-14 11:00:00+00')),
  '2026-12-14 11:02:00+00'::timestamptz, 'NIH throttling opens the circuit for Retry-After');
select is((select reason from public.reserve_external_api_requests('nih_dsld', 1, 600, 116, '2026-12-14 11:01:00+00')), 'circuit_open', 'every instance is refused while it is open');
select is((select retry_after_seconds from public.reserve_external_api_requests('nih_dsld', 1, 600, 116, '2026-12-14 11:01:00+00')), 60, 'with the time left');
select is((select allowed from public.reserve_external_api_requests('nih_dsld', 1, 600, 116, '2026-12-14 11:02:00+00')), true, 'and admitted once it has passed');
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'throttled', null, 3, 120, '2026-12-14 12:00:00+00')),
  '2026-12-14 12:10:00+00'::timestamptz, 'without Retry-After NIH is rested for 10 minutes');
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'throttled', 5, 3, 120, '2026-12-14 12:01:00+00')),
  '2026-12-14 12:10:00+00'::timestamptz, 'a shorter Retry-After never shortens an open circuit');
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'throttled', 99999, 3, 120, '2026-12-14 13:00:00+00')),
  '2026-12-14 14:00:00+00'::timestamptz, 'Retry-After is capped at one hour');
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'throttled', 1, 3, 120, '2026-12-14 15:00:00+00')),
  '2026-12-14 15:00:30+00'::timestamptz, 'and is at least 30 seconds');

/* ---------- Circuit breaker: repeated failures ---------- */
select is((select consecutive_failures from public.record_external_api_outcome('nih_dsld', 'failed', null, 3, 120, '2026-12-14 16:00:00+00')), 1, 'a failed lookup is counted');
select is((select consecutive_failures from public.record_external_api_outcome('nih_dsld', 'succeeded', null, 3, 120, '2026-12-14 16:00:01+00')), 0, 'a success resets the count');
select is((select consecutive_failures from public.record_external_api_outcome('nih_dsld', 'failed', null, 3, 120, '2026-12-14 16:00:02+00')), 1, 'counting starts again');
select is((select consecutive_failures from public.record_external_api_outcome('nih_dsld', 'failed', null, 3, 120, '2026-12-14 16:00:03+00')), 2, 'two in a row');
select is((select open_until from public.record_external_api_outcome('nih_dsld', 'failed', null, 3, 120, '2026-12-14 16:00:04+00')),
  '2026-12-14 16:02:04+00'::timestamptz, 'the third failure in a row rests NIH for the cooldown');
reset role;
select is((select consecutive_failures from public.external_api_guards where api = 'nih_dsld'), 0, 'and starts a new count');
set local role service_role;
select is((select reason from public.reserve_external_api_requests('nih_dsld', 1, 600, 116, '2026-12-14 16:01:00+00')), 'circuit_open', 'lookups are skipped meanwhile');
select throws_ok($$select * from public.record_external_api_outcome('nih_dsld', 'not_found', null, 3, 120)$$, 'P0001', 'Invalid external API outcome.', 'only throttled, failed and succeeded are recorded');

select * from finish();
rollback;
