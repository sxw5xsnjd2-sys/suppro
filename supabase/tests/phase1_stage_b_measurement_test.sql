-- Phase 1 Stage B: resolution and photo recovery counters, their privacy
-- boundary and the rates the quarterly seal derives from them.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

/* ---------- Write boundary ---------- */
select ok(not has_function_privilege('authenticated','public.add_measurement_counters(jsonb)','EXECUTE'),'members still cannot write counters');
select ok(not has_function_privilege('anon','public.add_measurement_counters(jsonb)','EXECUTE'),'anonymous callers cannot write counters');
select ok(not has_function_privilege('authenticated','public.aggregate_measurement_report()','EXECUTE'),'members still cannot read reports');
select ok(not has_function_privilege('service_role','phase1_internal.seal_measurement()','EXECUTE'),'service role still cannot force a seal');

set local role service_role;
select lives_ok($$select public.add_measurement_counters('[
  {"metric":"resolution","cohort":"all","bucket":"identified","amount":1},
  {"metric":"resolution_source","cohort":"all","bucket":"dsld","amount":1},
  {"metric":"resolution_basis","cohort":"all","bucket":"nih_label","amount":1},
  {"metric":"resolution_latency","cohort":"all","bucket":"2000","amount":1},
  {"metric":"resolution_latency","cohort":"dsld","bucket":"2000","amount":1},
  {"metric":"resolution_ingredients","cohort":"all","bucket":"matched","amount":1},
  {"metric":"resolution_doses","cohort":"all","bucket":"partial","amount":1},
  {"metric":"resolution_score","cohort":"all","bucket":"unverified_product","amount":1},
  {"metric":"photo_outcome","cohort":"missing_product","bucket":"saved","amount":1},
  {"metric":"photo_ocr","cohort":"missing_product","bucket":"text","amount":1},
  {"metric":"photo_recovery","cohort":"missing_product","bucket":"recovered","amount":1},
  {"metric":"photo_ingredients","cohort":"missing_product","bucket":"matched","amount":1},
  {"metric":"photo_doses","cohort":"missing_product","bucket":"all","amount":1},
  {"metric":"photo_score","cohort":"missing_product","bucket":"ready","amount":1},
  {"metric":"begins","cohort":"all","bucket":"admitted","amount":1}
]')$$,'every Stage B dimension the server emits is accepted alongside Stage A');

select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution","cohort":"all","bucket":"identified","amount":2}]')$$,
  'P0001','Invalid aggregate dimension','one resolution per row: amounts other than 1 fail closed');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution","cohort":"all","bucket":"maybe","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','unknown outcomes fail closed');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution_source","cohort":"5012345678900","bucket":"dsld","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','a barcode cannot be disguised as a resolution cohort');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution_latency","cohort":"all","bucket":"1234","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','exact timings cannot be written, only fixed bands');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution_latency","cohort":"go_upc","bucket":"2000","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','resolution latency cohorts are fixed');
select throws_ok($$select public.add_measurement_counters('[{"metric":"photo_outcome","cohort":"all","bucket":"saved","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','photo cohorts are only the catalogue context');
select throws_ok($$select public.add_measurement_counters('[{"metric":"photo_recovery","cohort":"missing_product","bucket":"a0000000-0000-4000-8000-000000000011","amount":1}]')$$,
  'P0001','Invalid aggregate dimension','an account id cannot be disguised as an outcome');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution_basis","cohort":"all","bucket":"curated","amount":1,"product_id":"p-1"}]')$$,
  'P0001','Invalid aggregate counter','extra identifying fields fail closed');
select throws_ok($$select public.add_measurement_counters('[{"metric":"resolution_ingredients","cohort":"all","bucket":"matched","amount":1,"ts":"2026-12-14T10:00:00Z"}]')$$,
  'P0001','Invalid aggregate counter','timestamps cannot be attached');
select is(public.aggregate_measurement_report()->'schemaVersion','4'::jsonb,'the report announces Stage B (schema 4)');
select is(public.aggregate_measurement_report()->'quarters','[]'::jsonb,'open-quarter counts are never visible');
reset role;

