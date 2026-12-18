// Stage B: scan-barcode "resolve". Behaviour (charging, recovery, saving,
// provider usage) and the accuracy and privacy of its aggregate measurement,
// with every database, NIH and provider call mocked.
import assert from "node:assert/strict";
import test from "node:test";
import { createMeasurementWriter } from "../../supabase/functions/_shared/aggregate-measurement.js";
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";

const USER = "a0000000-0000-4000-8000-000000000001";
const OPERATION = "0c8f6a7e-1b2c-4d3e-8f90-a1b2c3d4e5f6";
const BARCODE = "5012345678900";
const silentLogger = { log() {}, warn() {}, error() {} };

const resolve = { action: "resolve", operationId: OPERATION, barcode: BARCODE, barcodeType: "ean13" };

const MASTER_ROW = {
  product_id: "prod-master-secret",
  barcode: BARCODE,
  display_name: "Secret Brand Magnesium",
  active_ingredients_json: [{ name: "Magnesium", dosageValue: "200", dosageUnit: "mg" }],
  serving_size_text: "1 capsule",
  image_url: null,
  verification_status: "verified",
  photo_improvement_revision: 0,
  ingredient_count: 1,
};

const DSLD_MATCH = {
  source: "dsld",
  dsld_id: "98765",
  product_name: "Secret DSLD Zinc",
  brand_name: "Secret Brand",
  active_ingredients_with_disclosed_dose: [{ ingredient_name: "Zinc", amount: 15, unit: "mg" }],
  raw_label: { private: "full NIH label" },
};
const DSLD_LABEL = { id: 98765, fullName: "Secret DSLD Zinc" };

const DEFINITIVE_MISS = {
  status: "not_found",
  attempts: [
    { provider: "healthcare_api", status: "not_found" },
    { provider: "go_upc", status: "not_found" },
    { provider: "ean_search", status: "not_found" },
    { provider: "open_food_facts", status: "not_found" },
  ],
};

function providerHit(provider, product = { productName: "Secret Product", ingredientsText: "Zinc 10 mg" }) {
  return {
    status: "found",
    provider,
    product: { ...product, scanDataSource: provider },
    attempts: [{ provider, status: "found", durationMs: 120, requests: 1 }],
  };
}

const QUALITY = { ingredients: "matched", doses: "all", score: "ready", basis: "curated" };

// A measurement writer over a fake admin client: the real writer, so the
// preference check, deferral and chunking are the production code.
function measurementHarness({ participating = true, rpcFails = false, preference = null } = {}) {
  const writes = [];
  const tasks = [];
  const preferenceReads = [];
  const admin = {
    from(table) {
      assert.equal(table, "measurement_preferences");
      const q = {
        select: () => q,
        eq: (_, value) => { preferenceReads.push(value); return q; },
        abortSignal: () => q,
        async maybeSingle() {
          if (preference) return preference();
          return { data: { enabled: participating }, error: null };
        },
      };
      return q;
    },
    rpc(name, args) {
      return {
        abortSignal: async () => {
          if (rpcFails) throw new Error("counter store down");
          writes.push({ name, rows: args.p_rows });
        },
      };
    },
  };
  const writer = createMeasurementWriter({ admin, enabled: "true", waitUntil: (p) => tasks.push(p) });
  const flush = async () => {
    // Deferred work can schedule more work; settle until quiet.
    for (let i = 0; i < 5; i += 1) await Promise.all(tasks.splice(0));
  };
  const rows = () => writes.flatMap((w) => w.rows);
  return { writer, writes, rows, flush, preferenceReads };
}

