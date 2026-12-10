import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkMigrationPhase,
  DEFAULT_DEFERRED_DIR,
  DEFAULT_MIGRATIONS_DIR,
  findLockdownStatements,
} from "../checkPhase1Migrations.mjs";

const LOCKDOWN = "202611280002_protect_premium_evidence.sql";
const LOCKDOWN_SQL = readFileSync(path.join(DEFAULT_DEFERRED_DIR, LOCKDOWN), "utf8");
const RANKING_MIGRATION_SQL = readFileSync(
  path.join(DEFAULT_MIGRATIONS_DIR, "202607250001_correct_product_ranking_images.sql"),
  "utf8"
);

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// A throwaway copy of the two directories to try changes against.
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "suppro-migration-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const migrationsDir = path.join(root, "migrations");
  const deferredDir = path.join(root, "migrations-deferred");
  mkdirSync(migrationsDir);
  mkdirSync(deferredDir);
  writeFileSync(path.join(migrationsDir, "202611170001_add_username_change_cooldown.sql"), "select 1;\n");
  writeFileSync(path.join(migrationsDir, "202611280001_add_monthly_allowances.sql"), "select 2;\n");
  writeFileSync(path.join(deferredDir, LOCKDOWN), LOCKDOWN_SQL);
  writeFileSync(
    path.join(deferredDir, "README.md"),
    `Manifest:\n\n\`\`\`\n${sha256(LOCKDOWN_SQL)}  ${LOCKDOWN}\n\`\`\`\n`
  );
  return { migrationsDir, deferredDir };
}

test("the repository is in a safe Phase 1 state", () => {
  const result = checkMigrationPhase({ phase: 1 });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("the deferred file is byte-identical to the reviewed lockdown", () => {
  assert.equal(
    sha256(LOCKDOWN_SQL),
    "c6849e2e0141e70c65417d130b5bc8b6d137823747ff83b0acbf1f203fbe655b"
  );
});

test("every statement of the lockdown is recognised; the existing ranking migrations are not flagged", () => {
  assert.equal(findLockdownStatements(LOCKDOWN_SQL).length, 3);
  // These revoke and then re-grant to anon and authenticated.
  assert.deepEqual(findLockdownStatements(RANKING_MIGRATION_SQL), []);
  assert.deepEqual(
    findLockdownStatements("-- revoke select on public.supplements from anon;\nselect 1;"),
    [],
    "comments don't count"
  );
});

test("Phase 1 fails if the lockdown is put back under its own name", (t) => {
  const dirs = fixture(t);
  copyFileSync(path.join(dirs.deferredDir, LOCKDOWN), path.join(dirs.migrationsDir, LOCKDOWN));
  const result = checkMigrationPhase({ phase: 1, ...dirs });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("must not be in supabase/migrations")));
});

test("Phase 1 fails for a renamed copy or rewritten SQL that does the same thing", (t) => {
  const renamed = fixture(t);
  writeFileSync(path.join(renamed.migrationsDir, "202611300001_tidy_grants.sql"), LOCKDOWN_SQL);
  const renamedResult = checkMigrationPhase({ phase: 1, ...renamed });
  assert.equal(renamedResult.ok, false);
  assert.ok(renamedResult.errors.some((error) => error.includes("is a copy of deferred")));

  const rewritten = fixture(t);
  writeFileSync(
    path.join(rewritten.migrationsDir, "202611300002_benefits.sql"),
    "REVOKE SELECT ON TABLE public.supplement_benefits FROM anon,\n  authenticated;\n"
  );
  const rewrittenResult = checkMigrationPhase({ phase: 1, ...rewritten });
  assert.equal(rewrittenResult.ok, false);
  assert.ok(rewrittenResult.errors.some((error) => error.includes("supplement_benefits")));
});

test("editing or removing the deferred file is caught by its recorded checksum", (t) => {
  const edited = fixture(t);
  writeFileSync(path.join(edited.deferredDir, LOCKDOWN), `${LOCKDOWN_SQL}\n-- tweak\n`);
  assert.ok(
    checkMigrationPhase({ phase: 1, ...edited }).errors.some((error) => error.includes("changed since"))
  );

  const removed = fixture(t);
  rmSync(path.join(removed.deferredDir, LOCKDOWN));
  const removedErrors = checkMigrationPhase({ phase: 1, ...removed }).errors;
  assert.ok(removedErrors.some((error) => error.includes("which is missing")));
});

test("Phase 3 requires an unchanged copy with a timestamp after every other migration", (t) => {
  const missing = fixture(t);
  assert.equal(checkMigrationPhase({ phase: 3, ...missing }).ok, false);

  const tooEarly = fixture(t);
  writeFileSync(path.join(tooEarly.migrationsDir, "202612010001_later_change.sql"), "select 3;\n");
  copyFileSync(path.join(tooEarly.deferredDir, LOCKDOWN), path.join(tooEarly.migrationsDir, LOCKDOWN));
  const tooEarlyResult = checkMigrationPhase({ phase: 3, ...tooEarly });
  assert.equal(tooEarlyResult.ok, false);
  assert.ok(tooEarlyResult.errors.some((error) => error.includes("timestamp later than 202612010001")));

  const ready = fixture(t);
  writeFileSync(path.join(ready.migrationsDir, "202612010001_later_change.sql"), "select 3;\n");
  copyFileSync(
    path.join(ready.deferredDir, LOCKDOWN),
    path.join(ready.migrationsDir, "20270115000000_protect_premium_evidence.sql")
  );
  assert.deepEqual(checkMigrationPhase({ phase: 3, ...ready }).errors, []);
});
