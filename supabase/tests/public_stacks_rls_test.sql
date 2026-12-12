begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(30);

-- Fixtures (as the migration owner) ----------------------------------------
insert into auth.users (id, email)
values
  ('a0000000-0000-4000-8000-00000000000a'::uuid, 'stack-owner@example.test'),
  ('b0000000-0000-4000-8000-00000000000b'::uuid, 'stack-viewer@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, name, age, sex, height_cm, weight_kg)
values
  ('a0000000-0000-4000-8000-00000000000a'::uuid, 'Real Name A', 34, 'female', 170, 60),
  ('b0000000-0000-4000-8000-00000000000b'::uuid, 'Real Name B', 41, 'male', 180, 80)
on conflict (id) do nothing;

insert into public.off_products (id, barcode, name, ingredients)
values (
  'c0000000-0000-4000-8000-00000000000c'::uuid,
  '5000000000001',
  'Stacks test magnesium',
  'Magnesium'
);

insert into public.supplement_products_master (
  product_id,
  display_name,
  name_source,
  image_url,
  image_thumbnail_url,
  overall_evidence_score,
  overall_evidence_calculation_version,
  overall_evidence_calculated_at
)
values (
  'c0000000-0000-4000-8000-00000000000c'::uuid,
  'Magnesium Glycinate 400',
  'test',
  'https://images.example.test/full.png',
  'https://images.example.test/thumb.png',
  71.6,
  'test-v1',
  now()
);

insert into public.off_products_ai_naming (
  product_id,
  content_hash,
  naming_prompt_version,
  display_name,
  brand_name
)
values (
  'c0000000-0000-4000-8000-00000000000c'::uuid,
  'hash',
  'test-v1',
  'Magnesium Glycinate 400',
  'Acme Labs'
);

insert into public.supplements (id, name, evidence_score, status)
values (
  'd0000000-0000-4000-8000-00000000000d'::uuid,
  'Stacks Test Vitamin D3',
  82,
  'approved'
);

create temporary table stack_payload on commit drop as
select '[
  {"type":"supplement_product","id":"c0000000-0000-4000-8000-00000000000c","name":"Client name","brand":"Fake","image_url":"https://evil.example/x.png","evidence_score":100,"dose":"400 mg","time":"08:00"},
  {"type":"active_ingredient","id":"d0000000-0000-4000-8000-00000000000d","name":"Vit D","daysOfWeek":[1,2,3]},
  {"type":"custom","name":"  My\npre-workout ","takenTimesByDate":{"2026-11-14":"08:00"}},
  {"type":"custom","name":"my pre-workout"},
  {"type":"dose_log","name":"should be dropped"},
  "not an object"
]'::jsonb as items;
grant select on stack_payload to authenticated;

-- Schema ---------------------------------------------------------------------
select columns_are(
  'public',
  'public_profiles',
  array[
    'user_id',
    'username',
    'profile_visibility',
    'stack_visibility',
    'created_at',
    'updated_at',
    'public_id',
    'community_terms_version',
    'community_terms_accepted_at',
    'username_changed_at'
  ],
  'public profiles hold only the username, visibility, link id, guideline and username-change columns'
);

select hasnt_column(
  'public',
  'public_profiles',
  'display_name',
  'public profiles no longer store a display name'
);

select has_column(
  'public',
  'profiles',
  'name',
  'the private profiles.name column is unchanged'
);

-- Owner A -------------------------------------------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}',
  true
);

select lives_ok(
  $$insert into public.public_profiles (user_id, username)
    values ('a0000000-0000-4000-8000-00000000000a', 'gym_rat')$$,
  'owner can create a public profile'
);

select results_eq(
  $$select profile_visibility, stack_visibility from public.public_profiles$$,
  $$values ('private'::text, 'private'::text)$$,
  'profile and stack visibility both default to private'
);

select throws_ok(
  $$insert into public.stacks (user_id, items)
    select 'a0000000-0000-4000-8000-00000000000a', items from stack_payload$$,
  '42501',
  null,
  'a private Stack cannot be published'
);

select lives_ok(
  $$update public.public_profiles
    set profile_visibility = 'public', stack_visibility = 'public',
        community_terms_version = '2026-11-15'$$,
  'owner can make the profile and Stack public (accepting the Community Guidelines)'
);

select lives_ok(
  $$insert into public.stacks (user_id, items)
    select 'a0000000-0000-4000-8000-00000000000a', items from stack_payload$$,
  'a public Stack can be published'
);

select is(
  (select items from public.stacks),
  '[
    {"type":"supplement_product","id":"c0000000-0000-4000-8000-00000000000c","name":"Magnesium Glycinate 400","brand":"Acme Labs","image_url":"https://images.example.test/thumb.png","evidence_score":72},
    {"type":"active_ingredient","id":"d0000000-0000-4000-8000-00000000000d","name":"Stacks Test Vitamin D3","brand":null,"image_url":null,"evidence_score":82},
    {"type":"custom","id":null,"name":"My pre-workout","brand":null,"image_url":null,"evidence_score":null}
  ]'::jsonb,
  'stored items are rebuilt from the catalogue and drop every private or unknown field'
);

