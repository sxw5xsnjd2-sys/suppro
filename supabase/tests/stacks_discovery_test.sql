begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(36);

-- Fixtures (as the migration owner) ----------------------------------------
insert into auth.users (id, email)
values
  ('a1000000-0000-4000-8000-000000000001'::uuid, 'discover-viewer@example.test'),
  ('a1000000-0000-4000-8000-000000000002'::uuid, 'discover-public@example.test'),
  ('a1000000-0000-4000-8000-000000000003'::uuid, 'discover-private@example.test'),
  ('a1000000-0000-4000-8000-000000000004'::uuid, 'discover-nostack@example.test'),
  ('a1000000-0000-4000-8000-000000000005'::uuid, 'discover-blocker@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name, age, sex, height_cm, weight_kg)
select id, 'Real Name ' || right(id::text, 1), 30, 'female', 170, 60
from auth.users
where id::text like 'a1000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

create temporary table member_ids (username text primary key, public_id uuid) on commit drop;
grant select, insert on member_ids to authenticated, service_role;

-- Members create their own profiles through RLS --------------------------------
set local role authenticated;

select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$insert into public.public_profiles (user_id, username, profile_visibility)
    values ('a1000000-0000-4000-8000-000000000002', 'stack_sharer', 'public')$$,
  '23514', 'community_terms_required',
  'publishing a profile requires the Community Guidelines'
);
insert into public.public_profiles (user_id, username, public_id)
values ('a1000000-0000-4000-8000-000000000002', 'stack_sharer', 'ffffffff-ffff-4fff-8fff-ffffffffffff');
select isnt(
  (select public_id from public.public_profiles),
  'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid,
  'clients cannot choose their public id'
);
update public.public_profiles
set community_terms_version = '2026-11-15', community_terms_accepted_at = '2000-01-01',
    profile_visibility = 'public', stack_visibility = 'public';
select ok(
  (select community_terms_accepted_at > now() - interval '1 hour' from public.public_profiles),
  'guideline acceptance is timestamped by the server'
);
insert into public.stacks (user_id, items)
values ('a1000000-0000-4000-8000-000000000002', '[
  {"type":"custom","name":"Morning tea","dose":"2 cups","time":"08:00"},
  {"type":"custom","name":"Fuck this blend"}
]'::jsonb);
insert into member_ids select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a1000000-0000-4000-8000-000000000003', 'stack_hidden');
update public.public_profiles
set community_terms_version = '2026-11-15', profile_visibility = 'public', stack_visibility = 'public';
insert into public.stacks (user_id, items) values ('a1000000-0000-4000-8000-000000000003', '[{"type":"custom","name":"Secret"}]'::jsonb);
-- Going private turns Stack sharing off too (202612100002).
update public.public_profiles set profile_visibility = 'private';
insert into member_ids select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a1000000-0000-4000-8000-000000000004', 'stack_quiet');
update public.public_profiles set community_terms_version = '2026-11-15', profile_visibility = 'public';
insert into member_ids select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a1000000-0000-4000-8000-000000000005', 'stack_blocker');
update public.public_profiles set community_terms_version = '2026-11-15', profile_visibility = 'public';
insert into member_ids select username, public_id from public.public_profiles;

select throws_ok(
  $$update public.public_profiles set username = 'f_u_c_k_off'$$,
  '23514', 'username_not_allowed',
  'offensive usernames are refused'
);
select throws_ok(
  $$update public.public_profiles set username = 'admin_rhami'$$,
  '23514', 'username_not_allowed',
  'staff impersonation is refused'
);
-- Past the 30-day username cooldown (202611170001) for each rename below.
reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles
set username_changed_at = now() - interval '720 hours'
where user_id = 'a1000000-0000-4000-8000-000000000005';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
select lives_ok(
  $$update public.public_profiles set username = 'badminton_blocker'$$,
  'harmless words containing a blocked term are allowed'
);
reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles
set username_changed_at = now() - interval '720 hours'
where user_id = 'a1000000-0000-4000-8000-000000000005';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
update public.public_profiles set username = 'stack_blocker';

select results_eq(
  $$select (public.preview_public_stack_items('[{"type":"custom","name":"sh1t tea"},{"type":"custom","name":"Cumin"}]'::jsonb) -> 0 ->> 'name')
    || ',' || (public.preview_public_stack_items('[{"type":"custom","name":"Cumin"}]'::jsonb) -> 0 ->> 'name')$$,
  $$values ('Custom supplement,Cumin')$$,
  'the owner preview masks offensive custom names only'
);

