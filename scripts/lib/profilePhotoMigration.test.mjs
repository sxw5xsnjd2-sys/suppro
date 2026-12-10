import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync(
  new URL("../../supabase/migrations/202611160001_add_stacks_profile_pictures.sql", import.meta.url),
  "utf8"
)
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

function functionBody(signature) {
  const start = sql.search(new RegExp(`create (or replace )?function ${signature.replace(/[.()]/gu, "\\$&")}`, "u"));
  assert.ok(start >= 0, `missing ${signature}`);
  const end = sql.indexOf("$$;", sql.indexOf("$$", start) + 2);
  return sql.slice(start, end);
}

const SERVICE_FUNCTIONS = [
  "stacks_profile_avatar_state(uuid)",
  "set_stacks_profile_avatar(uuid, text)",
  "search_stacks_profiles(uuid, text, integer)",
  "get_stacks_profile(uuid, uuid)",
  "report_stacks_profile(uuid, uuid, text, text)",
];

test("the bucket is private, JPEG-only and limited to 1 MB, with no client Storage policies", () => {
  assert.match(
    sql,
    /insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)\s+values \('profile-pictures', 'profile-pictures', false, 1048576, array\['image\/jpeg'\]\)/u
  );
  assert.match(sql, /on conflict \(id\) do update\s+set public = false,/u, "re-running keeps it private");
  assert.doesNotMatch(sql, /create policy/iu);
  assert.doesNotMatch(sql, /storage\.objects/u, "no access to stored objects is granted");
  assert.doesNotMatch(sql, /grant [^;]* to (anon|authenticated|public)\b/iu);
  assert.doesNotMatch(sql, /disable row level security/iu);
});

test("the photo record is server-only and can only point inside the member's own folder", () => {
  assert.match(sql, /alter table public\.public_profile_avatars enable row level security;/u);
  assert.match(sql, /revoke all on table public\.public_profile_avatars from public, anon, authenticated;/u);
  assert.match(sql, /references public\.public_profiles\(user_id\) on delete cascade/u);
  assert.match(sql, /object_path ~ '\^\[0-9a-f\]\{8\}/u);
  assert.match(
    functionBody("public.set_stacks_profile_avatar("),
    /if split_part\(p_object_path, '\/', 1\) <> v_public_id::text then/u
  );
  assert.doesNotMatch(sql, /alter table public\.public_profiles\b/u, "public_profiles is not changed");
  assert.doesNotMatch(sql, /public\.profiles\b/u, "the private profiles table is never touched");
});

test("every function is service-role only", () => {
  for (const fn of SERVICE_FUNCTIONS) {
    const escaped = fn.replace(/[()]/gu, "\\$&");
    assert.match(sql, new RegExp(`revoke all on function public\\.${escaped}\\s+from public, anon, authenticated;`, "u"), fn);
  }
  for (const fn of ["stacks_profile_avatar_state(uuid)", "set_stacks_profile_avatar(uuid, text)", "search_stacks_profiles(uuid, text, integer)"]) {
    const escaped = fn.replace(/[()]/gu, "\\$&");
    assert.match(sql, new RegExp(`grant execute on function public\\.${escaped}\\s+to service_role;`, "u"), fn);
  }
  for (const signature of ["public.stacks_profile_avatar_state(", "public.set_stacks_profile_avatar(", "public.search_stacks_profiles(", "public.get_stacks_profile(", "public.report_stacks_profile("]) {
    const body = functionBody(signature);
    assert.match(body, /security definer\s+set search_path = pg_catalog/u, signature);
  }
  assert.match(sql, /revoke all on all functions in schema stacks_admin from public, anon, authenticated;/u);
});

test("photos are only returned for profiles that pass the existing discovery checks", () => {
  for (const signature of ["public.search_stacks_profiles(", "public.get_stacks_profile("]) {
    const body = functionBody(signature);
    assert.match(body, /from public\.stacks_discoverable_profiles\(p_viewer\) as found_profile/u, signature);
    assert.match(body, /public_profile_avatars/u, signature);
  }
  const get = functionBody("public.get_stacks_profile(");
  assert.match(get, /if not found then\s+return null;/u, "private, blocked and missing profiles stay null");
  assert.doesNotMatch(get, /'user_id'|updated_at|created_at/u);
  assert.match(functionBody("public.search_stacks_profiles("), /found_profile\.user_id <> p_viewer/u);
});

test("photo reports keep evidence and admins can take a photo down", () => {
  assert.match(sql, /add column if not exists reported_avatar_path text;/u);
  assert.match(sql, /'inappropriate_photo',/u);
  const report = functionBody("public.report_stacks_profile(");
  assert.match(report, /reported_avatar_path/u);
  assert.match(report, /'inappropriate_photo',/u);
  const state = functionBody("public.stacks_profile_avatar_state(");
  assert.match(state, /report\.status = 'open'\s+and report\.reported_avatar_path is not null/u);
  assert.match(sql, /create or replace function stacks_admin\.remove_profile_photo\(/u);
  assert.match(sql, /report\.reported_stack_items,\s+report\.reported_avatar_path,\s+avatar\.object_path as current_avatar_path/u, "new view columns are appended");
});