function resolver({
  tier = { ok: true, tier: "free" },
  admission = { status: "reserved", usage: { used: 0, reserved: 1, resetsAt: "2026-12-31T00:00:00Z" } },
  finalizeResult = { status: "succeeded" },
  catalogRows = [],
  catalogError = null,
  dsld = { checked: true, cacheHit: false, confidence: null, dsldMatch: null, label: null, requests: 1 },
  providers = DEFINITIVE_MISS,
  image = { status: "not_found", attempts: [{ provider: "go_upc", status: "not_found", durationMs: 90, requests: 1 }] },
  grantResult = { status: "recovery", recoveries: { limit: 10, used: 1, remaining: 9, resetsAt: "2027-01-01T00:00:00Z" }, usage: { used: 0, reserved: 0 } },
  persistProvider = { productId: "prod-provider-secret", verificationStatus: "go_upc_unverified" },
  persistDsld = { productId: "prod-dsld-secret", verificationStatus: "dsld_verified" },
  quality = QUALITY,
  measurement = undefined,
  withResolve = true,
  clock = [0, 1200],
  extra = {},
} = {}) {
  const calls = { admit: [], finalize: [], grant: [], catalogRows: [], dsld: [], providers: [], images: [], dsldLabels: [], persistDsld: [], persistProvider: [], quality: [] };
  let tick = 0;
  const handler = createScanBarcodeHandler({
    authenticate: async () => ({ ok: true, user: { id: USER } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async () => tier,
    admit: async (args) => { calls.admit.push(args); return typeof admission === "function" ? admission(args) : admission; },
    finalize: async (args) => { calls.finalize.push(args); return typeof finalizeResult === "function" ? finalizeResult(args) : finalizeResult; },
    release: async () => ({ status: "released" }),
    grantRecovery: async (args) => { calls.grant.push(args); return grantResult; },
    findCatalogProduct: async () => ({ found: false, hasIngredients: false }),
    lookupProviders: async (args) => {
      if (args.purpose === "image") { calls.images.push(args); return typeof image === "function" ? image(args) : image; }
      calls.providers.push(args);
      if (providers instanceof Error) throw providers;
      return typeof providers === "function" ? providers(args) : providers;
    },
    persistProviderProduct: async (args) => { calls.persistProvider.push(args); return persistProvider; },
    ...(withResolve ? {
      findCatalogRows: async (candidates) => {
        calls.catalogRows.push(candidates);
        if (catalogError) throw catalogError;
        return catalogRows;
      },
      lookupDsld: async (args) => {
        calls.dsld.push(args);
        if (dsld instanceof Error) throw dsld;
        return typeof dsld === "function" ? dsld(args) : dsld;
      },
      fetchDsldLabel: async (id) => { calls.dsldLabels.push(id); return DSLD_LABEL; },
      persistDsldLabel: async (args) => { calls.persistDsld.push(args); return persistDsld; },
      loadProductQuality: async (args) => {
        calls.quality.push(args);
        if (quality instanceof Error) throw quality;
        return typeof quality === "function" ? quality(args) : quality;
      },
    } : {}),
    now: () => clock[Math.min(tick++, clock.length - 1)],
    measurement: measurement === undefined ? null : measurement,
    logger: silentLogger,
    ...extra,
  });
  const send = async (body = resolve) => {
    const response = await handler(new Request("https://example.test/functions/v1/scan-barcode", {
      method: "POST",
      headers: { Authorization: "Bearer token" },
      body: JSON.stringify(body),
    }));
    return { status: response.status, json: await response.json() };
  };
  return { calls, send };
}

function pick(rows, metric, cohort = "all") {
  return rows.filter((r) => r.metric === metric && r.cohort === cohort).map((r) => r.bucket);
}

/* ---------- Behaviour ---------- */

test("free catalogue hit: one admission, one charge, no DSLD or provider request", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ catalogRows: [MASTER_ROW], measurement: m.writer });
  const { status, json } = await send();
  assert.equal(status, 200);
  assert.equal(json.status, "found");
  assert.equal(json.source, "catalog");
  assert.equal(json.scan, "succeeded");
  assert.equal(json.master.product_id, MASTER_ROW.product_id);
  assert.equal(calls.admit.length, 1);
  assert.deepEqual(calls.finalize.map((c) => c.result), [{ source: "catalog" }]);
  assert.equal(calls.dsld.length + calls.providers.length + calls.images.length, 0);
  assert.deepEqual(calls.catalogRows, [[BARCODE, "0" + BARCODE]]);

  await m.flush();
  const rows = m.rows();
  assert.deepEqual(pick(rows, "resolution"), ["identified"]);
  assert.deepEqual(pick(rows, "resolution_source"), ["catalogue"]);
  assert.deepEqual(pick(rows, "resolution_basis"), ["curated"]);
  assert.deepEqual(pick(rows, "resolution_latency"), ["2000"]);
  assert.deepEqual(pick(rows, "resolution_latency", "catalogue"), ["2000"]);
  assert.deepEqual(pick(rows, "resolution_ingredients"), ["matched"]);
  assert.deepEqual(pick(rows, "resolution_doses"), ["all"]);
  assert.deepEqual(pick(rows, "resolution_score"), ["ready"]);
  // Stage A counters continue.
  assert.deepEqual(pick(rows, "begins"), ["admitted"]);
  assert.deepEqual(pick(rows, "catalogue"), ["found"]);
});

