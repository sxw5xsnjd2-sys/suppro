-- One service-only transaction decides the identity and quality of a scan save.
-- Existing duplicate barcodes are left in place. Prefer an established master.
create function public.persist_scan_catalogue_product(
  p_barcode text, p_source text, p_name text, p_data jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  codes text[] := array[p_barcode];
  lock_code text := p_barcode;
  product public.off_products%rowtype;
  master public.supplement_products_master%rowtype;
  created boolean := false;
  written boolean := false;
  protected boolean;
  rows_json jsonb := coalesce(p_data->'activeIngredients', '[]'::jsonb);
  ingredient_text text := nullif(p_data->>'ingredientsText', '');
  image text := nullif(p_data->>'imageUrl', '');
  is_photo boolean := p_source = 'photo';
  source_status text;
  attempt record;
begin
  if p_barcode is null or p_barcode !~ '^[A-Za-z0-9._-]{4,40}$'
    or nullif(btrim(p_name), '') is null or p_source is null
    or p_source not in ('photo','dsld','go_upc','ean_search','open_food_facts','healthcare_api')
    or jsonb_typeof(rows_json) is distinct from 'array' then
    raise exception 'Invalid product identity or source';
  end if;
  if p_barcode ~ '^[0-9]{12,14}$'
    and coalesce(lower(p_data->>'barcodeType'), '')
      !~ 'code[-_]?(128|39|93)' then
    codes := array[lpad(p_barcode, 14, '0')];

    if left(codes[1], 1) = '0' then
      codes := array_append(codes, substr(codes[1], 2));
    end if;

    if left(codes[1], 2) = '00' then
      codes := array_append(codes, substr(codes[1], 3));
    end if;
  end if;
  if p_barcode ~ '^[0-9]+$' then
    lock_code := coalesce(nullif(ltrim(p_barcode, '0'), ''), '0');
  end if;
  -- Same serialization key as the existing photo transaction.
  perform pg_advisory_xact_lock(hashtextextended('photo-improvement:' || lock_code, 0));

  if is_photo and nullif(p_data->>'requestedProductId','') is not null and exists (
    select 1 from public.off_products p where p.id = (p_data->>'requestedProductId')::uuid
      and (p.barcode is null or p.barcode <> all(codes))
  ) then
    return jsonb_build_object('code', 'product_identity_mismatch');
  end if;

  select p.* into product from public.off_products p
  left join public.supplement_products_master m on m.product_id = p.id
  where p.barcode = any(codes)
  order by case when m.verification_status = 'verified' then 0
    when m.verification_status = 'photo_verified' then 1 when m.verification_status = 'dsld_verified' then 2
    when m.product_id is not null then 3 else 4 end, p.id
  limit 1 for update of p;

  if product.id is null then
    insert into public.off_products (barcode, name, ingredients)
      values (p_barcode, coalesce(nullif(p_data->>'fullName',''), p_name), coalesce(ingredient_text,''))
      returning * into product;
    created := true;
  end if;
  select * into master from public.supplement_products_master where product_id = product.id for update;
  -- Preserve all fields of curated, verified and unknown legacy master rows.
  -- A later photo may still be read and displayed without replacing that row.
  protected := master.product_id is not null and coalesce(master.verification_status,'verified')
    not in ('go_upc_unverified','ean_search_unverified','open_food_facts_unverified',
            'healthcare_api_unverified','openai_unverified');

  if not protected then
    if ingredient_text is not null and (is_photo or nullif(btrim(product.ingredients),'') is null) then
      update public.off_products set ingredients = ingredient_text where id = product.id returning * into product;
    end if;
    if is_photo then
      select * into attempt from public.commit_photo_improvement(product.id, p_barcode,
        p_data->>'attemptId', coalesce(master.photo_improvement_revision,0),
        coalesce(master.photo_improvement_revision,0)+1, p_data->'rows', rows_json,
        left(p_name,300), p_data->>'servingSizeText', (p_data->>'confidence')::double precision,
        p_data->>'model', p_data->>'promptVersion');
      if attempt.transaction_outcome is distinct from 'applied' then
        raise exception 'Concurrent photo update';
      end if;
      select * into strict master from public.supplement_products_master where product_id = product.id;
    else
      source_status := case when p_source = 'dsld' then 'dsld_verified' else p_source || '_unverified' end;
      -- Keep existing provisional ingredients and serving data together.
      if p_source <> 'dsld' and master.ingredient_count > 0 then
        rows_json := master.active_ingredients_json;
      end if;
      insert into public.supplement_products_master as m
        (product_id, barcode, display_name, name_source, naming_confidence, serving_size_text,
         active_ingredients_json, ingredient_count, processed_at, image_url, image_source_url,
         image_provider, image_status, verification_status)
      values (product.id, product.barcode, p_name, coalesce(nullif(p_data->>'nameSource',''),p_source),
        case when p_source = 'dsld' then 1 end, nullif(p_data->>'servingSizeText',''), rows_json,
        jsonb_array_length(rows_json), now(), image, nullif(p_data->>'imageSourceUrl',''),
        nullif(p_data->>'imageProvider',''), case when image is null then 'missing' else 'found' end, source_status)
      on conflict (product_id) do update set
        display_name = case when p_source = 'dsld' or m.name_source in ('go_upc','ean_search','open_food_facts','healthcare_api','open_food_facts_plus_openai','go_upc_plus_openai','ean_search_plus_openai') then excluded.display_name else m.display_name end,
        name_source = case when p_source = 'dsld' or m.name_source in ('go_upc','ean_search','open_food_facts','healthcare_api','open_food_facts_plus_openai','go_upc_plus_openai','ean_search_plus_openai') then excluded.name_source else m.name_source end,
        naming_confidence = coalesce(excluded.naming_confidence,m.naming_confidence),
        serving_size_text = case when p_source = 'dsld' then excluded.serving_size_text else coalesce(m.serving_size_text,excluded.serving_size_text) end,
        active_ingredients_json = excluded.active_ingredients_json, ingredient_count = excluded.ingredient_count,
        image_url = coalesce(m.image_url,excluded.image_url), image_source_url = coalesce(m.image_source_url,excluded.image_source_url),
        image_provider = coalesce(m.image_provider,excluded.image_provider), image_status = case when m.image_url is null then excluded.image_status else m.image_status end,
        verification_status = excluded.verification_status, processed_at = now()
      returning * into master;
    end if;
    written := true;
  end if;
  return jsonb_build_object('productId',product.id,'createdProduct',created,'written',written,
    'ingredientsText',case when protected then '' else coalesce(product.ingredients,'') end,'master',to_jsonb(master));
end;
$$;
revoke all on function public.persist_scan_catalogue_product(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.persist_scan_catalogue_product(text,text,text,jsonb) to service_role;

-- A timed-out provider request can already have been billed. Keep a durable
-- claim even after a timeout, including when an older client retries tomorrow.
create table public.scan_ingredient_research_claims (
  barcode text primary key,
  claimed_at timestamptz not null default now()
);
alter table public.scan_ingredient_research_claims enable row level security;
-- service_role is included so the hosted project's default privileges (ALL
-- for anon, authenticated and service_role on new public tables) are fully
-- replaced: claims are only ever read and added, never changed or removed.
revoke all on public.scan_ingredient_research_claims from public, anon, authenticated, service_role;
grant select, insert on public.scan_ingredient_research_claims to service_role;
create function public.claim_scan_ingredient_research(p_barcode text) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  code text := p_barcode;
  codes text[] := array[p_barcode];
begin
  if code is null or code !~ '^[A-Za-z0-9._-]{4,40}$' then return false; end if;
  if code ~ '^[0-9]{12,14}$' then
    code := lpad(code, 14, '0');
    codes := array[code];

    if left(code, 1) = '0' then
      codes := array_append(codes, substr(code, 2));
    end if;

    if left(code, 2) = '00' then
      codes := array_append(codes, substr(code, 3));
    end if;
  end if;
  if exists (select 1 from public.off_products p left join public.supplement_products_master m on m.product_id=p.id
             where p.barcode=any(codes) and (nullif(btrim(p.ingredients),'') is not null or m.ingredient_count>0
               or m.verification_status in ('verified','dsld_verified','photo_verified'))) then return false; end if;
  insert into public.scan_ingredient_research_claims(barcode) values (code) on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.claim_scan_ingredient_research(text) from public, anon, authenticated;
grant execute on function public.claim_scan_ingredient_research(text) to service_role;
