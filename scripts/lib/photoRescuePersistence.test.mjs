import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

// Runs the real scan-supplement-photos entry point. Only the Deno runtime,
// the Supabase client and the network are replaced; no request leaves the
// process and no paid API is called.
let admin;
let installed;
let transport;
const originalFetch = globalThis.fetch;
const originalDeno = globalThis.Deno;
const memberId = "a0000000-0000-4000-8000-000000000007";
const barcode = "0031604026165";
const operationId = "b0000000-0000-4000-8000-000000000001";
const settings = {
  SUPABASE_URL: "https://backend.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  OPENAI_API_KEY: "fixture-model",
  REVENUECAT_SECRET_API_KEY: "fixture-subscriptions",
};
globalThis.__photoClient = () => new Proxy({}, { get: (_, key) => admin[key] });
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("jsr:@supabase/functions-js/")) {
      return { url: "data:text/javascript,export{}", shortCircuit: true };
    }
    if (specifier.startsWith("https://esm.sh/@supabase/supabase-js")) {
      return { url: "data:text/javascript,export const createClient=globalThis.__photoClient", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
globalThis.Deno = { env: { get: (key) => settings[key] }, serve: (handler) => { installed = handler; } };
globalThis.fetch = (url, options) => transport(String(url), options);
after(() => {
  hooks.deregister();
  globalThis.fetch = originalFetch;
  if (originalDeno) globalThis.Deno = originalDeno;
  else delete globalThis.Deno;
  delete globalThis.__photoClient;
});

// A query builder that accepts any chain and resolves to the table's rows.
function query(rows) {
  const result = { data: rows, error: null };
  const builder = new Proxy(function () {}, {
    get(_, key) {
      if (key === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      if (key === "maybeSingle" || key === "single") return async () => ({ data: rows[0] ?? null, error: null });
      return () => builder;
    },
  });
  return builder;
}

const modelExtraction = {
  is_supplement: true,
  classification_confidence: 0.95,
  category: "vitamin",
  should_extract: true,
  classification_reason: "Supplement facts panel",
  display_name: "Fixture Vitamin D3",
  product_name: "Fixture Vitamin D3",
  full_product_name: "Fixture Vitamin D3 1000 IU",
  brand_name: "Fixture",
  naming_confidence: 0.9,
  serving_size_text: "1 softgel",
  ingredient_panel_complete: true,
  visual_audit_complete: true,
  visual_unresolved_region_count: 0,
  dose_verification_required: false,
  front_label_name: "Fixture Vitamin D3",
  ingredient_panel_text: "Vitamin D3 25 mcg",
  raw_text: "Supplement Facts Vitamin D3 25 mcg",
  ingredients_found: [{
    raw_name: "Vitamin D3",
    canonical_name: "Vitamin D3",
    ingredient_type: "active",
    dosage_value: 25,
    dosage_unit: "mcg",
    dosage_original_text: "25 mcg",
    amount_basis: "per_serving",
    dose_confidence: "verified",
  }],
};

const callsText = (edge) => JSON.stringify(edge.calls.stored);
let generation = 0;
async function photoHandler({
  user = { id: memberId },
  premium = false,
  save = "written",
  scoringHangs = false,
} = {}) {
  const permissions = { measurement: false, allowed: true, reads: 0, allowThrough: Infinity };
  const calls = { rpc: [], model: 0, stored: null, upserts: [] };
  admin = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from(table) {
      if (table === "measurement_preferences") return query([{ enabled: permissions.measurement }]);
      if (table === "ai_permissions") return query([{ policy_version: 1, allowed: permissions.allowed && ++permissions.reads <= permissions.allowThrough }]);
      if (table === "supplements") return query([{ id: "vitamin-d", name: "Vitamin D3", status: "approved" }]);
      if (["off_products_ai_classification", "off_products_ai_extraction", "off_products_ai_naming"].includes(table)) {
        return { upsert: async () => { calls.upserts.push(table); return { error: null }; } };
      }
      return query([]);
    },
    rpc(name, args) {
      calls.rpc.push(name);
      let data = null;
      let error = null;
      if (scoringHangs && name === "enqueue_product_score_refresh") return new Promise(() => {});
      if (name === "enforce_edge_function_quota") data = { allowed: true };
      if (name === "admit_monthly_usage") {
        data = calls.stored ? { status: "already_succeeded", result: calls.stored } : { status: "reserved" };
      }
      if (name === "finalize_monthly_usage") {
        calls.stored = args.p_result;
        data = { status: "succeeded" };
      }
      if (name === "persist_scan_catalogue_product") {
        if (save === "error") error = { code: "P0001" };
        if (save === "mismatch") data = { code: "product_identity_mismatch" };
        if (save === "written" || save === "protected") {
          data = {
            productId: "catalogue-product", createdProduct: save === "written", written: save === "written",
            master: { photo_improvement_revision: 1, photo_improvement_accepted_attempt_id: args.p_data.attemptId },
          };
        }
      }
      const settled = Promise.resolve({ data, error });
      return { then: settled.then.bind(settled), single: () => settled };
    },
  };
  transport = async (url) => {
    if (url.startsWith("https://api.revenuecat.com/")) {
      return Response.json({ subscriber: { entitlements: premium ? { "Suppro Premium": { expires_date: null } } : {} } });
    }
    if (url === "https://api.openai.com/v1/chat/completions") {
      calls.model++;
      return Response.json({ choices: [{ message: { content: JSON.stringify(modelExtraction) } }] });
    }
    throw new Error("Fixture network is closed: " + url);
  };
  await import(`../../supabase/functions/scan-supplement-photos/index.ts?photo=${++generation}`);
  const serve = installed;
  return {
    calls, permissions,
    async send(body = {}) {
      const response = await serve(new Request("https://edge.invalid", {
        method: "POST",
        headers: { Authorization: "Bearer fixture-member", "Content-Type": "application/json",
          ...(Object.hasOwn(body, "privacyVersion") && body.privacyVersion == null ? {} : { "x-suppro-ai-privacy": "1" }) },
        body: JSON.stringify({
          privacyVersion: 1,
          scanSessionId: "1",
          barcode,
          barcodeType: "ean13",
          scanOperationId: operationId,
          ingredientsImage: "data:image/jpeg;base64,/9j/2gACAf/Z",
          productImage: "data:image/jpeg;base64,/9j/2gACAf/Z",
          ...body,
        }),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

test("a photo rescue saves to the catalogue and returns a product id consenting apps can add to the Stack", async () => {
  const edge = await photoHandler();
  const answer = await edge.send();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, "catalogue-product");
  assert.equal(answer.body.wroteCanonicalData, true);
  assert.equal(answer.body.source, "photo_rescue_canonical");
  assert.equal(answer.body.ingredients.length > 0, true);
  // Saved before the scan is recorded, then recorded exactly once.
  const order = edge.calls.rpc.filter((name) => ["persist_scan_catalogue_product", "finalize_monthly_usage"].includes(name));
  assert.deepEqual(order, ["persist_scan_catalogue_product", "finalize_monthly_usage"]);
});

test("the photo result never waits for scoring, and only a written product is scored", async () => {
  const usual = await photoHandler();
  const expected = await usual.send();
  const stuck = await photoHandler({ scoringHangs: true });
  const answer = await stuck.send();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, expected.body.productId);
  assert.equal(answer.body.ingredients.length, expected.body.ingredients.length);
  assert.equal(stuck.calls.rpc.filter((name) => name === "finalize_monthly_usage").length, 1, "still charged exactly once");
  assert.equal(stuck.calls.rpc.filter((name) => name === "enqueue_product_score_refresh").length, 1);
  assert.equal(stuck.calls.upserts.length, 3, "the other follow-ups still run");

  const protectedRecord = await photoHandler({ save: "protected" });
  assert.equal((await protectedRecord.send()).status, 200);
  assert.equal(protectedRecord.calls.rpc.some((name) => /score_refresh/u.test(name)), false);
});

test("a retry after a dropped response returns the identical answer with no model or catalogue work", async () => {
  const edge = await photoHandler();
  const first = await edge.send();
  const modelCalls = edge.calls.model;
  const saves = edge.calls.rpc.filter((name) => name === "persist_scan_catalogue_product").length;
  const retry = await edge.send();
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body, first.body);
  assert.equal(retry.body.productId, "catalogue-product");
  assert.equal(callsText(edge).includes("Supplement Facts"), false);
  assert.equal(edge.calls.model, modelCalls);
  assert.equal(edge.calls.rpc.filter((name) => name === "persist_scan_catalogue_product").length, saves);
  assert.equal(edge.calls.rpc.filter((name) => name === "finalize_monthly_usage").length, 1);
});

test("a failed catalogue save still shows the scan and records it once, without follow-up writes", async () => {
  const edge = await photoHandler({ save: "error" });
  const answer = await edge.send();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, null);
  assert.equal(answer.body.wroteCanonicalData, false);
  assert.equal(answer.body.ingredients.length > 0, true);
  assert.equal(edge.calls.rpc.filter((name) => name === "finalize_monthly_usage").length, 1);
  assert.deepEqual(edge.calls.upserts, []);
  assert.equal(edge.calls.rpc.includes("enqueue_product_score_refresh"), false);
  // The retry gets the same personal answer.
  assert.deepEqual((await edge.send()).body, answer.body);
});

test("a requested product with a different barcode is never written and the scan still shows", async () => {
  const edge = await photoHandler({ save: "mismatch" });
  const answer = await edge.send({ productId: "c0000000-0000-4000-8000-000000000009" });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, null);
  assert.equal(answer.body.wroteCanonicalData, false);
  assert.deepEqual(edge.calls.upserts, []);
});

test("a protected record keeps its id and data; the photo result shows without overwriting it", async () => {
  const edge = await photoHandler({ save: "protected" });
  const answer = await edge.send();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, "catalogue-product");
  assert.equal(answer.body.wroteCanonicalData, false);
  assert.equal(answer.body.source, "photo_rescue");
  assert.deepEqual(edge.calls.upserts, []);
});

test("guests are refused before any allowance, model or catalogue work", async () => {
  const edge = await photoHandler({ user: { id: memberId, is_anonymous: true } });
  const answer = await edge.send();
  assert.equal(answer.status, 401);
  assert.equal(edge.calls.model, 0);
  assert.deepEqual(edge.calls.rpc, []);
});

test("Premium photo scans are never metered and still save to the catalogue", async () => {
  const edge = await photoHandler({ premium: true });
  const answer = await edge.send({ scanOperationId: undefined });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.productId, "catalogue-product");
  assert.equal(edge.calls.rpc.includes("admit_monthly_usage"), false);
  assert.equal(edge.calls.rpc.includes("finalize_monthly_usage"), false);
});

test("legacy and revoked photo clients do not dispatch images or consume allowance", async () => {
  const edge = await photoHandler();
  assert.equal((await edge.send({ privacyVersion: undefined })).body.code, "ai_privacy_update_required");
  edge.permissions.allowed = false;
  assert.equal((await edge.send()).body.code, "ai_permission_required");
  assert.equal(edge.calls.model, 0);
  assert.deepEqual(edge.calls.rpc, []);
});

test("withdrawal between photo admission and model dispatch blocks the provider call", async () => {
  const edge = await photoHandler();
  edge.permissions.allowThrough = 1;
  const answer = await edge.send();
  assert.equal(answer.body.code, "ai_permission_required");
  assert.equal(edge.calls.model, 0);
  assert.equal(edge.calls.rpc.includes("finalize_monthly_usage"), false);
  assert.equal(edge.calls.rpc.includes("persist_scan_catalogue_product"), false);
});

test("photo measurement honours preference and ignores stored replays", async () => {
  settings.AGGREGATE_MEASUREMENT_ENABLED = "true";
  try {
    for (const enabled of [false, true]) {
      const edge = await photoHandler();
      edge.permissions.measurement = enabled;
      assert.equal((await edge.send()).status, 200);
      assert.equal((await edge.send()).status, 200);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(edge.calls.rpc.filter(name => name === "add_measurement_counters").length, Number(enabled));
      assert.equal(edge.calls.rpc.includes("add_measurement_api_usage"), enabled);
    }
  } finally {
    delete settings.AGGREGATE_MEASUREMENT_ENABLED;
  }
});
