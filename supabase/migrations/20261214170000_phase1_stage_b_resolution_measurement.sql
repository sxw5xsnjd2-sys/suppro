-- Phase 1 Stage B: end-to-end barcode resolution and photo recovery measures.
--
-- Extends the Stage A private quarterly counters (20261214131815). Nothing new
-- is stored about people, requests, products or barcodes: the counter table,
-- its five columns, the four-quarter retention, the daily seal and the
-- reporting thresholds are unchanged. This migration only
--   1. accepts a fixed set of Stage B metric/cohort/bucket names, and
--   2. derives Stage B rates in the seal, each with its own denominator and
--      the Stage A thresholds (>= 100 observations, >= 20 on each side;
--      latency p50 from 100 and p95 from 400 observations).
-- Rollback: re-run the three function bodies from 20261214131815 (create or
-- replace, then its revoke/grant lines). Stage B counters already written are
-- then rejected on write and dropped at the next seal.

create or replace function public.add_measurement_counters(p_rows jsonb)
returns void language plpgsql security definer
set search_path = '' set timezone = 'UTC'
as $$
declare
  period date := date_trunc('quarter', current_date)::date;
  row_data jsonb;
  metric_name text;
  cohort_name text;
  bucket_name text;
  delta bigint;
  photo_contexts constant text[] := array['missing_product','known_product','unknown'];
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 40 then
    raise exception 'Invalid aggregate counters';
  end if;
  -- Seal and ingestion serialize at the UTC quarter boundary. Writes started
  -- before midnight cannot recreate closed counters after publication.
  perform pg_advisory_xact_lock_shared(20261214, 11515);
  if date_trunc('quarter', clock_timestamp())::date <> period then return; end if;
  for row_data in select value from jsonb_array_elements(p_rows)
    order by value->>'metric', value->>'cohort', value->>'bucket'
  loop
    if jsonb_typeof(row_data) is distinct from 'object' or row_data - array['metric','cohort','bucket','amount'] <> '{}'::jsonb
      or coalesce(row_data->>'amount', '') !~ '^[0-9]{1,12}$' then
      raise exception 'Invalid aggregate counter';
    end if;
    metric_name := row_data->>'metric';
    cohort_name := row_data->>'cohort';
    bucket_name := row_data->>'bucket';
    delta := (row_data->>'amount')::bigint;

    if not coalesce(case
      -- Stage A (unchanged)
      when metric_name = 'begins' then cohort_name = 'all' and bucket_name = 'admitted' and delta = 1
      when metric_name in ('catalogue','fallback') then cohort_name = 'all'
        and bucket_name in ('found','not_found','unavailable') and delta = 1
      when metric_name in ('catalogue_ingredients','fallback_label','photo_extraction') then cohort_name = 'all'
        and bucket_name in ('yes','no') and delta = 1
      when metric_name in ('provider','provider_latency','provider_requests') then
        cohort_name in ('healthcare_api','go_upc','ean_search','open_food_facts') and
        (case metric_name when 'provider' then bucket_name in ('found','not_found','unavailable') and delta = 1
          when 'provider_latency' then bucket_name in ('250','1000','3000','10000','60000','120000','overflow') and delta = 1
          else bucket_name = 'http' and delta between 1 and 20 end)
      -- Stage B: authoritative barcode resolution (one per fresh resolve)
      when metric_name = 'resolution' then cohort_name = 'all'
        and bucket_name in ('identified','not_found','unavailable') and delta = 1
      when metric_name = 'resolution_source' then cohort_name = 'all'
        and bucket_name in ('catalogue','dsld','provider') and delta = 1
      when metric_name = 'resolution_basis' then cohort_name = 'all'
        and bucket_name in ('curated','nih_label','member_photos','provider_listing','unknown') and delta = 1
      when metric_name = 'resolution_latency' then
        cohort_name in ('all','catalogue','dsld','provider','not_found','unavailable')
        and bucket_name in ('250','500','1000','2000','3000','5000','10000','30000','60000','120000','overflow') and delta = 1
      -- Stage B: product data quality, for resolutions (cohort all) and
      -- photo attempts (cohort = catalogue context before the attempt)
      when metric_name in ('resolution_ingredients','photo_ingredients') then
        (case when metric_name = 'resolution_ingredients' then cohort_name = 'all' else cohort_name = any(photo_contexts) end)
        and bucket_name in ('matched','text_only','none','unknown') and delta = 1
      when metric_name in ('resolution_doses','photo_doses') then
        (case when metric_name = 'resolution_doses' then cohort_name = 'all' else cohort_name = any(photo_contexts) end)
        and bucket_name in ('all','partial','unverified','none') and delta = 1
      when metric_name in ('resolution_score','photo_score') then
        (case when metric_name = 'resolution_score' then cohort_name = 'all' else cohort_name = any(photo_contexts) end)
        and bucket_name in ('ready','unverified_product','evidence_only','not_ready','unknown') and delta = 1
      -- Stage B: photo recovery funnel
      when metric_name = 'photo_ocr' then cohort_name = any(photo_contexts)
        and bucket_name in ('text','none','unavailable') and delta = 1
      when metric_name = 'photo_outcome' then cohort_name = any(photo_contexts)
        and bucket_name in ('saved','personal_only','no_actives','not_supplement','failed') and delta = 1
      when metric_name = 'photo_recovery' then cohort_name = any(photo_contexts)
        and bucket_name in ('recovered','not_recovered','unknown') and delta = 1
      else false end, false) then
      raise exception 'Invalid aggregate dimension';
    end if;

    insert into phase1_internal.counters as c (quarter_start, metric, cohort, bucket, amount)
    values (period, metric_name, cohort_name, bucket_name, delta)
    on conflict (quarter_start, metric, cohort, bucket) do update set amount = c.amount + excluded.amount;
  end loop;