test("Premium catalogue hit is never charged but is measured the same way", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({
    tier: { ok: true, tier: "premium" },
    admission: { status: "not_recorded" },
    catalogRows: [MASTER_ROW],
    measurement: m.writer,
  });
  const { json } = await send();
  assert.equal(json.scan, "unmetered");
  assert.equal(calls.finalize.length, 0);
  assert.equal(calls.admit[0].isPremium, true);
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["identified"]);
});

test("the displayed catalogue row decides the charge: a first-candidate row without ingredients is not charged", async () => {
  const empty = { ...MASTER_ROW, active_ingredients_json: [], ingredient_count: 0 };
  // The 13-digit row is first in candidate order and has no ingredients; an
  // equivalent 14-digit row has some. The app shows the first, so no charge.
  const { calls, send } = resolver({
    catalogRows: [{ ...MASTER_ROW, barcode: "0" + BARCODE }, empty],
  });
  const { json } = await send();
  assert.equal(json.source, "catalog");
  assert.equal(json.master.ingredient_count, 0);
  assert.equal(json.scan, "reserved");
  assert.equal(calls.finalize.length, 0);
  assert.equal(calls.providers.length, 0, "a catalogue row ends the lookup, as in the app");
});

test("DSLD-only: NIH's label is fetched once, saved without a re-fetch, and the Go-UPC image lookup is unchanged", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({
    dsld: { checked: true, cacheHit: false, confidence: "high", dsldMatch: DSLD_MATCH, label: DSLD_LABEL, requests: 3 },
    image: providerHit("go_upc", { productName: "Zinc", imageUrl: "https://img.example/z.png" }),
    measurement: m.writer,
  });
  const { json } = await send();
  assert.equal(json.source, "dsld");
  assert.equal(json.scan, "succeeded");
  assert.deepEqual(calls.finalize.map((c) => c.result), [{ source: "dsld" }]);
  assert.equal(json.dsld.match.product_name, "Secret DSLD Zinc");
  assert.equal("raw_label" in json.dsld.match, false, "the full NIH label stays on the server");
  assert.equal(json.image.imageUrl, "https://img.example/z.png");
  assert.equal(json.persisted.productId, "prod-dsld-secret");
  assert.equal(calls.dsldLabels.length, 0, "no second NIH label request");
  assert.equal(calls.persistDsld.length, 1);
  assert.equal(calls.persistDsld[0].label, DSLD_LABEL);
  assert.equal(calls.providers.length, 0, "no product provider request after a DSLD match");
  assert.equal(calls.images.length, 1);

  await m.flush();
  const rows = m.rows();
  assert.deepEqual(pick(rows, "resolution_source"), ["dsld"]);
  assert.deepEqual(pick(rows, "resolution_basis"), ["nih_label"]);
  assert.deepEqual(calls.quality.map((q) => q.productId), ["prod-dsld-secret"]);
  // The image request is still counted as provider work (cost).
  assert.deepEqual(pick(rows, "provider_requests", "go_upc"), ["http"]);
});

test("DSLD cache hit reads the label once to save it, as the save path always did", async () => {
  const { calls, send } = resolver({
    dsld: { checked: true, cacheHit: true, confidence: "high", dsldMatch: DSLD_MATCH, label: null, cacheDsldId: 98765, requests: 0 },
  });
  const { json } = await send();
  assert.equal(json.source, "dsld");
  assert.deepEqual(calls.dsldLabels, ["98765"]);
  assert.equal(calls.persistDsld.length, 1);
});

test("a failed DSLD save or image lookup never affects the scan", async () => {
  const { send } = resolver({
    dsld: { checked: true, cacheHit: false, confidence: "high", dsldMatch: DSLD_MATCH, label: DSLD_LABEL },
    persistDsld: null,
    image: { status: "unavailable", attempts: [{ provider: "go_upc", status: "unavailable" }] },
  });
  const { status, json } = await send();
  assert.equal(status, 200);
  assert.equal(json.scan, "succeeded");
  assert.equal("persisted" in json, false);
  assert.equal("image" in json, false);
});

