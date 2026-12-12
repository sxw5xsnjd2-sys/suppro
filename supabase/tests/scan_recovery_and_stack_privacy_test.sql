begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(45);

-- Fixtures ------------------------------------------------------------------
insert into auth.users (id, email)
values
  ('c2000000-0000-4000-8000-000000000001'::uuid, 'privacy-owner@example.test'),
  ('c2000000-0000-4000-8000-000000000002'::uuid, 'privacy-viewer@example.test'),
  ('c2000000-0000-4000-8000-000000000003'::uuid, 'recovery-member@example.test'),
  ('c2000000-0000-4000-8000-000000000004'::uuid, 'privacy-legacy@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name, age)
select id, 'Privacy ' || right(id::text, 1), 30
from auth.users
where id::text like 'c2000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

create temporary table member_ids (username text primary key, public_id uuid) on commit drop;
grant select, insert on member_ids to authenticated, service_role;

-- Members can't grant themselves a recovery ----------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$select public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003', gen_random_uuid(), 'barcode:1', 'not_found', 10, 3)$$,
  '42501', null, 'members cannot grant themselves a free recovery');
select throws_ok(
  $$select public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003', gen_random_uuid(), 'barcode:1', 5)$$,
  '42501', null, 'members cannot record recovery attempts');

-- A genuine miss becomes a free recovery --------------------------------------
reset role;
set local role service_role;

select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', false, 3, 900, '2026-12-10 10:00+00') ->> 'status',
  'reserved', 'the barcode scan holds one free scan while it runs');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000003', 3, 1, '2026-12-10 10:00:01+00') #>> '{scans,remaining}')::int,
  2, 'the held scan counts while the lookup runs');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', 'not_found', 10, 3, 3600, '2026-12-10 10:00:05+00') ->> 'status',
  'recovery', 'the server-confirmed miss is granted a recovery');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000003', 3, 1, '2026-12-10 10:00:06+00') #>> '{scans,remaining}')::int,
  3, 'the recovery returns the held scan to the allowance');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', 'not_found', 10, 3, 3600, '2026-12-10 10:00:07+00') ->> 'status',
  'recovery', 'asking again is idempotent');
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', false, 3, 900, '2026-12-10 10:05+00') ->> 'status',
  'recovery', 'the photo addition continues the recovery');
select is(
  public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', 5, '2026-12-10 10:05:01+00') ->> 'attempts',
  '1', 'each photo attempt is counted');
select is(
  public.finalize_monthly_usage('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', '{"source":"photo"}', '2026-12-10 10:06+00') ->> 'status',
  'operation_closed', 'a recovery can never be finalised into a charged scan');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000003', 3, 1, '2026-12-10 10:06:01+00') #>> '{scans,used}')::int,
  0, 'saving or retrying the addition uses no scans');
select is(
  (select count(*)::int
   from generate_series(1, 4) as attempt
   where public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003',
     'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', 5,
     '2026-12-10 10:07+00'::timestamptz + attempt * interval '1 second') ->> 'status' = 'recovery'),
  4, 'retries are allowed up to the attempt limit');
select is(
  public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', 5, '2026-12-10 10:08+00') ->> 'status',
  'recovery_exhausted', 'past the attempt limit nothing more runs (and nothing is charged)');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5000000000017', 'not_found', 10, 3, 3600, '2026-12-10 10:09+00') ->> 'status',
  'operation_conflict', 'a recovery is bound to its barcode');
select is(
  public.release_monthly_usage('c2000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000001') ->> 'status',
  'released', 'leaving the flow closes the recovery');
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000001', 'barcode:5099999999990', false, 3, 900, '2026-12-10 10:10+00') ->> 'status',
  'operation_closed', 'a closed recovery cannot be reopened with the same id');

-- Only genuine, open free-tier reservations qualify ----------------------------
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000002', 'barcode:5000000000024', false, 3, 900, '2026-12-11 10:00+00') ->> 'status',
  'reserved', 'a normal scan is admitted');
select is(
  public.finalize_monthly_usage('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000002', 'barcode:5000000000024', '{"source":"catalog"}', '2026-12-11 10:00:05+00') ->> 'status',
  'succeeded', 'a standalone successful scan is charged as before');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000002', 'barcode:5000000000024', 'not_found', 10, 3, 3600, '2026-12-11 10:00:06+00') ->> 'status',
  'already_succeeded', 'a successful scan cannot be turned into a free one');
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000003', 'barcode:5000000000031', false, 3, 900, '2026-12-11 11:00+00') ->> 'status',
  'reserved', 'another scan is admitted');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000003', 'barcode:5000000000031', 'not_found', 10, 3, 3600, '2026-12-11 11:30+00') ->> 'status',
  'operation_closed', 'an expired reservation cannot be recovered');
select is(
  public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000002', 'barcode:5000000000024', 5, '2026-12-11 12:00+00') ->> 'status',
  'operation_closed', 'photo attempts are only free on a recovery');
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', false, 3, 900, '2026-12-12 10:00+00') ->> 'status',
  'reserved', 'a scan for the monthly-limit check');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', 'no_label_text', 1, 3, 3600, '2026-12-12 10:00:05+00') ->> 'status',
  'recovery_limit', 'recoveries are capped per month, even after earlier ones were released');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000003', 3, 1, '2026-12-12 10:00:06+00') #>> '{scans,remaining}')::int,
  2, 'at the cap the failed scan is released: the allowance is as it was before the scan');
select is(
  public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', 'no_label_text', 1, 3, 3600, '2026-12-12 10:00:07+00') #>> '{recoveries,limit}',
  '1', 'asking again gives the same answer, with the server''s limit');
