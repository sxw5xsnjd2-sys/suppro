begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(25);

-- The whole test is one transaction, so now() is fixed: "x hours ago" below is
-- exact. The owner (no member session) moves the timestamp back to simulate
-- time passing; members can't.

insert into auth.users (id, email)
values
  ('a3000000-0000-4000-8000-000000000001'::uuid, 'cooldown-member@example.test'),
  ('a3000000-0000-4000-8000-000000000002'::uuid, 'cooldown-other@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name)
select id, 'Real Name'
from auth.users
where id::text like 'a3000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

create temporary table cooldown_ids (label text primary key, value uuid) on commit drop;
grant select, insert on cooldown_ids to authenticated, service_role;

-- Another member already owns "taken_name".
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a3000000-0000-4000-8000-000000000002', 'taken_name');

-- First username ---------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select lives_ok(
  $$insert into public.public_profiles (user_id, username, username_changed_at)
    values ('a3000000-0000-4000-8000-000000000001', 'first_pick', '2000-01-01')$$,
  'the first username can be chosen without restriction'
);
select is(
  (select username_changed_at from public.public_profiles),
  now(),
  'choosing the first username starts the cooldown from server time, ignoring the client''s value'
);
insert into cooldown_ids select 'public_id', public_id from public.public_profiles;
select throws_ok(
  $$update public.public_profiles set username = 'second_pick'$$,
  '23514', 'username_change_cooldown',
  'the username cannot be changed straight after choosing it'
);

-- Too soon ---------------------------------------------------------------------
reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles set username_changed_at = now() - interval '1 day'
where user_id = 'a3000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$update public.public_profiles set username = 'second_pick'$$,
  '23514', 'username_change_cooldown',
  'changing after 1 day is refused'
);

reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles set username_changed_at = now() - interval '696 hours'
where user_id = 'a3000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$update public.public_profiles set username = 'second_pick'$$,
  '23514', 'username_change_cooldown',
  'changing after 29 days is refused'
);

reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles set username_changed_at = now() - interval '719 hours 59 minutes 59 seconds'
where user_id = 'a3000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$update public.public_profiles set username = 'second_pick'$$,
  '23514', 'username_change_cooldown',
  'changing one second before 30 x 24 hours is refused'
);
select is(
  (select username from public.public_profiles),
  'first_pick',
  'refused changes leave the username as it was'
);

-- Other settings don't reset the cooldown ----------------------------------------
select lives_ok(
  $$update public.public_profiles
    set profile_visibility = 'public', community_terms_version = '2026-11-15'$$,
  'privacy settings and guideline acceptance can still change during the cooldown'
);
select lives_ok(
  $$update public.public_profiles set stack_visibility = 'public'$$,
  'Stack visibility can still change during the cooldown'
);
insert into public.stacks (user_id, items)
values ('a3000000-0000-4000-8000-000000000001', '[{"type":"custom","name":"Morning tea"}]'::jsonb);
select is(
  (select username_changed_at from public.public_profiles),
  now() - interval '719 hours 59 minutes 59 seconds',
  'privacy, Stack and guideline changes don''t reset the cooldown'
);

-- Manipulating the timestamp -----------------------------------------------------
select lives_ok(
  $$update public.public_profiles set username_changed_at = '2000-01-01'$$,
  'writing the timestamp is accepted but has no effect'
);
select is(
  (select username_changed_at from public.public_profiles),
  now() - interval '719 hours 59 minutes 59 seconds',
  'members cannot move the cooldown timestamp'
);
select throws_ok(
  $$update public.public_profiles
    set username = 'second_pick', username_changed_at = '2000-01-01'$$,
  '23514', 'username_change_cooldown',
  'backdating the timestamp in the same update doesn''t bypass the cooldown'
);
select lives_ok(
  $$update public.public_profiles set username_changed_at = null$$,
  'clearing the timestamp is ignored (checked below)'
);
select throws_ok(
  $$delete from public.public_profiles where user_id = 'a3000000-0000-4000-8000-000000000001'$$,
  '42501', null,
  'members cannot delete and recreate their profile to skip the cooldown'
);

-- Profile picture changes don't touch the cooldown -------------------------------
reset role;
select set_config('request.jwt.claims', '', true);
set local role service_role;
select lives_ok(
  $$select public.set_stacks_profile_avatar('a3000000-0000-4000-8000-000000000001',
      (select value from cooldown_ids where label = 'public_id') || '/e0000000-0000-4000-8000-0000000000aa.jpg')$$,
  'a profile picture can be set during the cooldown'
);
reset role;
select is(
  (select username_changed_at from public.public_profiles where user_id = 'a3000000-0000-4000-8000-000000000001'),
  now() - interval '719 hours 59 minutes 59 seconds',
  'profile picture changes don''t reset the cooldown'
);

-- Exactly 30 days ----------------------------------------------------------------
update public.public_profiles set username_changed_at = now() - interval '720 hours'
where user_id = 'a3000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a3000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$update public.public_profiles set username = 'taken_name'$$,
  '23505', null,
  'usernames stay unique after the cooldown'
);
select lives_ok(
  $$update public.public_profiles set username = 'second_pick'$$,
  'the username can be changed after exactly 30 x 24 hours'
);
select is(
  (select username_changed_at from public.public_profiles),
  now(),
  'a successful change starts a new cooldown'
);
select throws_ok(
  $$update public.public_profiles set username = 'third_pick'$$,
  '23514', 'username_change_cooldown',
  'another change straight away is refused again'
);
select is(
  (select public_id from public.public_profiles),
  (select value from cooldown_ids where label = 'public_id'),
  'the public id stays the same when the username changes'
);
select is(
  (select count(*)::integer from public.stacks where user_id = 'a3000000-0000-4000-8000-000000000001'),
  1,
  'the published Stack stays with the member after a rename'
);
reset role;
select is(
  (select count(*)::integer from public.public_profile_avatars where user_id = 'a3000000-0000-4000-8000-000000000001'),
  1,
  'the profile picture stays with the member after a rename'
);

-- Administrators can still rename (for example an offensive username) -----------
select set_config('request.jwt.claims', '', true);
select lives_ok(
  $$update public.public_profiles set username = 'renamed_member'
    where user_id = 'a3000000-0000-4000-8000-000000000001'$$,
  'an administrator can rename a member during the cooldown'
);

select * from finish();
rollback;
