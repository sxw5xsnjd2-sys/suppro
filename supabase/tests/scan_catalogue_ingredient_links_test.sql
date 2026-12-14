-- Provider and DSLD saves link their own label ingredients for Add to Stack
-- (20261213200000_link_scan_catalogue_ingredients.sql). Nothing is guessed:
-- unknown or ambiguous names stay unlinked, AI-researched text is never linked,
-- and protected or photo data is never replaced.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select plan(26);

insert into public.supplements (id, name, status) values
  ('5a000000-0000-4000-8000-000000000001', 'Linktest Zinc', 'approved'),
  ('5a000000-0000-4000-8000-000000000002', 'Linktest Vitamin C', 'approved'),
  ('5a000000-0000-4000-8000-000000000003', 'Linktest Magic', 'approved'),
  ('5a000000-0000-4000-8000-000000000004', 'Linktest Other Magic', 'approved'),
  ('5a000000-0000-4000-8000-000000000005', 'Linktest Rejected', 'rejected');
insert into public.supplement_aliases (supplement_id, alias, alias_normalized) values
  ('5a000000-0000-4000-8000-000000000001', 'Linktest Zn', 'linktest zn'),
  ('5a000000-0000-4000-8000-000000000004', 'Linktest-Magic', 'linktest-magic');

select ok(not has_function_privilege('authenticated', 'public.scan_catalogue_link_key(text)', 'execute'),
  'the matching helper is server-only');
select is(public.scan_catalogue_link_key('Vit. C (as Ascorbic Acid)'), 'vitamin c',
  'names ignore "(as ...)" forms, punctuation and "Vit." abbreviations');

set local role service_role;
create temporary table link_saves (kind text, saved jsonb);

