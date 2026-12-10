import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  new URL(
    "../../supabase/migrations/202611140001_add_public_profiles_and_stacks.sql",
    import.meta.url,
  ),
  "utf8",
);
function stripSqlComments(sql) {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

const executableSql = stripSqlComments(migration);
const usernameOnlySql = stripSqlComments(
  readFileSync(
    new URL(
      "../../supabase/migrations/202611140002_remove_public_profile_display_name.sql",
      import.meta.url,
    ),
    "utf8",
  ),
);

function readAppFile(relativePath) {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");
}

function between(startMarker, endMarker) {
  const start = executableSql.indexOf(startMarker);
  const end = executableSql.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return executableSql.slice(start, end);
}

function policies() {
  return [
    ...executableSql.matchAll(
      /create policy "([^"]+)"\s+on public\.(\w+)\s+for (\w+)\s+to (\w+)([\s\S]*?);/gu,
    ),
  ].map(([, name, table, command, role, body]) => ({
    name,
    table,
    command,
    role,
    body,
  }));
}

test("the existing health profile table is untouched and stays private", () => {
  assert.doesNotMatch(executableSql, /alter table (if exists )?public\.profiles\b/u);
  assert.doesNotMatch(executableSql, /on public\.profiles\b/u);
  assert.doesNotMatch(executableSql, /\b(age|sex|height_cm|weight_kg)\b/u);
  assert.match(
    executableSql,
    /user_id uuid primary key\s+references public\.profiles\(id\) on delete cascade/u,
  );
});

test("both visibility settings are separate, constrained and default to private", () => {
  const table = between(
    "create table if not exists public.public_profiles",
    "comment on table public.public_profiles",
  );

  assert.match(table, /profile_visibility text not null default 'private'/u);
  assert.match(table, /stack_visibility text not null default 'private'/u);
  assert.match(table, /check \(profile_visibility in \('private', 'public'\)\)/u);
  assert.match(table, /check \(stack_visibility in \('private', 'public'\)\)/u);
  assert.match(table, /username text not null unique/u);
  assert.match(table, /check \(username ~ '\^\[a-z0-9_\]\{3,20\}\$'\)/u);
  assert.match(table, /char_length\(display_name\) between 1 and 40/u);
});

test("RLS is enabled and every policy is owner-scoped for signed-in users", () => {
  assert.match(executableSql, /alter table public\.public_profiles enable row level security;/u);
  assert.match(executableSql, /alter table public\.stacks enable row level security;/u);
  assert.match(
    executableSql,
    /revoke all on table public\.public_profiles from public, anon, authenticated;/u,
  );
  assert.match(
    executableSql,
    /revoke all on table public\.stacks from public, anon, authenticated;/u,
  );
  assert.doesNotMatch(executableSql, /grant [^;]* to anon\b/u);
  assert.doesNotMatch(executableSql, /using \(true\)/u);

  const all = policies();
  assert.equal(all.length, 8);
  for (const policy of all) {
    assert.equal(policy.role, "authenticated", policy.name);
    assert.match(
      policy.body,
      /\(select auth\.uid\(\)\) = user_id/u,
      `${policy.name} must be owner-scoped`,
    );
  }

  const selects = all.filter((policy) => policy.command === "select");
  assert.deepEqual(
    selects.map((policy) => `${policy.table}:${policy.body.trim()}`),
    [
      "public_profiles:using ((select auth.uid()) = user_id)",
      "stacks:using ((select auth.uid()) = user_id)",
    ],
    "phase 1 must not grant any cross-user reads",
  );

  const profileInsert = all.find(
    (policy) => policy.table === "public_profiles" && policy.command === "insert",
  );
  assert.match(profileInsert.body, /'is_anonymous'\)::boolean, false\) = false/u);
});

test("Stack writes are refused while the Stack is private, whatever the device thinks", () => {
  const stackWrites = policies().filter(
    (policy) =>
      policy.table === "stacks" &&
      (policy.command === "insert" || policy.command === "update"),
  );

  assert.equal(stackWrites.length, 2);
  for (const policy of stackWrites) {
    assert.match(
      policy.body,
      /owner_profile\.user_id = stacks\.user_id\s+and owner_profile\.stack_visibility = 'public'/u,
      policy.name,
    );
  }
});

test("making a Stack private deletes the server copy in the same transaction", () => {
  assert.match(
    executableSql,
    /create trigger public_profiles_clear_private_stack\s+after update of stack_visibility on public\.public_profiles\s+for each row\s+when \(new\.stack_visibility = 'private'\)\s+execute function public\.clear_private_stack\(\);/u,
  );
  assert.match(
    between("create or replace function public.clear_private_stack()", "$$;"),
    /delete from public\.stacks where user_id = new\.user_id;/u,
  );
  assert.match(
    executableSql,
    /references public\.public_profiles\(user_id\) on delete cascade/u,
  );
});

