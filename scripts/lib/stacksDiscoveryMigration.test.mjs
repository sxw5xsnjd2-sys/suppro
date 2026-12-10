import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readSql(name) {
  return readFileSync(
    new URL(`../../supabase/migrations/${name}`, import.meta.url),
    "utf8"
  )
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

const safety = readSql("202611150001_add_stacks_safety.sql");
const discovery = readSql("202611150002_add_stacks_discovery.sql");
const both = `${safety}\n${discovery}`;

function functionBody(sql, signature) {
  const start = sql.indexOf(`create or replace function ${signature}`);
  assert.ok(start >= 0, `missing ${signature}`);
  const end = sql.indexOf("$$;", sql.indexOf("$$", start) + 2);
  return sql.slice(start, end);
}

const SERVICE_FUNCTIONS = [
  "search_stacks_profiles(uuid, text, integer)",
  "get_stacks_profile(uuid, uuid)",
  "report_stacks_profile(uuid, uuid, text, text)",
  "block_stacks_profile(uuid, uuid)",
  "unblock_stacks_profile(uuid, uuid)",
  "list_stacks_blocks(uuid)",
];

test("public_profiles and stacks stay owner-only: no new policies or table grants", () => {
  assert.doesNotMatch(both, /create policy/iu);
  assert.doesNotMatch(both, /grant [^;]* on table/iu);
  assert.deepEqual(
    [...both.matchAll(/grant ([^;]*?) to (anon|authenticated|public)\b/giu)].map(([, what]) =>
      what.replace(/\s+/gu, " ").trim()
    ),
    ["execute on function public.preview_public_stack_items(jsonb)"],
    "the owner preview is the only thing app users can call"
  );
  assert.doesNotMatch(both, /disable row level security/iu);
});

test("discovery functions run only for the service role", () => {
  for (const fn of [...SERVICE_FUNCTIONS, "stacks_discoverable_profiles(uuid)"]) {
    const escaped = fn.replace(/[()]/gu, "\\$&");
    assert.match(
      discovery,
      new RegExp(`revoke all on function public\\.${escaped}\\s+from public, anon, authenticated;`, "u"),
      fn
    );
  }
  assert.deepEqual(
    [...discovery.matchAll(/grant execute on function public\.(\w+)\([^)]*\)\s+to (\w+);/gu)].map(
      ([, name, role]) => `${name}:${role}`
    ),
    SERVICE_FUNCTIONS.map((fn) => `${fn.split("(")[0]}:service_role`)
  );
  assert.match(
    safety,
    /grant execute on function public\.preview_public_stack_items\(jsonb\)\s+to authenticated;/u
  );
});

