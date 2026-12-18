-- Account deletion in one transaction.
--
-- delete-account used to delete a member's rows table by table before removing
-- the sign-in record, so a failure part-way left an account without a profile.
-- It now deletes the auth.users row and lets the existing ON DELETE CASCADE
-- keys remove the rest. The one table holding a member's id without such a key
-- is edge_function_quotas: it can't have one, because global limits are stored
-- under a placeholder id with no account. This trigger clears it in the same
-- transaction instead.
--
-- Additive: the previous version of the function keeps working with it.

create or replace function public.clear_account_rate_limits()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  delete from public.edge_function_quotas where user_id = old.id;
  return old;
end;
$$;

revoke all on function public.clear_account_rate_limits()
  from public, anon, authenticated, service_role;

drop trigger if exists clear_account_rate_limits on public.profiles;
create trigger clear_account_rate_limits
  after delete on public.profiles
  for each row
  execute function public.clear_account_rate_limits();

-- Counters for an account that never finished its profile are swept by the
-- function afterwards. Earlier migrations granted everything but delete, which
-- only worked where the project's default privileges supplied it.
grant delete on table public.edge_function_quotas to service_role;
