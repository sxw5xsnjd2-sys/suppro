begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(29);

-- Fixtures (as the migration owner) ----------------------------------------
insert into auth.users (id, email)
values
  ('a2000000-0000-4000-8000-000000000001'::uuid, 'photo-viewer@example.test'),
  ('a2000000-0000-4000-8000-000000000002'::uuid, 'photo-public@example.test'),
  ('a2000000-0000-4000-8000-000000000003'::uuid, 'photo-private@example.test'),
  ('a2000000-0000-4000-8000-000000000004'::uuid, 'photo-nousername@example.test'),
  ('a2000000-0000-4000-8000-000000000005'::uuid, 'photo-blocker@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name, age)
select id, 'Real Name ' || right(id::text, 1), 30
from auth.users
where id::text like 'a2000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

create temporary table photo_members (username text primary key, public_id uuid) on commit drop;
grant select, insert on photo_members to authenticated, service_role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a2000000-0000-4000-8000-000000000001', 'photo_viewer');
update public.public_profiles set community_terms_version = '2026-11-15', profile_visibility = 'public';
insert into photo_members select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a2000000-0000-4000-8000-000000000002', 'photo_sharer');
update public.public_profiles set community_terms_version = '2026-11-15', profile_visibility = 'public';
insert into photo_members select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a2000000-0000-4000-8000-000000000003', 'photo_hidden');
insert into photo_members select username, public_id from public.public_profiles;

select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
insert into public.public_profiles (user_id, username) values ('a2000000-0000-4000-8000-000000000005', 'photo_blocker');
update public.public_profiles set community_terms_version = '2026-11-15', profile_visibility = 'public';
insert into photo_members select username, public_id from public.public_profiles;

-- App users have no way in ---------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
select throws_ok(
  $$select * from public.public_profile_avatars$$,
  '42501', null, 'members cannot read photo records'
);
select throws_ok(
  $$insert into public.public_profile_avatars (user_id, object_path)
    values ('a2000000-0000-4000-8000-000000000002',
            (select public_id from photo_members where username = 'photo_hidden') || '/e0000000-0000-4000-8000-000000000001.jpg')$$,
  '42501', null, 'members cannot point their profile at another member''s photo'
);
select throws_ok(
  $$select public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000002', null)$$,
  '42501', null, 'members cannot call the photo functions directly'
);
select throws_ok(
  $$select public.stacks_profile_avatar_state('a2000000-0000-4000-8000-000000000003')$$,
  '42501', null, 'members cannot look up another member''s photo'
);
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(
  $$select public.stacks_profile_avatar_state('a2000000-0000-4000-8000-000000000002')$$,
  '42501', null, 'the anon role cannot call the photo functions'
);
reset role;

select is(
  (select public from storage.buckets where id = 'profile-pictures'),
  false,
  'the profile-pictures bucket is private'
);
select is(
  (select file_size_limit::bigint from storage.buckets where id = 'profile-pictures'),
  1048576::bigint,
  'the bucket refuses files over 1 MB'
);
select is(
  (select allowed_mime_types from storage.buckets where id = 'profile-pictures'),
  array['image/jpeg']::text[],
  'the bucket only accepts JPEG'
);

-- The profile-avatar Edge Function (service role) -----------------------------
set local role service_role;
select is(
  public.stacks_profile_avatar_state('a2000000-0000-4000-8000-000000000004'),
  null,
  'members without a username have no photo folder'
);
select throws_ok(
  $$select public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000004',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/e0000000-0000-4000-8000-000000000001.jpg')$$,
  'P0002', 'public_profile_required', 'a photo needs a username'
);
select throws_ok(
  $$select public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000002',
      (select public_id from photo_members where username = 'photo_hidden') || '/e0000000-0000-4000-8000-000000000001.jpg')$$,
  '22023', 'invalid_avatar_path', 'a photo must be in the member''s own folder'
);
select is(
  public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000002',
    (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000001.jpg') ->> 'previous_path',
  null,
  'the first upload replaces nothing'
);
select is(
  public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000002',
    (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000002.jpg') ->> 'previous_path',
  (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000001.jpg',
  'replacing returns the previous photo so it can be deleted'
);
select lives_ok(
  $$select public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000003',
      (select public_id from photo_members where username = 'photo_hidden') || '/e0000000-0000-4000-8000-000000000003.jpg')$$,
  'members with a private profile can still set a photo'
);
select lives_ok(
  $$select public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000005',
      (select public_id from photo_members where username = 'photo_blocker') || '/e0000000-0000-4000-8000-000000000005.jpg')$$,
  'free members can set a photo (no Premium check in the database)'
);

-- Visibility, blocking and moderation (stacks-discovery) ----------------------
select is(
  (select avatar_path from public.search_stacks_profiles('a2000000-0000-4000-8000-000000000001', 'photo_sharer', 20)),
  (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000002.jpg',
  'search returns the photo of a public profile'
);
select is(
  public.get_stacks_profile('a2000000-0000-4000-8000-000000000001',
    (select public_id from photo_members where username = 'photo_hidden')),
  null,
  'a private profile''s photo is never returned'
);
select is(
  public.get_stacks_profile('a2000000-0000-4000-8000-000000000001',
    (select public_id from photo_members where username = 'photo_viewer')) ->> 'avatar_path',
  null,
  'profiles without a photo still work'
);
select is(
  public.block_stacks_profile('a2000000-0000-4000-8000-000000000005',
    (select public_id from photo_members where username = 'photo_viewer')),
  'blocked',
  'the blocker blocks the viewer'
);
select is_empty(
  $$select 1 from public.search_stacks_profiles('a2000000-0000-4000-8000-000000000001', 'photo_blocker', 20)$$,
  'a member who blocked you, and their photo, are hidden'
);

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
update public.public_profiles set profile_visibility = 'private';
reset role;
set local role service_role;
select is(
  public.get_stacks_profile('a2000000-0000-4000-8000-000000000001',
    (select public_id from photo_members where username = 'photo_sharer')),
  null,
  'making a profile private stops new photo access straight away'
);
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":false}', true);
update public.public_profiles set profile_visibility = 'public';
reset role;
set local role service_role;

select is(
  public.report_stacks_profile('a2000000-0000-4000-8000-000000000001',
    (select public_id from photo_members where username = 'photo_sharer'), 'inappropriate_photo', null),
  'reported',
  'members can report a profile picture'
);
select ok(
  public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000002',
    (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000006.jpg')
    -> 'keep_paths' ? ((select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000002.jpg'),
  'a reported photo is kept as evidence after it is replaced'
);

reset role;
select is(
  (select reported_avatar_path from stacks_admin.open_reports where reason = 'inappropriate_photo'),
  (select public_id from photo_members where username = 'photo_sharer') || '/e0000000-0000-4000-8000-000000000002.jpg',
  'admins can see which photo was reported'
);
select is(
  cardinality(stacks_admin.remove_profile_photo(
    (select report_id from stacks_admin.open_reports where reason = 'inappropriate_photo'), 'Test')),
  2,
  'admin removal lists the reported and current photos to delete'
);
select is_empty(
  $$select 1 from public.public_profile_avatars where user_id = 'a2000000-0000-4000-8000-000000000002'$$,
  'admin removal takes the photo down'
);
select is_empty(
  $$select 1 from stacks_admin.open_reports where reason = 'inappropriate_photo'$$,
  'admin removal closes the photo report'
);

set local role service_role;
select is(
  public.set_stacks_profile_avatar('a2000000-0000-4000-8000-000000000003', null) ->> 'previous_path',
  (select public_id from photo_members where username = 'photo_hidden') || '/e0000000-0000-4000-8000-000000000003.jpg',
  'removing returns the old photo so it can be deleted'
);
reset role;

-- Account deletion -------------------------------------------------------------
delete from public.profiles where id = 'a2000000-0000-4000-8000-000000000005';
select is_empty(
  $$select 1 from public.public_profile_avatars where user_id = 'a2000000-0000-4000-8000-000000000005'$$,
  'the photo record is deleted with the account'
);

select * from finish();
rollback;
