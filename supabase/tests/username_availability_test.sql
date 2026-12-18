begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

insert into auth.users (id, email) values
  ('a4000000-0000-4000-8000-000000000001', 'availability-one@example.test'),
  ('a4000000-0000-4000-8000-000000000002', 'availability-two@example.test');
insert into public.profiles (id, name) values
  ('a4000000-0000-4000-8000-000000000001', 'Real Name'),
  ('a4000000-0000-4000-8000-000000000002', 'Real Name')
on conflict (id) do nothing;

select ok(not has_function_privilege('anon', 'public.is_username_available(text)', 'EXECUTE'), 'signed-out callers cannot ask');
select ok(has_function_privilege('authenticated', 'public.is_username_available(text)', 'EXECUTE'), 'members can ask');
select is((select prorettype::regtype::text from pg_proc where oid = 'public.is_username_available(text)'::regprocedure),
  'boolean', 'the answer is only true, false or null');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a4000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a4000000-0000-4000-8000-000000000001', 'avail_taken_name');
select is(public.is_username_available('avail_taken_name'), true, 'a member''s own username is available to them');

select set_config('request.jwt.claims', '{"sub":"a4000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
select is((select count(*) from public.public_profiles), 0::bigint, 'another member''s profile is still unreadable');
select is(public.is_username_available('avail_taken_name'), false, 'a private member''s username is reported as unavailable');
select is(public.is_username_available('avail_free_name'), true, 'an unused username is available');
select is(public.is_username_available('ab'), false, 'too short');
select is(public.is_username_available('abcdefghijklmnopqrstu'), false, 'too long');
select is(public.is_username_available('Avail_Free'), false, 'uppercase is not a valid username');
select is(public.is_username_available('admin'), false, 'reserved');
select is(public.is_username_available('the_suppro_team'), false, 'impersonating SUPPRO');
select is(public.is_username_available(null), false, 'nothing');

-- Asking reserves nothing: the unique constraint still decides.
select lives_ok($$insert into public.public_profiles (user_id, username) values ('a4000000-0000-4000-8000-000000000002', 'avail_free_name')$$,
  'an available username can be claimed');

-- Guests (anonymous sessions) have no profile to claim a username for.
select set_config('request.jwt.claims', '{"sub":"a4000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":true}', true);
select throws_ok($$select public.is_username_available('avail_other')$$, '42501', 'sign_in_required', 'guests cannot ask');

-- Too many questions: no answer, rather than an error or a wrong one.
reset role;
insert into public.edge_function_quotas (user_id, quota_key, bucket_kind, bucket_start, request_count)
values ('a4000000-0000-4000-8000-000000000001', 'username_availability', 'day',
        date_trunc('day', now() at time zone 'utc') at time zone 'utc', 300)
on conflict (user_id, quota_key, bucket_kind, bucket_start) do update set request_count = 300;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a4000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select is(public.is_username_available('avail_other'), null, 'past the daily limit there is no answer');
select is(public.is_username_available('admin'), false, 'fixed rules are still answered');
reset role;

select * from finish();
rollback;
