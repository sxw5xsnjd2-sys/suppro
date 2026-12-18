-- Scoring a product as soon as it is saved
-- (20261217120000_claim_one_product_score_refresh.sql).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(24);

create function pg_temp.p(n integer) returns uuid language sql immutable as
$$ select ('e4000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.state(n integer) returns text language sql as
$$ select string_agg(status, ',' order by created_at, status) from public.product_score_refresh_queue where product_id = pg_temp.p(n) $$;
create function pg_temp.claim(n integer, p_worker text default 'worker-a') returns integer language sql as
$$ select count(*)::integer from public.claim_product_score_refresh(pg_temp.p(n), p_worker) $$;
create function pg_temp.queue_id(n integer) returns uuid language sql as
$$ select id from public.product_score_refresh_queue where product_id = pg_temp.p(n) and status = 'processing' $$;
create function pg_temp.commit_score(n integer, p_score numeric, p_benefits jsonb default '[]') returns void language sql as
$$ select public.commit_product_score_refresh(pg_temp.p(n), public.current_product_score_calculation_version(), now(), p_score, p_benefits, pg_temp.queue_id(n)) $$;
create function pg_temp.ranked() returns table (product_id uuid) language sql as
$$ select r.product_id from public.get_product_benefit_rankings('Score test benefit', public.current_product_score_calculation_version(), 25) as r $$;

insert into public.supplements (id, name, status, evidence_score)
values (pg_temp.p(900), 'Score Test Mineral', 'approved', 70);
insert into public.off_products (id, barcode, name, ingredients)
select pg_temp.p(n), 'SCORE-TEST-' || n, 'Score test ' || n, '' from generate_series(1, 4) as n;
insert into public.supplement_products_master (product_id, barcode, display_name, name_source, verification_status)
values
  (pg_temp.p(1), 'SCORE-TEST-1', 'Score test 1', 'test', 'photo_verified'),
  (pg_temp.p(2), 'SCORE-TEST-2', 'Score test 2', 'test', 'go_upc_unverified'),
  (pg_temp.p(3), 'SCORE-TEST-3', 'Score test 3', 'test', 'verified');

-- Who may claim -----------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.claim_product_score_refresh(uuid, text, text)', 'execute'), 'guests cannot claim');
select ok(not has_function_privilege('authenticated', 'public.claim_product_score_refresh(uuid, text, text)', 'execute'), 'members cannot claim');
select ok(has_function_privilege('service_role', 'public.claim_product_score_refresh(uuid, text, text)', 'execute'), 'the server can claim');

-- Saving queues, so the nightly job is always a fallback --------------------------
select is(pg_temp.state(1), 'pending', 'saving a product queues it');

-- Claiming ------------------------------------------------------------------------
select is(pg_temp.claim(1), 1, 'the saved product is claimed');
select is(pg_temp.state(1), 'processing', 'it is marked as being worked on');
select is(pg_temp.state(2), 'pending', 'other queued products are left alone');
select is(pg_temp.claim(1, 'worker-b'), 0, 'a second worker cannot take the same work');
select is(pg_temp.claim(4), 0, 'a product with nothing queued has nothing to claim');

-- Scoring --------------------------------------------------------------------------
select lives_ok($$select pg_temp.commit_score(1, 62.5)$$, 'the score is stored through the existing commit');
select is((select overall_evidence_score from public.supplement_products_master where product_id = pg_temp.p(1)), 62.5, 'with its value');
select is(pg_temp.state(1), 'completed', 'the nightly job has nothing left to do');
select is(pg_temp.claim(1), 0, 'finished work is not claimed again');

-- An ingredient change queues it again ------------------------------------------------
insert into public.product_active_ingredients (product_id, canonical_supplement_id, raw_name, canonical_name, ingredient_type, resolution_status)
values (pg_temp.p(1), pg_temp.p(900), 'Score Test Mineral', 'Score Test Mineral', 'active', 'matched');
select is(pg_temp.state(1), 'completed,pending', 'changing ingredients queues the product again');
select is(pg_temp.claim(1), 1, 'and it can be claimed straight away');

-- A save that lands during scoring --------------------------------------------------
update public.product_score_refresh_queue set locked_at = locked_at - interval '1 second' where id = pg_temp.queue_id(1);
select public.enqueue_product_score_refresh(pg_temp.p(1), 'saved again');
select pg_temp.commit_score(1, 70);
select is(pg_temp.claim(1), 1, 'is scored in another round, not lost');

-- Failure leaves it for the nightly job -----------------------------------------------
select is(public.retry_product_score_refresh(pg_temp.queue_id(1), 'worker-a', 'failed', 60), 'retry', 'a failure is kept for a retry');
update public.product_score_refresh_queue set available_at = now() at time zone 'utc' - interval '1 minute' where product_id = pg_temp.p(1) and status = 'retry';
select ok(pg_temp.p(1) in (select product_id from public.claim_product_score_refresh_queue(25, 'nightly')), 'the nightly job picks it up');
select is(pg_temp.claim(1), 0, 'and keeps hold of it');
update public.product_score_refresh_queue set locked_at = now() at time zone 'utc' - interval '16 minutes' where product_id = pg_temp.p(1) and status = 'processing';
select is(pg_temp.claim(1), 1, 'work abandoned for 15 minutes can be taken over');

-- Products that can't be scored, and unverified ones --------------------------------------
update public.product_score_refresh_queue set status = 'pending', locked_at = null, locked_by = null where product_id in (pg_temp.p(2), pg_temp.p(3));
select pg_temp.claim(3);
select pg_temp.commit_score(3, null);
select ok((select overall_evidence_score is null and overall_evidence_calculated_at is null from public.supplement_products_master where product_id = pg_temp.p(3)), 'a product that cannot be scored has no score');

select pg_temp.claim(2);
select pg_temp.commit_score(2, 70, jsonb_build_array(jsonb_build_object('benefit_label', 'Score test benefit', 'product_benefit_score', 70,
  'driver_canonical_ingredient_id', pg_temp.p(900), 'driver_ingredient_name', 'Score Test Mineral', 'raw_active_ingredient_benefit_score', 70, 'validated_dose_factor', 1, 'dose_comparison_status', 'within_target_range')));
select pg_temp.claim(1);
select pg_temp.commit_score(1, 70, jsonb_build_array(jsonb_build_object('benefit_label', 'Score test benefit', 'product_benefit_score', 70,
  'driver_canonical_ingredient_id', pg_temp.p(900), 'driver_ingredient_name', 'Score Test Mineral', 'raw_active_ingredient_benefit_score', 70, 'validated_dose_factor', 1, 'dose_comparison_status', 'within_target_range')));
select is((select verification_status from public.supplement_products_master where product_id = pg_temp.p(2)), 'go_upc_unverified', 'scoring does not verify a product');
select ok(pg_temp.p(1) in (select product_id from pg_temp.ranked()), 'a verified product can be ranked');
select ok(pg_temp.p(2) not in (select product_id from pg_temp.ranked()), 'an unverified one still cannot');

select * from finish();
rollback;
