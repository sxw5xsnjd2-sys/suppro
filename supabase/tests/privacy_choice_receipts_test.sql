begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

insert into auth.users (id,email) values
  ('a0000000-0000-4000-8000-000000000031','receipt-one@example.test'),
  ('a0000000-0000-4000-8000-000000000032','receipt-two@example.test');

select is(
  (select string_agg(column_name,',' order by ordinal_position)
   from information_schema.columns where table_schema='public' and table_name='measurement_preferences'),
  'user_id,enabled,policy_version,decided_at','measurement choice carries a version and a decision time');
select ok(not has_column_privilege('authenticated','public.measurement_preferences','decided_at','INSERT'),'members cannot set the decision time');
select ok(not has_column_privilege('authenticated','public.measurement_preferences','decided_at','UPDATE'),'members cannot backdate a decision');
select ok(not has_column_privilege('authenticated','public.measurement_preferences','policy_version','UPDATE'),'members cannot change the policy version');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000031","is_anonymous":false}',true);
select lives_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000031',false)$$,'declining is recorded');
select is((select enabled from public.measurement_preferences),false,'a decline is stored as off');
select is((select policy_version from public.measurement_preferences),1::smallint,'receipt records the policy version');
select ok((select decided_at is not null from public.measurement_preferences),'receipt records when the member decided');
select throws_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000032',false)$$,
  '42501',null,'a receipt is recorded only against the signed-in account');
reset role;

-- Move the first decision into the past, then change it: the server updates the time.
alter table public.measurement_preferences disable trigger measurement_preference_changed;
update public.measurement_preferences set decided_at = now() - interval '1 day'
where user_id = 'a0000000-0000-4000-8000-000000000031';
alter table public.measurement_preferences enable trigger measurement_preference_changed;
select ok((select decided_at < now() - interval '1 hour' from public.measurement_preferences
           where user_id = 'a0000000-0000-4000-8000-000000000031'),'an earlier decision keeps its time');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000031","is_anonymous":false}',true);
select lives_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000031',true)$$,'member changes their choice');
select ok((select decided_at >= now() - interval '1 minute' from public.measurement_preferences),'a changed choice gets a new decision time');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000032","is_anonymous":false}',true);
select is((select count(*) from public.measurement_preferences),0::bigint,'another account sees no receipt');
reset role;

select is(
  (select string_agg(column_name,',' order by ordinal_position)
   from information_schema.columns where table_schema='phase1_internal' and table_name='counters'),
  'quarter_start,metric,cohort,bucket,amount','aggregate counters still hold no timestamps or accounts');

select * from finish();
rollback;
