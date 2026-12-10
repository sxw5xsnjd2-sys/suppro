-- SUPPRO Stacks, phase 1: opt-in public identity and a minimal public Stack.
--
-- Privacy model:
--   * public.profiles (real name, age, sex, height, weight) stays owner-only.
--     Nothing in this migration reads, alters or exposes it; it is referenced
--     only as the owning account key.
--   * public.public_profiles holds a chosen username and display name plus two
--     independent visibility settings. Both default to private.
--   * public.stacks holds at most one row per user, and only while that user's
--     stack_visibility is public. Making the Stack private deletes the row in
--     the same transaction, and a device that has not synchronised yet cannot
--     write a Stack while it is private (RLS rejects the insert or update).
--   * Stack items are rebuilt server-side from catalogue references by
--     build_public_stack_items(). Whatever a client sends, only type, catalogue
--     id, name, brand, image and SUPPRO evidence score are stored. Doses,
--     timing, schedules, dose logs and adherence can never be persisted here.
--   * Phase 1 grants no cross-user reads. Phase 2 viewer policies must check
--     both visibility columns live (profile_visibility = 'public' and
--     stack_visibility = 'public') and enforce Premium server-side.
--
-- Rollback (no existing table or function is changed):
--   1. Drop function public.preview_public_stack_items(jsonb).
--   2. Drop table public.stacks, then table public.public_profiles.
--   3. Drop functions public.prepare_stack_row(),
--      public.prepare_public_profile_row(), public.clear_private_stack() and
--      public.build_public_stack_items(jsonb).

create table if not exists public.public_profiles (
  user_id uuid primary key
    references public.profiles(id) on delete cascade,
  username text not null unique,
  display_name text not null,
  profile_visibility text not null default 'private',
  stack_visibility text not null default 'private',
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint public_profiles_username_format_check
    check (username ~ '^[a-z0-9_]{3,20}$'),
  constraint public_profiles_username_reserved_check
    check (
      username !~ 'suppro'
      and username <> all (array[
        'admin',
        'administrator',
        'help',
        'moderator',
        'official',
        'staff',
        'support',
        'team'
      ])
    ),
  constraint public_profiles_display_name_check
    check (
      display_name = pg_catalog.btrim(display_name)
      and pg_catalog.char_length(display_name) between 1 and 40
      and display_name !~ '[[:cntrl:]]'
    ),
  constraint public_profiles_profile_visibility_check
    check (profile_visibility in ('private', 'public')),
  constraint public_profiles_stack_visibility_check
    check (stack_visibility in ('private', 'public'))
);

comment on table public.public_profiles is
  'Opt-in public identity for SUPPRO Stacks. Separate from profiles so health profile data is never exposed. Owner-only until phase 2 viewer policies.';

create table if not exists public.stacks (
  user_id uuid primary key
    references public.public_profiles(user_id) on delete cascade,
  items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint stacks_items_shape_check
    check (
      pg_catalog.jsonb_typeof(items) = 'array'
      and pg_catalog.jsonb_array_length(items) <= 50
    )
);

comment on table public.stacks is
  'Minimal public Stack snapshot. Exists only while public_profiles.stack_visibility is public; items are rebuilt server-side from catalogue references.';

-- Rebuilds client-submitted Stack entries ({type, id, name}) into the public
-- shape. Catalogue items take their name, brand, image and evidence score from
-- the catalogue; custom items keep only their name. Unknown keys are dropped.
-- SECURITY DEFINER because brand names live in a server-only table; it is not
-- callable by clients directly.
create or replace function public.build_public_stack_items(p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  v_entry jsonb;
  v_type text;
  v_id text;
  v_uuid uuid;
  v_name text;
  v_catalog_name text;
  v_brand text;
  v_image text;
  v_score numeric;
  v_key text;
  v_seen text[] := array[]::text[];
  v_result jsonb := '[]'::jsonb;
begin
  if p_items is null then
    return v_result;
  end if;

  if jsonb_typeof(p_items) <> 'array' then
    raise exception using
      errcode = '22023',
      message = 'stack items must be a JSON array';
  end if;

  if jsonb_array_length(p_items) > 50 then
    raise exception using
      errcode = '22023',
      message = 'a stack can contain at most 50 items';
  end if;

  for v_entry in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_entry) <> 'object' then
      continue;
    end if;

    v_type := v_entry ->> 'type';
    v_id := lower(btrim(coalesce(v_entry ->> 'id', '')));
    v_name := left(
      btrim(regexp_replace(coalesce(v_entry ->> 'name', ''), '[[:cntrl:]]+', ' ', 'g')),
      80
    );
    v_uuid := null;
    v_catalog_name := null;
    v_brand := null;
    v_image := null;
    v_score := null;

    if v_type in ('supplement_product', 'active_ingredient') then
      if v_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_uuid := v_id::uuid;
      end if;
    elsif v_type is distinct from 'custom' then
      continue;
    end if;

    if v_type = 'supplement_product' and v_uuid is not null then
      select
        master.display_name,
        naming.brand_name,
        coalesce(
          nullif(btrim(master.image_thumbnail_url), ''),
          nullif(btrim(master.image_url), '')
        ),
        master.overall_evidence_score
      into v_catalog_name, v_brand, v_image, v_score
      from public.supplement_products_master as master
      left join public.off_products_ai_naming as naming
        on naming.product_id = master.product_id
      where master.product_id = v_uuid;

      if not found then
        v_uuid := null;
      end if;
    elsif v_type = 'active_ingredient' and v_uuid is not null then
      select supplement.name, supplement.evidence_score
      into v_catalog_name, v_score
      from public.supplements as supplement
      where supplement.id = v_uuid
        and supplement.status in ('approved', 'pending');

      if not found then
        v_uuid := null;
      end if;
    end if;

    v_name := coalesce(nullif(left(btrim(v_catalog_name), 80), ''), v_name);
    if v_name = '' then
      continue;
    end if;

    v_key := v_type || ':' || coalesce(v_uuid::text, lower(v_name));
    if v_key = any(v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_key;

    if v_image is not null and v_image !~ '^https://' then
      v_image := null;
    end if;

    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'type', v_type,
      'id', v_uuid,
      'name', v_name,
      'brand', nullif(left(btrim(v_brand), 80), ''),
      'image_url', left(v_image, 2048),
      'evidence_score', round(v_score)
    ));
  end loop;

  return v_result;