test("moderation tables are server-only with RLS on", () => {
  for (const table of [
    "public_profile_blocked_terms",
    "public_profile_blocks",
    "public_profile_reports",
    "public_profile_moderation",
  ]) {
    assert.match(safety, new RegExp(`alter table public\\.${table} enable row level security;`, "u"));
    assert.match(safety, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated;`, "u"));
  }
  assert.match(safety, /revoke all on schema stacks_admin from public, anon, authenticated;/u);
  assert.match(safety, /revoke all on all tables in schema stacks_admin from public, anon, authenticated;/u);
  assert.match(safety, /revoke all on all functions in schema stacks_admin from public, anon, authenticated;/u);
});

test("a profile is discoverable only while public, accepted, unmoderated, unblocked and clean", () => {
  const body = functionBody(discovery, "public.stacks_discoverable_profiles(p_viewer uuid)");
  assert.match(body, /profile\.profile_visibility = 'public'/u);
  assert.match(body, /profile\.community_terms_accepted_at is not null/u);
  assert.match(body, /from public\.public_profile_moderation as hold/u);
  assert.match(
    body,
    /\(block\.blocker_id = p_viewer and block\.blocked_id = profile\.user_id\)\s+or \(block\.blocker_id = profile\.user_id and block\.blocked_id = p_viewer\)/u
  );
  assert.match(body, /not public\.is_objectionable_public_text\(profile\.username, 'username'\)/u);

  for (const fn of ["search_stacks_profiles", "get_stacks_profile"]) {
    const fnBody = functionBody(discovery, `public.${fn}(`);
    assert.match(fnBody, /from public\.stacks_discoverable_profiles\(p_viewer\)/u, fn);
  }
  assert.match(
    functionBody(discovery, "public.get_stacks_profile("),
    /if v_profile\.stack_visibility = 'public' then/u
  );
});

test("search is a literal, case-insensitive prefix match capped at 20, excluding yourself", () => {
  const body = functionBody(discovery, "public.search_stacks_profiles(");
  assert.match(body, /starts_with\(found_profile\.username, v_query\)/u);
  assert.doesNotMatch(body, /\blike\b|\bilike\b|similar to/iu);
  assert.match(body, /ltrim\(lower\(btrim\(coalesce\(p_query, ''\)\)\), '@'\)/u);
  assert.match(body, /v_query !~ '\^\[a-z0-9_\]\{2,20\}\$'/u);
  assert.match(body, /least\(greatest\(coalesce\(p_limit, 20\), 1\), 20\)/u);
  assert.match(body, /found_profile\.user_id <> p_viewer/u);
});

test("only public fields leave the database; private tables are never read", () => {
  const get = functionBody(discovery, "public.get_stacks_profile(");
  assert.match(
    get,
    /jsonb_build_object\(\s*'public_id', v_profile\.public_id,\s*'username', v_profile\.username,\s*'is_self', [^,]+,\s*'stack',/u
  );
  assert.match(get, /public\.moderate_public_stack_items\(public\.build_public_stack_items\(v_items\)\)/u);
  assert.doesNotMatch(get, /'user_id'|updated_at|created_at/u);

  assert.doesNotMatch(both, /public\.profiles\s+as|from public\.profiles\b|join public\.profiles\b/u);
  assert.doesNotMatch(both, /user_supplements|user_custom_supplements|takenTimesByDate|adherence|dose/iu);
  assert.doesNotMatch(both, /\b(age|sex|height_cm|weight_kg)\b/u);
});

test("public ids are random and pinned; auth ids are never the link", () => {
  assert.match(safety, /add column if not exists public_id uuid not null default gen_random_uuid\(\);/u);
  assert.match(safety, /create unique index if not exists public_profiles_public_id_key/u);
  const guard = functionBody(safety, "public.guard_public_profile_row()");
  assert.match(guard, /if tg_op = 'INSERT' then\s+new\.public_id := gen_random_uuid\(\);\s+else\s+new\.public_id := old\.public_id;/u);
});

test("publishing needs the Community Guidelines and offensive usernames are refused", () => {
  const guard = functionBody(safety, "public.guard_public_profile_row()");
  assert.match(guard, /new\.community_terms_accepted_at := timezone\('utc', now\(\)\);/u);
  assert.match(guard, /message = 'community_terms_required'/u);
  assert.match(guard, /message = 'username_not_allowed'/u);
  assert.match(guard, /new\.community_terms_version <> public\.current_stacks_community_terms_version\(\)/u);
  assert.match(
    safety,
    /create trigger public_profiles_guard_row\s+before insert or update on public\.public_profiles/u
  );
  // Fires before public_profiles_prepare_row (triggers run in name order).
  assert.ok("public_profiles_guard_row" < "public_profiles_prepare_row");
});

test("blocks and reports follow account deletion", () => {
  assert.match(safety, /blocker_id uuid not null\s+references public\.profiles\(id\) on delete cascade/u);
  assert.match(safety, /blocked_id uuid not null\s+references public\.profiles\(id\) on delete cascade/u);
  assert.match(safety, /reporter_id uuid\s+references public\.profiles\(id\) on delete set null/u);
  assert.match(safety, /reported_user_id uuid not null\s+references public\.profiles\(id\) on delete cascade/u);
  assert.match(safety, /public_profile_reports_open_pair_key\s+on public\.public_profile_reports \(reporter_id, reported_user_id\)\s+where status = 'open'/u);
});

test("the starter blocklist covers offensive terms and staff impersonation without common false positives", () => {
  const terms = new Map(
    [...safety.matchAll(/\('([a-z]+)', '(contains|token)', '(all|username)'\)/gu)].map(
      ([, term, mode, scope]) => [term, { mode, scope }]
    )
  );
  for (const term of ["fuck", "cunt", "nigger", "faggot"]) {
    assert.equal(terms.get(term)?.mode, "contains", term);
  }
  // Short terms that appear inside harmless words must be whole-word matches.
  for (const term of ["shit", "ass", "cum", "rape", "admin", "team", "nazi", "spic"]) {
    assert.equal(terms.get(term)?.mode, "token", term);
  }
  for (const term of ["suppro", "official", "moderator", "admin", "support", "staff"]) {
    assert.equal(terms.get(term)?.scope, "username", term);
  }
});
