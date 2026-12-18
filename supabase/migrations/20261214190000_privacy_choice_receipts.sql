-- Consent receipt for the measurement choice, matching ai_permissions.
--
-- The privacy screen records four separate choices. The three AI choices
-- already store a policy version and the time of the decision. This adds the
-- same two receipt columns to the measurement choice so every optional choice
-- shows which wording the member saw and when they last decided.
--
-- These are per-account consent records, not analytics: they are never copied
-- into phase1_internal counters, and the aggregate counters keep no timestamp,
-- account or device columns. Members can still only write user_id and enabled;
-- the server sets decided_at itself, so a client cannot backdate a decision.
-- Independent of the NIH scanner safeguards (20261214180000).
--
-- Rollback: drop trigger measurement_preference_changed on
-- public.measurement_preferences; drop function
-- public.timestamp_measurement_preference_change(); alter table
-- public.measurement_preferences drop column decided_at, drop column
-- policy_version.

alter table public.measurement_preferences
  add column policy_version smallint not null default 1 check (policy_version = 1),
  add column decided_at timestamptz not null default now();

create function public.timestamp_measurement_preference_change() returns trigger language plpgsql
security invoker set search_path = '' as $$
begin
  new.decided_at := now();
  return new;
end
$$;
revoke all on function public.timestamp_measurement_preference_change() from public, anon, authenticated, service_role;
create trigger measurement_preference_changed before update on public.measurement_preferences
for each row execute function public.timestamp_measurement_preference_change();
