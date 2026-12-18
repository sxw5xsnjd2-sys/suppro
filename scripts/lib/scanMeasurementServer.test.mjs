import assert from "node:assert/strict";
import test from "node:test";
import { createMeasurementWriter, lookupCounters } from "../../supabase/functions/_shared/aggregate-measurement.js";
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";
import {
  readBarcodeProviderConfig,
  resolveBarcodeFromProviders,
} from "../../supabase/functions/_shared/barcode-providers.js";
const USER = "a0000000-0000-4000-8000-000000000001";
const OPERATION = "0c8f6a7e-1b2c-4d3e-8f90-a1b2c3d4e5f6";
const BARCODE = "2000000000017";
const silentLogger = { log() {}, warn() {}, error() {} };

function scanner({ catalog = { found: false, hasIngredients: false }, providers, counts, admission, quota } = {}) {
  const facts = [];
  const handler = createScanBarcodeHandler({
    authenticate: async () => ({ ok: true, user: { id: USER } }),
    enforceQuota: async () => quota ?? { ok: true },
    resolveTier: async () => ({ ok: true, tier: "free" }),
    admit: async () => admission ?? { status: "reserved", usage: { used: 0, reserved: 1, resetsAt: "2026-12-31T00:00:00Z" } },
    finalize: async () => ({ status: "succeeded" }),
    release: async () => ({ status: "released" }),
    grantRecovery: async () => ({ status: "recovery", usage: { used: 0, reserved: 0, remaining: 3 } }),
    findCatalogProduct: async () => catalog,
    lookupProviders: async () => providers ?? { status: "not_found", attempts: [] },
    measurement: { counts: counts ?? ((id, rows) => { assert.equal(id, USER); facts.push(...rows); }) },
    logger: silentLogger,
  });
  const send = async (body) => {
    const response = await handler(new Request("https://example.test/functions/v1/scan-barcode", {
      method: "POST",
      headers: { Authorization: "Bearer token" },
      body: JSON.stringify(body),
    }));
    return { status: response.status, json: await response.json() };
  };
  return { facts, send };
}

const begin = { action: "begin", operationId: OPERATION, barcode: BARCODE, barcodeType: "ean13", analyticsId: "ignored-old-field" };
const lookup = { ...begin, action: "lookup", purpose: "product" };

/* ---------- Provider timings ---------- */
test("provider attempts carry their duration and HTTP request count; the cascade is unchanged", async () => {
  const env = { GO_UPC_API_KEY: "go-upc-key", EAN_SEARCH_TOKEN: "ean-token", HEALTHCARE_API_ENABLED: "off" };
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes("go-upc.com")) return new Response(JSON.stringify({}), { status: 404 });
    if (String(url).includes("ean-search.org")) return new Response(JSON.stringify([{ error: "Barcode not found" }]), { status: 200 });
    return new Response("{}", { status: 503 });
  };
  let clock = 0;
  const result = await resolveBarcodeFromProviders({
    barcode: "5012345678900",
    barcodeType: "ean13",
    config: readBarcodeProviderConfig((name) => env[name]),
    fetchImpl,
    logger: silentLogger,
    now: () => (clock += 100),
  });
  assert.equal(result.status, "unavailable");
  const off = result.attempts.find((a) => a.provider === "open_food_facts");
  assert.equal(off.requests, 2, "the retry is counted");
  assert.equal(off.durationMs, 100);
  assert.equal(urls.length, result.attempts.reduce((sum, a) => sum + (a.requests ?? 0), 0), "no extra requests for measurement");
});


test("admission counts only the catalogue stage, including Premium, without client metadata", async () => {
  for (const status of ["reserved", "not_recorded"]) {
    const { send, facts } = scanner({ admission: { status }, catalog: { found: true, hasIngredients: true } });
    assert.equal((await send(begin)).status, 200);
    assert.deepEqual(facts.map(r => [r.metric, r.bucket]), [
      ["begins", "admitted"], ["catalogue", "found"], ["catalogue_ingredients", "yes"],
    ]);
    for (const secret of [USER, OPERATION, BARCODE, "ignored-old-field"]) assert.ok(!JSON.stringify(facts).includes(secret));
  }
});

