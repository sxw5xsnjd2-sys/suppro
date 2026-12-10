begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(52);

-- Fixtures ------------------------------------------------------------------
insert into auth.users (id, email)
values
  ('c1000000-0000-4000-8000-000000000001'::uuid, 'allowance-free@example.test'),
  ('c1000000-0000-4000-8000-000000000002'::uuid, 'allowance-month@example.test'),
  ('c1000000-0000-4000-8000-000000000003'::uuid, 'allowance-owner@example.test'),
  ('c1000000-0000-4000-8000-000000000004'::uuid, 'allowance-viewer@example.test'),
  ('c1000000-0000-4000-8000-000000000005'::uuid, 'allowance-private@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name, age)
select id, 'Allowance ' || right(id::text, 1), 30
from auth.users
where id::text like 'c1000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

create temporary table member_ids (username text primary key, public_id uuid) on commit drop;
grant select, insert on member_ids to authenticated, service_role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('c1000000-0000-4000-8000-000000000003', 'allowance_owner');
update public.public_profiles
set community_terms_version = '2026-11-15', profile_visibility = 'public', stack_visibility = 'public';
insert into public.stacks (user_id, items)
values ('c1000000-0000-4000-8000-000000000003', '[{"type":"custom","name":"Morning tea"}]'::jsonb);
insert into member_ids select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('c1000000-0000-4000-8000-000000000005', 'allowance_private');
insert into member_ids select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('c1000000-0000-4000-8000-000000000004', 'allowance_viewer');
update public.public_profiles
set community_terms_version = '2026-11-15', profile_visibility = 'public', stack_visibility = 'public';
insert into member_ids select username, public_id from public.public_profiles;

-- App roles cannot touch allowances or entitlements ---------------------------
-- (The evidence-lockdown checks are deferred with their migration:
-- supabase/migrations-deferred/tests/premium_evidence_lockdown_test.sql.)
select throws_ok($$select * from public.monthly_usage_operations$$, '42501', null,
  'members cannot read usage records');
select throws_ok(
  $$insert into public.monthly_usage_operations (user_id, operation_id, feature, resource_key, period_start, status, expires_at)
    values ('c1000000-0000-4000-8000-000000000004', gen_random_uuid(), 'scan', 'barcode:1', current_date, 'released', now())$$,
  '42501', null, 'members cannot write usage records');
select throws_ok($$select * from public.account_entitlement_cache$$, '42501', null,
  'members cannot read cached entitlements');
select throws_ok(
  $$select public.admit_monthly_usage('c1000000-0000-4000-8000-000000000004', 'scan', gen_random_uuid(), 'barcode:1', true, 3)$$,
  '42501', null, 'members cannot admit their own scans');
select throws_ok(
  $$select public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000004', gen_random_uuid(), 'barcode:1')$$,
  '42501', null, 'members cannot finalise their own scans');
select throws_ok(
  $$select public.get_monthly_usage('c1000000-0000-4000-8000-000000000001', 3, 1)$$,
  '42501', null, 'members cannot read another member''s usage');
select throws_ok(
  $$select public.open_stack_view('c1000000-0000-4000-8000-000000000004', (select public_id from member_ids where username = 'allowance_owner'), gen_random_uuid(), true, 1)$$,
  '42501', null, 'members cannot open Stacks without the metering function');


-- Scans: admission, idempotency and the shared allowance ----------------------
reset role;
set local role service_role;

select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', false, 3, 900, '2026-11-10 10:00+00') ->> 'status',
  'reserved', 'a first free scan is admitted');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', false, 3, 900, '2026-11-10 10:00:05+00') ->> 'status',
  'reserved', 'retrying the same scan resumes its reservation');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000001', 3, 1, '2026-11-10 10:00:06+00') #>> '{scans,remaining}')::int,
  2, 'a retried admission is not charged twice');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000001', 'barcode:9999999999999', false, 3, 900, '2026-11-10 10:00:07+00') ->> 'status',
  'operation_conflict', 'a scan id cannot be reused for a different barcode');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', '{"source":"catalog"}', '2026-11-10 10:00:10+00') ->> 'status',
  'succeeded', 'the barcode scan succeeds');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', '{"source":"again"}', '2026-11-10 10:00:11+00') ->> 'status',
  'already_succeeded', 'finalising twice is idempotent');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', false, 3, 900, '2026-11-10 10:01+00') #>> '{result,source}',
  'catalog', 'a retry after success recovers the stored result');
