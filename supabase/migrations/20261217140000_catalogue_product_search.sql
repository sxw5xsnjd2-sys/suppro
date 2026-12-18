-- Product search over SUPPRO's own catalogue.
--
-- search-supplement-products used to look for the typed text as one unbroken
-- phrase in the product name, and took any 12 matches in no set order. A
-- product was missed when the words were typed in another order, when the
-- member typed its brand (kept in off_products_ai_naming), when its name
-- doesn't say what it contains, and whenever more than 12 products matched.
--
-- This finds every product whose name and brand contain all the words, then
-- products containing a matching active ingredient, best match first, a page
-- at a time. It filters on nothing else: unverified products and ones without
-- an image, dose or barcode are still found, and still carry their own status.
--
-- Additive and read-only. Only the Edge Function calls it: brand names sit in
-- a table members can't read directly.

create or replace function public.search_catalogue_products(
  p_query text,
  p_limit integer default 12,
  p_offset integer default 0
)
returns table (
  product_id uuid,
  barcode text,
  display_name text,
  brand_name text,
  serving_size_text text,
  ingredient_count integer,
  image_url text,
  verification_status text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  -- LIKE's own special characters and punctuation separate words.
  v_phrase text := pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.lower(coalesce(p_query, '')), '[\\%_,"()[:space:]]+', ' ', 'g'
  ));
  v_words text[];
begin
  if v_phrase = '' then
    return;
  end if;
  select pg_catalog.array_agg('%' || word || '%')
    into v_words
    from (
      select distinct word
      from pg_catalog.unnest(pg_catalog.string_to_array(v_phrase, ' ')) as word
      limit 8
    ) as words;

  return query
  with named as (
    select
      master.product_id,
      case
        when pg_catalog.lower(master.display_name) = v_phrase then 0
        when pg_catalog.lower(master.display_name) like v_phrase || '%' then 1
        when pg_catalog.lower(master.display_name) like '%' || v_phrase || '%' then 2
        when pg_catalog.lower(master.display_name) like all (v_words) then 3
        else 4
      end as match_rank
    from public.supplement_products_master as master
    left join public.off_products_ai_naming as naming
      on naming.product_id = master.product_id
    where pg_catalog.lower(
      master.display_name || ' ' || coalesce(naming.brand_name, '')
    ) like all (v_words)
  ),
  matches as (
    select named.product_id, named.match_rank from named
    union all
    select ingredient.product_id, 5
    from public.product_active_ingredients as ingredient
    where ingredient.ingredient_type = 'active'
      and pg_catalog.lower(ingredient.canonical_name) like all (v_words)
  ),
  ranked as (
    select matches.product_id, pg_catalog.min(matches.match_rank) as match_rank
    from matches
    group by matches.product_id
  )
  select
    master.product_id,
    master.barcode,
    master.display_name,
    naming.brand_name,
    master.serving_size_text,
    master.ingredient_count,
    master.image_url,
    master.verification_status
  from ranked
  join public.supplement_products_master as master
    on master.product_id = ranked.product_id
  left join public.off_products_ai_naming as naming
    on naming.product_id = master.product_id
  where pg_catalog.btrim(coalesce(master.display_name, '')) <> ''
  order by
    ranked.match_rank,
    pg_catalog.lower(master.display_name),
    master.product_id
  limit least(greatest(coalesce(p_limit, 12), 1), 50)
  offset least(greatest(coalesce(p_offset, 0), 0), 1000);
end;
$$;

revoke all on function public.search_catalogue_products(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.search_catalogue_products(text, integer, integer)
  to service_role;
