-- Disposable aggregate stress fixture.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select plan(1);
select public.add_measurement_counters('[{"metric":"begins","cohort":"all","bucket":"admitted","amount":1}]'::jsonb)
from generate_series(1,100000);
select is((select amount from phase1_internal.counters where metric='begins'),100000::bigint,
  '100,000 attempts require one counter row');
select * from finish();
rollback;
