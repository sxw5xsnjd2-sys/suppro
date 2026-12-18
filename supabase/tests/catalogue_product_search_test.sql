begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(12);

create or replace function pg_temp.add_product(
  p_id uuid, p_name text, p_brand text, p_status text, p_ingredient text
) returns void language plpgsql as $$
begin
  insert into public.off_products (id, barcode, name) values (p_id, null, p_name);
  insert into public.off_products_ai_naming
    (product_id, content_hash, naming_prompt_version, display_name, brand_name)
    values (p_id, 'test', 'test', p_name, p_brand);
  insert into public.supplement_products_master
    (product_id, display_name, name_source, verification_status, ingredient_count)
    values (p_id, p_name, 'test', p_status, case when p_ingredient is null then 0 else 1 end);
  if p_ingredient is not null then
    insert into public.product_active_ingredients
      (product_id, raw_name, canonical_name, ingredient_type)
      values (p_id, p_ingredient, p_ingredient, 'active');
  end if;
end;
$$;

select pg_temp.add_product('aaaaaaaa-0000-4000-8000-000000000001', 'Quxite', 'Plover', 'verified', null);
select pg_temp.add_product('aaaaaaaa-0000-4000-8000-000000000002', 'Quxite Forte 100 mg', 'Plover', 'go_upc_unverified', null);
select pg_temp.add_product('aaaaaaaa-0000-4000-8000-000000000003', 'Daily Quxite', null, 'verified', null);
select pg_temp.add_product('aaaaaaaa-0000-4000-8000-000000000004', 'Evening Blend', 'Plover', 'verified', 'Quxite');
select pg_temp.add_product('aaaaaaaa-0000-4000-8000-000000000005', 'Plover Unrelated', 'Plover', 'verified', 'Corvine');

create or replace function pg_temp.found(p_query text, p_limit integer default 12, p_offset integer default 0)
returns text[] language sql as $$
  select coalesce(array_agg(display_name), '{}')
  from public.search_catalogue_products(p_query, p_limit, p_offset)
$$;

select is(
  pg_temp.found('quxite'),
  array['Quxite', 'Quxite Forte 100 mg', 'Daily Quxite', 'Evening Blend'],
  'exact name, then names starting with it, then containing it, then products containing the ingredient'
);
select is(pg_temp.found('mg forte quxite'), array['Quxite Forte 100 mg'], 'words match in any order');
select is(pg_temp.found('  QUXITE   Forte '), array['Quxite Forte 100 mg'], 'case and spacing do not matter');
select is(pg_temp.found('plover quxite'), array['Quxite', 'Quxite Forte 100 mg'], 'the brand can be typed with the name');
select is(
  (select verification_status from public.search_catalogue_products('quxite forte')),
  'go_upc_unverified',
  'an unverified product without image, dose or barcode is found, and still says it is unverified'
);
select is(
  (select brand_name from public.search_catalogue_products('quxite forte')), 'Plover', 'the brand comes back'
);
select is(pg_temp.found('quxite', 2, 0) || pg_temp.found('quxite', 2, 2), pg_temp.found('quxite'), 'pages join up without gaps or repeats');
select is(pg_temp.found('quxite', 12, 4), '{}'::text[], 'past the end there is nothing');
select is(pg_temp.found('%'), '{}'::text[], 'a wildcard is not a search');
select is(pg_temp.found(''), '{}'::text[], 'nor is nothing');
select ok(
  has_function_privilege('service_role', 'public.search_catalogue_products(text, integer, integer)', 'execute'),
  'the server can search'
);
select ok(
  not has_function_privilege('anon', 'public.search_catalogue_products(text, integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.search_catalogue_products(text, integer, integer)', 'execute'),
  'members cannot call it directly'
);

select * from finish();
rollback;
