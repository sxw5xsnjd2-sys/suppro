-- Provider and DSLD saves also link their label ingredients for Add to Stack.
--
-- persist_scan_catalogue_product (20261212161539) saved a provider product's
-- ingredients only in supplement_products_master.active_ingredients_json. Add to
-- Stack reads product_active_ingredients, so a product saved from Go-UPC, Open
-- Food Facts, EAN-Search or DSLD showed its ingredients but could not be added
-- ("does not have linked active ingredients yet").
--
-- Rules for the linked rows written here:
--   * Only from the label data this save stored, and only when the caller marks
--     it as label data (linkLabelIngredients). Ingredient text produced by AI
--     research is never linked.
--   * An ingredient is linked only when its name matches exactly one catalogue
--     supplement (by name or alias, ignoring "(as ...)" forms and punctuation).
--     Unknown or ambiguous names are not linked; nothing is guessed.
--   * Doses are copied as stated. DSLD doses are the NIH label's own figures
--     per serving ("verified"). Provider doses come from a retailer listing, so
--     they are "unverified": shown, but excluded from benefit scoring.
--   * Protected (curated, verified, DSLD, photo) records are never touched, as
--     before. Rows from any other origin (photo, research) are never replaced;
--     rows this function wrote earlier are refreshed when the label changes.
--   * Existing records are not backfilled: their ingredient lists may have come
--     from AI research and can't be told apart from label data. The app offers
--     label photos for them instead.
--
-- Rollback: recreate persist_scan_catalogue_product from its definition in
-- 20261212161539_phase0_catalogue_persistence.sql, changing "create function"
-- to "create or replace function", and re-run that file's revoke and grant
-- lines for it; then
-- drop function public.scan_catalogue_link_key(text); rows already written can
-- stay (they are ordinary linked ingredients) or be removed with
-- delete from public.product_active_ingredients
--   where source_prompt_version = 'scan-label-link-v1';

create function public.scan_catalogue_link_key(p_name text) returns text
language sql immutable parallel safe set search_path = ''
as $$
  select nullif(pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(pg_catalog.lower(coalesce(p_name, '')), '\([^)]*\)', ' ', 'g'),
        '[^a-z0-9]+', ' ', 'g'),
      '\mvit\M', 'vitamin', 'g'),
    '\s+', ' ', 'g')), '');
$$;
revoke all on function public.scan_catalogue_link_key(text) from public, anon, authenticated;
grant execute on function public.scan_catalogue_link_key(text) to service_role;

create or replace function public.persist_scan_catalogue_product(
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
  kept_existing boolean := false;
  linked_count integer := 0;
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
        kept_existing := true;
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

      -- Link this save's own label ingredients for Add to Stack (see header).
      if coalesce(p_data->>'linkLabelIngredients', '') = 'true' and not kept_existing
        and not exists (
          select 1 from public.product_active_ingredients pai
          where pai.product_id = product.id
            and pai.source_prompt_version is distinct from 'scan-label-link-v1'
        ) then
        delete from public.product_active_ingredients pai
        where pai.product_id = product.id and pai.source_prompt_version = 'scan-label-link-v1';

        insert into public.product_active_ingredients (
          product_id, canonical_supplement_id, raw_name, canonical_name, chemical_form,
          dosage_value, dosage_unit, dosage_original_text, amount_basis, ingredient_type,
          resolution_status, resolution_confidence, source_model, source_prompt_version,
          display_name, dose_confidence, dose_review_reason)
        select product.id, match.supplement_id, label.raw_name, match.supplement_name, label.chemical_form,
          case when label.has_dose then label.dose_value end,
          case when label.has_dose then label.dose_unit end,
          label.dose_text,
          case when p_source = 'dsld' then 'per_serving' else 'unknown' end,
          'active', 'matched', 1, p_source || '_label', 'scan-label-link-v1', match.supplement_name,
          case when not label.has_dose then 'missing' when p_source = 'dsld' then 'verified' else 'unverified' end,
          case when label.has_dose and p_source <> 'dsld' then 'provider_listing_not_label_verified' end
        from (
          select
            btrim(item->>'name') as raw_name,
            public.scan_catalogue_link_key(item->>'name') as link_key,
            nullif(btrim(substring(item->>'name' from '\(\s*(?:as|from)\s+([^)]+)\)')), '') as chemical_form,
            case when jsonb_typeof(item->'dosageValue') = 'number' then (item->>'dosageValue')::numeric end as dose_value,
            nullif(btrim(item->>'dosageUnit'), '') as dose_unit,
            nullif(btrim(item->>'dosageDisplay'), '') as dose_text,
            jsonb_typeof(item->'dosageValue') = 'number' and nullif(btrim(item->>'dosageUnit'), '') is not null as has_dose,
            ord
          from jsonb_array_elements(master.active_ingredients_json) with ordinality as e(item, ord)
          where jsonb_typeof(item) = 'object'
            and nullif(btrim(item->>'name'), '') is not null
            and coalesce(lower(item->>'ingredientType'), 'active') <> 'inactive'
        ) as label
        cross join lateral (
          select (array_agg(distinct candidate.id))[1] as supplement_id,
                 min(candidate.name) as supplement_name,
                 count(distinct candidate.id) as matches
          from (
            select s.id, s.name from public.supplements s
            where s.status in ('approved', 'pending')
              and public.scan_catalogue_link_key(s.name) = label.link_key
            union
            select s.id, s.name from public.supplement_aliases a
            join public.supplements s on s.id = a.supplement_id
            where s.status in ('approved', 'pending')
              and (public.scan_catalogue_link_key(a.alias) = label.link_key
                or public.scan_catalogue_link_key(a.alias_normalized) = label.link_key)
          ) as candidate
        ) as match
        where label.link_key is not null and match.matches = 1
        order by label.ord;
        get diagnostics linked_count = row_count;
      end if;
    end if;
    written := true;
  end if;
  return jsonb_build_object('productId',product.id,'createdProduct',created,'written',written,
    'linkedIngredientCount',linked_count,
    'ingredientsText',case when protected then '' else coalesce(product.ingredients,'') end,'master',to_jsonb(master));
end;
$$;
revoke all on function public.persist_scan_catalogue_product(text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.persist_scan_catalogue_product(text,text,text,jsonb) to service_role;
