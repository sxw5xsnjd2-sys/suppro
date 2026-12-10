-- Detailed evidence and rankings become Premium-only at the data boundary.
--
-- Free (unchanged, still readable by the app's anon/authenticated roles):
--   * supplements: identity, descriptions, dosing, safety (risks, side
--     effects) and evidence_score, which is the ingredient's overall score.
--   * supplement_products_master.overall_evidence_score (product overall
--     score) and get_product_score_snapshots().
-- Premium only (served by the premium-content Edge Function after it verifies
-- the caller's entitlement with the service role):
--   * supplements.evidence (study summaries and references).
--   * every supplement_benefits row (benefit scores, evidence, ranking reasons
--     and the benefit list that drives the ranking screens).
--   * get_product_benefit_rankings().
--
-- RLS policies cannot hide individual columns, so supplements switches from a
-- table-level SELECT grant to column grants. The column list is read from the
-- live table so columns added outside migrations stay readable.
--
-- Rollback: grant select on public.supplements and public.supplement_benefits
-- to anon, authenticated; grant execute on get_product_benefit_rankings(...)
-- to anon, authenticated. (Doing so reopens Premium evidence to every client.)

do $$
declare
  v_columns text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
  into v_columns
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'supplements'
    and column_name <> 'evidence';

  execute 'revoke select on table public.supplements from anon, authenticated';
  execute format(
    'grant select (%s) on table public.supplements to anon, authenticated',
    v_columns
  );
end $$;

revoke select on table public.supplement_benefits from anon, authenticated;

revoke all on function public.get_product_benefit_rankings(
  text,
  text,
  integer,
  numeric,
  numeric,
  integer,
  text,
  uuid
) from public, anon, authenticated;

grant execute on function public.get_product_benefit_rankings(
  text,
  text,
  integer,
  numeric,
  numeric,
  integer,
  text,
  uuid
) to service_role;
