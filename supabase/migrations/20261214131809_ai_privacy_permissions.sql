-- Operational consent receipts. Independent of all measurement objects.
create table public.ai_permissions (
  user_id uuid not null references auth.users(id) on delete cascade,
  feature text not null check (feature in ('chat', 'summary', 'photo')),
  policy_version smallint not null check (policy_version = 1),
  allowed boolean not null,
  decided_at timestamptz not null default now(),
  primary key (user_id, feature, policy_version)
);

alter table public.ai_permissions enable row level security;
revoke all on public.ai_permissions from public, anon, authenticated, service_role;
grant select on public.ai_permissions to authenticated;
grant update (allowed) on public.ai_permissions to authenticated;
grant insert (user_id, feature, policy_version, allowed) on public.ai_permissions to authenticated;
grant select on public.ai_permissions to service_role;

create policy ai_permissions_read on public.ai_permissions for select to authenticated using (
  user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false)
);
create policy ai_permissions_grant on public.ai_permissions for insert to authenticated with check (
  user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false)
);
create policy ai_permissions_change on public.ai_permissions for update to authenticated using (
  user_id = (select auth.uid()) and not coalesce(((select auth.jwt())->>'is_anonymous')::boolean, false)
);

create function public.timestamp_ai_permission_change() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  new.decided_at := now();
  return new;
end
$$;
revoke all on function public.timestamp_ai_permission_change() from public, anon, authenticated, service_role;
create trigger ai_permission_changed before update on public.ai_permissions
for each row execute function public.timestamp_ai_permission_change();

create function public.set_ai_permission(p_user_id uuid, p_feature text, p_policy_version smallint, p_allowed boolean)
returns void language sql security invoker set search_path = '' as $$
  insert into public.ai_permissions (user_id, feature, policy_version, allowed)
  values (p_user_id, p_feature, p_policy_version, p_allowed)
  on conflict (user_id, feature, policy_version) do update set allowed = excluded.allowed
$$;
revoke all on function public.set_ai_permission(uuid,text,smallint,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_ai_permission(uuid,text,smallint,boolean) to authenticated;

-- Product/retry details are operational personal data. Keep replay intact
-- through the current allowance period and at least 35 days. Preserve a
-- tombstone so an old operation ID cannot be reused to spend another scan.
create function public.expire_scan_replay_details()
returns void language sql security invoker set search_path = '' as $$
  update public.monthly_usage_operations
  set resource_key = 'retired_scan_operation', result = null
  where feature = 'scan' and resource_key <> 'retired_scan_operation'
    and period_start < public.monthly_usage_period_start(now())
    and expires_at < now() - interval '35 days'
$$;
revoke all on function public.expire_scan_replay_details() from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('expire-scan-replay-details', '27 3 * * *', 'select public.expire_scan_replay_details()');
  end if;
end
$$;
