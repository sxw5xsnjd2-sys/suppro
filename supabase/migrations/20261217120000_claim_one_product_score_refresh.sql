-- Lets a function score the product it has just saved, instead of leaving it
-- to the nightly refresh-product-scores job.
--
-- Saving a product or changing its ingredients already queues it, in the same
-- transaction (202607220003_add_product_score_refresh_workflows.sql). The only
-- way to take work off that queue was claim_product_score_refresh_queue(),
-- which hands out whatever is oldest. This claims one named product, under the
-- same rules, so the existing worker can score it straight away.
--
-- Nothing else changes: scoring, commit, retry, ranking eligibility and the
-- nightly job stay as they are. A product that isn't scored here stays queued
-- for that job.
--
-- Deploy before persist-go-upc-product and scan-supplement-photos. Without it
-- they leave the product queued, as before.
--
-- Rollback: drop function public.claim_product_score_refresh(uuid, text, text);

create function public.claim_product_score_refresh(
  p_product_id uuid,
  p_worker_id text,
  p_calculation_version text default public.current_product_score_calculation_version()
)
returns table (
  id uuid,
  product_id uuid,
  calculation_version text,
  attempt_count integer
)
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_worker_id text := pg_catalog.btrim(coalesce(p_worker_id, ''));
  v_version text := pg_catalog.btrim(coalesce(p_calculation_version, ''));
begin
  if p_product_id is null
    or nullif(v_worker_id, '') is null
    or pg_catalog.char_length(v_worker_id) > 160
    or nullif(v_version, '') is null
    or pg_catalog.char_length(v_version) > 120 then
    raise exception using errcode = '22023', message = 'invalid product score claim request';
  end if;

  -- available_at is ignored: it spaces out retries, and the product has just
  -- been saved again. Work another worker holds is left alone.
  return query
  with candidate as (
    select queue.id
    from public.product_score_refresh_queue as queue
    where queue.product_id = p_product_id
      and queue.calculation_version = v_version
      and (
        queue.status in ('pending', 'retry')
        or (
          queue.status = 'processing'
          and queue.locked_at <
            pg_catalog.timezone('utc', pg_catalog.now()) - interval '15 minutes'
        )
      )
    for update skip locked
    limit 1
  )
  update public.product_score_refresh_queue as queue
  set
    status = 'processing',
    attempt_count = queue.attempt_count + 1,
    locked_at = pg_catalog.timezone('utc', pg_catalog.now()),
    locked_by = v_worker_id,
    last_error = null,
    updated_at = pg_catalog.timezone('utc', pg_catalog.now())
  from candidate
  where queue.id = candidate.id
  returning
    queue.id,
    queue.product_id,
    queue.calculation_version,
    queue.attempt_count;
end;
$$;

revoke all on function public.claim_product_score_refresh(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_product_score_refresh(uuid, text, text)
  to service_role;
