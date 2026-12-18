// A product is scored as soon as it is saved, after the response, through the
// nightly job's own queue and scoring. The queue here follows the SQL in
// 20261217120000_claim_one_product_score_refresh.sql, whose own behaviour is
// covered by supabase/tests/product_score_on_save_test.sql.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  refreshProductScore,
  refreshProductScoreInBackground,
} from "../../supabase/functions/_shared/product-score-refresh.ts";
import {
  buildProductScoreCachePayload,
  createSupabaseProductScoreRepository,
  runProductScoreRefresh,
} from "../../supabase/functions/_shared/product-ranking-worker.js";

const PRODUCT = "e5000000-0000-4000-8000-000000000001";
const OLDER = "e5000000-0000-4000-8000-000000000002";
const ZINC = "e5000000-0000-4000-8000-000000000010";
const VITAMIN_C = "e5000000-0000-4000-8000-000000000011";
const tick = () => new Promise((resolve) => setImmediate(resolve));

const ingredient = (productId, id, name, dose, extra = {}) => ({
  id: `${productId}:${name}`, product_id: productId, canonical_supplement_id: id, canonical_name: name, raw_name: name,
  display_name: name, ingredient_type: "active", dosage_value: dose, dosage_unit: "mg", dosage_original_text: `${dose} mg`,
  amount_basis: "per_serving", dose_confidence: "verified", dose_review_reason: null, ...extra,
});