select is(
  public.admit_monthly_usage('c2000000-0000-4000-8000-000000000003', 'scan',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', false, 3, 900, '2026-12-12 10:00:08+00') ->> 'status',
  'recovery_limit', 'photos for that scan are refused with the limit, not admitted as a new scan');
select is(
  public.finalize_monthly_usage('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', '{"source":"photo"}', '2026-12-12 10:01+00') ->> 'status',
  'operation_closed', 'the failed scan can never be finalised into a charged one');
select is(
  public.record_scan_recovery_attempt('c2000000-0000-4000-8000-000000000003',
    'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', 5, '2026-12-12 10:01:01+00') ->> 'status',
  'operation_closed', 'and no free photo attempts are opened for it');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000003', 3, 1, '2026-12-12 10:02+00') #>> '{scans,remaining}')::int,
  2, 'the scan allowance is still unchanged afterwards');
select throws_ok(
  $$select public.grant_scan_recovery('c2000000-0000-4000-8000-000000000003', 'f1000000-0000-4000-8000-000000000004', 'barcode:5000000000048', 'because', 10, 3)$$,
  '22023', 'invalid_usage_request', 'only the server''s own miss reasons are accepted');

-- A shared Stack requires a public profile ------------------------------------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('c2000000-0000-4000-8000-000000000001', 'privacy_owner');
insert into member_ids select username, public_id from public.public_profiles;
select throws_ok(
  $$update public.public_profiles set stack_visibility = 'public', community_terms_version = '2026-11-15'$$,
  '23514', 'stack_requires_public_profile', 'Stack sharing cannot be turned on while the profile is private');
select lives_ok(
  $$update public.public_profiles
    set profile_visibility = 'public', stack_visibility = 'public', community_terms_version = '2026-11-15'$$,
  'making the profile public and sharing the Stack together is allowed');
insert into public.stacks (user_id, items)
values ('c2000000-0000-4000-8000-000000000001', '[{"type":"custom","name":"Morning tea"}]'::jsonb);

select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('c2000000-0000-4000-8000-000000000002', 'privacy_viewer');

reset role;
set local role service_role;
select is(
  public.open_stack_view('c2000000-0000-4000-8000-000000000002',
    (select public_id from member_ids where username = 'privacy_owner'),
    'f2000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'charged',
  'true', 'a free member''s first viewing is charged');
select is(
  public.open_stack_view('c2000000-0000-4000-8000-000000000002',
    (select public_id from member_ids where username = 'privacy_owner'),
    'f2000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'charged',
  'false', 'refreshing within the viewing is not another view');

-- Going private ends sharing and live access.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select lives_ok(
  $$update public.public_profiles set profile_visibility = 'private'$$,
  'the owner can make the profile private');
select is(
  (select stack_visibility from public.public_profiles),
  'private', 'making the profile private turns Stack sharing off');
select is_empty(
  $$select 1 from public.stacks$$,
  'and deletes the published Stack');
select throws_ok(
  $$insert into public.stacks (user_id, items)
    values ('c2000000-0000-4000-8000-000000000001', '[{"type":"custom","name":"Again"}]'::jsonb)$$,
  '42501', null, 'a device that has not synchronised cannot republish it');

reset role;
set local role service_role;
select is(
  public.open_stack_view('c2000000-0000-4000-8000-000000000002',
    (select public_id from member_ids where username = 'privacy_owner'),
    'f2000000-0000-4000-8000-000000000001', false, 1, 900, now()) ->> 'status',
  'unavailable', 'an open viewing loses access immediately');
select is(
  public.open_stack_view('c2000000-0000-4000-8000-000000000002',
    (select public_id from member_ids where username = 'privacy_owner'),
    'f2000000-0000-4000-8000-000000000002', true, 1, 900, now()) ->> 'status',
  'unavailable', 'a shared link stops working, even for Premium');

-- A public profile can keep its Stack private; refusals cost nothing.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
update public.public_profiles set profile_visibility = 'public';
select is(
  (select stack_visibility from public.public_profiles),
  'private', 'making the profile public again never re-shares the Stack');

reset role;
set local role service_role;
select is(
  public.open_stack_view('c2000000-0000-4000-8000-000000000002',
    (select public_id from member_ids where username = 'privacy_owner'),
    'f2000000-0000-4000-8000-000000000003', false, 1, 900, now()) ->> 'status',
  'preview_only', 'a public profile with a private Stack shows only the preview');
select is(
  (public.get_monthly_usage('c2000000-0000-4000-8000-000000000002', 3, 1, now()) #>> '{stackViews,used}')::int,
  1, 'private, refused and empty Stack requests did not spend the allowance');

-- Records from before the rule are corrected without making anything public.
reset role;
insert into public.public_profiles (user_id, username) values ('c2000000-0000-4000-8000-000000000004', 'privacy_legacy');
alter table public.public_profiles disable trigger public_profiles_enforce_visibility;
update public.public_profiles
set stack_visibility = 'public', community_terms_version = '2026-11-15'
where user_id = 'c2000000-0000-4000-8000-000000000004';
alter table public.public_profiles enable trigger public_profiles_enforce_visibility;
update public.public_profiles
set stack_visibility = 'private'
where profile_visibility = 'private'
  and stack_visibility = 'public';
select results_eq(
  $$select profile_visibility, stack_visibility from public.public_profiles
    where user_id = 'c2000000-0000-4000-8000-000000000004'$$,
  $$values ('private'::text, 'private'::text)$$,
  'the correction turns sharing off and leaves the profile private');

select * from finish();
rollback;