for (const provider of ["healthcare_api", "go_upc", "ean_search", "open_food_facts"]) {
  test(`provider-only (${provider}): charged on label text, saved from the server's copy, measured as a provider listing`, async () => {
    const m = measurementHarness();
    const hit = providerHit(provider);
    const { calls, send } = resolver({ providers: hit, measurement: m.writer });
    const { json } = await send();
    assert.equal(json.source, "provider");
    assert.equal(json.provider, provider);
    assert.equal(json.scan, "succeeded");
    assert.equal(calls.finalize.length, 1);
    assert.equal(calls.finalize[0].result.product, hit.product);
    assert.equal(calls.persistProvider.length, 1);
    assert.equal(calls.persistProvider[0].product, hit.product);
    assert.equal(calls.providers.length, 1, "one cascade request, no duplicate");
    await m.flush();
    const rows = m.rows();
    assert.deepEqual(pick(rows, "resolution_source"), ["provider"]);
    assert.deepEqual(pick(rows, "resolution_basis"), ["provider_listing"]);
    assert.deepEqual(pick(rows, "fallback"), ["found"]);
    assert.deepEqual(pick(rows, "provider", provider), ["found"]);
  });
}

test("a provider product without label text is not charged and becomes a free recovery", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({
    providers: providerHit("go_upc", { productName: "Name only", ingredientsText: "" }),
    measurement: m.writer,
    quality: null,
  });
  const { json } = await send();
  assert.equal(json.source, "provider");
  assert.equal(json.scan, "recovery");
  assert.equal(json.recovery, "recovery");
  assert.equal(json.recoveries.remaining, 9);
  assert.equal(calls.finalize.length, 0);
  assert.deepEqual(calls.grant.map((g) => g.reason), ["no_label_text"]);
  await m.flush();
  // Identified, but with no ingredient data: never guessed as matched.
  assert.deepEqual(pick(m.rows(), "resolution"), ["identified"]);
  assert.deepEqual(pick(m.rows(), "resolution_ingredients"), ["none"]);
  assert.deepEqual(pick(m.rows(), "resolution_score"), ["unknown"]);
});

test("a genuine miss: DSLD and every provider answered, recovery granted, measured not_found", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ measurement: m.writer });
  const { status, json } = await send();
  assert.equal(status, 200);
  assert.equal(json.status, "not_found");
  assert.equal(json.scan, "recovery");
  assert.deepEqual(calls.grant.map((g) => g.reason), ["not_found"]);
  assert.equal(calls.finalize.length, 0);
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["not_found"]);
  assert.deepEqual(pick(m.rows(), "resolution_latency", "not_found"), ["2000"]);
  assert.deepEqual(pick(m.rows(), "resolution_source"), []);
  assert.equal(calls.quality.length, 0);
});

test("a DSLD failure before a provider miss is shown as before but never measured as a genuine miss", async () => {
  for (const dsld of [new Error("NIH down"), { checked: true, cacheHit: false, confidence: null, dsldMatch: null, lookupError: true }]) {
    const m = measurementHarness();
    const { send } = resolver({ dsld, measurement: m.writer });
    const { json } = await send();
    assert.equal(json.status, "not_found");
    await m.flush();
    assert.deepEqual(pick(m.rows(), "resolution"), ["unavailable"]);
  }
});

test("provider outages and malformed answers are unavailable, never genuine misses", async () => {
  const outage = measurementHarness();
  const down = resolver({ providers: { status: "unavailable", attempts: [{ provider: "go_upc", status: "unavailable" }] }, measurement: outage.writer });
  const response = await down.send();
  assert.equal(response.status, 503);
  assert.equal(response.json.code, "provider_unavailable");
  assert.equal(down.calls.grant.length, 0, "the held scan stays for a retry");
  assert.equal(down.calls.finalize.length, 0);
  await outage.flush();
  assert.deepEqual(pick(outage.rows(), "resolution"), ["unavailable"]);

  const thrown = resolver({ providers: new Error("network") });
  assert.equal((await thrown.send()).status, 503);

  const malformed = measurementHarness();
  const bad = resolver({
    providers: { status: "not_found", attempts: [{ provider: "go_upc", status: "not_found", code: "invalid_provider_response" }] },
    measurement: malformed.writer,
  });
  await bad.send();
  await malformed.flush();
  assert.deepEqual(pick(malformed.rows(), "resolution"), ["unavailable"]);
});

