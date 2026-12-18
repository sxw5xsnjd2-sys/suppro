// Stage B aggregate counters: fixed dimensions, no identifiers, and a writer
// that reads measurement-only data for participating members only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  COST_METRICS,
  createMeasurementWriter,
  latencyBucket,
  photoCounters,
  photoRecoveryCounter,
  qualityCounters,
  RESOLUTION_LATENCY_BANDS,
  resolutionCounters,
  STAGE_B,
} from "../../supabase/functions/_shared/aggregate-measurement.js";

const MIGRATION = readFileSync(
  new URL("../../supabase/migrations/20261214170000_phase1_stage_b_resolution_measurement.sql", import.meta.url),
  "utf8",
);

test("a resolution is one outcome row, with source and basis only when identified", () => {
  const identified = resolutionCounters({ outcome: "identified", source: "dsld", basis: "nih_label", latencyMs: 640 });
  assert.deepEqual(identified.map((r) => [r.metric, r.cohort, r.bucket]), [
    ["resolution", "all", "identified"],
    ["resolution_source", "all", "dsld"],
    ["resolution_basis", "all", "nih_label"],
    ["resolution_latency", "all", "1000"],
    ["resolution_latency", "dsld", "1000"],
  ]);
  const miss = resolutionCounters({ outcome: "not_found", source: "catalogue", basis: "curated", latencyMs: 4000 });
  assert.deepEqual(miss.map((r) => r.metric), ["resolution", "resolution_latency", "resolution_latency"]);
  assert.equal(miss.at(-1).cohort, "not_found");
  assert.deepEqual(resolutionCounters({ outcome: "maybe" }), []);
  assert.equal(resolutionCounters({ outcome: "identified", source: "x" }).length, 1, "unknown sources are dropped, not invented");
  assert.equal(resolutionCounters({ outcome: "identified", source: "provider", basis: "guess" })[2].bucket, "unknown");
});

test("latency bands are upper bounds with an overflow band", () => {
  assert.equal(latencyBucket(0, RESOLUTION_LATENCY_BANDS), "250");
  assert.equal(latencyBucket(250, RESOLUTION_LATENCY_BANDS), "250");
  assert.equal(latencyBucket(251, RESOLUTION_LATENCY_BANDS), "500");
  assert.equal(latencyBucket(120001, RESOLUTION_LATENCY_BANDS), "overflow");
  assert.equal(latencyBucket(-1, RESOLUTION_LATENCY_BANDS), null);
  assert.equal(latencyBucket(Number.NaN, RESOLUTION_LATENCY_BANDS), null);
});

test("quality is never guessed: unknown when it can't be read, doses only for matched actives", () => {
  assert.deepEqual(qualityCounters("resolution", "all", null).map((r) => r.bucket), ["unknown", "unknown"]);
  assert.deepEqual(qualityCounters("resolution", "all", null, { rawIngredients: false }).map((r) => r.bucket), ["none", "unknown"]);
  const textOnly = qualityCounters("photo", "missing_product", { ingredients: "text_only", doses: "all", score: "not_ready" });
  assert.equal(textOnly.some((r) => r.metric === "photo_doses"), false);
  const matched = qualityCounters("photo", "missing_product", { ingredients: "matched", doses: "partial", score: "ready" });
  assert.deepEqual(matched.map((r) => [r.metric, r.cohort, r.bucket]), [
    ["photo_ingredients", "missing_product", "matched"],
    ["photo_score", "missing_product", "ready"],
    ["photo_doses", "missing_product", "partial"],
  ]);
  assert.deepEqual(qualityCounters("other", "all", null), []);
});

test("photo funnel separates OCR text, saved products, matched actives and recovery", () => {
  assert.deepEqual(photoCounters({ context: "missing_product", ocr: "text", outcome: "saved" }).map((r) => [r.metric, r.bucket]), [
    ["photo_outcome", "saved"],
    ["photo_ocr", "text"],
  ]);
  assert.equal(photoCounters({ context: "elsewhere", ocr: "maybe", outcome: "odd" })[0].cohort, "unknown");
  assert.equal(photoCounters({ context: "elsewhere", ocr: "maybe", outcome: "odd" })[0].bucket, "failed");
  assert.equal(photoRecoveryCounter("missing_product", "saved", { ingredients: "matched" }, true).bucket, "recovered");
  assert.equal(photoRecoveryCounter("missing_product", "saved", { ingredients: "text_only" }, true).bucket, "not_recovered");
  assert.equal(photoRecoveryCounter("missing_product", "saved", null, false).bucket, "unknown");
  assert.equal(photoRecoveryCounter("missing_product", "personal_only", null, false).bucket, "not_recovered");
});

