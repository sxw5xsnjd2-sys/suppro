begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(16);

-- Phase 0: the catalogue-save quotas use enforce_edge_function_quota with
-- per-member buckets and one shared "global" bucket whose id is a fixed
-- placeholder (no auth.users row). These tests pin that the function stays
-- server-only, counts shared buckets correctly, and serialises concurrent
-- requests for the same bucket.

-- Only the server may call it --------------------------------------------------
select ok(
  not has_function_privilege('anon', 'public.enforce_edge_function_quota(uuid, text, integer, integer, integer, timestamptz)', 'execute'),
  'anon cannot call the quota function'
);
select ok(
  not has_function_privilege('authenticated', 'public.enforce_edge_function_quota(uuid, text, integer, integer, integer, timestamptz)', 'execute'),
  'signed-in members cannot call the quota function'
);
select ok(
  has_function_privilege('service_role', 'public.enforce_edge_function_quota(uuid, text, integer, integer, integer, timestamptz)', 'execute'),
  'Edge Functions (service role) can call the quota function'
);
select ok(
  not has_table_privilege('authenticated', 'public.edge_function_quotas', 'select')
    and not has_table_privilege('authenticated', 'public.edge_function_quotas', 'insert')
    and not has_table_privilege('anon', 'public.edge_function_quotas', 'update'),
  'members cannot read or change quota counters'
);

-- Concurrent requests for one bucket are serialised ---------------------------
select ok(
  (select prosrc like '%pg_advisory_xact_lock%' from pg_proc where proname = 'enforce_edge_function_quota'),
  'the quota function takes a per-bucket transaction lock before counting'
);

set local role service_role;

-- Global bucket: placeholder id, daily limit -----------------------------------
select is(
  (select allowed from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 3, '2026-12-12 10:00:00+00')),
  true, 'first global save allowed (placeholder id needs no auth.users row)'
);
select is(
  (select allowed from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 3, '2026-12-12 10:05:00+00')),
  true, 'second global save allowed'
);
select is(
  (select daily_count from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 3, '2026-12-12 10:10:00+00')),
  3, 'third global save counted'
);
select results_eq(
  $$select allowed, code from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 3, '2026-12-12 10:15:00+00')$$,
  $$values (false, 'daily_quota_exceeded'::text)$$,
  'the fourth save of the day is refused'
);
select is(
  (select request_count from public.edge_function_quotas
    where user_id = '00000000-0000-4000-8000-000000000001' and quota_key = 'persist_product_global' and bucket_kind = 'day'
      -- this test's day only: the shared bucket may hold real days in a used database
      and bucket_start = '2026-12-12 00:00:00+00'),
  3, 'a refused request does not increase the counter'
);
select is(
  (select allowed from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 3, '2026-12-13 00:00:01+00')),
  true, 'the global limit resets the next UTC day'
);

-- Member bucket: short window ----------------------------------------------------
select is(
  (select allowed from public.enforce_edge_function_quota(
    'c3000000-0000-4000-8000-000000000001', 'persist_product', 600, 2, 80, '2026-12-12 11:00:00+00')),
  true, 'first member save allowed'
);
select is(
  (select allowed from public.enforce_edge_function_quota(
    'c3000000-0000-4000-8000-000000000001', 'persist_product', 600, 2, 80, '2026-12-12 11:01:00+00')),
  true, 'second member save allowed'
);
select results_eq(
  $$select allowed, code, retry_after_seconds > 0 from public.enforce_edge_function_quota(
    'c3000000-0000-4000-8000-000000000001', 'persist_product', 600, 2, 80, '2026-12-12 11:02:00+00')$$,
  $$values (false, 'rate_limit_exceeded'::text, true)$$,
  'a third save inside ten minutes is refused with a retry time'
);
select is(
  (select allowed from public.enforce_edge_function_quota(
    'c3000000-0000-4000-8000-000000000002', 'persist_product', 600, 2, 80, '2026-12-12 11:02:00+00')),
  true, 'another member has their own bucket'
);

-- Invalid configuration fails closed ---------------------------------------------
select throws_ok(
  $$select * from public.enforce_edge_function_quota(
    '00000000-0000-4000-8000-000000000001', 'persist_product_global', 60, 100, 0, now())$$,
  'P0001',
  'Invalid edge function quota configuration.',
  'a zero daily limit is rejected rather than treated as unlimited'
);

select * from finish();
rollback;