test("a catalogue failure is a 500, measured unavailable, with no external request", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ catalogError: new Error("db"), measurement: m.writer });
  const { status } = await send();
  assert.equal(status, 500);
  assert.equal(calls.dsld.length + calls.providers.length, 0);
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["unavailable"]);
  assert.deepEqual(pick(m.rows(), "catalogue"), ["unavailable"]);
});

test("non-retail codes check the catalogue only; a miss is left to 'recover' as before", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ measurement: m.writer });
  const { json } = await send({ ...resolve, barcode: "ABC-123", barcodeType: "code128" });
  assert.equal(json.status, "not_found");
  assert.equal(json.scan, "reserved");
  assert.equal(calls.dsld.length + calls.providers.length + calls.grant.length, 0);
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["not_found"]);
});

test("exhausted allowance: paywall code before any lookup, nothing measured", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({
    admission: { status: "quota_exceeded", usage: { limit: 3, used: 3, reserved: 0, resetsAt: "2026-12-31T00:00:00Z" } },
    catalogRows: [MASTER_ROW],
    measurement: m.writer,
  });
  const { status, json } = await send();
  assert.equal(status, 402);
  assert.equal(json.code, "scan_quota_exceeded");
  assert.equal(calls.catalogRows.length + calls.dsld.length + calls.providers.length, 0);
  await m.flush();
  assert.deepEqual(m.rows(), []);
});

test("the third free scan succeeds and the fourth opens the paywall", async () => {
  let used = 2;
  const { send } = resolver({
    admission: () => used < 3
      ? { status: "reserved", usage: { limit: 3, used, reserved: 1 } }
      : { status: "quota_exceeded", usage: { limit: 3, used, reserved: 0 } },
    finalizeResult: () => { used += 1; return { status: "succeeded" }; },
    catalogRows: [MASTER_ROW],
  });
  assert.equal((await send()).json.scan, "succeeded");
  assert.equal((await send({ ...resolve, operationId: "1c8f6a7e-1b2c-4d3e-8f90-a1b2c3d4e5f6" })).status, 402);
});

test("a recognised duplicate is never counted twice; its provider work still is", async () => {
  const m = measurementHarness();
  const { send } = resolver({
    providers: providerHit("go_upc"),
    finalizeResult: { status: "already_succeeded" },
    measurement: m.writer,
  });
  const { json } = await send();
  assert.equal(json.scan, "succeeded");
  await m.flush();
  const rows = m.rows();
  assert.deepEqual(pick(rows, "resolution"), []);
  assert.deepEqual(pick(rows, "begins"), []);
  assert.deepEqual(pick(rows, "provider_requests", "go_upc"), ["http"]);
});

test("a retry after a dropped response replays without providers, charges or measurement", async () => {
  const m = measurementHarness();
  const stored = resolver({
    admission: { status: "already_succeeded", result: { provider: "go_upc", product: { productName: "Stored", ingredientsText: "Iron" } } },
    measurement: m.writer,
  });
  const replay = await stored.send();
  assert.equal(replay.json.source, "provider");
  assert.equal(replay.json.recovered, true);
  assert.equal(stored.calls.providers.length + stored.calls.finalize.length, 0);

  const catalogue = resolver({ admission: { status: "already_succeeded", result: { source: "catalog" } }, catalogRows: [MASTER_ROW] });
  const again = await catalogue.send();
  assert.equal(again.json.source, "catalog");
  assert.equal(catalogue.calls.finalize.length, 0);

  const dsldReplay = resolver({
    admission: { status: "already_succeeded", result: { source: "dsld" } },
    dsld: { checked: true, cacheHit: true, confidence: "high", dsldMatch: DSLD_MATCH, cacheDsldId: 98765 },
  });
  const dsldAgain = await dsldReplay.send();
  assert.equal(dsldAgain.json.source, "dsld");
  assert.equal(dsldReplay.calls.providers.length + dsldReplay.calls.images.length + dsldReplay.calls.persistDsld.length, 0);

  await m.flush();
  assert.deepEqual(m.rows(), []);
});