test("every Stage B dimension the server can emit is accepted by the migration, and nothing else", () => {
  const listed = (values) => values.every((v) => MIGRATION.includes(`'${v}'`));
  for (const values of Object.values(STAGE_B)) assert.ok(listed(values), values.join(","));
  for (const band of [...RESOLUTION_LATENCY_BANDS.map(String), "overflow"]) assert.ok(MIGRATION.includes(`'${band}'`));
  for (const metric of ["resolution", "resolution_source", "resolution_basis", "resolution_latency",
    "resolution_ingredients", "resolution_doses", "resolution_score",
    "photo_ingredients", "photo_doses", "photo_score", "photo_ocr", "photo_outcome", "photo_recovery"]) {
    assert.ok(MIGRATION.includes(`'${metric}'`), metric);
  }
  assert.ok(COST_METRICS.has("provider_requests") && COST_METRICS.has("provider_latency"));
});

function fakeAdmin({ enabled = true } = {}) {
  const writes = [];
  const reads = [];
  return {
    writes,
    reads,
    from() {
      const q = { select: () => q, eq: (_, id) => { reads.push(id); return q; }, abortSignal: () => q,
        maybeSingle: async () => ({ data: { enabled }, error: null }) };
      return q;
    },
    rpc(name, args) { return { abortSignal: async () => writes.push({ name, rows: args.p_rows }) }; },
  };
}

test("a session reads the preference once and runs measurement-only work only for participants", async () => {
  for (const enabled of [true, false]) {
    const admin = fakeAdmin({ enabled });
    const tasks = [];
    const writer = createMeasurementWriter({ admin, enabled: "true", waitUntil: (p) => tasks.push(p) });
    const session = writer.session("member");
    let extraReads = 0;
    const context = await session.whenParticipating(async () => { extraReads += 1; return "known_product"; });
    session.deferredCounts(async () => { extraReads += 1; return [{ metric: "photo_outcome", cohort: "unknown", bucket: "failed", amount: 1 }]; });
    await Promise.all(tasks);
    assert.equal(admin.reads.length, 1);
    assert.equal(context, enabled ? "known_product" : null);
    assert.equal(extraReads, enabled ? 2 : 0);
    assert.equal(admin.writes.length, enabled ? 1 : 0);
  }
});

test("large deferred contributions are split into writes of at most 40 rows", async () => {
  const admin = fakeAdmin();
  const tasks = [];
  const writer = createMeasurementWriter({ admin, enabled: "true", waitUntil: (p) => tasks.push(p) });
  const rows = Array.from({ length: 85 }, () => ({ metric: "resolution", cohort: "all", bucket: "identified", amount: 1 }));
  writer.deferredCounts("member", async () => rows);
  await Promise.all(tasks);
  assert.deepEqual(admin.writes.map((w) => w.rows.length), [40, 40, 5]);
});

test("a failing deferred build or session never throws to the caller", async () => {
  const admin = fakeAdmin();
  const tasks = [];
  const writer = createMeasurementWriter({ admin, enabled: "true", waitUntil: (p) => tasks.push(p) });
  writer.session("member").deferredCounts(async () => { throw new Error("quality read failed"); });
  writer.session(null).deferredCounts(async () => [{ metric: "resolution" }]);
  assert.equal(await writer.session(null).whenParticipating(async () => "x"), null);
  await Promise.all(tasks);
  assert.equal(admin.writes.length, 0);
});

test("photo measurement runs after admission checks, after the response, and carries no identifiers", () => {
  const source = readFileSync(new URL("../../supabase/functions/scan-supplement-photos/index.ts", import.meta.url), "utf8");
  const admitted = source.indexOf("// Count only real attempts after checks, never replays or refused uploads.");
  const session = source.indexOf("photoSession = edgeMeasurement(adminSupabase)?.session(photoMember)");
  assert.ok(admitted > 0 && session > admitted);
  const block = source.slice(source.indexOf("if (photoMember && photoSession) {"));
  const deferred = block.slice(0, block.indexOf("} catch { /* A measurement failure"));
  assert.match(deferred, /photoSession\.deferredCounts/u);
  assert.doesNotMatch(deferred, /barcode|userId|photoMember\b(?!\s*&&)/u);
});
