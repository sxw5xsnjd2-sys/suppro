import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCESS_ERROR_CODES,
  buildAccessResponse,
  ENTITLEMENT_CACHE_FRESH_MS,
  ENTITLEMENT_CACHE_STALE_MAX_MS,
  interpretScanAdmission,
  resolveTierDecision,
} from "../../supabase/functions/_shared/access-policy.js";
import { createAccountAccessHandler } from "../../supabase/functions/_shared/account-access-handler.js";
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";

const USER = "a0000000-0000-4000-8000-000000000001";
const OPERATION = "0c8f6a7e-1b2c-4d3e-8f90-a1b2c3d4e5f6";
const BARCODE = "5012345678900";
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const silentLogger = { error() {}, log() {} };

/* ---------- Tier resolution ---------- */
test("RevenueCat's answer decides the tier; trials, grace and lifetime arrive as active", () => {
  assert.deepEqual(resolveTierDecision({ revenueCat: { ok: true, active: true }, now: NOW }), {
    ok: true,
    tier: "premium",
    source: "revenuecat",
  });
  assert.equal(resolveTierDecision({ revenueCat: { ok: true, active: false }, now: NOW }).tier, "free");
});

test("a RevenueCat outage never turns a subscriber into a free member", () => {
  const recentPremium = {
    is_premium: true,
    entitlement_expires_at: null,
    checked_at: new Date(NOW - 60 * 60 * 1000).toISOString(),
  };
  assert.deepEqual(
    resolveTierDecision({ cacheRow: recentPremium, revenueCat: { ok: false }, now: NOW }),
    { ok: true, tier: "premium", source: "stale_cache" }
  );

  const oldPremium = {
    ...recentPremium,
    checked_at: new Date(NOW - ENTITLEMENT_CACHE_STALE_MAX_MS - 1).toISOString(),
  };
  assert.deepEqual(resolveTierDecision({ cacheRow: oldPremium, revenueCat: { ok: false }, now: NOW }), {
    ok: false,
    code: ACCESS_ERROR_CODES.ACCESS_TEMPORARILY_UNAVAILABLE,
  });
  assert.equal(resolveTierDecision({ cacheRow: null, revenueCat: { ok: false }, now: NOW }).ok, false);
});

test("a cached Premium answer stops counting once the entitlement's own expiry passes", () => {
  const expired = {
    is_premium: true,
    entitlement_expires_at: new Date(NOW - 1000).toISOString(),
    checked_at: new Date(NOW - 1000).toISOString(),
  };
  assert.equal(resolveTierDecision({ cacheRow: expired, now: NOW }).tier, "free");

  const stale = { ...expired, checked_at: new Date(NOW - ENTITLEMENT_CACHE_FRESH_MS - 1).toISOString() };
  // Without a RevenueCat call, a cache older than five minutes isn't used.
  assert.equal(resolveTierDecision({ cacheRow: stale, now: NOW }).ok, false);
});

test("access responses expose capabilities and usage but never trust client counts", () => {
  const response = buildAccessResponse({
    tier: "free",
    usage: {
      scans: { used: 1, reserved: 1, remaining: 99 },
      stackViews: { used: 0, reserved: 0 },
      resetsAt: "2026-12-01T00:00:00+00:00",
    },
  });
  assert.equal(response.canViewDetailedEvidence, false);
  assert.equal(response.canViewRankings, false);
  assert.equal(response.canManageOwnStacks, true);
  assert.deepEqual(response.scans, { limit: 3, used: 1, reserved: 1, remaining: 1 });
  assert.deepEqual(response.stackViews, { limit: 1, used: 0, reserved: 0, remaining: 1 });
  assert.equal(response.resetsAt, "2026-12-01T00:00:00+00:00");
  assert.equal(buildAccessResponse({ tier: "premium", usage: null }).canViewRankings, true);
});

test("admission outcomes map to stable errors, never to paywalls for infrastructure faults", () => {
  assert.equal(interpretScanAdmission({ status: "quota_exceeded" }).body.code, "scan_quota_exceeded");
  assert.equal(interpretScanAdmission({ status: "quota_exceeded" }).status, 402);
  assert.equal(interpretScanAdmission({ status: "operation_conflict" }).body.code, "operation_conflict");
  assert.equal(interpretScanAdmission({ status: "operation_closed" }).body.code, "operation_closed");
  assert.equal(interpretScanAdmission(null).status, 500);
  assert.notEqual(interpretScanAdmission(null).body.code, "scan_quota_exceeded");
});