select is(
  public.preview_public_stack_items((select items from stack_payload)),
  (select items from public.stacks),
  'the preview matches exactly what publishing stores'
);

select throws_ok(
  $$select public.build_public_stack_items('[]'::jsonb)$$,
  '42501',
  null,
  'the internal builder is not callable by clients'
);

-- Move past the 30-day username cooldown (202611170001) so the next checks
-- exercise username validation.
reset role;
select set_config('request.jwt.claims', '', true);
update public.public_profiles
set username_changed_at = now() - interval '720 hours'
where user_id = 'a0000000-0000-4000-8000-00000000000a';
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}',
  true
);

select throws_ok(
  $$update public.public_profiles set username = 'Bad Name'$$,
  '23514',
  null,
  'usernames must match the public format'
);

select throws_ok(
  $$update public.public_profiles set username = 'suppro_help'$$,
  '23514',
  null,
  'reserved usernames are refused'
);

select lives_ok(
  $$update public.public_profiles set profile_visibility = 'public'$$,
  'owner can make the profile public'
);

-- Another signed-in user B --------------------------------------------------
select set_config(
  'request.jwt.claims',
  '{"sub":"b0000000-0000-4000-8000-00000000000b","role":"authenticated","is_anonymous":false}',
  true
);

select is_empty(
  $$select 1 from public.public_profiles where user_id = 'a0000000-0000-4000-8000-00000000000a'$$,
  'phase 1: other users cannot read a public profile'
);

select is_empty(
  $$select 1 from public.stacks where user_id = 'a0000000-0000-4000-8000-00000000000a'$$,
  'phase 1: other users cannot read a public Stack'
);

select is_empty(
  $$select 1 from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'$$,
  'the health profile stays owner-only'
);

select throws_ok(
  $$insert into public.public_profiles (user_id, username)
    values ('a0000000-0000-4000-8000-00000000000a', 'imposter')$$,
  '42501',
  null,
  'users cannot create a profile for someone else'
);

select throws_ok(
  $$insert into public.public_profiles (user_id, username)
    values ('b0000000-0000-4000-8000-00000000000b', 'gym_rat')$$,
  '23505',
  null,
  'usernames are unique'
);

select throws_ok(
  $$insert into public.public_profiles (user_id, username)
    values ('b0000000-0000-4000-8000-00000000000b', 'Gym_Rat')$$,
  '23514',
  null,
  'usernames are lowercase-only, so uniqueness is case-insensitive'
);

select is_empty(
  $$update public.stacks set items = '[]'::jsonb
    where user_id = 'a0000000-0000-4000-8000-00000000000a' returning 1$$,
  'users cannot modify someone else''s Stack'
);

-- Since 202611170001 members can't delete public profiles at all (it would
-- reset the username cooldown); account deletion cascades from profiles.
select throws_ok(
  $$delete from public.public_profiles
    where user_id = 'a0000000-0000-4000-8000-00000000000a'$$,
  '42501',
  null,
  'users cannot delete someone else''s profile'
);

-- Anonymous sessions and the anon role --------------------------------------
select set_config(
  'request.jwt.claims',
  '{"sub":"b0000000-0000-4000-8000-00000000000b","role":"authenticated","is_anonymous":true}',
  true
);

select throws_ok(
  $$insert into public.public_profiles (user_id, username)
    values ('b0000000-0000-4000-8000-00000000000b', 'guest_user')$$,
  '42501',
  null,
  'anonymous sessions cannot create a public profile'
);

select throws_ok(
  $$select public.preview_public_stack_items('[]'::jsonb)$$,
  '42501',
  null,
  'anonymous sessions cannot preview'
);

reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$select 1 from public.public_profiles$$,
  '42501',
  null,
  'the anon role has no table access'
);

-- Owner A makes the Stack private --------------------------------------------
reset role;
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}',
  true
);

update public.public_profiles set stack_visibility = 'private';

select is_empty(
  $$select 1 from public.stacks$$,
  'making the Stack private deletes the server copy immediately'
);

select throws_ok(
  $$insert into public.stacks (user_id, items)
    select 'a0000000-0000-4000-8000-00000000000a', items from stack_payload
    on conflict (user_id) do update set items = excluded.items$$,
  '42501',
  null,
  'a device that has not synchronised cannot republish a private Stack'
);

select is(
  (select stack_visibility from public.public_profiles),
  'private',
  'stack visibility stays private'
);

-- Account deletion -----------------------------------------------------------
reset role;
update public.public_profiles
set profile_visibility = 'public', stack_visibility = 'public'
where user_id = 'a0000000-0000-4000-8000-00000000000a';
insert into public.stacks (user_id, items)
values ('a0000000-0000-4000-8000-00000000000a', '[]'::jsonb);
delete from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a';

select is_empty(
  $$select 1 from public.public_profiles where user_id = 'a0000000-0000-4000-8000-00000000000a'$$,
  'deleting the account profile removes the public profile'
);

select is_empty(
  $$select 1 from public.stacks where user_id = 'a0000000-0000-4000-8000-00000000000a'$$,
  'deleting the account profile removes the Stack'
);

select * from finish();
rollback;
