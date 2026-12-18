begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

insert into auth.users (id, email) values
  ('a5000000-0000-4000-8000-000000000001', 'delete-one@example.test'),
  ('a5000000-0000-4000-8000-000000000002', 'delete-two@example.test');
insert into public.profiles (id, name, age) values
  ('a5000000-0000-4000-8000-000000000001', 'Delete Me', 30),
  ('a5000000-0000-4000-8000-000000000002', 'Keep Me', 30)
on conflict (id) do nothing;
insert into public.account_setup_completions (user_id)
  select id from public.profiles where id::text like 'a5000000%' on conflict do nothing;
insert into public.public_profiles (user_id, username) values
  ('a5000000-0000-4000-8000-000000000001', 'delete_me_one'),
  ('a5000000-0000-4000-8000-000000000002', 'delete_me_two');
insert into public.ai_permissions (user_id, feature, policy_version, allowed)
  select id, 'chat', 1, true from public.profiles where id::text like 'a5000000%';
insert into public.measurement_preferences (user_id, enabled)
  select id, false from public.profiles where id::text like 'a5000000%';
insert into public.monthly_usage_operations (user_id, operation_id, feature, resource_key, period_start, status, expires_at)
  select id, gen_random_uuid(), 'scan', 'barcode:delete', public.monthly_usage_period_start(now()), 'succeeded', now()
  from public.profiles where id::text like 'a5000000%';
insert into public.edge_function_quotas (user_id, quota_key, bucket_kind, bucket_start, request_count)
  select id, 'delete_test', 'day', now(), 1 from public.profiles where id::text like 'a5000000%';
insert into public.edge_function_quotas (user_id, quota_key, bucket_kind, bucket_start, request_count)
  values ('00000000-0000-4000-8000-000000000001', 'delete_test', 'day', now(), 1);

-- Every table with a member id, found from the catalogue, so a table added
-- later without a cascade fails here.
create function pg_temp.member_rows(p_id uuid) returns text language plpgsql as $$
declare r record; v_count bigint; v_found text := '';
begin
  for r in
    select c.table_name, c.column_name from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.data_type = 'uuid'
      and (c.column_name in ('user_id', 'blocker_id', 'blocked_id', 'reported_user_id', 'reporter_id')
        or (c.table_name = 'profiles' and c.column_name = 'id'))
    order by 1
  loop
    execute format('select count(*) from public.%I where %I = $1', r.table_name, r.column_name) into v_count using p_id;
    if v_count > 0 then v_found := v_found || r.table_name || ' '; end if;
  end loop;
  return v_found;
end $$;

create temp table kept as select pg_temp.member_rows('a5000000-0000-4000-8000-000000000002') as tables;
select is(pg_temp.member_rows('a5000000-0000-4000-8000-000000000001'), (select tables from kept), 'both accounts start the same');
select matches((select tables from kept), 'edge_function_quotas.*monthly_usage_operations.*profiles', 'with data to delete');

-- Something refusing part-way undoes all of it.
create function pg_temp.refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
create trigger zz_refuse after delete on public.profiles for each row execute function pg_temp.refuse();
select throws_ok($$delete from auth.users where id = 'a5000000-0000-4000-8000-000000000001'$$, 'P0001', 'refused', 'a failure stops the deletion');
select is(pg_temp.member_rows('a5000000-0000-4000-8000-000000000001'), (select tables from kept), 'and nothing is half deleted');
drop trigger zz_refuse on public.profiles;

select lives_ok($$delete from auth.users where id = 'a5000000-0000-4000-8000-000000000001'$$, 'deleting the sign-in record');
select is(pg_temp.member_rows('a5000000-0000-4000-8000-000000000001'), '', 'removes the member from every table');
select is(pg_temp.member_rows('a5000000-0000-4000-8000-000000000002'), (select tables from kept), 'the other account keeps everything');
select is((select count(*) from public.edge_function_quotas where user_id = '00000000-0000-4000-8000-000000000001' and quota_key = 'delete_test'),
  1::bigint, 'the shared global limit is kept');

select ok(has_table_privilege('service_role', 'public.edge_function_quotas', 'DELETE'), 'the function can sweep counters');
select ok(not has_table_privilege('authenticated', 'public.edge_function_quotas', 'DELETE'), 'members can''t');
select ok(not has_function_privilege('authenticated', 'public.clear_account_rate_limits()', 'EXECUTE'), 'nor call the trigger function');

select * from finish();
rollback;
