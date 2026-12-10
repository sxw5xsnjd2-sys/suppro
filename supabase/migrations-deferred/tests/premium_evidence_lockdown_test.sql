-- Deferred with supabase/migrations-deferred/202611280002_protect_premium_evidence.sql
-- (Phase 3). Only meaningful once that migration is applied; the disposable
-- test runner applies it for this file with --with-deferred.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;

select plan(9);

-- Signed-in members ------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"c2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":false}', true);

select throws_ok($$select evidence from public.supplements limit 1$$, '42501', null,
  'detailed evidence text is not readable by members');
select lives_ok($$select id, name, evidence_score, risks_and_interactions, side_effects from public.supplements limit 1$$,
  'identity, overall score and safety information stay readable');
select throws_ok($$select * from public.supplements limit 1$$, '42501', null,
  'select * cannot reach the protected column');
select throws_ok($$select * from public.supplement_benefits limit 1$$, '42501', null,
  'benefit evidence is not readable by members');
select throws_ok(
  $$select * from public.get_product_benefit_rankings('sleep', 'v1', 25, null, null, null, null, null)$$,
  '42501', null, 'members cannot call product rankings directly');
select lives_ok(
  $$select * from public.get_product_score_snapshots(array['00000000-0000-4000-8000-000000000000'::uuid])$$,
  'overall product score snapshots stay available');

-- Anonymous clients ----------------------------------------------------------
reset role;
set local role anon;
select throws_ok($$select evidence from public.supplements limit 1$$, '42501', null,
  'anonymous clients cannot read detailed evidence');
select throws_ok($$select * from public.supplement_benefits limit 1$$, '42501', null,
  'anonymous clients cannot read benefit evidence');
select throws_ok(
  $$select * from public.get_product_benefit_rankings('sleep', 'v1', 25, null, null, null, null, null)$$,
  '42501', null, 'anonymous clients cannot call product rankings');

select * from finish();
rollback;