select is((select count(*) from phase1_internal.counters where metric like 'resolution%' or metric like 'photo\_%' escape '\'),14::bigint,
  'one counter row per dimension, nothing per request');

/* ---------- Seal: derived rates, thresholds and denominators ---------- */
insert into phase1_internal.counters (quarter_start,metric,cohort,bucket,amount)
select (date_trunc('quarter',current_date) - interval '3 months')::date, x.*
from (values
 ('resolution','all','identified',150::bigint), ('resolution','all','not_found',50), ('resolution','all','unavailable',30),
 ('resolution_source','all','catalogue',100), ('resolution_source','all','dsld',30), ('resolution_source','all','provider',20),
 ('resolution_basis','all','curated',90), ('resolution_basis','all','nih_label',30), ('resolution_basis','all','member_photos',10),
 ('resolution_basis','all','provider_listing',20),
 ('resolution_ingredients','all','matched',100), ('resolution_ingredients','all','text_only',25),
 ('resolution_ingredients','all','none',25), ('resolution_ingredients','all','unknown',5),
 ('resolution_doses','all','all',60), ('resolution_doses','all','partial',20), ('resolution_doses','all','unverified',10),
 ('resolution_doses','all','none',10),
 ('resolution_score','all','ready',50), ('resolution_score','all','unverified_product',20),
 ('resolution_score','all','evidence_only',20), ('resolution_score','all','not_ready',10), ('resolution_score','all','unknown',50),
 ('resolution_latency','all','1000',150), ('resolution_latency','all','5000',80),
 ('resolution_latency','catalogue','1000',60),
 ('photo_outcome','missing_product','saved',40), ('photo_outcome','missing_product','personal_only',20),
 ('photo_outcome','missing_product','no_actives',30), ('photo_outcome','missing_product','not_supplement',5),
 ('photo_outcome','missing_product','failed',15),
 ('photo_recovery','missing_product','recovered',30), ('photo_recovery','missing_product','not_recovered',80),
 ('photo_recovery','missing_product','unknown',10),
 ('photo_ocr','known_product','text',10), ('photo_ocr','known_product','none',2)
) x(metric,cohort,bucket,amount);

select lives_ok($$select phase1_internal.seal_measurement()$$,'the owner seals the closed quarter');

create temp table released as
select m->>'metric' as metric, m->>'cohort' as cohort, m->'buckets' as buckets
from phase1_internal.reports, jsonb_array_elements(data) m;

select is((select (buckets->>'percent')::numeric from released where metric='resolution'),75.0,
  'identification rate = identified / (identified + genuine not found); outages excluded');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_availability'),87.0,
  'availability = completed / all resolutions, reported separately');
select is((select buckets->>'volume' from released where metric='resolutions'),'100–249','resolution volume is a band');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_source' and cohort='catalogue'),66.7,'catalogue share of identified');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_source' and cohort='dsld'),20.0,'DSLD share of identified');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_source' and cohort='provider'),13.3,'provider share of identified');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_verified_record'),86.7,
  'records SUPPRO, NIH or members verified vs unverified provider listings');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_ingredient_data'),83.3,'any ingredient data');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_ingredient_match'),80.0,
  'matched actives among products with ingredient data (raw text alone is not a match)');
select is((select count(*) from released where metric='resolution_quality_availability'),0::bigint,
  'fewer than 20 unknown quality reads keep that rate hidden');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_dose_usable'),80.0,'at least one usable dose');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_dose_complete'),60.0,'every matched dose usable');
select is((select (buckets->>'percent')::numeric from released where metric='resolution_score_ready'),50.0,
  'score readiness excludes products whose quality could not be read');
select is((select buckets->>'p50' from released where metric='resolution_latency' and cohort='all'),'1000','median end-to-end band');
select ok((select not (buckets ? 'p95') from released where metric='resolution_latency' and cohort='all'),'p95 hidden below 400 resolutions');
select is((select count(*) from released where metric='resolution_latency' and cohort='catalogue'),0::bigint,'latency hidden below 100');
select is((select (buckets->>'percent')::numeric from released where metric='photo_saved' and cohort='missing_product'),36.4,
  'photo attempts that saved a catalogue product, by catalogue context');
select is((select (buckets->>'percent')::numeric from released where metric='photo_recovery' and cohort='missing_product'),27.3,
  'recovered (saved with matched actives) excluding unknown quality');
select is((select count(*) from released where metric like 'photo_ocr%'),0::bigint,'small photo cells stay hidden');
select is((select count(*) from released where metric in
  ('resolution_basis','resolution_ingredients','resolution_doses','resolution_score','photo_outcome','photo_ocr')),0::bigint,
  'raw bucket counts are never published, only rates and bands');
select ok((select bool_and(buckets::text !~ '150|"identified"|"matched"') from released),'no raw counts or bucket names in the report');
select is((select count(*) from phase1_internal.counters where quarter_start < date_trunc('quarter',current_date)::date),0::bigint,
  'closed Stage B counters expire on seal');

select * from finish();
rollback;
