begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

insert into auth.users (id,email) values
  ('a0000000-0000-4000-8000-000000000011','one@example.test'),
  ('a0000000-0000-4000-8000-000000000022','two@example.test');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000011","is_anonymous":false}',true);
select lives_ok($$select public.set_ai_permission('a0000000-0000-4000-8000-000000000011','chat',1::smallint,true)$$,'member enables chat');
select is((select string_agg(feature,',') from public.ai_permissions where allowed),'chat','chat does not enable summary or photos');
select throws_ok($$select public.set_ai_permission('a0000000-0000-4000-8000-000000000022','chat',1::smallint,true)$$,
  '42501',null,'member cannot write a different account permission');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000022","is_anonymous":false}',true);
select is((select count(*) from public.ai_permissions),0::bigint,'switching accounts shows no previous permission');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000011","is_anonymous":true}',true);
select is((select count(*) from public.ai_permissions),0::bigint,'anonymous sessions cannot use consent');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000011","is_anonymous":false}',true);
select lives_ok($$select public.set_ai_permission('a0000000-0000-4000-8000-000000000011','chat',1::smallint,false)$$,'withdrawal replaces permission');
select is((select allowed from public.ai_permissions where feature='chat'),false,'withdrawal is authoritative');
select throws_ok($$select public.aggregate_measurement_report()$$,'42501',null,'member has no report access');
select throws_ok($$select public.add_measurement_counters('[]')$$,'42501',null,'member cannot write private aggregates directly');

select lives_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000011',true)$$,'account enables measurement');
select throws_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000022',true)$$,'42501',null,'cannot enable another member');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000022","is_anonymous":false}',true);
select is((select count(*) from public.measurement_preferences),0::bigint,'no choice visible for a different account');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000011","is_anonymous":false}',true);
select lives_ok($$select public.set_measurement_preference('a0000000-0000-4000-8000-000000000011',false)$$,'withdraw');
set local role service_role;
select is((select enabled from public.measurement_preferences),false,'backend sees withdrawal');
reset role;
select is(to_regclass('public.scan_events'),null,'individual scan schema never installs');
select is(to_regclass('public.ai_usage_events'),null,'individual AI ledger never installs');
select is(
  (select string_agg(column_name,',' order by ordinal_position)
   from information_schema.columns where table_schema='phase1_internal' and table_name='counters'),
  'quarter_start,metric,cohort,bucket,amount', 'counter schema has only fixed period and dimensions');
select ok(not has_schema_privilege('service_role','phase1_internal','USAGE'),'service role cannot query pending or unpublished counters');
select ok(not has_function_privilege('service_role','phase1_internal.seal_measurement()','EXECUTE'),'service role cannot force an early seal');
select ok(not has_function_privilege('anon','public.aggregate_measurement_report()','EXECUTE'),'default grants cannot expose reports');
select ok(not has_function_privilege('anon','public.add_measurement_api_usage(text,text,text,text,integer,integer,integer,integer,text)','EXECUTE'),'default grants cannot enable billing writes');
set local role service_role;
select throws_ok($$select * from phase1_internal.counters$$,'42501',null,'analytics readers cannot join pending counters to member tables');
select throws_ok($$select public.add_measurement_counters('[{"metric":"scans","cohort":"uk","bucket":"miss","amount":1,"barcode":"0000000001001"}]')$$,
  'P0001','Invalid aggregate counter','barcode fields fail closed');
