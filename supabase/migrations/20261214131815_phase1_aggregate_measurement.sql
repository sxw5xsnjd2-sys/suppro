-- Account choice is operational and never joined to the aggregate tables.
create table public.measurement_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false
);
alter table public.measurement_preferences enable row level security;
revoke all on public.measurement_preferences from public, anon, authenticated, service_role;
grant select on public.measurement_preferences to authenticated, service_role;
grant insert (user_id, enabled), update (enabled) on public.measurement_preferences to authenticated;
create policy measurement_member on public.measurement_preferences for all to authenticated
using (user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false))
with check (user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false));

create function public.set_measurement_preference(p_user_id uuid, p_enabled boolean)
returns void language sql security invoker set search_path = '' as $$
  insert into public.measurement_preferences(user_id, enabled) values (p_user_id, p_enabled)
  on conflict (user_id) do update set enabled = excluded.enabled
$$;
revoke all on function public.set_measurement_preference(uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_measurement_preference(uuid,boolean) to authenticated;

-- Private counters. No event, timestamp, user, device, request, product or
-- barcode columns. Service-role deployments can increment through fixed
-- RPCs and read sealed output only. The SQL owner remains a trusted operator.
create schema phase1_internal;
revoke all on schema phase1_internal from public, anon, authenticated, service_role;

create table phase1_internal.counters (
  quarter_start date not null check (quarter_start = date_trunc('quarter', quarter_start::timestamp)::date),
  metric text not null,
  cohort text not null,
  bucket text not null,
  amount bigint not null check (amount >= 0),
  primary key (quarter_start, metric, cohort, bucket)
);
alter table phase1_internal.counters enable row level security;
revoke all on phase1_internal.counters from public, anon, authenticated, service_role;

-- Restricted financial configuration, never bundled as an app price list.
create table phase1_internal.prices (
  provider text not null check (provider in ('openai','azure_document_intelligence','serpapi')),
  model text not null check (model ~ '^[a-zA-Z0-9._:/-]{1,80}$'),
  effective_from date not null,
  effective_to date check (effective_to > effective_from),
  currency text not null check (currency in ('USD','GBP','EUR')),
  input_per_mtok numeric check (input_per_mtok >= 0),
  cached_input_per_mtok numeric check (cached_input_per_mtok >= 0),
  output_per_mtok numeric check (output_per_mtok >= 0),
  per_unit numeric check (per_unit >= 0),
  unit_type text check (unit_type in ('page','search','web_search_call')),
  source text not null,
  primary key (provider, model, effective_from)
);
alter table phase1_internal.prices enable row level security;
revoke all on phase1_internal.prices from public, anon, authenticated, service_role;

create table phase1_internal.reports (
  quarter_start date primary key,
  data jsonb not null
);
alter table phase1_internal.reports enable row level security;
revoke all on phase1_internal.reports from public, anon, authenticated, service_role;

-- No dynamic SQL or arbitrary bucket names. Only the server can contribute a bounded delta.
create function public.add_measurement_counters(p_rows jsonb)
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
      else false end, false) then
      raise exception 'Invalid aggregate dimension';
    end if;

    insert into phase1_internal.counters as c (quarter_start, metric, cohort, bucket, amount)
    values (period, metric_name, cohort_name, bucket_name, delta)
    on conflict (quarter_start, metric, cohort, bucket) do update set amount = c.amount + excluded.amount;
  end loop;
end
$$;

-- One metered call can contribute to counters but can never become a row.
-- Exact units/prices stay in the private accumulator until the period closes.
create function public.add_measurement_api_usage(
  p_feature text, p_provider text, p_model text, p_status text, p_input integer, p_cached integer,
  p_output integer, p_units integer, p_unit_type text
)
returns void language plpgsql security definer
set search_path = '' set timezone = 'UTC'
as $$
declare
  period date := date_trunc('quarter', current_date)::date;
  price phase1_internal.prices%rowtype;
  cost numeric;
  amounts jsonb;
  item record;