-- App users cannot reach discovery or moderation directly ----------------------
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$select * from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000001', 'stack', 20)$$,
  '42501', null, 'authenticated users cannot call search directly'
);
select throws_ok(
  $$select public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer'))$$,
  '42501', null, 'authenticated users cannot call profile directly'
);
select throws_ok(
  $$select public.block_stacks_profile('a1000000-0000-4000-8000-000000000002', (select public_id from member_ids where username = 'stack_blocker'))$$,
  '42501', null, 'authenticated users cannot block on behalf of others'
);
select throws_ok($$select * from public.public_profile_reports$$, '42501', null, 'reports are not readable');
select throws_ok($$select * from public.public_profile_blocks$$, '42501', null, 'blocks are not readable');
select throws_ok($$select * from public.public_profile_blocked_terms$$, '42501', null, 'the blocklist is not readable');
select throws_ok($$select * from stacks_admin.open_reports$$, '42501', null, 'the admin queue is not reachable');
select is_empty(
  $$select 1 from public.public_profiles where user_id <> 'a1000000-0000-4000-8000-000000000001'$$,
  'RLS still prevents cross-user reads of public_profiles'
);
select is_empty(
  $$select 1 from public.stacks where user_id <> 'a1000000-0000-4000-8000-000000000001'$$,
  'RLS still prevents cross-user reads of stacks'
);

reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(
  $$select * from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000001', 'stack', 20)$$,
  '42501', null, 'the anon role cannot call search'
);

-- The Edge Function (service role) ------------------------------------------
reset role;
set local role service_role;

select results_eq(
  $$select username, has_public_stack
    from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000001', 'STACK_', 20)$$,
  $$values ('stack_quiet'::text, false), ('stack_sharer'::text, true), ('stack_blocker'::text, false)$$,
  'search is a case-insensitive literal prefix match; private profiles never appear'
);
select is_empty(
  $$select 1 from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000002', 'stack_sharer', 20)$$,
  'members do not find themselves'
);
select throws_ok(
  $$select * from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000001', 's', 20)$$,
  '22023', 'invalid_search_query', 'searches need at least 2 characters'
);
select throws_ok(
  $$select * from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000001', 'st%', 20)$$,
  '22023', 'invalid_search_query', 'wildcards are refused'
);

select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_hidden')),
  null,
  'a profile made private is unavailable, Stack included'
);
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_quiet')) -> 'stack',
  'null'::jsonb,
  'a public profile with a private Stack shows no Stack'
);
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer')) -> 'stack' -> 'items',
  '[
    {"type":"custom","id":null,"name":"Morning tea","brand":null,"image_url":null,"evidence_score":null},
    {"type":"custom","id":null,"name":"Custom supplement","brand":null,"image_url":null,"evidence_score":null}
  ]'::jsonb,
  'a public Stack shows only the public shape, with offensive custom names masked'
);
select is(
  (select array_agg(key order by key) from jsonb_object_keys(
    public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer'))
  ) as key),
  -- avatar_path (202611160001) is a Storage reference the Edge Function signs
  -- and never returns.
  array['avatar_path', 'is_self', 'public_id', 'stack', 'username'],
  'profile results carry no user id, real name or timestamps'
);

-- Blocking -------------------------------------------------------------------
select is(
  public.block_stacks_profile('a1000000-0000-4000-8000-000000000005', (select public_id from member_ids where username = 'stack_sharer')),
  'blocked',
  'members can block'
);
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000005', (select public_id from member_ids where username = 'stack_sharer')),
  null,
  'the blocker cannot view the blocked member'
);
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000002', (select public_id from member_ids where username = 'stack_blocker')),
  null,
  'the blocked member cannot view the blocker'
);
select is_empty(
  $$select 1 from public.search_stacks_profiles('a1000000-0000-4000-8000-000000000002', 'stack_blocker', 20)$$,
  'the blocked member cannot find the blocker'
);
select is(
  public.unblock_stacks_profile('a1000000-0000-4000-8000-000000000005', (select public_id from member_ids where username = 'stack_sharer')),
  'unblocked',
  'members can unblock'
);

-- Reporting and moderation -----------------------------------------------------
select is(
  public.report_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer'), 'offensive_supplement_name', 'Rude name'),
  'reported',
  'members can report a profile they can see'
);
select is(
  public.report_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer'), 'spam', null),
  'already_reported',
  'repeat reports are idempotent while one is open'
);
select is(
  public.report_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_hidden'), 'spam', null),
  'unavailable',
  'private profiles cannot be reported (or confirmed to exist)'
);

reset role;
select stacks_admin.hide_profile(
  (select report_id from stacks_admin.open_reports where current_username = 'stack_sharer' limit 1),
  'Offensive custom name'
);
set local role service_role;
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_sharer')),
  null,
  'an administrator hold hides the member from discovery'
);

-- Privacy changes and account deletion ----------------------------------------
reset role;
update public.public_profiles set profile_visibility = 'private'
where user_id = 'a1000000-0000-4000-8000-000000000004';
set local role service_role;
select is(
  public.get_stacks_profile('a1000000-0000-4000-8000-000000000001', (select public_id from member_ids where username = 'stack_quiet')),
  null,
  'making a profile private hides it immediately'
);

reset role;
delete from public.profiles where id = 'a1000000-0000-4000-8000-000000000002';
select is_empty(
  $$select 1 from public.public_profile_reports where reported_user_id = 'a1000000-0000-4000-8000-000000000002'
    union all select 1 from public.public_profile_moderation where user_id = 'a1000000-0000-4000-8000-000000000002'
    union all select 1 from public.public_profile_blocks where 'a1000000-0000-4000-8000-000000000002' in (blocker_id, blocked_id)$$,
  'deleting an account removes their blocks, holds and the reports about them'
);

select * from finish();
rollback;