end
$$;

create or replace function phase1_internal.seal_measurement()
returns void language plpgsql security invoker set search_path = '' set timezone = 'UTC'
as $$
declare
  active_quarter date := date_trunc('quarter', current_date)::date;
begin
  perform pg_advisory_xact_lock(20261214, 11515);
  with grouped as (
    select quarter_start, metric, cohort, sum(amount) as total,
      jsonb_object_agg(bucket, amount) as buckets
    from phase1_internal.counters where quarter_start < active_quarter
    group by quarter_start, metric, cohort
  ), outcomes as (
    select *, coalesce((buckets->>'found')::bigint,0) as hits,
      coalesce((buckets->>'not_found')::bigint,0) as misses,
      coalesce((buckets->>'unavailable')::bigint,0) as failures
    from grouped where metric in ('catalogue','fallback','provider')
  ), stage_b_definitions (source_metric, derived, positive_buckets, negative_buckets) as (
    -- Each Stage B rate: positive / (positive + negative). Buckets in neither
    -- list (unknown, unavailable) are outside that rate's denominator.
    values
      ('resolution', 'resolution', array['identified'], array['not_found']),
      ('resolution', 'resolution_availability', array['identified','not_found'], array['unavailable']),
      ('resolution_basis', 'resolution_verified_record', array['curated','nih_label','member_photos'], array['provider_listing']),
      ('resolution_ingredients', 'resolution_ingredient_data', array['matched','text_only'], array['none']),
      ('resolution_ingredients', 'resolution_ingredient_match', array['matched'], array['text_only']),
      ('resolution_ingredients', 'resolution_quality_availability', array['matched','text_only','none'], array['unknown']),
      ('resolution_doses', 'resolution_dose_usable', array['all','partial'], array['unverified','none']),
      ('resolution_doses', 'resolution_dose_complete', array['all'], array['partial','unverified','none']),
      ('resolution_score', 'resolution_score_ready', array['ready'], array['unverified_product','evidence_only','not_ready']),
      ('photo_ocr', 'photo_ocr', array['text'], array['none']),
      ('photo_ocr', 'photo_ocr_availability', array['text','none'], array['unavailable']),
      ('photo_outcome', 'photo_saved', array['saved'], array['personal_only','no_actives','not_supplement','failed']),
      ('photo_recovery', 'photo_recovery', array['recovered'], array['not_recovered']),
      ('photo_ingredients', 'photo_ingredient_match', array['matched'], array['text_only']),
      ('photo_doses', 'photo_dose_usable', array['all','partial'], array['unverified','none']),
      ('photo_score', 'photo_score_ready', array['ready'], array['unverified_product','evidence_only','not_ready'])
  ), stage_b_pairs as (
    select g.quarter_start, d.derived as metric, g.cohort,
      (select coalesce(sum((g.buckets->>b)::bigint), 0) from unnest(d.positive_buckets) b) as positive,
      (select coalesce(sum((g.buckets->>b)::bigint), 0) from unnest(d.negative_buckets) b) as negative
    from grouped g join stage_b_definitions d on d.source_metric = g.metric
    union all
    -- Share of identified products by source (cohort = source).
    select g.quarter_start, 'resolution_source', s.source,
      coalesce((g.buckets->>s.source)::bigint, 0), g.total - coalesce((g.buckets->>s.source)::bigint, 0)
    from grouped g cross join (values ('catalogue'),('dsld'),('provider')) s(source)
    where g.metric = 'resolution_source'
  ), pairs as (
    select quarter_start,metric,cohort,hits as positive,misses as negative from outcomes
    union all
    select quarter_start,metric || '_availability',cohort,hits+misses,failures from outcomes
    union all
    select quarter_start,metric,cohort,(buckets->>'yes')::bigint,(buckets->>'no')::bigint
    from grouped where metric in ('catalogue_ingredients','fallback_label','photo_extraction')
    union all
    select quarter_start,metric,cohort,positive,negative from stage_b_pairs
  ), timings as (
    select quarter_start,metric,cohort,case when bucket='overflow' then 120001 else bucket::integer end as upper_ms,
      sum(amount) over (partition by quarter_start,metric,cohort order by
        case when bucket='overflow' then 120001 else bucket::integer end) as cumulative,
      sum(amount) over (partition by quarter_start,metric,cohort) as total
    from phase1_internal.counters
    where metric in ('provider_latency','resolution_latency') and quarter_start < active_quarter
  ), released as (
    select quarter_start,metric,cohort,jsonb_build_object('volume',phase1_internal.volume_band(total)) as buckets
    from grouped where metric='begins' and total >= 20
    union all
    select quarter_start,'resolutions','all',jsonb_build_object('volume',phase1_internal.volume_band(total))
    from grouped where metric='resolution' and total >= 20
    union all
    select quarter_start,metric,cohort,jsonb_build_object('volume',phase1_internal.volume_band(positive+negative),
      'percent',round(100.0*positive/(positive+negative),1))
    from pairs where positive >= 20 and negative >= 20 and positive+negative >= 100
    union all
    select quarter_start,metric,cohort,jsonb_strip_nulls(jsonb_build_object(
      'p50',min(upper_ms) filter (where cumulative >= total * 0.50),
      'p95',min(upper_ms) filter (where total >= 400 and cumulative >= total * 0.95)))
    from timings where total >= 100 group by quarter_start,metric,cohort
    union all
    select quarter_start,metric,cohort,jsonb_build_object('http', (buckets->>'http')::bigint / 20 * 20)
    from grouped where metric = 'provider_requests' and total >= 100
    union all
    select quarter_start, metric, cohort,
      (select jsonb_object_agg(key, to_jsonb(floor(value::numeric / case
        when key like 'micros_%' then 1000000 when key like '%tokens' then 1000 else 20 end) *
        case when key like 'micros_%' then 1000000 when key like '%tokens' then 1000 else 20 end))
       from jsonb_each_text(buckets)
       where key in ('requests','unknown_cost') or (key not like 'micros_%' and (buckets->>'requests')::bigint - (buckets->>'unknown_cost')::bigint >= 20)
         or (key like 'micros_%' and coalesce((buckets->>replace(key,'micros_','priced_'))::bigint, 0) >= 20))
    from grouped where metric = 'api' and (buckets->>'requests')::bigint >= 100
      and ((buckets->>'unknown_cost')::bigint = 0 or
        ((buckets->>'unknown_cost')::bigint >= 20 and (buckets->>'requests')::bigint - (buckets->>'unknown_cost')::bigint >= 20))
  )
  insert into phase1_internal.reports (quarter_start, data)
  select quarter_start, jsonb_agg(jsonb_build_object('metric',metric,'cohort',cohort,'buckets',buckets) order by metric,cohort)
  from released group by quarter_start
  on conflict (quarter_start) do nothing;

  delete from phase1_internal.counters where quarter_start < active_quarter;
  delete from phase1_internal.reports where quarter_start < active_quarter - interval '12 months';
end
$$;

-- schemaVersion 4: Stage B metrics may appear. The shape is unchanged.
create or replace function public.aggregate_measurement_report()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('schemaVersion', 4, 'quarters',
    coalesce(jsonb_agg(jsonb_build_object('quarter', quarter_start, 'metrics', data) order by quarter_start), '[]'::jsonb))
  from phase1_internal.reports
$$;

revoke all on function public.add_measurement_counters(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.aggregate_measurement_report() from public, anon, authenticated, service_role;
revoke all on function phase1_internal.seal_measurement() from public, anon, authenticated, service_role;
grant execute on function public.add_measurement_counters(jsonb) to service_role;
grant execute on function public.aggregate_measurement_report() to service_role;