function createDatabase({ status = "photo_verified", ingredients, missing = [], failing = [], hanging = [], onLoad = null } = {}) {
  const tables = {
    supplement_products_master: [PRODUCT, OLDER].map((id) => ({
      product_id: id, display_name: "Fixture", serving_size_text: "1 tablet", verification_status: status, ingredient_count: 2,
    })),
    product_active_ingredients: ingredients ?? [
      ingredient(PRODUCT, VITAMIN_C, "Vitamin C", 250), ingredient(PRODUCT, ZINC, "Zinc", 15),
    ],
    supplements: [[VITAMIN_C, "Vitamin C", 60], [ZINC, "Zinc", 65]].map(([id, name, score]) => ({
      id, name, status: "approved", evidence_score: score, supplement_benefits: [{ label: "Immune support", score }],
    })),
  };
  // Saving already queued both; OLDER has been waiting longer.
  const queue = [
    { id: "q-older", product_id: OLDER, status: "pending", attempts: 0, changed: 0, locked: 0 },
    { id: "q-product", product_id: PRODUCT, status: "pending", attempts: 0, changed: 0, locked: 0 },
  ];
  const db = { tables, queue, scores: new Map(), rpc: [], clock: 1, loads: 0 };
  const active = (id) => queue.find((row) => row.product_id === id && row.status !== "completed");
  const claim = (row) => {
    if (!row || row.status === "processing") return [];
    Object.assign(row, { status: "processing", attempts: row.attempts + 1, locked: ++db.clock });
    row.changed = row.locked;
    return [{ id: row.id, product_id: row.product_id, attempt_count: row.attempts }];
  };
  const functions = {
    enqueue_product_score_refresh: ({ p_product_id: id }) => {
      const row = active(id);
      if (row) row.changed = ++db.clock;
      else queue.push({ id: `q-${queue.length}`, product_id: id, status: "pending", attempts: 0, changed: ++db.clock, locked: 0 });
    },
    claim_product_score_refresh: ({ p_product_id: id }) => claim(active(id)),
    claim_product_score_refresh_queue: ({ p_limit: limit }) =>
      queue.filter((row) => ["pending", "retry"].includes(row.status)).slice(0, limit).flatMap(claim),
    commit_product_score_refresh: (args) => {
      const row = queue.find(({ id }) => id === args.p_queue_id);
      assert.equal(row.status, "processing");
      db.scores.set(args.p_product_id, { overall: args.p_overall_evidence_score, benefits: args.p_benefit_rows });
      row.status = row.changed > row.locked ? "pending" : "completed";
    },
    retry_product_score_refresh: ({ p_queue_id: id }) => {
      queue.find((row) => row.id === id).status = "retry";
    },
  };
  db.client = {
    rpc(name, args) {
      db.rpc.push(name);
      if (hanging.includes(name)) return new Promise(() => {});
      if (missing.includes(name)) return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
      if (failing.includes(name)) return Promise.resolve({ data: null, error: { code: "XX000", message: "fixture failure" } });
      return Promise.resolve({ data: functions[name](args) ?? null, error: null });
    },
    from(table) {
      let rows = tables[table];
      const builder = {
        select: () => builder, not: () => builder, abortSignal: () => builder,
        eq(column, value) { rows = rows.filter((row) => row[column] === value); return builder; },
        in(column, values) { rows = rows.filter((row) => values.includes(row[column])); return builder; },
        then(resolve, reject) {
          if (table === "supplement_products_master") { db.loads += 1; onLoad?.(db); }
          const result = failing.includes(table) ? { data: null, error: { message: "fixture failure" } } : { data: rows, error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return db;
}
const statusOf = (db, id) => db.queue.filter((row) => row.product_id === id).map((row) => row.status).join(",");
const score = (db, productId = PRODUCT) => refreshProductScore({ adminSupabase: db.client, productId, reason: "test" });

test("a saved product is scored at once, exactly as the nightly job would", async () => {
  const db = createDatabase();
  assert.equal(await score(db), "scored");
  const expected = buildProductScoreCachePayload({
    masterProduct: db.tables.supplement_products_master[0], ingredientRows: db.tables.product_active_ingredients, supplementRows: db.tables.supplements,
  });
  assert.equal(db.scores.get(PRODUCT).overall, expected.overallEvidenceScore);
  assert.equal(db.scores.get(PRODUCT).overall, 62.5);

  const nightly = createDatabase();
  await runProductScoreRefresh({ repository: createSupabaseProductScoreRepository(nightly.client), limit: 25 });
  assert.deepEqual(db.scores.get(PRODUCT), nightly.scores.get(PRODUCT));
  // Only this product's work is taken; the nightly job keeps the rest.
  assert.equal(statusOf(db, PRODUCT), "completed");
  assert.equal(statusOf(db, OLDER), "pending");
  assert.deepEqual([...db.scores.keys()], [PRODUCT]);
});

test("changed ingredients are scored again", async () => {
  const db = createDatabase();
  await score(db);
  db.tables.product_active_ingredients = [ingredient(PRODUCT, ZINC, "Zinc", 15)];
  assert.equal(await score(db), "scored");
  assert.equal(db.scores.get(PRODUCT).overall, 65);
});

test("a save that lands while the product is being scored isn't lost", async () => {
  const db = createDatabase({
    onLoad(current) {
      if (current.loads !== 1) return;
      current.client.rpc("enqueue_product_score_refresh", { p_product_id: PRODUCT });
      current.tables.product_active_ingredients = [ingredient(PRODUCT, ZINC, "Zinc", 15)];
    },
  });
  assert.equal(await score(db), "scored");
  assert.equal(db.loads, 2, "scored a second time");
  assert.equal(db.scores.get(PRODUCT).overall, 65);
  assert.equal(statusOf(db, PRODUCT), "completed");
});

test("products that can't be scored are stored without a score", async () => {
  const db = createDatabase({ ingredients: [] });
  assert.equal(await score(db), "scored");
  assert.equal(db.scores.get(PRODUCT).overall, null);
  assert.deepEqual(db.scores.get(PRODUCT).benefits, []);
  assert.equal(statusOf(db, PRODUCT), "completed");
});

test("every failure leaves the product for the nightly job, which then scores it", async () => {
  const failures = [
    { missing: ["claim_product_score_refresh"] }, // function deployed before its migration
    { missing: ["enqueue_product_score_refresh"] },
    { failing: ["claim_product_score_refresh"] },
    { failing: ["supplement_products_master"] },
    { failing: ["product_active_ingredients"] },
    { failing: ["commit_product_score_refresh"] },
  ];
  for (const failure of failures) {
    const label = JSON.stringify(failure);
    const db = createDatabase(failure);
    assert.equal(await score(db), "queued", label);
    assert.equal(db.scores.size, 0, label);
    assert.match(statusOf(db, PRODUCT), /^(pending|retry)$/u, label);

    const recovered = createDatabase();
    recovered.queue.splice(0, recovered.queue.length, ...db.queue);
    await runProductScoreRefresh({ repository: createSupabaseProductScoreRepository(recovered.client), limit: 25 });
    assert.equal(recovered.scores.get(PRODUCT).overall, 62.5, label);
  }
});

test("background scoring returns at once, is kept alive by the runtime, and never rejects", async () => {
  const kept = [];
  globalThis.EdgeRuntime = { waitUntil: (promise) => kept.push(promise) };
  try {
    const hanging = createDatabase({ hanging: ["enqueue_product_score_refresh"] });
    assert.equal(refreshProductScoreInBackground({ adminSupabase: hanging.client, productId: PRODUCT, reason: "test" }), undefined);
    assert.equal(kept.length, 1);

    const outcomes = [];
    const broken = { rpc() { throw new Error("offline"); } };
    refreshProductScoreInBackground({ adminSupabase: broken, productId: PRODUCT, reason: "test" }, (outcome) => outcomes.push(outcome));
    refreshProductScoreInBackground({ adminSupabase: broken, productId: PRODUCT, reason: "test" }, () => { throw new Error("telemetry"); });
    await Promise.all(kept.slice(1));
    assert.deepEqual(outcomes, ["queued"]);
  } finally {
    delete globalThis.EdgeRuntime;
  }
  await tick();
});