select throws_ok($$select public.add_measurement_counters('[{"metric":"scans","cohort":"02000000000031","bucket":"miss","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','cannot disguise a barcode as a cohort');
select throws_ok($$select public.add_measurement_counters('[{"metric":"scans","cohort":"uk","bucket":"a0000000-0000-4000-8000-000000000011","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','cannot disguise an account ID as an outcome');
select lives_ok($$select public.add_measurement_counters('[{"metric":"begins","cohort":"all","bucket":"admitted","amount":1}]')$$,'valid counts are accepted');
select lives_ok($$select public.add_measurement_api_usage('ai_chat','openai','uncosted','ok',1000,null,200,null,null)$$,'token accounting handles missing cost');
select is(public.aggregate_measurement_report()->'quarters','[]'::jsonb,'fresh counts are unavailable even to report readers');
reset role;
select is((select amount from phase1_internal.counters where bucket='unknown_cost'),1::bigint,'missing prices are counted as unknown');
insert into phase1_internal.counters (quarter_start,metric,cohort,bucket,amount)
select (date_trunc('quarter',current_date) - interval '3 months')::date, x.*
from (values
 ('begins','all','admitted',36::bigint),
 ('catalogue','all','found',80), ('catalogue','all','not_found',20), ('catalogue','all','unavailable',1),
 ('fallback','all','found',180), ('fallback','all','not_found',19), ('fallback','all','unavailable',30),
 ('photo_extraction','all','yes',100), ('catalogue_ingredients','all','yes',60), ('catalogue_ingredients','all','no',39),
 ('provider','go_upc','found',100), ('provider','go_upc','not_found',100),
 ('provider_latency','go_upc','250',150), ('provider_latency','go_upc','3000',50),
 ('api','openai/ai_chat','requests',150), ('api','openai/ai_chat','unknown_cost',40),
 ('api','openai/ai_chat','priced_GBP',110), ('api','openai/ai_chat','micros_GBP',5200000)
) x(metric,cohort,bucket,amount);

insert into phase1_internal.counters values ((date_trunc('quarter',current_date) - interval '15 months')::date,'begins','all','admitted',25);
select lives_ok($$select phase1_internal.seal_measurement()$$,'owner seals closed calendar quarters');
select is(jsonb_array_length(public.aggregate_measurement_report()->'quarters'),1,'four-quarter retention');
select is((select string_agg(m->>'metric',',' order by m->>'metric') from phase1_internal.reports, jsonb_array_elements(data) m),
 'api,begins,catalogue,fallback_availability,provider,provider_latency','rare outages leave coverage intact, small and empty complementary cells stay hidden');
select is((select m->'buckets'->>'volume' from phase1_internal.reports,jsonb_array_elements(data) m where m->>'metric'='begins'),'20–49','only volume band published');
select is((select (m->'buckets'->>'percent')::numeric from phase1_internal.reports,jsonb_array_elements(data) m where m->>'metric'='catalogue'),80::numeric,'outages excluded from definitive result denominator');
select ok(public.aggregate_measurement_report()::text !~ 'p95','small latency tail hidden');
select ok(public.aggregate_measurement_report()::text !~ '5200000|account|barcode|request_id',
  'report never exposes exact usage cost or linkage columns');
select is((select count(*) from phase1_internal.counters where quarter_start < date_trunc('quarter',current_date)::date),0::bigint,
  'all closed private counters, including suppressed ones, expire on seal');
create temp table sealed_copy as select public.aggregate_measurement_report() as snapshot;
select phase1_internal.seal_measurement();
select is(public.aggregate_measurement_report(),(select snapshot from sealed_copy),'re-running seal never revises the published snapshot');
delete from auth.users where id = 'a0000000-0000-4000-8000-000000000011';
select is((select count(*) from public.measurement_preferences),0::bigint,'account deletion removes measurement preference');
select is((select count(*) from public.ai_permissions),0::bigint,'account deletion removes consent receipts');
insert into public.monthly_usage_operations (user_id,operation_id,feature,resource_key,period_start,status,expires_at,result)
values
 ('a0000000-0000-4000-8000-000000000022','b0000000-0000-4000-8000-000000000011','scan','barcode:private-old',
  public.monthly_usage_period_start(now()-interval '90 days'),'succeeded',now()-interval '80 days','{"photo":{"rawText":"old text"}}'),
 ('a0000000-0000-4000-8000-000000000022','b0000000-0000-4000-8000-000000000022','scan','barcode:current',
  public.monthly_usage_period_start(now()),'succeeded',now()+interval '1 day','{"photo":{"name":"current"}}');
select lives_ok($$select public.expire_scan_replay_details()$$,'owner can scrub stale replay details');
select is((select resource_key from public.monthly_usage_operations where operation_id='b0000000-0000-4000-8000-000000000011'),
  'retired_scan_operation','the old barcode is removed but the operation remains');
select is((select result from public.monthly_usage_operations where operation_id='b0000000-0000-4000-8000-000000000011'),
  null::jsonb,'old OCR/lookup payload is removed');
select is((select resource_key from public.monthly_usage_operations where operation_id='b0000000-0000-4000-8000-000000000022'),
  'barcode:current','current retries continue unchanged');
select is(public.admit_monthly_usage('a0000000-0000-4000-8000-000000000022','scan','b0000000-0000-4000-8000-000000000011',
  'barcode:private-old',false,3)->>'status', 'operation_conflict','old operation cannot spend a new scan');
select * from finish();
rollback;