end;
$$;

create or replace function public.prepare_public_profile_row()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at := timezone('utc', now());
  if tg_op = 'INSERT' then
    new.created_at := new.updated_at;
  else
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

-- Making a Stack private removes the published snapshot immediately, so no
-- server copy outlives the user's choice. Runs as the owner (delete policy).
create or replace function public.clear_private_stack()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  delete from public.stacks where user_id = new.user_id;
  return null;
end;
$$;

-- SECURITY DEFINER only so it can call build_public_stack_items(); it touches
-- nothing but the row being written.
create or replace function public.prepare_stack_row()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  new.items := public.build_public_stack_items(new.items);
  new.updated_at := timezone('utc', now());
  if tg_op = 'INSERT' then
    new.created_at := new.updated_at;
  else
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists public_profiles_prepare_row on public.public_profiles;
create trigger public_profiles_prepare_row
  before insert or update on public.public_profiles
  for each row execute function public.prepare_public_profile_row();

drop trigger if exists public_profiles_clear_private_stack on public.public_profiles;
create trigger public_profiles_clear_private_stack
  after update of stack_visibility on public.public_profiles
  for each row
  when (new.stack_visibility = 'private')
  execute function public.clear_private_stack();

drop trigger if exists stacks_prepare_row on public.stacks;
create trigger stacks_prepare_row
  before insert or update on public.stacks
  for each row execute function public.prepare_stack_row();

-- Lets the owner preview exactly what publishing would store, before a Stack
-- row exists. Catalogue data only; nothing is written.
create or replace function public.preview_public_stack_items(p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if auth.uid() is null
    or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception using
      errcode = '42501',
      message = 'sign in to preview your stack';
  end if;

  return public.build_public_stack_items(p_items);
end;
$$;

alter table public.public_profiles enable row level security;
alter table public.stacks enable row level security;

revoke all on table public.public_profiles from public, anon, authenticated;
revoke all on table public.stacks from public, anon, authenticated;
grant select, insert, update, delete on table public.public_profiles to authenticated;
grant select, insert, update, delete on table public.stacks to authenticated;

revoke all on function public.build_public_stack_items(jsonb)
  from public, anon, authenticated;
revoke all on function public.prepare_public_profile_row()
  from public, anon, authenticated;
revoke all on function public.clear_private_stack()
  from public, anon, authenticated;
revoke all on function public.prepare_stack_row()
  from public, anon, authenticated;
revoke all on function public.preview_public_stack_items(jsonb)
  from public, anon, authenticated;
grant execute on function public.preview_public_stack_items(jsonb)
  to authenticated;

drop policy if exists "Owners can read their public profile"
  on public.public_profiles;
create policy "Owners can read their public profile"
  on public.public_profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Owners can create their public profile"
  on public.public_profiles;
create policy "Owners can create their public profile"
  on public.public_profiles
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
  );

drop policy if exists "Owners can update their public profile"
  on public.public_profiles;
create policy "Owners can update their public profile"
  on public.public_profiles
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Owners can delete their public profile"
  on public.public_profiles;
create policy "Owners can delete their public profile"
  on public.public_profiles
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Owners can read their stack" on public.stacks;
create policy "Owners can read their stack"
  on public.stacks
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Owners can publish their public stack" on public.stacks;
create policy "Owners can publish their public stack"
  on public.stacks
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.public_profiles as owner_profile
      where owner_profile.user_id = stacks.user_id
        and owner_profile.stack_visibility = 'public'
    )
  );

drop policy if exists "Owners can update their public stack" on public.stacks;
create policy "Owners can update their public stack"
  on public.stacks
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.public_profiles as owner_profile
      where owner_profile.user_id = stacks.user_id
        and owner_profile.stack_visibility = 'public'
    )
  );

drop policy if exists "Owners can delete their stack" on public.stacks;
create policy "Owners can delete their stack"
  on public.stacks
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);
