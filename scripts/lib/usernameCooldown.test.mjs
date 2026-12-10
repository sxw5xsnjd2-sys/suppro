import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function loadModule(relativePath, dependencies, exportNames) {
  const source = readFileSync(
    new URL(`../../${relativePath}`, import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/^export (const|function|async function) /gm, "$1 ");
  const names = Object.keys(dependencies);
  const factory = new Function(
    ...names,
    `${transformed}\nreturn { ${exportNames.join(", ")} };`
  );
  return factory(...names.map((name) => dependencies[name]));
}

function source(relativePath) {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");
}

const catalog = loadModule("features/supplements/catalog.js", {}, [
  "CATALOG_TYPES",
  "getCatalogType",
  "SUPPLEMENT_PRODUCT_PREFIX",
]);
const { isCustomTrackedSupplement } = loadModule(
  "features/supplements/isCustomTrackedSupplement.js",
  {},
  ["isCustomTrackedSupplement"]
);
const policy = loadModule(
  "features/stacks/stackPolicy.js",
  { ...catalog, isCustomTrackedSupplement },
  [
    "formatUsernameChangeDate",
    "getPublicProfileErrorMessage",
    "getUsernameChangeAvailableAt",
    "USERNAME_CHANGE_COOLDOWN_MS",
  ]
);

const migration = readFileSync(
  new URL("../../supabase/migrations/202611170001_add_username_change_cooldown.sql", import.meta.url),
  "utf8"
)
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

const HOUR = 60 * 60 * 1000;
const CHANGED_AT = "2026-11-15T14:00:00.000Z";
const changed = Date.parse(CHANGED_AT);
const profile = { username: "rhami", username_changed_at: CHANGED_AT };

/* ---------- App: when editing reopens ---------- */
test("the cooldown is exactly 30 x 24 hours, matching the database", () => {
  assert.equal(policy.USERNAME_CHANGE_COOLDOWN_MS, 720 * HOUR);
  assert.match(migration, /old\.username_changed_at \+ interval '720 hours'/u);
});

test("the username is locked after 1 and 29 days and unlocks at exactly 30 days", () => {
  const unlockAt = changed + 720 * HOUR;
  for (const elapsed of [0, 24 * HOUR, 29 * 24 * HOUR, 720 * HOUR - 1000]) {
    const availableAt = policy.getUsernameChangeAvailableAt(profile, changed + elapsed);
    assert.equal(availableAt?.getTime(), unlockAt, `${elapsed / HOUR} hours`);
  }
  assert.equal(policy.getUsernameChangeAvailableAt(profile, unlockAt), null, "exactly 30 days");
  assert.equal(policy.getUsernameChangeAvailableAt(profile, unlockAt + HOUR), null);
});

test("first-time members and older app data are never locked", () => {
  assert.equal(policy.getUsernameChangeAvailableAt(null, changed), null, "no profile yet");
  assert.equal(policy.getUsernameChangeAvailableAt({ username: "rhami" }, changed), null, "no timestamp (server not upgraded)");
  assert.equal(policy.getUsernameChangeAvailableAt({ username: "rhami", username_changed_at: "nonsense" }, changed), null);
});

test("the unlock date reads like '15 December 2026'", () => {
  assert.equal(policy.formatUsernameChangeDate(new Date(2026, 11, 15, 12)), "15 December 2026");
  assert.equal(policy.formatUsernameChangeDate(new Date(2027, 0, 1, 0, 5)), "1 January 2027");
  assert.equal(policy.formatUsernameChangeDate(new Date("bad")), "");
  assert.equal(policy.formatUsernameChangeDate(null), "");
});

test("a refused change gets a clear message", () => {
  assert.equal(
    policy.getPublicProfileErrorMessage({ code: "23514", message: "username_change_cooldown", hint: "2026-12-15T14:00:00Z" }),
    "You can only change your username once every 30 days."
  );
  assert.equal(
    policy.getPublicProfileErrorMessage({ code: "23514", message: "username_not_allowed" }),
    "That username isn't available."
  );
});

test("Profile & Privacy locks the field, explains when it reopens and confirms changes", () => {
  const privacy = source("app/me/privacy.jsx");
  assert.match(privacy, /getUsernameChangeAvailableAt\(profile\)/u);
  assert.match(privacy, /You can change your username again on \$\{formatUsernameChangeDate\(usernameAvailableAt\)\}\./u);
  assert.match(privacy, /editable=\{!busy && !loadingProfile && !usernameLocked\}/u);
  assert.match(privacy, /hasChanges && !usernameLocked \?/u, "no save button while locked");
  assert.match(privacy, /You won't be able to change your username again for 30 days\./u);
  // Privacy settings and the profile picture stay available while locked.
  assert.doesNotMatch(privacy, /disabled=\{[^}]*usernameLocked/u);
  assert.doesNotMatch(source("features/stacks/ownProfilePhoto.js"), /username_changed_at|usernameLocked/u);

  assert.match(
    source("features/stacks/publicProfileApi.js"),
    /PUBLIC_PROFILE_COLUMNS =\s+"[^"]*\busername_changed_at\b/u
  );
});

/* ---------- Database ---------- */
test("the migration keeps the timestamp server-controlled", () => {
  assert.match(migration, /add column if not exists username_changed_at timestamptz;/u);
  assert.match(migration, /alter column username_changed_at set default now\(\),\s+alter column username_changed_at set not null;/u);
  assert.match(migration, /create trigger public_profiles_guard_username\s+before insert or update on public\.public_profiles/u);
  assert.ok("public_profiles_guard_row" < "public_profiles_guard_username", "offensive names are still reported first");
  assert.ok("public_profiles_guard_username" < "public_profiles_prepare_row");
  assert.match(migration, /if tg_op = 'INSERT' then\s+if v_is_member or new\.username_changed_at is null then\s+new\.username_changed_at := now\(\);/u);
  assert.match(migration, /message = 'username_change_cooldown'/u);
  assert.match(migration, /elsif v_is_member or new\.username_changed_at is null then\s+new\.username_changed_at := old\.username_changed_at;/u);
  assert.doesNotMatch(migration, /clock_timestamp|localtimestamp|current_date/u, "uses the transaction's server time");
  assert.match(migration, /revoke all on function public\.guard_public_profile_username\(\)\s+from public, anon, authenticated;/u);
});

test("deleting and recreating the profile can't reset the cooldown", () => {
  assert.match(migration, /drop policy if exists "Owners can delete their public profile"\s+on public\.public_profiles;/u);
  assert.match(migration, /revoke delete on table public\.public_profiles from authenticated;/u);
  for (const file of ["features/stacks/publicProfileApi.js", "app/me/privacy.jsx", "app/me/stack.jsx"]) {
    assert.doesNotMatch(source(file), /from\(PUBLIC_PROFILES_TABLE\)\s*\.delete\(|public_profiles"\)\s*\.delete\(/u, file);
  }
});

test("existing members are backfilled from created_at without touching other columns", () => {
  assert.match(migration, /update public\.public_profiles\s+set username_changed_at = created_at\s+where username_changed_at is null;/u);
  const disable = migration.indexOf("disable trigger public_profiles_prepare_row");
  const backfill = migration.indexOf("set username_changed_at = created_at");
  const enable = migration.indexOf("enable trigger public_profiles_prepare_row");
  assert.ok(disable > 0 && backfill > disable && enable > backfill, "updated_at is not bumped by the backfill");
  assert.match(migration, /enable trigger public_profiles_guard_row;/u);
  assert.doesNotMatch(migration, /\bdrop (table|column)\b|alter column username\b|public_id/u);
});

test("earlier Stacks migrations are left alone", () => {
  const earlier = source("supabase/migrations/202611140001_add_public_profiles_and_stacks.sql");
  assert.match(earlier, /create policy "Owners can delete their public profile"/u, "the deployed file still has its original policy");
  assert.doesNotMatch(earlier, /username_changed_at/u);
});