test("concurrent duplicates of one scan charge once and count one resolution", async () => {
  const m = measurementHarness();
  let charged = 0;
  const { send } = resolver({
    catalogRows: [MASTER_ROW],
    finalizeResult: () => (charged++ === 0 ? { status: "succeeded" } : { status: "already_succeeded" }),
    measurement: m.writer,
  });
  const [a, b] = await Promise.all([send(), send()]);
  assert.equal(a.json.scan, "succeeded");
  assert.equal(b.json.scan, "succeeded");
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["identified"]);
});

test("a photo-recovery operation is not resolved again and is not measured", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ admission: { status: "recovery" }, catalogRows: [MASTER_ROW], measurement: m.writer });
  const { json } = await send();
  assert.equal(json.status, "not_found");
  assert.equal(json.scan, "recovery");
  assert.equal(calls.catalogRows.length + calls.providers.length, 0);
  await m.flush();
  assert.deepEqual(m.rows(), []);
});

/* ---------- Measurement isolation and privacy ---------- */

test("disabled measurement, non-participants and withdrawn permission: no writes and no quality reads", async () => {
  const off = resolver({ catalogRows: [MASTER_ROW], measurement: null });
  assert.equal((await off.send()).json.scan, "succeeded");
  assert.equal(off.calls.quality.length, 0);

  const m = measurementHarness({ participating: false });
  const declined = resolver({ catalogRows: [MASTER_ROW], measurement: m.writer });
  assert.equal((await declined.send()).json.scan, "succeeded");
  await m.flush();
  assert.equal(m.writes.length, 0);
  assert.equal(declined.calls.quality.length, 0, "measurement-only reads run only for participants");
  assert.deepEqual(m.preferenceReads, [USER], "the preference is read once per request");
});

test("preference, counter and quality failures or timeouts never change or delay the answer", async () => {
  for (const options of [
    { preference: () => { throw new Error("offline"); } },
    { preference: () => new Promise(() => {}) },
    { rpcFails: true },
  ]) {
    const m = measurementHarness(options);
    const { send } = resolver({ catalogRows: [MASTER_ROW], measurement: m.writer });
    const response = await Promise.race([send(), new Promise((r) => setTimeout(() => r(null), 300))]);
    assert.equal(response?.json.scan, "succeeded");
  }
  const m = measurementHarness();
  const slow = resolver({ catalogRows: [MASTER_ROW], quality: () => new Promise(() => {}), measurement: m.writer });
  const response = await Promise.race([slow.send(), new Promise((r) => setTimeout(() => r(null), 300))]);
  assert.equal(response?.json.scan, "succeeded");

  const failing = measurementHarness();
  const broken = resolver({ catalogRows: [MASTER_ROW], quality: new Error("db"), measurement: failing.writer });
  await broken.send();
  await failing.flush();
  assert.deepEqual(pick(failing.rows(), "resolution_ingredients"), ["unknown"]);
  assert.deepEqual(pick(failing.rows(), "resolution_score"), ["unknown"], "unknown, never guessed");
});

test("counters carry no account, barcode, product, name or timestamp, even when the request tries to add them", async () => {
  const m = measurementHarness();
  const { send } = resolver({
    dsld: { checked: true, cacheHit: false, confidence: "high", dsldMatch: DSLD_MATCH, label: DSLD_LABEL },
    measurement: m.writer,
  });
  await send({ ...resolve, analyticsId: "device-123", userId: "spoofed", productId: "spoofed-product", region: "GB" });
  await m.flush();
  const written = JSON.stringify(m.writes);
  for (const secret of [USER, BARCODE, "prod-dsld-secret", "Secret", "98765", "device-123", "spoofed", "GB", "2026"]) {
    assert.ok(!written.includes(secret), `counter rows must not contain ${secret}`);
  }
  for (const row of m.rows()) {
    assert.deepEqual(Object.keys(row).sort(), ["amount", "bucket", "cohort", "metric"]);
    assert.equal(row.amount, 1);
  }
  assert.ok(m.writes.every((w) => w.rows.length <= 40));
});