begin
  if p_feature is null or p_provider is null or p_status is null
    or p_provider not in ('openai','azure_document_intelligence','serpapi')
    or p_feature not in ('ai_chat','home_summary','photo_ocr','photo_extraction','photo_dose_verification',
      'ingredient_research','product_enrichment','product_image_search')
    or p_status not in ('ok','http_error','network_error','timeout','invalid_response')
    or least(p_input, p_cached, p_output, p_units) < 0 or greatest(p_input,p_output,p_units) > 10000000
    or p_cached > p_input then raise exception 'Invalid API aggregate'; end if;

  perform pg_advisory_xact_lock_shared(20261214, 11515);
  if date_trunc('quarter', clock_timestamp())::date <> period then return; end if;

  if p_status = 'ok' then
    select * into price from phase1_internal.prices pr
    where pr.provider = p_provider and
      pr.model in (p_model, regexp_replace(p_model, '-[0-9]{4}-[0-9]{2}-[0-9]{2}$',''))
      and pr.effective_from <= current_date and (pr.effective_to is null or current_date < pr.effective_to)
    order by (pr.model = p_model) desc, pr.effective_from desc limit 1;
    if found and (p_provider <> 'openai' or (
        p_input is not null and p_output is not null and price.input_per_mtok is not null
        and price.output_per_mtok is not null
        and (p_cached = 0 or price.cached_input_per_mtok is not null)
        and (p_cached is not null or p_input = 0 or price.input_per_mtok = price.cached_input_per_mtok)))
      and (coalesce(p_units, 0) = 0 or (price.unit_type = p_unit_type and price.per_unit is not null))
      and (p_provider = 'openai' or p_units > 0) then
      cost := coalesce((p_input - coalesce(p_cached, 0)) * price.input_per_mtok / 1000000, 0)
        + coalesce(p_cached * price.cached_input_per_mtok / 1000000, 0)
        + coalesce(p_output * price.output_per_mtok / 1000000, 0)
        + coalesce(p_units * price.per_unit, 0);
    end if;
  end if;

  amounts := jsonb_build_object('requests', 1, 'unknown_cost', case when cost is null then 1 else 0 end,
    'input_tokens', p_input, 'output_tokens', p_output, 'cached_input_tokens', p_cached, 'units', p_units);
  if cost is not null then
    amounts := amounts || jsonb_build_object('priced_' || price.currency, 1,
      'micros_' || price.currency, round(cost * 1000000));
  end if;

  for item in select key, value from jsonb_each_text(amounts) where value is not null order by key loop
    insert into phase1_internal.counters as c (quarter_start, metric, cohort, bucket, amount)
    values (period, 'api', p_provider || '/' || p_feature, item.key, item.value::bigint)
    on conflict (quarter_start, metric, cohort, bucket) do update set amount = c.amount + excluded.amount;
  end loop;
end
$$;

-- One non-overlapping snapshot per quarter. Only percentages and sample
-- bands leave the binary reducers. A rare outage cannot suppress hit rates.
create function phase1_internal.volume_band(n numeric) returns text
language sql immutable set search_path = '' as $$
  select case when n >= 1000 then '1000+' when n >= 500 then '500–999'
    when n >= 250 then '250–499' when n >= 100 then '100–249'
    when n >= 50 then '50–99' when n >= 20 then '20–49' end
$$;
revoke all on function phase1_internal.volume_band(numeric) from public, anon, authenticated, service_role;

create function phase1_internal.seal_measurement()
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
  ), pairs as (
    select quarter_start,metric,cohort,hits as positive,misses as negative from outcomes
    union all
    select quarter_start,metric || '_availability',cohort,hits+misses,failures from outcomes
    union all
    select quarter_start,metric,cohort,(buckets->>'yes')::bigint,(buckets->>'no')::bigint
    from grouped where metric in ('catalogue_ingredients','fallback_label','photo_extraction')
  ), timings as (
    select quarter_start,cohort,case when bucket='overflow' then 120001 else bucket::integer end as upper_ms,
      sum(amount) over (partition by quarter_start,cohort order by
        case when bucket='overflow' then 120001 else bucket::integer end) as cumulative,
      sum(amount) over (partition by quarter_start,cohort) as total
    from phase1_internal.counters where metric='provider_latency' and quarter_start < active_quarter
  ), released as (
    select quarter_start,metric,cohort,jsonb_build_object('volume',phase1_internal.volume_band(total)) as buckets
    from grouped where metric='begins' and total >= 20
    union all
    select quarter_start,metric,cohort,jsonb_build_object('volume',phase1_internal.volume_band(positive+negative),
      'percent',round(100.0*positive/(positive+negative),1))
    from pairs where positive >= 20 and negative >= 20 and positive+negative >= 100
    union all
    select quarter_start,'provider_latency',cohort,jsonb_strip_nulls(jsonb_build_object(
      'p50',min(upper_ms) filter (where cumulative >= total * 0.50),
      'p95',min(upper_ms) filter (where total >= 400 and cumulative >= total * 0.95)))
    from timings where total >= 100 group by quarter_start,cohort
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

create function public.aggregate_measurement_report()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('schemaVersion', 3, 'quarters',
    coalesce(jsonb_agg(jsonb_build_object('quarter', quarter_start, 'metrics', data) order by quarter_start), '[]'::jsonb))
  from phase1_internal.reports
$$;

revoke all on function public.add_measurement_counters(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.add_measurement_api_usage(text,text,text,text,integer,integer,integer,integer,text) from public, anon, authenticated, service_role;
revoke all on function public.aggregate_measurement_report() from public, anon, authenticated, service_role;
revoke all on function phase1_internal.seal_measurement() from public, anon, authenticated, service_role;
grant execute on function public.add_measurement_counters(jsonb) to service_role;
grant execute on function public.add_measurement_api_usage(text,text,text,text,integer,integer,integer,integer,text) to service_role;
grant execute on function public.aggregate_measurement_report() to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('seal-phase1-measurement', '17 3 * * *', 'select phase1_internal.seal_measurement()');
  end if;
end
$$;