-- A provider listing with label text, as scan-barcode saves it.
insert into link_saves values ('provider', public.persist_scan_catalogue_product('5000000000011', 'go_upc', 'Linktest Zinc Picolinate',
  '{"linkLabelIngredients":"true","ingredientsText":"Linktest Zinc (as zinc picolinate) 25 mg, Unobtainium 5 mg",
    "activeIngredients":[{"name":"Linktest Zinc (as zinc picolinate)","dosageValue":25,"dosageUnit":"mg","dosageDisplay":"25 mg"},
                         {"name":"Unobtainium","dosageValue":5,"dosageUnit":"mg","dosageDisplay":"5 mg"}]}'));
create temporary view provider_links as
  select pai.* from public.product_active_ingredients pai
  where pai.product_id = (select (saved->>'productId')::uuid from link_saves where kind = 'provider');

select is((select saved->>'linkedIngredientCount' from link_saves where kind = 'provider'), '1', 'the save reports one linked ingredient');
select is((select canonical_supplement_id::text from provider_links), '5a000000-0000-4000-8000-000000000001', 'the label ingredient links to its catalogue supplement');
select is((select canonical_name from provider_links), 'Linktest Zinc', 'the linked row uses the catalogue name');
select is((select raw_name from provider_links), 'Linktest Zinc (as zinc picolinate)', 'the label wording is kept');
select is((select chemical_form from provider_links), 'zinc picolinate', 'the "(as ...)" form is kept');
select is((select dosage_value::text || ' ' || dosage_unit from provider_links), '25 mg', 'the label dose is copied as stated');
select is((select dose_confidence from provider_links), 'unverified', 'a retailer listing dose is marked unverified (shown, not scored)');
select is((select amount_basis from provider_links), 'unknown', 'no serving basis is assumed for a listing');
select is((select ingredient_type from provider_links), 'active', 'rows are active ingredients, as Add to Stack reads them');
select is((select count(*)::int from provider_links), 1, 'an ingredient missing from the catalogue is not linked or invented');

-- A retry or a later provider save never duplicates or rewrites the links.
select is(public.persist_scan_catalogue_product('5000000000011', 'go_upc', 'Linktest Zinc Picolinate',
  '{"linkLabelIngredients":"true","activeIngredients":[{"name":"Linktest Vitamin C","dosageValue":1,"dosageUnit":"g"}]}')->>'linkedIngredientCount',
  '0', 'a repeat save keeps the stored ingredients and links nothing new');
select is((select count(*)::int from provider_links), 1, 'retries never duplicate linked rows');

-- AI-researched text (no label flag) is stored for display but never linked.
insert into link_saves values ('ai', public.persist_scan_catalogue_product('5000000000028', 'go_upc', 'Linktest AI listing',
  '{"activeIngredients":[{"name":"Linktest Vitamin C","dosageValue":500,"dosageUnit":"mg"}]}'));
select is((select count(*)::int from public.product_active_ingredients
  where product_id = (select (saved->>'productId')::uuid from link_saves where kind = 'ai')), 0,
  'ingredients without the label flag are never linked');

-- Ambiguous, rejected or dose-less names.
insert into link_saves values ('mixed', public.persist_scan_catalogue_product('5000000000035', 'open_food_facts', 'Linktest mixed',
  '{"linkLabelIngredients":"true","activeIngredients":[{"name":"Linktest Magic","dosageValue":1,"dosageUnit":"mg"},
     {"name":"Linktest Rejected","dosageValue":1,"dosageUnit":"mg"},{"name":"Vit. Linktest Vitamin C"},{"name":"Linktest Zn","dosageValue":10,"dosageUnit":"mg"}]}'));
create temporary view mixed_links as
  select pai.* from public.product_active_ingredients pai
  where pai.product_id = (select (saved->>'productId')::uuid from link_saves where kind = 'mixed');
select is((select count(*)::int from mixed_links where canonical_name in ('Linktest Magic', 'Linktest Other Magic')), 0,
  'a name matching two catalogue supplements is left unlinked');
select is((select count(*)::int from mixed_links where canonical_supplement_id = '5a000000-0000-4000-8000-000000000005'), 0,
  'rejected catalogue entries are never linked');
select is((select canonical_name from mixed_links where raw_name = 'Linktest Zn'), 'Linktest Zinc', 'aliases link to their supplement');

-- DSLD: the NIH label's own figures, per serving, verified; it replaces the
-- provider links it upgrades.
insert into link_saves values ('dsld', public.persist_scan_catalogue_product('5000000000011', 'dsld', 'Linktest Zinc (NIH label)',
  '{"linkLabelIngredients":"true","servingSizeText":"1 Tablet",
    "activeIngredients":[{"name":"Linktest Zinc","dosageValue":30,"dosageUnit":"mg","dosageDisplay":"30 mg","ingredientType":"mineral"},
                         {"name":"Linktest Vitamin C","dosageValue":90,"dosageUnit":"mg","dosageDisplay":"90 mg","ingredientType":"vitamin"}]}'));
select is((select count(*)::int from provider_links), 2, 'a DSLD label replaces the listing links of the product it upgrades');
select is((select string_agg(dose_confidence || '/' || amount_basis, ',' order by canonical_name) from provider_links),
  'verified/per_serving,verified/per_serving', 'DSLD label doses are verified per-serving figures');

-- Protected records and rows from other sources are never touched.
select is((select saved->>'written' from (select public.persist_scan_catalogue_product('5000000000011', 'go_upc', 'Lower quality',
  '{"linkLabelIngredients":"true","activeIngredients":[{"name":"Linktest Vitamin C","dosageValue":5,"dosageUnit":"mg"}]}') as saved) s),
  'false', 'a provider save cannot change a DSLD-verified record');
select is((select string_agg(dosage_value::text, ',' order by canonical_name) from provider_links), '90,30',
  'its linked doses are unchanged');

insert into link_saves values ('foreign', public.persist_scan_catalogue_product('5000000000042', 'go_upc', 'Linktest research', '{"activeIngredients":[]}'));
reset role;
insert into public.product_active_ingredients (product_id, raw_name, canonical_name, ingredient_type, source_prompt_version)
  select (saved->>'productId')::uuid, 'Research row', 'Research row', 'active', 'research-v1' from link_saves where kind = 'foreign';
set local role service_role;
select is(public.persist_scan_catalogue_product('5000000000042', 'go_upc', 'Linktest research',
  '{"linkLabelIngredients":"true","activeIngredients":[{"name":"Linktest Zinc","dosageValue":5,"dosageUnit":"mg"}]}')->>'linkedIngredientCount',
  '0', 'rows from another source (research, photos) are never replaced');
select is((select string_agg(raw_name, ',') from public.product_active_ingredients
  where product_id = (select (saved->>'productId')::uuid from link_saves where kind = 'foreign')), 'Research row',
  'the other source''s rows stay exactly as they were');

-- What the app's Add to Stack reads, as a signed-in member (RLS applies).
reset role;
set local role authenticated;
select is((select count(*)::int from public.product_active_ingredients
  where product_id = (select p.id from public.off_products p where p.barcode = '5000000000011')
    and ingredient_type = 'active' and canonical_supplement_id is not null), 2,
  'members can read the linked ingredients Add to Stack needs');
select throws_ok($$ select public.persist_scan_catalogue_product('5000000000059', 'go_upc', 'x', '{"linkLabelIngredients":"true"}') $$,
  '42501', null, 'members still cannot call the catalogue writer');

select * from finish();
rollback;