test("replay, rejected admissions, release and client completion do not generate fresh outcomes", async () => {
  for (const [admission, action] of [
    [{ status: "already_succeeded", result: { product: {} } }, "lookup"],
    [{ status: "already_succeeded" }, "begin"], [{ status: "recovery" }, "begin"],
    [{ status: "operation_conflict" }, "begin"], [{ status: "reserved" }, "complete"],
    [{ status: "reserved" }, "release"],
  ]) {
    const { send, facts } = scanner({ admission });
    await send({ ...begin, action, source: "dsld" });
    assert.deepEqual(facts, []);
  }
});

test("provider metrics separate product fallback, image work and recovery rechecks", async () => {
  const providers = { status: "not_found", attempts: [
    { provider: "go_upc", status: "not_found", durationMs: 701, requests: 2 },
    { provider: "ean_search", status: "skipped" },
  ] };
  for (const body of [lookup, { ...lookup, purpose: "image" }, { ...lookup, action: "recover" }]) {
    const { send, facts } = scanner({ providers });
    await send(body);
    assert.deepEqual(facts.map(r => r.metric), body === lookup
      ? ["provider", "provider_latency", "provider_requests", "fallback"]
      : ["provider_latency", "provider_requests"]);
    assert.equal(facts.find(r => r.metric === "provider_latency").bucket, "1000");
    assert.equal(facts.find(r => r.metric === "provider_requests").amount, 2);
  }
});

test("an incomplete cascade never creates a definitive miss and ingredient text is a separate measure", () => {
  for (const attempts of [[], [{ provider: "go_upc", status: "not_found", code: "invalid_provider_response" }],
    [{ provider: "go_upc", status: "unavailable" }]]) {
    assert.equal(lookupCounters({ status: "not_found", attempts }, true).at(-1).bucket, "unavailable");
  }
  const outcome = { status: "found", product: { ingredientsText: "private label", barcode: BARCODE } };
  assert.deepEqual(lookupCounters(outcome, true).map(r => [r.metric, r.bucket]), [["fallback", "found"], ["fallback_label", "yes"]]);
});

test("throwing, rejected and never-settling recorders cannot block the answer", async () => {
  for (const counts of [() => { throw Error(); }, async () => { throw Error(); }, () => new Promise(() => {})]) {
    const { send } = scanner({ counts });
    const response = await Promise.race([send(begin), new Promise(resolve => setTimeout(() => resolve(null), 300))]);
    assert.equal(response?.json.status, "reserved");
  }
});

test("global disable, member withdrawal, account switching and permission lookup failures fail closed for counts and API costs", async () => {
  const writes = [], tasks = [];
  const choices = new Map([[USER, true]]);
  const admin = {
    from(table) {
      assert.equal(table, "measurement_preferences");
      let id;
      const q = { select: () => q, eq: (_, value) => { id = value; return q; }, abortSignal: () => q,
        async maybeSingle() {
          if (id === "offline") throw Error();
          return { data: { enabled: choices.get(id) }, error: id === "error" };
        } };
      return q;
    },
    rpc(name, args) { return { abortSignal: async () => writes.push({ name, args }) }; },
  };
  for (const enabled of [undefined, "false", "1"]) assert.equal(createMeasurementWriter({ admin, enabled }), null);
  const writer = createMeasurementWriter({ admin, enabled: "true", waitUntil: p => tasks.push(p) });
  const measure = async id => {
    writer.counts(id, [{ metric: "begins", cohort: "all", bucket: "admitted", amount: 1 }]);
    writer.usage(id, { feature: "ai_chat", provider: "openai", status: "ok", user_id: id, prompt: "private" });
    await Promise.all(tasks);
  };
  await measure(USER);
  assert.equal(writes.length, 2);
  assert.ok(!JSON.stringify(writes).includes(USER));
  assert.doesNotMatch(JSON.stringify(writes), /private|user_id/);
  choices.set(USER, false);
  choices.set("error", true);
  for (const id of [USER, "other", "error", "offline", null]) await measure(id);
  assert.equal(writes.length, 2);
});