/* ---------- scan-barcode handler ---------- */
function createScanHarness({
  tier = { ok: true, tier: "free" },
  admission = { status: "reserved", usage: { used: 0, reserved: 1, resetsAt: "2026-12-01T00:00:00Z" } },
  finalizeResult = { status: "succeeded" },
  catalog = { found: false, hasIngredients: false },
  providers = { status: "not_found", attempts: [] },
  quota = { ok: true },
} = {}) {
  const calls = { admit: [], finalize: [], release: [], providers: [], catalog: [], tier: 0 };
  const handler = createScanBarcodeHandler({
    authenticate: async () => ({ ok: true, user: { id: USER } }),
    enforceQuota: async () => quota,
    resolveTier: async () => {
      calls.tier += 1;
      if (tier instanceof Error) throw tier;
      return tier;
    },
    admit: async (args) => {
      calls.admit.push(args);
      return typeof admission === "function" ? admission(args) : admission;
    },
    finalize: async (args) => {
      calls.finalize.push(args);
      return finalizeResult;
    },
    release: async (args) => {
      calls.release.push(args);
      return { status: "released" };
    },
    findCatalogProduct: async (candidates) => {
      calls.catalog.push(candidates);
      return catalog;
    },
    lookupProviders: async (args) => {
      calls.providers.push(args);
      return providers;
    },
    logger: silentLogger,
  });
  const send = async (body) => {
    const response = await handler(
      new Request("https://example.test/functions/v1/scan-barcode", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify(body),
      })
    );
    return { status: response.status, json: await response.json() };
  };
  return { calls, send };
}

const begin = { action: "begin", operationId: OPERATION, barcode: BARCODE, barcodeType: "ean13" };
const lookup = { ...begin, action: "lookup" };

test("a catalogue hit is a successful scan, finalised by the server", async () => {
  const { calls, send } = createScanHarness({ catalog: { found: true, hasIngredients: true } });
  const response = await send(begin);
  assert.equal(response.status, 200);
  assert.equal(response.json.status, "succeeded");
  assert.deepEqual(calls.admit, [
    { userId: USER, operationId: OPERATION, resourceKey: `barcode:${BARCODE}`, isPremium: false },
  ]);
  assert.equal(calls.finalize.length, 1);
  assert.deepEqual(calls.catalog, [[BARCODE]]);
});

test("a catalogue product without ingredients keeps the reservation open for photo rescue", async () => {
  const { calls, send } = createScanHarness({ catalog: { found: true, hasIngredients: false } });
  const response = await send(begin);
  assert.equal(response.json.status, "reserved");
  assert.equal(response.json.catalogMatch, true);
  assert.equal(calls.finalize.length, 0);
});

test("with no scans left, the paywall code is returned before any provider work", async () => {
  const { calls, send } = createScanHarness({
    admission: { status: "quota_exceeded", usage: { limit: 3, used: 3, reserved: 0, resetsAt: "2026-12-01T00:00:00Z" } },
  });
  for (const body of [begin, lookup]) {
    const response = await send(body);
    assert.equal(response.status, 402);
    assert.equal(response.json.code, "scan_quota_exceeded");
    assert.equal(response.json.usage.remaining, 0);
  }
  assert.equal(calls.providers.length, 0);
  assert.equal(calls.catalog.length, 0);
});

test("a provider product with label text is finalised; one without stays open for photos", async () => {
  const withText = createScanHarness({
    providers: { status: "found", provider: "healthcare_api", product: { productName: "X", ingredientsText: "Zinc 10mg" } },
  });
  const found = await withText.send(lookup);
  assert.equal(found.json.status, "found");
  assert.equal(withText.calls.finalize.length, 1);
  assert.equal(withText.calls.finalize[0].result.provider, "healthcare_api");

  const withoutText = createScanHarness({
    providers: { status: "found", provider: "go_upc", product: { productName: "X", ingredientsText: "" } },
  });
  await withoutText.send(lookup);
  assert.equal(withoutText.calls.finalize.length, 0);
});

test("a retry after a dropped response recovers the stored product without provider calls", async () => {
  const { calls, send } = createScanHarness({
    admission: {
      status: "already_succeeded",
      result: { provider: "go_upc", product: { productName: "Stored", ingredientsText: "Iron" } },
    },
  });
  const response = await send(lookup);
  assert.equal(response.json.status, "found");
  assert.equal(response.json.recovered, true);
  assert.equal(response.json.product.productName, "Stored");
  assert.equal(calls.providers.length, 0);
  assert.equal(calls.finalize.length, 0);
});