test("the client can't supply quality, identity or eligibility: only the server's own record is assessed", async () => {
  const m = measurementHarness();
  const { calls, send } = resolver({ catalogRows: [MASTER_ROW], measurement: m.writer });
  await send({ ...resolve, quality: { score: "ready" }, product: { productId: "x" }, verificationStatus: "verified" });
  await m.flush();
  assert.deepEqual(calls.quality.map((q) => q.productId), [MASTER_ROW.product_id]);
});

/* ---------- Compatibility ---------- */

test("a server without the Stage B dependencies refuses resolve exactly as an old server does", async () => {
  const { calls, send } = resolver({ withResolve: false });
  const { status, json } = await send();
  assert.equal(status, 400);
  assert.equal(json.code, "invalid_request");
  assert.equal(calls.admit.length, 0, "nothing admitted, so nothing to release");
});

test("legacy begin/lookup keep Stage A counters only and never emit a resolution", async () => {
  const m = measurementHarness();
  const { send } = resolver({ providers: providerHit("go_upc"), measurement: m.writer });
  await send({ ...resolve, action: "begin" });
  await send({ ...resolve, action: "lookup", purpose: "product" });
  await m.flush();
  const metrics = new Set(m.rows().map((r) => r.metric));
  for (const stageB of ["resolution", "resolution_source", "resolution_latency", "resolution_ingredients"]) {
    assert.equal(metrics.has(stageB), false);
  }
  assert.ok(metrics.has("catalogue") && metrics.has("fallback"));
});

/* ---------- NIH safeguards, the resolve deadline and the paid-provider budget ---------- */

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const BUDGET_REFUSAL = {
  ok: false,
  status: 429,
  body: { error: "You've looked up a lot of new products in a short time. Please wait a few minutes and try again.", code: "rate_limit_exceeded", retryAfterSeconds: 120 },
  headers: { "Retry-After": "120" },
};

test("deadline: slow providers get a 503 scan_timeout, are aborted, and a late product can never charge", async () => {
  const m = measurementHarness();
  let providerSignal = null;
  let lateResult = null;
  const { calls, send } = resolver({
    measurement: m.writer,
    providers: async ({ signal }) => {
      providerSignal = signal;
      await delay(120);
      lateResult = providerHit("go_upc");
      return lateResult;
    },
    extra: { resolveDeadlineMs: 30 },
  });
  const started = Date.now();
  const { status, json } = await send();
  assert.equal(status, 503);
  assert.equal(json.code, "scan_timeout");
  assert.ok(Date.now() - started < 110, "answered at the deadline, not when the provider finished");
  assert.equal(providerSignal?.aborted, true, "provider requests in flight are aborted");
  await delay(150);
  assert.ok(lateResult, "the late provider answer arrived after the response");
  assert.equal(calls.finalize.length, 0, "the late product never charges the free scan");
  assert.equal(calls.persistProvider.length, 0, "and is never saved by this scan");
  assert.equal(calls.grant.length, 0);
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), ["unavailable"], "a timeout is never a genuine miss");
});

test("deadline: a slow NIH lookup times out the same way, without a charge", async () => {
  const { calls, send } = resolver({
    dsld: async () => { await delay(100); return { checked: true, dsldMatch: DSLD_MATCH, label: DSLD_LABEL, confidence: "high" }; },
    extra: { resolveDeadlineMs: 25 },
  });
  const { status, json } = await send();
  assert.equal(status, 503);
  assert.equal(json.code, "scan_timeout");
  await delay(120);
  assert.equal(calls.finalize.length, 0);
  assert.equal(calls.persistDsld.length, 0);
  assert.equal(calls.providers.length, 0, "the aborted scan never goes on to the paid providers");
});

test("deadline: scans inside it are unchanged and charged once", async () => {
  const { calls, send } = resolver({ providers: providerHit("go_upc"), extra: { resolveDeadlineMs: 1000 } });
  const { status, json } = await send();
  assert.equal(status, 200);
  assert.equal(json.scan, "succeeded");
  assert.equal(calls.finalize.length, 1);
  assert.ok(calls.providers[0].signal, "providers get the deadline's signal");
  assert.equal(calls.providers[0].signal.aborted, false);
});

