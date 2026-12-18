import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ACCESS_ERROR_CODES,
  buildAccessResponse,
  ENTITLEMENT_CACHE_FRESH_MS,
  ENTITLEMENT_CACHE_STALE_MAX_MS,
  interpretRecoveryAttempt,
  interpretScanAdmission,
  resolveTierDecision,
  SCAN_RECOVERY_MAX_ATTEMPTS,
  SCAN_RECOVERY_MONTHLY_LIMIT,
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
  grantResult = { status: "recovery", usage: { used: 0, reserved: 0, remaining: 3 } },
  persist = undefined,
} = {}) {
  const calls = { admit: [], finalize: [], release: [], providers: [], catalog: [], grant: [], persist: [], tier: 0 };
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
    grantRecovery: async (args) => {
      calls.grant.push(args);
      if (grantResult instanceof Error) throw grantResult;
      return grantResult;
    },
    findCatalogProduct: async (candidates) => {
      calls.catalog.push(candidates);
      return catalog;
    },
    lookupProviders: async (args) => {
      calls.providers.push(args);
      return providers;
    },
    ...(persist === undefined
      ? {}
      : {
          persistProviderProduct: async (args) => {
            calls.persist.push(args);
            if (persist instanceof Error) throw persist;
            return persist;
          },
        }),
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
const recover = { ...begin, action: "recover" };

test("a catalogue hit is a successful scan, finalised by the server", async () => {
  const { calls, send } = createScanHarness({ catalog: { found: true, hasIngredients: true } });
  const response = await send(begin);
  assert.equal(response.status, 200);
  assert.equal(response.json.status, "succeeded");
  assert.deepEqual(calls.admit, [
    { userId: USER, operationId: OPERATION, resourceKey: `barcode:${BARCODE}`, isPremium: false },
  ]);
  assert.equal(calls.finalize.length, 1);
  assert.deepEqual(calls.catalog, [[BARCODE, "0" + BARCODE]]);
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

/* ---------- Adding a missing product is free ---------- */
test("a genuine miss converts the held scan into a free recovery, decided by the server", async () => {
  const miss = createScanHarness();
  const response = await miss.send(lookup);
  assert.equal(response.json.status, "not_found");
  assert.equal(response.json.recovery, "recovery");
  assert.deepEqual(miss.calls.grant, [
    { userId: USER, operationId: OPERATION, resourceKey: `barcode:${BARCODE}`, reason: "not_found" },
  ]);
  // The server re-checked its own catalogue before granting.
  assert.equal(miss.calls.catalog.length, 1);
  assert.equal(miss.calls.finalize.length, 0);
  // The usage returned is the post-grant usage (the scan is no longer held).
  assert.equal(response.json.usage.remaining, 3);
});

test("a provider product without label text can be completed with photos for free", async () => {
  const noLabel = createScanHarness({
    providers: { status: "found", provider: "go_upc", product: { productName: "X", ingredientsText: "" } },
  });
  const response = await noLabel.send(lookup);
  assert.equal(response.json.status, "found");
  assert.equal(response.json.recovery, "recovery");
  assert.equal(noLabel.calls.grant[0].reason, "no_label_text");
  assert.equal(noLabel.calls.finalize.length, 0);
});

test("no recovery when SUPPRO's catalogue already has the product's label", async () => {
  const known = createScanHarness({ catalog: { found: true, hasIngredients: true } });
  const viaLookup = await known.send(lookup);
  assert.equal(viaLookup.json.recovery, undefined);
  const viaRecover = await known.send(recover);
  assert.equal(viaRecover.json.status, "not_eligible");
  assert.equal(known.calls.grant.length, 0);
});

test("recover re-checks the miss itself; a found label or an outage never grants it", async () => {
  const miss = createScanHarness();
  const granted = await miss.send(recover);
  assert.equal(granted.json.status, "recovery");
  assert.equal(miss.calls.providers.length, 1);
  assert.equal(miss.calls.providers[0].purpose, "product");
  assert.equal(miss.calls.grant[0].reason, "not_found");

  const found = createScanHarness({
    providers: { status: "found", provider: "healthcare_api", product: { productName: "X", ingredientsText: "Zinc" } },
  });
  assert.equal((await found.send(recover)).json.status, "not_eligible");
  assert.equal(found.calls.grant.length, 0);

  const outage = createScanHarness({ providers: { status: "unavailable", attempts: [] } });
  const unavailable = await outage.send(recover);
  assert.equal(unavailable.status, 503);
  assert.equal(outage.calls.grant.length, 0);
});

test("there is no client-controlled way to skip the allowance", async () => {
  // Extra fields are ignored: a catalogue hit is still a charged scan.
  const { calls, send } = createScanHarness({ catalog: { found: true, hasIngredients: true } });
  const response = await send({ ...begin, skipAllowance: true, recovery: true, free: true });
  assert.equal(response.json.status, "succeeded");
  assert.equal(calls.finalize.length, 1);
  assert.equal(calls.grant.length, 0);
  // "recover" can't be pointed at an image lookup or a finished scan.
  const done = createScanHarness({ admission: { status: "already_succeeded", result: { source: "catalog" } } });
  assert.equal((await done.send(recover)).json.status, "succeeded");
  assert.equal(done.calls.grant.length, 0);
  const image = createScanHarness();
  await image.send({ ...lookup, purpose: "image" });
  assert.equal(image.calls.grant.length, 0);
});

test("retrying or reopening a recovery is idempotent and never charges", async () => {
  const open = createScanHarness({
    admission: { status: "recovery", usage: { used: 1, reserved: 0, remaining: 2 } },
  });
  for (const body of [recover, recover, lookup, { ...begin, action: "complete", source: "provider" }]) {
    const response = await open.send(body);
    assert.equal(response.status, 200);
  }
  assert.equal(open.calls.finalize.length, 0, "a recovery is never finalised as a scan");
  assert.equal(open.calls.grant.length, 0, "an open recovery isn't granted twice");
  assert.equal(open.calls.providers.length, 0, "open recovery must not trigger additional provider calls");
  // Leaving the flow releases it like any held scan.
  const released = await open.send({ action: "release", operationId: OPERATION });
  assert.equal(released.json.status, "released");
});

test("Premium scans need no recovery", async () => {
  const premium = createScanHarness({ tier: { ok: true, tier: "premium" }, admission: { status: "not_recorded" } });
  assert.equal((await premium.send(recover)).json.status, "unmetered");
  assert.equal(premium.calls.grant.length, 0);
});

/* ---------- The monthly limit for adding products ---------- */
const LIMIT_REACHED = {
  status: "recovery_limit",
  // The database released the held scan: the allowance is as before the scan.
  recoveries: { limit: 10, used: 10, remaining: 0, resetsAt: "2027-01-01T00:00:00+00:00" },
  usage: { limit: 3, used: 1, reserved: 0, remaining: 2, resetsAt: "2027-01-01T00:00:00+00:00" },
};

test("at the monthly limit a confirmed miss reports the server's allowance and is never charged", async () => {
  for (const [body, providers] of [
    [lookup, { status: "not_found", attempts: [] }],
    [lookup, { status: "found", provider: "go_upc", product: { productName: "X", ingredientsText: "" } }],
    [recover, { status: "not_found", attempts: [] }],
  ]) {
    const capped = createScanHarness({ grantResult: LIMIT_REACHED, providers });
    const response = await capped.send(body);
    assert.equal(response.status, 200);
    assert.equal(body.action === "recover" ? response.json.status : response.json.recovery, "recovery_limit");
    assert.deepEqual(response.json.recoveries, LIMIT_REACHED.recoveries);
    // The usage shown is the allowance unchanged by this failed scan.
    assert.deepEqual(response.json.usage, LIMIT_REACHED.usage);
    assert.equal(capped.calls.finalize.length, 0, "the failed scan is not finalised");
  }
});

test("an operation closed by the limit refuses lookups and photos without charging or paywalling", async () => {
  const closed = createScanHarness({
    admission: {
      status: "recovery_limit",
      recoveries: LIMIT_REACHED.recoveries,
      usage: LIMIT_REACHED.usage,
    },
  });
  for (const body of [lookup, recover, { ...begin, action: "complete", source: "dsld" }]) {
    const response = await closed.send(body);
    assert.equal(response.status, 429);
    assert.equal(response.json.code, "scan_recovery_limit");
    assert.deepEqual(response.json.recoveries, LIMIT_REACHED.recoveries);
    assert.equal(response.json.usage.remaining, 2);
  }
  assert.equal(closed.calls.finalize.length, 0);
  assert.equal(closed.calls.providers.length, 0);
  // The photo function uses the same mapping: a refusal, never a paywall.
  const photo = interpretScanAdmission({ status: "recovery_limit", recoveries: LIMIT_REACHED.recoveries });
  assert.equal(photo.action, "reject");
  assert.equal(photo.status, 429);
  assert.notEqual(photo.body.code, "scan_quota_exceeded");
  assert.match(photo.body.error, /didn't use one of your free scans/u);
});

test("a failed grant during lookup doesn't fail the lookup", async () => {
  const flaky = createScanHarness({ grantResult: new Error("db down") });
  const response = await flaky.send(lookup);
  assert.equal(response.status, 200);
  assert.equal(response.json.status, "not_found");
  assert.equal(response.json.recovery, undefined);
});

test("recovery admissions proceed unmetered; exhausted attempts never look like a used scan", () => {
  assert.deepEqual(interpretScanAdmission({ status: "recovery" }), {
    action: "proceed",
    metered: false,
    recovery: true,
  });
  assert.equal(interpretRecoveryAttempt({ status: "recovery" }).action, "proceed");
  const exhausted = interpretRecoveryAttempt({ status: "recovery_exhausted" });
  assert.equal(exhausted.status, 429);
  assert.equal(exhausted.body.code, "scan_recovery_exhausted");
  assert.notEqual(exhausted.body.code, "scan_quota_exceeded");
  assert.equal(interpretRecoveryAttempt({ status: "operation_closed" }).body.code, "operation_closed");
  assert.ok(SCAN_RECOVERY_MAX_ATTEMPTS >= 3);
  assert.ok(SCAN_RECOVERY_MONTHLY_LIMIT >= 3);
});

test("photos past the monthly limit are refused like the limit itself: allowance shown, nothing charged", () => {
  const refused = interpretRecoveryAttempt({ status: "recovery_limit", recoveries: LIMIT_REACHED.recoveries });
  assert.equal(refused.action, "reject");
  assert.equal(refused.status, 429);
  assert.equal(refused.body.code, "scan_recovery_limit");
  assert.deepEqual(refused.body.recoveries, LIMIT_REACHED.recoveries);
  // No scan allowance is invented: the database didn't send one here.
  assert.equal(refused.body.usage, null);
});

test("the server sends the monthly limit with the photo attempt, the point where a recovery is used", () => {
  const access = readFileSync(new URL("../../supabase/functions/_shared/access.ts", import.meta.url), "utf8");
  const body = access.match(/export function recordScanRecoveryAttempt\([\s\S]*?\n\}\n/u)?.[0];
  assert.match(body, /p_monthly_limit: SCAN_RECOVERY_MONTHLY_LIMIT/u);
});

test("photo-assisted addition counts a recovery attempt before any OCR and is never finalised", () => {
  const photos = readFileSync(
    new URL("../../supabase/functions/scan-supplement-photos/index.ts", import.meta.url),
    "utf8"
  );
  const attemptIndex = photos.indexOf("await recordScanRecoveryAttempt(adminSupabase");
  const ocrIndex = photos.indexOf("await tryFetchAzureIngredientPanelOcr(");
  assert.ok(attemptIndex > 0 && attemptIndex < ocrIndex);
  // Only metered (reserved) scans are finalised; a recovery admission isn't.
  assert.match(photos, /meteredScan =\s*scanAdmission\.action === "proceed" && scanAdmission\.metered === true;/u);
  assert.match(photos, /if \(meteredScan\) \{\s*const finalized = await finalizeMonthlyUsage/u);
});

test("the app asks for the recovery and waits for it before sending photos", () => {
  const store = readFileSync(new URL("../../features/scanner/store.js", import.meta.url), "utf8");
  const waitIndex = store.indexOf("await requestScanRecovery({\n        operationId: currentState.scanOperationId");
  const sendIndex = store.indexOf("const extraction = await scanSupplementPhotos(");
  assert.ok(waitIndex > 0 && waitIndex < sendIndex);
  const api = readFileSync(new URL("../../src/data/scanBarcodeApi.js", import.meta.url), "utf8");
  assert.match(api, /action: "recover"/u);
  assert.doesNotMatch(api, /skipAllowance|free: true/u);
});

/* ---------- server-side catalogue saves (Phase 0) ---------- */
const providerHit = {
  status: "found",
  provider: "go_upc",
  product: { productName: "Magnesium 200", brand: "Example", ingredientsText: "Magnesium 200 mg" },
};

test("a provider hit is saved from the server's own copy and the record is returned", async () => {
  const saved = { productId: "prod-1", displayName: "Example Magnesium 200", verificationStatus: "go_upc_unverified" };
  const { calls, send } = createScanHarness({ providers: providerHit, persist: saved });
  const { status, json } = await send(lookup);
  assert.equal(status, 200);
  assert.equal(json.status, "found");
  assert.deepEqual(json.persisted, saved);
  assert.equal(calls.persist.length, 1);
  assert.equal(calls.persist[0].userId, USER);
  assert.equal(calls.persist[0].provider, "go_upc");
  assert.equal(calls.persist[0].product, providerHit.product, "the provider's product, not anything from the app");
  assert.equal(calls.finalize.length, 1, "the scan is still finalised as before");
});

test("a failed or empty server save never affects the scan", async () => {
  for (const persist of [new Error("persist down"), null, { persisted: false, code: "x" }]) {
    const { send } = createScanHarness({ providers: providerHit, persist });
    const { status, json } = await send(lookup);
    assert.equal(status, 200);
    assert.equal(json.status, "found");
    assert.equal("persisted" in json, false);
  }
});

test("image lookups and misses don't save anything", async () => {
  const image = createScanHarness({ providers: providerHit, persist: { productId: "p" } });
  await image.send({ ...lookup, purpose: "image" });
  assert.equal(image.calls.persist.length, 0);
  const miss = createScanHarness({ persist: { productId: "p" } });
  await miss.send(lookup);
  assert.equal(miss.calls.persist.length, 0);
});