test("Stack items are rebuilt server-side into the public shape only", () => {
  const builder = between(
    "create or replace function public.build_public_stack_items(p_items jsonb)",
    "create or replace function public.prepare_public_profile_row()",
  );

  assert.match(
    builder,
    /jsonb_build_object\(\s*'type', v_type,\s*'id', v_uuid,\s*'name', v_name,\s*'brand', [^\n]+,\s*'image_url', [^\n]+,\s*'evidence_score', round\(v_score\)\s*\)/u,
  );
  assert.equal((builder.match(/jsonb_build_object\(/gu) ?? []).length, 1);
  assert.doesNotMatch(builder, /dose|timing|schedule|taken|adherence/iu);
  assert.match(builder, /jsonb_array_length\(p_items\) > 50/u);
  assert.match(builder, /security definer\s+set search_path = pg_catalog/u);
  assert.match(builder, /from public\.supplement_products_master as master/u);
  assert.match(builder, /from public\.supplements as supplement/u);
  assert.match(builder, /v_image !~ '\^https:\/\/'/u);

  assert.match(
    between("create or replace function public.prepare_stack_row()", "$$;"),
    /new\.items := public\.build_public_stack_items\(new\.items\);/u,
  );
  assert.match(
    executableSql,
    /create trigger stacks_prepare_row\s+before insert or update on public\.stacks/u,
  );
});

test("only the owner preview function is callable, and only by signed-in users", () => {
  for (const fn of [
    "build_public_stack_items(jsonb)",
    "prepare_public_profile_row()",
    "clear_private_stack()",
    "prepare_stack_row()",
    "preview_public_stack_items(jsonb)",
  ]) {
    assert.match(
      executableSql,
      new RegExp(
        `revoke all on function public\\.${fn.replace(/[()]/gu, "\\$&")}\\s+from public, anon, authenticated;`,
        "u",
      ),
      fn,
    );
  }
  assert.deepEqual(
    [...executableSql.matchAll(/grant execute on function public\.([\w]+)\([^)]*\)\s+to (\w+);/gu)].map(
      ([, name, role]) => `${name}:${role}`,
    ),
    ["preview_public_stack_items:authenticated"],
  );
  assert.match(
    between("create or replace function public.preview_public_stack_items(p_items jsonb)", "$$;"),
    /auth\.uid\(\) is null\s+or coalesce\(\(auth\.jwt\(\) ->> 'is_anonymous'\)::boolean, false\)/u,
  );
});

test("the follow-up migration drops only the display name and keeps existing profiles", () => {
  assert.match(
    usernameOnlySql,
    /alter table public\.public_profiles\s+drop constraint if exists public_profiles_display_name_check;/u,
  );
  assert.match(
    usernameOnlySql,
    /alter table public\.public_profiles\s+drop column if exists display_name;/u,
  );
  assert.doesNotMatch(usernameOnlySql, /cascade/iu, "dependents must abort, not be dropped");
  assert.equal((usernameOnlySql.match(/drop column/gu) ?? []).length, 1);

  const statements = usernameOnlySql.replace(/comment on table [\s\S]*?';\n/u, "");
  assert.doesNotMatch(statements, /\b(delete|truncate|insert|update)\b/iu);
  assert.doesNotMatch(statements, /\b(username|profile_visibility|stack_visibility)\b/u);
  assert.doesNotMatch(statements, /public\.profiles\b/u);
  assert.doesNotMatch(statements, /\b(policy|grant|revoke)\b/iu);

  // Function bodies are not tracked as column dependencies, so the migration
  // checks them itself before dropping.
  assert.match(usernameOnlySql, /fn\.prosrc ~\* 'public_profiles'\s+and fn\.prosrc ~\* 'display_name'/u);
  assert.match(usernameOnlySql, /errcode = '2BP01'/u);
  assert.ok(
    usernameOnlySql.indexOf("errcode = '2BP01'") < usernameOnlySql.indexOf("drop column"),
    "the dependency guard must run before the drop",
  );
});

test("the original deployed migration is left as it was", () => {
  const migrations = readdirSync(new URL("../../supabase/migrations/", import.meta.url));
  const stacks = migrations.filter((name) => /^20261114\d{4}_/u.test(name)).sort();
  assert.deepEqual(stacks, [
    "202611140001_add_public_profiles_and_stacks.sql",
    "202611140002_remove_public_profile_display_name.sql",
  ]);
  // Usernames are lowercase-only, so the plain unique constraint is
  // case-insensitive.
  assert.match(executableSql, /username text not null unique/u);
  assert.match(executableSql, /check \(username ~ '\^\[a-z0-9_\]\{3,20\}\$'\)/u);
});

test("Stacks app code uses the username as the only public identity", () => {
  const files = [
    "features/stacks/publicProfileApi.js",
    "features/stacks/stackPolicy.js",
    "features/stacks/publicStack.js",
    "features/stacks/publicStackSyncController.js",
    "features/stacks/components/ProfileAvatar.jsx",
    "app/(tabs)/profile.jsx",
    "app/me/privacy.jsx",
    "app/me/stack.jsx",
  ];
  for (const file of files) {
    const source = readAppFile(file);
    assert.doesNotMatch(source, /display_?name/iu, `${file} must not use a display name`);
    assert.doesNotMatch(source, /from\("profiles"\)/u, `${file} must not read profiles`);
  }

  assert.match(
    readAppFile("features/stacks/publicProfileApi.js"),
    /const PUBLIC_PROFILE_COLUMNS =\s+"user_id, public_id, username, username_changed_at, profile_visibility, stack_visibility, community_terms_accepted_at";/u,
  );
});