test("paid-provider budget: a refusal is a 429 with the server's message, no provider request, charge or resolution count", async () => {
  const m = measurementHarness();
  const admitted = [];
  const { calls, send } = resolver({
    measurement: m.writer,
    extra: { admitProviderLookup: async (userId) => { admitted.push(userId); return BUDGET_REFUSAL; } },
  });
  const { status, json } = await send();
  assert.equal(status, 429);
  assert.equal(json.code, "rate_limit_exceeded");
  assert.match(json.error, /new products/);
  assert.deepEqual(admitted, [USER]);
  assert.equal(calls.providers.length, 0);
  assert.equal(calls.finalize.length, 0);
  assert.equal(calls.grant.length, 0, "a refused scan is not a confirmed miss");
  await m.flush();
  assert.deepEqual(pick(m.rows(), "resolution"), [], "a rate-limited request is excluded from identification");
});

test("paid-provider budget: catalogue and DSLD hits never spend it", async () => {
  let asked = 0;
  const admitProviderLookup = async () => { asked += 1; return BUDGET_REFUSAL; };
  const catalogue = resolver({ catalogRows: [MASTER_ROW], extra: { admitProviderLookup } });
  assert.equal((await catalogue.send()).status, 200);
  const dsld = resolver({ dsld: { checked: true, dsldMatch: DSLD_MATCH, label: DSLD_LABEL, confidence: "high" }, extra: { admitProviderLookup } });
  const answer = await dsld.send();
  assert.equal(answer.status, 200);
  assert.equal(answer.json.source, "dsld");
  assert.equal(answer.json.scan, "succeeded");
  assert.equal(dsld.calls.images.length, 0, "the cosmetic image lookup is skipped when the budget is spent");
  assert.equal(asked, 1, "only the DSLD match's image lookup asked");
});

test("paid-provider budget: a failed budget check is an outage, never a miss or a charge", async () => {
  const { calls, send } = resolver({ extra: { admitProviderLookup: async () => { throw new Error("quota store down"); } } });
  const { status, json } = await send();
  assert.equal(status, 503);
  assert.equal(json.code, "provider_unavailable");
  assert.equal(calls.providers.length, 0);
  assert.equal(calls.grant.length, 0);
});

test("paid-provider budget also covers the fallback lookup and recover actions", async () => {
  const admitProviderLookup = async () => BUDGET_REFUSAL;
  for (const action of ["lookup", "recover"]) {
    const { calls, send } = resolver({ extra: { admitProviderLookup } });
    const { status, json } = await send({ ...resolve, action });
    assert.equal(status, 429, action);
    assert.equal(json.code, "rate_limit_exceeded");
    assert.equal(calls.providers.length, 0, action);
  }
});

test("NIH skipped (throttled, budget) before a provider miss: shown as before, measured unavailable", async () => {
  for (const skipped of ["circuit_open", "global_budget", "account_budget"]) {
    const m = measurementHarness();
    const { calls, send } = resolver({
      measurement: m.writer,
      dsld: { checked: true, cacheHit: false, confidence: null, dsldMatch: null, lookupError: true, skipped },
    });
    const { status, json } = await send();
    assert.equal(status, 200, skipped);
    assert.equal(json.status, "not_found");
    assert.equal(calls.providers.length, 1, "the providers still answer");
    await m.flush();
    assert.deepEqual(pick(m.rows(), "resolution"), ["unavailable"], `${skipped} is never a genuine miss`);
  }
});

test("the DSLD lookup is told which member it is for (the per-account NIH budget)", async () => {
  const { calls, send } = resolver();
  await send();
  assert.equal(calls.dsld[0].userId, USER);
});

test("concurrent identical resolves of one free scan charge exactly once", async () => {
  // finalize stands in for finalize_monthly_usage: the first call charges,
  // later calls for the same operation are recognised duplicates.
  let charges = 0;
  const { calls, send } = resolver({
    providers: async () => { await delay(10); return providerHit("go_upc"); },
    finalizeResult: async () => {
      await delay(5);
      if (charges > 0) return { status: "already_succeeded" };
      charges += 1;
      return { status: "succeeded" };
    },
  });
  const answers = await Promise.all([send(), send(), send()]);
  assert.ok(answers.every((answer) => answer.status === 200 && answer.json.scan === "succeeded"));
  assert.equal(calls.finalize.length, 3, "each request asks");
  assert.equal(charges, 1, "one charge");
});