select is(
  public.release_monthly_usage('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001') ->> 'status',
  'already_succeeded', 'a successful scan cannot be released');

-- Photo scan (2) and another barcode scan (3) share the same allowance.
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000002', 'barcode:5000000000017', false, 3, 900, '2026-11-11 10:00+00') ->> 'status',
  'reserved', 'a photo scan is admitted from the same allowance');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000002', 'barcode:5000000000017', '{"source":"photo"}', '2026-11-11 10:00:30+00') ->> 'status',
  'succeeded', 'the photo scan succeeds');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000003', 'barcode:5000000000024', false, 3, 900, '2026-11-12 10:00+00') ->> 'status',
  'reserved', 'a third scan is admitted while one remains');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000004', 'barcode:5000000000031', false, 3, 900, '2026-11-12 10:00:01+00') ->> 'status',
  'quota_exceeded', 'an in-flight reservation holds the last scan (no race for it)');
select is(
  public.release_monthly_usage('c1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000003') ->> 'status',
  'released', 'a failed scan is released');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000003', 'barcode:5000000000024', false, 3, 900, '2026-11-12 10:01+00') ->> 'status',
  'operation_closed', 'a released scan id cannot be revived');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000004', 'barcode:5000000000031', false, 3, 900, '2026-11-12 10:02+00') ->> 'status',
  'reserved', 'the released scan is available again');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000001',
    'd1000000-0000-4000-8000-000000000004', 'barcode:5000000000031', null, '2026-11-12 10:02:30+00') ->> 'status',
  'succeeded', 'the third successful scan');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000005', 'barcode:5012345678900', false, 3, 900, '2026-11-20 10:00+00') ->> 'status',
  'quota_exceeded', 'a fourth scan, even of an already-cached product, is refused');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000006', 'barcode:5012345678900', true, 3, 900, '2026-11-20 10:00+00') ->> 'status',
  'not_recorded', 'Premium scans are not metered or recorded');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000001', 3, 1, '2026-11-20 10:00+00') #>> '{scans,used}')::int,
  3, 'Premium use does not spend or reset free usage');

-- Expiry and late workers.
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000002', 'scan',
    'd2000000-0000-4000-8000-000000000001', 'barcode:5000000000048', false, 3, 900, '2026-11-15 10:00+00') ->> 'status',
  'reserved', 'a reservation is taken');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000002', 3, 1, '2026-11-15 10:20+00') #>> '{scans,remaining}')::int,
  3, 'an expired reservation stops counting');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000002',
    'd2000000-0000-4000-8000-000000000001', 'barcode:5000000000048', null, '2026-11-15 10:20+00') ->> 'status',
  'operation_closed', 'a late worker cannot deliver after its reservation expired');

-- Month boundary: the period is pinned at admission.
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000002', 'scan',
    'd2000000-0000-4000-8000-000000000002', 'barcode:5000000000055', false, 3, 900, '2026-11-30 23:58+00') ->> 'status',
  'reserved', 'a scan starts just before midnight UTC on the last day');
