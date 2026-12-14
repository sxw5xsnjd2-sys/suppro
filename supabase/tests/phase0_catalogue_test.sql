begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select plan(30);
select ok(not has_function_privilege('anon', 'public.persist_scan_catalogue_product(text,text,text,jsonb)', 'execute'), 'public clients cannot save directly');
select ok(not has_function_privilege('authenticated', 'public.persist_scan_catalogue_product(text,text,text,jsonb)', 'execute'), 'guest and member JWTs cannot call the write RPC');
select ok(has_function_privilege('service_role', 'public.persist_scan_catalogue_product(text,text,text,jsonb)', 'execute'), 'service writer has access');
select is((select count(*)::int from pg_policies where schemaname='public' and tablename in
 ('off_products','supplement_products_master','dsld_products_cache','dsld_product_ingredients','dsld_product_label_statements')
 and cmd <> 'SELECT' and roles && array['anon','authenticated','public']::name[]),0,'catalogue and DSLD cache have read-only client policies');
select is((select count(*)::int from pg_class where relnamespace='public'::regnamespace and
 relname in ('off_products','supplement_products_master','dsld_products_cache','dsld_product_ingredients','dsld_product_label_statements') and relrowsecurity),5,'all five public data tables enforce RLS');
set local role service_role;
create temporary table review_saves (kind text, saved jsonb);
insert into review_saves values ('first',public.persist_scan_catalogue_product('731234567890','go_upc','Fixture','{"activeIngredients":[]}'));
insert into review_saves values ('label',public.persist_scan_catalogue_product('0731234567890','dsld','Verified label','{"activeIngredients":[{"name":"Fixture","dosageValue":2}],"ingredientsText":"Fixture 2 mg","servingSizeText":"2 tablets"}'));
insert into review_saves values ('repeat',public.persist_scan_catalogue_product('731234567890','ean_search','Different provisional name','{"activeIngredients":[],"ingredientsText":"Alternate","imageUrl":"https://example.test/image"}'));
select is((select count(distinct saved->>'productId')::int from review_saves),1,'UPC-A and EAN-13 share one product');
select is((select saved->>'createdProduct' from review_saves where kind='label'),'false','upgrading an existing product keeps its ID');
select is((select saved->'master'->>'verification_status' from review_saves where kind='label'),'dsld_verified','verified label upgrades a provisional product');
select is((select saved->'master' from review_saves where kind='label'),(select saved->'master' from review_saves where kind='repeat'),'lower-quality data cannot replace any verified field');
select is((select ingredients from public.off_products where barcode='731234567890'),'Fixture 2 mg','missing ingredients fill once and remain unchanged');
select is((select public.persist_scan_catalogue_product('AB-1234','photo','Photo',jsonb_build_object('requestedProductId',saved->>'productId'))->>'code' from review_saves where kind='label'),'product_identity_mismatch','a known photo target must match its barcode');
select ok(not exists(select 1 from public.off_products where barcode='AB-1234'),'rejected photo identity leaves no row');
insert into review_saves values ('photo',public.persist_scan_catalogue_product('FIX-12345','photo','Photo fixture',
 '{"attemptId":"test-photo-1","rows":[{"raw_name":"Mineral","ingredient_type":"active","canonical_name":"Mineral"}],"activeIngredients":[{"name":"Mineral"}],"model":"fixture","promptVersion":"test"}'));
select is((select saved->'master'->>'photo_improvement_revision' from review_saves where kind='photo'),'1','photo master and ingredients commit through the revisioned RPC');
select is((select count(*)::int from public.product_active_ingredients where product_id=(select (saved->>'productId')::uuid from review_saves where kind='photo')),1,'photo ingredient rows commit with the master');
select is((public.persist_scan_catalogue_product('FIX-12345','photo','Another label','{}'))->>'written','false','a later photo cannot overwrite a verified label');
select is(public.claim_scan_ingredient_research('731234567890'),false,'verified or populated rows do not trigger paid research');
select is(public.claim_scan_ingredient_research('712340987654'),true,'an empty product can have one paid request');
select is(public.claim_scan_ingredient_research('0712340987654'),false,'a retry with equivalent GTIN cannot bill again');
select ok(not has_function_privilege('authenticated','public.claim_scan_ingredient_research(text)','execute'),'research claims are server-only');

insert into review_saves values (
  'gtin14',
  public.persist_scan_catalogue_product(
    '00731234567890', 'go_upc', 'GTIN fixture',
    '{"activeIngredients":[]}'
  )
);

select is(
  (select saved->>'productId' from review_saves where kind='gtin14'),
  (select saved->>'productId' from review_saves where kind='label'),
  'GTIN-14 resolves to the existing product'
);

select is(
  (select saved->'master' from review_saves where kind='gtin14'),
  (select saved->'master' from review_saves where kind='label'),
  'GTIN-14 lookup preserves verified data'
);

select isnt(
  public.persist_scan_catalogue_product(
    '10731234567890', 'go_upc', 'Different packaging',
    '{"activeIngredients":[]}'
  )->>'productId',
  (select saved->>'productId' from review_saves where kind='label'),
  'Different packaging identifiers remain separate'
);

insert into review_saves values (
  'code128',
  public.persist_scan_catalogue_product(
    '812345678901', 'go_upc', 'Code fixture',
    '{"barcodeType":"code128"}'
  )
);

select isnt(
  public.persist_scan_catalogue_product(
    '0812345678901', 'go_upc', 'Different code',
    '{"barcodeType":"code128"}'
  )->>'productId',
  (select saved->>'productId' from review_saves where kind='code128'),
  'Code 128 preserves significant leading zeros'
);


select is(public.claim_scan_ingredient_research('00731234567890'),
  false, 'GTIN-14 recognises an existing verified product');

select is(public.claim_scan_ingredient_research('00712340987654'),
  false, 'GTIN-14 cannot repeat an existing research claim');

select is(public.claim_scan_ingredient_research('00612340987654'),
  true, 'New GTIN-14 can claim research once');

select is(public.claim_scan_ingredient_research('612340987654'),
  false, 'UPC-A cannot repeat a GTIN-14 research claim');

-- Photo rescue of a product a provider found without usable ingredients
-- (the "Improve with photos" path): the unverified record is improved in
-- place, keeping its id, so released apps can add it to the Stack.
insert into review_saves values ('provider_bare',public.persist_scan_catalogue_product('5012345678900','go_upc','Provider fixture','{"activeIngredients":[]}'));
insert into review_saves values ('photo_improves',public.persist_scan_catalogue_product('5012345678900','photo','Photo improved',
 '{"attemptId":"test-photo-2","rows":[{"raw_name":"Zinc","ingredient_type":"active","canonical_name":"Zinc"}],"activeIngredients":[{"name":"Zinc"}],"model":"fixture","promptVersion":"test"}'));
select is((select saved->>'productId' from review_saves where kind='photo_improves'),(select saved->>'productId' from review_saves where kind='provider_bare'),'a photo improves an unverified provider product in place');
select is((select saved->>'written' from review_saves where kind='photo_improves'),'true','the unverified provider record accepts the photo rows');
select is((select saved->'master'->>'verification_status' from review_saves where kind='photo_improves'),'photo_verified','the improved record is marked photo_verified');

select * from finish();
rollback;