test("a late success after the reservation was released or expired is withheld", async () => {
  const { send } = createScanHarness({
    providers: { status: "found", provider: "go_upc", product: { productName: "X", ingredientsText: "Iron" } },
    finalizeResult: { status: "operation_closed" },
  });
  const response = await send(lookup);
  assert.equal(response.status, 409);
  assert.equal(response.json.code, "operation_closed");
  assert.equal(response.json.product, undefined);
});

test("not found and provider outages are not successes; outages are retryable 503s", async () => {
  const miss = createScanHarness();
  assert.equal((await miss.send(lookup)).json.status, "not_found");
  assert.equal(miss.calls.finalize.length, 0);

  const outage = createScanHarness({ providers: { status: "unavailable", attempts: [] } });
  const response = await outage.send(lookup);
  assert.equal(response.status, 503);
  assert.equal(response.json.code, "provider_unavailable");
  assert.equal(outage.calls.finalize.length, 0);
});

test("Premium scans are not metered and an entitlement outage never spends or paywalls", async () => {
  const premium = createScanHarness({
    tier: { ok: true, tier: "premium" },
    admission: { status: "not_recorded" },
    catalog: { found: true, hasIngredients: true },
  });
  const response = await premium.send(begin);
  assert.equal(response.json.status, "succeeded");
  assert.equal(premium.calls.admit[0].isPremium, true);
  assert.equal(premium.calls.finalize.length, 0);

  const outage = createScanHarness({
    tier: { ok: false, status: 503, body: { code: "access_temporarily_unavailable" } },
  });
  const unavailable = await outage.send(begin);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.json.code, "access_temporarily_unavailable");
  assert.equal(outage.calls.admit.length, 0);
});

test("release needs only the operation id and never reaches the providers", async () => {
  const { calls, send } = createScanHarness();
  const response = await send({ action: "release", operationId: OPERATION });
  assert.equal(response.json.status, "released");
  assert.deepEqual(calls.release, [{ userId: USER, operationId: OPERATION }]);
  assert.equal(calls.tier, 0);
});

test("malformed operation ids and barcodes are rejected before admission", async () => {
  const { calls, send } = createScanHarness();
  assert.equal((await send({ ...begin, operationId: "scan-1" })).json.code, "invalid_operation");
  assert.equal((await send({ ...begin, barcode: "12" })).json.code, "invalid_barcode");
  assert.equal((await send({ ...begin, action: "steal" })).status, 400);
  assert.equal(calls.admit.length, 0);
});

test("DSLD and other client-confirmed results finalise the admitted scan once", async () => {
  const { calls, send } = createScanHarness();
  const response = await send({ ...begin, action: "complete", source: "dsld" });
  assert.equal(response.json.status, "succeeded");
  assert.deepEqual(calls.finalize[0].result, { source: "dsld" });
  assert.equal(calls.finalize[0].resourceKey, `barcode:${BARCODE}`);
});

/* ---------- account-access handler ---------- */
test("account access reports the verified tier and refreshes on request", async () => {
  const seen = [];
  const handler = createAccountAccessHandler({
    authenticate: async () => ({ ok: true, user: { id: USER } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async (userId, options) => {
      seen.push({ userId, options });
      return { ok: true, tier: "free" };
    },
    buildAccess: async (userId, tier) => ({ tier, userIdSeen: userId === USER }),
    logger: silentLogger,
  });
  const response = await handler(
    new Request("https://example.test/functions/v1/account-access", {
      method: "POST",
      headers: { Authorization: "Bearer token" },
      body: JSON.stringify({ refresh: true, tier: "premium", userId: "someone-else" }),
    })
  );
  assert.deepEqual(await response.json(), { tier: "free", userIdSeen: true });
  assert.deepEqual(seen, [{ userId: USER, options: { forceRefresh: true } }]);
});

test("account access is 503 (not free) when the tier can't be verified", async () => {
  const handler = createAccountAccessHandler({
    authenticate: async () => ({ ok: true, user: { id: USER } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async () => {
      throw new Error("down");
    },
    buildAccess: async () => assert.fail("must not build"),
    logger: silentLogger,
  });
  const response = await handler(
    new Request("https://example.test", { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" })
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "access_temporarily_unavailable");
});