select is(
  public.finalize_monthly_usage('c1000000-0000-4000-8000-000000000002',
    'd2000000-0000-4000-8000-000000000002', 'barcode:5000000000055', null, '2026-12-01 00:02+00') ->> 'status',
  'succeeded', 'and finishes after midnight');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000002', 3, 1, '2026-11-30 23:59+00') #>> '{scans,used}')::int,
  1, 'it counts in the month it started');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000002', 3, 1, '2026-12-01 00:03+00') #>> '{scans,used}')::int,
  0, 'the new month starts with a full allowance');
select is(
  public.get_monthly_usage('c1000000-0000-4000-8000-000000000002', 3, 1, '2026-11-15 10:00+00') ->> 'resetsAt',
  '2026-12-01T00:00:00+00:00', 'the reset time is 00:00 UTC on the 1st');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000001', 'scan',
    'd1000000-0000-4000-8000-000000000007', 'barcode:5012345678900', false, 3, 900, '2026-12-02 09:00+00') ->> 'status',
  'reserved', 'last month''s used allowance does not carry over');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000004', 3, 1, '2026-11-20 10:00+00') #>> '{scans,used}')::int,
  0, 'one member''s scans never count against another');

-- Stack views ---------------------------------------------------------------
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'status',
  'ok', 'the first opening of another member''s Stack is allowed');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000001', false, 1, 900, now()) #>> '{profile,stack,items,0,name}',
  'Morning tea', 'it carries the Stack contents');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000004', 3, 1, now()) #>> '{stackViews,used}')::int,
  1, 'refreshing within the session is not another view');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_viewer'),
    'e1000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'status',
  'ok', 'a member viewing their own Stack is never metered');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000003',
    (select public_id from member_ids where username = 'allowance_viewer'),
    'e3000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'status',
  'preview_only', 'opening a Stack with nothing shared is not charged');
select is(
  (public.get_monthly_usage('c1000000-0000-4000-8000-000000000003', 3, 1, now()) #>> '{stackViews,used}')::int,
  0, 'so the allowance is untouched');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000003',
    (select public_id from member_ids where username = 'allowance_private'),
    'e3000000-0000-4000-8000-000000000002', false, 1, 900, now()) ->> 'status',
  'unavailable', 'private profiles are unavailable and not charged');

select is(public.end_stack_view('c1000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000001'),
  'ended', 'closing the Stack ends the viewing');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'status',
  'session_closed', 'an ended viewing cannot be replayed');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000002', false, 1, 900, now()) ->> 'status',
  'quota_exceeded', 'reopening the same Stack is another view and is refused');
select ok(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000003', false, 1, 900, now()) #> '{profile,stack}' is null,
  'a refused opening returns no Stack contents');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000004', true, 1, 900, now()) ->> 'status',
  'ok', 'Premium viewers have no monthly cap');
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e2000000-0000-4000-8000-000000000001', false, 1, 900, now() - interval '20 minutes') ->> 'status',
  'quota_exceeded', 'a free viewer still cannot open more after Premium use');
select is(
  public.admit_monthly_usage('c1000000-0000-4000-8000-000000000004', 'scan',
    'e1000000-0000-4000-8000-000000000001', 'barcode:5012345678900', false, 3, 900, now()) ->> 'status',
  'operation_conflict', 'a viewing session id cannot be reused as a scan');

-- Unsharing revokes future access.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c1000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
update public.public_profiles set stack_visibility = 'private';
reset role;
set local role service_role;
select is(
  public.open_stack_view('c1000000-0000-4000-8000-000000000004',
    (select public_id from member_ids where username = 'allowance_owner'),
    'e1000000-0000-4000-8000-000000000005', true, 1, 900, now()) ->> 'status',
  'preview_only', 'an unshared Stack is no longer returned, even to Premium');

-- Account deletion removes allowance records.
reset role;
delete from auth.users where id = 'c1000000-0000-4000-8000-000000000001';
select is(
  (select count(*)::int from public.monthly_usage_operations where user_id = 'c1000000-0000-4000-8000-000000000001'),
  0, 'deleting an account deletes its usage records');

select * from finish();
rollback;
