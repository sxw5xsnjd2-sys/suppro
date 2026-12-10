#!/usr/bin/env node
// Release check for the phased freemium rollout (docs/freemium-release-handover.md).
//
//   node scripts/checkPhase1Migrations.mjs            # Phase 1 (default)
//   node scripts/checkPhase1Migrations.mjs --phase=3  # when reintroducing deferred SQL
//
// Phase 1: nothing in supabase/migrations may lock Premium evidence away from
// the app's database roles, because installed app versions still read it
// directly. `supabase db push` applies every pending file in that directory,
// so a lockdown there would ship in Phase 1.
// Phase 3: each deferred migration must be back in supabase/migrations,
// byte-identical, under a timestamp later than every other migration.
//
// Read-only: it only reads files. Exit 0 when the check passes, 1 when it
// fails, 2 on usage errors.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");
export const DEFAULT_DEFERRED_DIR = path.join(REPO_ROOT, "supabase", "migrations-deferred");

const MIGRATION_FILE_PATTERN = /^(\d{12,14})_[a-z0-9_]+\.sql$/;
const MANIFEST_LINE_PATTERN = /^([0-9a-f]{64})\s+(\S+\.sql)\s*$/gm;
const LOCKDOWN_NAME_PATTERN = /protect_premium_evidence/;

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function listSqlFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
}

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function normalizeSql(sql) {
  return stripSqlComments(sql).replace(/\s+/g, " ").toLowerCase();
}

// What the evidence lockdown does, wherever it might appear (including inside
// EXECUTE strings). The existing ranking migrations revoke and then re-grant
// get_product_benefit_rankings to the app roles, so a revoke only counts when
// the same file doesn't grant it back.
export function findLockdownStatements(sql) {
  const text = normalizeSql(sql);
  const findings = [];
  if (/revoke select on (table )?public\.supplements from [^;']*\b(anon|authenticated)\b/.test(text)) {
    findings.push("revokes table-level SELECT on public.supplements from app roles");
  }
  if (/revoke (select|all)[^;']* on (table )?public\.supplement_benefits from [^;']*\b(anon|authenticated)\b/.test(text)) {
    findings.push("revokes SELECT on public.supplement_benefits from app roles");
  }
  const revokesRankings =
    /revoke (all|execute)[^;]* on function public\.get_product_benefit_rankings\([^;]*\) from [^;]*\b(anon|authenticated)\b/.test(text);
  const regrantsRankings =
    /grant execute on function public\.get_product_benefit_rankings\([^;]*\) to [^;]*\b(anon|authenticated)\b/.test(text);
  if (revokesRankings && !regrantsRankings) {
    findings.push("removes app-role EXECUTE on get_product_benefit_rankings()");
  }
  return findings;
}

export function readDeferredManifest(deferredDir) {
  const readmePath = path.join(deferredDir, "README.md");
  if (!existsSync(readmePath)) return new Map();
  const manifest = new Map();
  for (const match of readFileSync(readmePath, "utf8").matchAll(MANIFEST_LINE_PATTERN)) {
    manifest.set(match[2], match[1]);
  }
  return manifest;
}

export function checkMigrationPhase({
  phase = 1,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
  deferredDir = DEFAULT_DEFERRED_DIR,
} = {}) {
  const errors = [];
  const notes = [];
  const migrations = listSqlFiles(migrationsDir).map((name) => {
    const sql = readFileSync(path.join(migrationsDir, name), "utf8");
    return { name, sql, hash: sha256(sql), version: MIGRATION_FILE_PATTERN.exec(name)?.[1] ?? null };
  });
  const deferred = listSqlFiles(deferredDir).map((name) => {
    const sql = readFileSync(path.join(deferredDir, name), "utf8");
    return { name, sql, hash: sha256(sql) };
  });
  const manifest = readDeferredManifest(deferredDir);

  for (const migration of migrations) {
    if (!migration.version) {
      errors.push(`${migration.name}: not a <timestamp>_<name>.sql migration file name.`);
    }
  }

  // The deferred files must be exactly what was reviewed and recorded.
  for (const file of deferred) {
    const recorded = manifest.get(file.name);
    if (!recorded) {
      errors.push(`migrations-deferred/${file.name} has no checksum in migrations-deferred/README.md.`);
    } else if (recorded !== file.hash) {
      errors.push(`migrations-deferred/${file.name} changed since it was recorded (sha256 ${file.hash}).`);
    }
  }
  for (const name of manifest.keys()) {
    if (!deferred.some((file) => file.name === name)) {
      errors.push(`migrations-deferred/README.md lists ${name}, which is missing.`);
    }
  }

  if (phase === 1) {
    for (const migration of migrations) {
      if (LOCKDOWN_NAME_PATTERN.test(migration.name)) {
        errors.push(`${migration.name} is the deferred evidence lockdown; it must not be in supabase/migrations in Phase 1.`);
      }
      const copy = deferred.find((file) => file.hash === migration.hash);
      if (copy) {
        errors.push(`${migration.name} is a copy of deferred migrations-deferred/${copy.name}.`);
      }
      for (const finding of findLockdownStatements(migration.sql)) {
        errors.push(`${migration.name} ${finding} (Phase 3 only).`);
      }
    }
    if (deferred.length === 0) {
      errors.push("No deferred migrations found; the evidence lockdown must stay in supabase/migrations-deferred until Phase 3.");
    }
    notes.push(`${migrations.length} migrations in supabase/migrations, ${deferred.length} deferred.`);
  } else if (phase === 3) {
    const latestOther = (excluded) =>
      migrations
        .filter((migration) => !excluded.has(migration.name) && migration.version)
        .reduce((latest, migration) => (migration.version > latest ? migration.version : latest), "");
    const reintroduced = new Set();
    for (const file of deferred) {
      const copies = migrations.filter((migration) => migration.hash === file.hash);
      if (copies.length !== 1) {
        errors.push(
          copies.length === 0
            ? `migrations-deferred/${file.name} isn't in supabase/migrations (unchanged copy required).`
            : `migrations-deferred/${file.name} appears ${copies.length} times in supabase/migrations.`
        );
        continue;
      }
      reintroduced.add(copies[0].name);
    }
    const newestOther = latestOther(reintroduced);
    for (const name of reintroduced) {
      const version = MIGRATION_FILE_PATTERN.exec(name)?.[1] ?? "";
      if (!(version > newestOther)) {
        errors.push(
          `${name} must be renamed with a timestamp later than ${newestOther}, the newest other migration, ` +
            "so it sorts after everything already applied."
        );
      }
    }
    notes.push(`${reintroduced.size} deferred migration(s) reintroduced.`);
  } else {
    throw new Error(`Unknown phase: ${phase}`);
  }

  return { ok: errors.length === 0, errors, notes };
}

function parsePhase(argv) {
  let phase = 1;
  for (const arg of argv) {
    const match = /^--phase=(\d)$/.exec(arg);
    if (match) phase = Number(match[1]);
    else if (arg === "-h" || arg === "--help") return null;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (phase !== 1 && phase !== 3) throw new Error("--phase must be 1 or 3.");
  return phase;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let phase;
  try {
    phase = parsePhase(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (phase === null) {
    console.log("Usage: node scripts/checkPhase1Migrations.mjs [--phase=1|--phase=3]");
    process.exit(0);
  }
  const result = checkMigrationPhase({ phase });
  for (const note of result.notes) console.log(note);
  if (!result.ok) {
    for (const error of result.errors) console.error(`FAIL: ${error}`);
    process.exit(1);
  }
  console.log(`Phase ${phase} migration check passed.`);
}
