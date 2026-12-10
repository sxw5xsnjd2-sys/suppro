import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function loadPolicyModule() {
  const source = readFileSync(
    new URL("../../supabase/functions/_shared/stacks-discovery-policy.js", import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  return new Function(
    `${transformed}
return {
  createStacksDiscoveryHandler,
  getStacksDiscoveryQuotaPolicyKey,
  requiresPremium,
  STACKS_REPORT_REASONS,
  toPublicProfile,
  toSearchResults,
  validateStacksDiscoveryRequest,
};`
  )();
}

function loadQuotaPolicyModule() {
  const source = readFileSync(
    new URL("../../supabase/functions/_shared/quota-policy.js", import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  return new Function(`${transformed}\nreturn { getEdgeFunctionQuotaPolicy };`)();
}

const policy = loadPolicyModule();
const silentLogger = { error() {}, warn() {} };
const VIEWER = "a0000000-0000-4000-8000-000000000003";
const OTHER = "a0000000-0000-4000-8000-000000000002";
const PUBLIC_ID = "b598f788-4091-4c7c-a978-f116310e2e4b";

function createHarness({
  auth = { ok: true, user: { id: VIEWER, is_anonymous: false } },
  premium = { ok: true },
  quota = { ok: true },
  rpcResult = [],
} = {}) {
  const calls = { auth: 0, premium: [], quota: [], rpc: [] };
  const handler = policy.createStacksDiscoveryHandler({
    authenticate: async () => {
      calls.auth += 1;
      if (auth instanceof Error) throw auth;
      return auth;
    },
    verifyPremium: async (userId) => {
      calls.premium.push(userId);
      if (premium instanceof Error) throw premium;
      return premium;
    },
    enforceQuota: async (policyKey, userId) => {
      calls.quota.push({ policyKey, userId });
      if (quota instanceof Error) throw quota;
      return quota;
    },
    callRpc: async (functionName, args) => {
      calls.rpc.push({ functionName, args });
      if (rpcResult instanceof Error) throw rpcResult;
      return typeof rpcResult === "function" ? rpcResult(functionName, args) : rpcResult;
    },
    logger: silentLogger,
  });
  const send = async (body, { method = "POST", authorization = "Bearer token" } = {}) => {
    const response = await handler(
      new Request("https://example.test/functions/v1/stacks-discovery", {
        method,
        headers: authorization ? { Authorization: authorization } : {},
        body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
      })
    );
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, json, headers: response.headers };
  };
  return { calls, send };
}

/* ---------- Access ---------- */
test("any signed-in member can search usernames; the verified user id is the viewer", async () => {
  const { calls, send } = createHarness({
    rpcResult: [{ public_id: PUBLIC_ID, username: "rhami", has_public_stack: true, user_id: OTHER }],
  });
  const response = await send({ action: "search", query: "RHA", p_viewer: OTHER, userId: OTHER });

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, {
    results: [{ publicId: PUBLIC_ID, username: "rhami", hasPublicStack: true, avatarUrl: null }],
  });
  assert.deepEqual(calls.premium, []);
  assert.deepEqual(calls.quota, [{ policyKey: "stacks-discovery", userId: VIEWER }]);
  assert.deepEqual(calls.rpc, [
    {
      functionName: "search_stacks_profiles",
      args: { p_viewer: VIEWER, p_query: "rha", p_limit: 20 },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(response.json), new RegExp(OTHER, "u"));
});

test("free members are refused the unmetered legacy profile action before any data is read", async () => {
  for (const action of [{ action: "profile", publicId: PUBLIC_ID }]) {
    const { calls, send } = createHarness({
      premium: {
        ok: false,
        status: 403,
        body: { error: "Active premium subscription required.", code: "premium_entitlement_required" },
      },
    });
    const response = await send(action);
    assert.equal(response.status, 403);
    assert.equal(response.json.code, "premium_entitlement_required");
    assert.deepEqual(calls.rpc, []);
    assert.deepEqual(calls.quota, []);
  }
});

test("RevenueCat failures deny access instead of failing open", async () => {
  for (const premium of [
    new Error("network down"),
    { ok: false, status: 502, body: { code: "revenuecat_entitlement_unavailable" } },
    { ok: false, status: 500, body: { error: "Missing REVENUECAT_SECRET_API_KEY secret." } },
    null,
  ]) {
    const { calls, send } = createHarness({ premium });
    const response = await send({ action: "profile", publicId: PUBLIC_ID });
    assert.equal(response.status, 503);
    assert.equal(response.json.code, "revenuecat_entitlement_unavailable");
    assert.deepEqual(calls.rpc, []);
  }
});

test("signed-out, anonymous and broken sessions are refused before Premium or data checks", async () => {
  for (const auth of [
    { ok: false, status: 401, body: { error: "Unauthorized" } },
    { ok: true, user: { id: VIEWER, is_anonymous: true } },
    { ok: true, user: {} },
    new Error("auth service down"),
  ]) {
    const { calls, send } = createHarness({ auth });
    const response = await send({ action: "search", query: "rhami" });
    assert.equal(response.status, 401);
    assert.deepEqual(calls.premium, []);
    assert.deepEqual(calls.rpc, []);
  }

  const { send } = createHarness({ auth: { ok: false, status: 401, body: { error: "Unauthorized" } } });
  assert.equal((await send({ action: "block", publicId: PUBLIC_ID }, { authorization: "" })).status, 401);
});

test("blocking, unblocking, reporting and the block list need a session but not Premium", async () => {
  for (const [body, functionName] of [
    [{ action: "block", publicId: PUBLIC_ID }, "block_stacks_profile"],
    [{ action: "unblock", publicId: PUBLIC_ID }, "unblock_stacks_profile"],
    [{ action: "report", publicId: PUBLIC_ID, reason: "spam" }, "report_stacks_profile"],
    [{ action: "list_blocks" }, "list_stacks_blocks"],
  ]) {
    const { calls, send } = createHarness({
      premium: { ok: false, status: 403, body: { code: "premium_entitlement_required" } },
      rpcResult: body.action === "list_blocks" ? [] : "blocked",
    });
    const response = await send(body);
    assert.equal(response.status, 200, functionName);
    assert.deepEqual(calls.premium, [], functionName);
    assert.equal(calls.quota[0].policyKey, "stacks-moderation");
    assert.equal(calls.rpc[0].functionName, functionName);
    assert.equal(calls.rpc[0].args.p_viewer, VIEWER);
  }
  assert.equal(policy.requiresPremium("search"), false);
  assert.equal(policy.requiresPremium("profile"), true);
  assert.equal(policy.requiresPremium("block"), false);
});

/* ---------- Rate limiting ---------- */
test("rate limits are enforced per action group and returned with Retry-After", async () => {
  const { calls, send } = createHarness({
    quota: {
      ok: false,
      status: 429,
      body: { error: "Too many searches.", code: "rate_limit_exceeded", retryAfterSeconds: 42 },
      headers: { "Retry-After": "42" },
    },
  });
  const response = await send({ action: "search", query: "rhami" });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "42");
  assert.equal(response.json.code, "rate_limit_exceeded");
  assert.deepEqual(calls.rpc, []);

  const failing = createHarness({ quota: new Error("db down") });
  assert.equal((await failing.send({ action: "search", query: "rhami" })).status, 500);
  assert.deepEqual(failing.calls.rpc, []);

  const { getEdgeFunctionQuotaPolicy } = loadQuotaPolicyModule();
  const discovery = getEdgeFunctionQuotaPolicy("stacks-discovery");
  const moderation = getEdgeFunctionQuotaPolicy("stacks-moderation");
  assert.equal(discovery.quotaKey, "stacks_discovery");
  assert.equal(moderation.quotaKey, "stacks_moderation");
  assert.ok(moderation.shortWindowLimit < discovery.shortWindowLimit);
  assert.ok(moderation.dailyLimit < discovery.dailyLimit);
  assert.equal(policy.getStacksDiscoveryQuotaPolicyKey("report"), "stacks-moderation");
});

/* ---------- Validation ---------- */
test("search queries are normalised and must be 2 to 20 username characters", () => {
  const validate = policy.validateStacksDiscoveryRequest;
  assert.deepEqual(validate({ action: "search", query: " @Rhami_ " }), {
    ok: true,
    action: "search",
    params: { query: "rhami_" },
  });
  assert.equal(validate({ action: "search", query: "ab" }).ok, true);
  for (const query of ["r", "", "a%", "a b", "a.b", "x".repeat(21), 42, null]) {
    assert.equal(validate({ action: "search", query }).ok, false, String(query));
  }
  for (const body of [null, [], "x", { action: "delete_everything" }, {}]) {
    assert.equal(validate(body).ok, false);
  }
});

test("profile, block and report requests need a valid public id, reason and bounded details", () => {
  const validate = policy.validateStacksDiscoveryRequest;
  assert.equal(validate({ action: "profile", publicId: PUBLIC_ID.toUpperCase() }).params.publicId, PUBLIC_ID);
  for (const publicId of ["", "rhami", "1 or 1=1", `${PUBLIC_ID}x`, null]) {
    assert.equal(validate({ action: "profile", publicId }).ok, false);
    assert.equal(validate({ action: "block", publicId }).ok, false);
  }
  assert.deepEqual(policy.STACKS_REPORT_REASONS, [
    "offensive_username",
    "offensive_supplement_name",
    "inappropriate_photo",
    "impersonation",
    "spam",
    "other",
  ]);
  assert.deepEqual(
    validate({ action: "report", publicId: PUBLIC_ID, reason: "offensive_username", details: "  rude  " }).params,
    { publicId: PUBLIC_ID, reason: "offensive_username", details: "rude" }
  );
  assert.equal(validate({ action: "report", publicId: PUBLIC_ID, reason: "hate" }).ok, false);
  assert.equal(validate({ action: "report", publicId: PUBLIC_ID, reason: "spam", details: "x".repeat(501) }).ok, false);
  assert.equal(validate({ action: "report", publicId: PUBLIC_ID, reason: "spam", details: { a: 1 } }).ok, false);
});

test("malformed and oversized bodies and other methods are refused", async () => {
  const { calls, send } = createHarness();
  assert.equal((await send("not json")).status, 400);
  assert.equal((await send({ action: "search", query: "x".repeat(5000) })).status, 413);
  assert.equal((await send(null, { method: "GET" })).status, 405);
  assert.equal((await send(null, { method: "OPTIONS" })).status, 200);
  assert.deepEqual(calls.rpc, []);
});

/* ---------- Response shaping ---------- */
test("profile responses carry only public fields, whatever the database returns", async () => {
  const { send } = createHarness({
    rpcResult: {
      public_id: PUBLIC_ID,
      username: "rhami",
      is_self: false,
      user_id: OTHER,
      name: "Real Name",
      created_at: "2026-11-01",
      stack: {
        updated_at: "2026-11-15T08:00:00Z",
        items: [
          {
            type: "supplement_product",
            id: "c0000000-0000-4000-8000-00000000000c",
            name: "Magnesium Glycinate 400",
            brand: "Acme Labs",
            image_url: "https://img.test/thumb.png",
            evidence_score: 71.6,
            dose: "400 mg",
            time: "08:00",
            takenTimesByDate: { "2026-11-14": "08:00" },
          },
          { type: "custom", id: null, name: "Morning tea", image_url: "http://insecure.test/x.png" },
          { type: "dose_log", name: "nope" },
          "nope",
        ],
      },
    },
  });
  const response = await send({ action: "profile", publicId: PUBLIC_ID });

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, {
    profile: {
      publicId: PUBLIC_ID,
      username: "rhami",
      isSelf: false,
      avatarUrl: null,
      stack: {
        items: [
          {
            type: "supplement_product",
            id: "c0000000-0000-4000-8000-00000000000c",
            name: "Magnesium Glycinate 400",
            brand: "Acme Labs",
            imageUrl: "https://img.test/thumb.png",
            evidenceScore: 72,
          },
          { type: "custom", id: null, name: "Morning tea", brand: null, imageUrl: null, evidenceScore: null },
        ],
      },
    },
  });
  assert.doesNotMatch(JSON.stringify(response.json), /Real Name|400 mg|08:00|updated_at|created_at|user_id/u);
});

test("private, blocked and missing profiles all look the same", async () => {
  const { send } = createHarness({ rpcResult: null });
  assert.deepEqual((await send({ action: "profile", publicId: PUBLIC_ID })).json, { profile: null });
  assert.equal(policy.toPublicProfile({ public_id: PUBLIC_ID, username: "x", stack: null }).stack, null);
  assert.equal(policy.toPublicProfile({ username: "x" }), null);
  assert.deepEqual(
    policy.toSearchResults([
      { public_id: "not-a-uuid", username: "x" },
      { public_id: PUBLIC_ID, username: "" },
      ...Array.from({ length: 30 }, () => ({ public_id: PUBLIC_ID, username: "many" })),
    ]).length,
    20
  );
});

test("database errors return a generic message", async () => {
  const { send } = createHarness({
    rpcResult: Object.assign(new Error('relation "public.public_profile_blocks" secret detail'), { code: "42P01" }),
  });
  const response = await send({ action: "search", query: "rhami" });
  assert.equal(response.status, 500);
  assert.doesNotMatch(JSON.stringify(response.json), /relation|secret|42P01/u);
});

/* ---------- RevenueCat entitlement rules (shared with existing Premium features) ---------- */
const canLoadTypeScript = Boolean(process.features?.typescript);

test(
  "the shared RevenueCat check honours expiry, grace periods, lifetime access and outages",
  { skip: !canLoadTypeScript && "this Node version cannot load TypeScript" },
  async () => {
    const env = { REVENUECAT_SECRET_API_KEY: "sk_test", EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID: "Suppro Premium" };
    globalThis.Deno = { env: { get: (key) => env[key] } };
    let nextResponse = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      assert.match(String(url), /\/subscribers\/a0000000-0000-4000-8000-000000000003$/u);
      assert.equal(init.headers.Authorization, "Bearer sk_test");
      if (nextResponse instanceof Error) throw nextResponse;
      return nextResponse;
    };
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
      const { assertActiveRevenueCatEntitlement } = await import(
        new URL("../../supabase/functions/_shared/revenuecat.ts", import.meta.url).href
      );
      const check = () => assertActiveRevenueCatEntitlement({ userId: VIEWER });
      const respondWith = (entitlements) => {
        nextResponse = {
          ok: true,
          json: async () => ({ subscriber: { entitlements } }),
          text: async () => "",
        };
      };
      const day = 24 * 60 * 60 * 1000;
      const iso = (offset) => new Date(Date.now() + offset).toISOString();

      respondWith({ "Suppro Premium": { expires_date: iso(day) } });
      assert.equal((await check()).ok, true, "active subscription");

      respondWith({ "Suppro Premium": { expires_date: iso(-day) } });
      assert.equal((await check()).status, 403, "expired or cancelled at period end");

      respondWith({ "Suppro Premium": { expires_date: iso(-day), grace_period_expires_date: iso(day) } });
      assert.equal((await check()).ok, true, "billing grace period");

      respondWith({ "Suppro Premium": { expires_date: iso(-2 * day), grace_period_expires_date: iso(-day) } });
      assert.equal((await check()).status, 403, "grace period over");

      respondWith({ "Suppro Premium": { expires_date: null } });
      assert.equal((await check()).ok, true, "lifetime purchase");

      respondWith({ "Other Entitlement": { expires_date: iso(day) } });
      assert.equal((await check()).body.code, "premium_entitlement_required", "no SUPPRO entitlement");

      // A refund ends the entitlement: RevenueCat reports the refund time as the expiry.
      respondWith({ "Suppro Premium": { expires_date: iso(-60 * 1000) } });
      assert.equal((await check()).status, 403, "refunded");

      nextResponse = { ok: false, status: 500, text: async () => "boom" };
      assert.equal((await check()).status, 502, "RevenueCat outage");

      nextResponse = new Error("offline");
      await assert.rejects(check(), "network errors propagate so callers fail closed");

      env.REVENUECAT_SECRET_API_KEY = "";
      assert.equal((await check()).status, 500, "missing secret");
    } finally {
      globalThis.fetch = originalFetch;
      console.error = originalConsoleError;
      delete globalThis.Deno;
    }
  }
);
