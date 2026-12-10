import assert from "node:assert/strict";
import test from "node:test";
import {
  createPremiumContentHandler,
  validatePremiumContentRequest,
} from "../../supabase/functions/_shared/premium-content-handler.js";
import { createStacksDiscoveryHandler } from "../../supabase/functions/_shared/stacks-discovery-policy.js";

const VIEWER = "a0000000-0000-4000-8000-000000000003";
const PUBLIC_ID = "b598f788-4091-4c7c-a978-f116310e2e4b";
const SESSION = "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f";
const silentLogger = { error() {}, warn() {} };

function post(handler, body) {
  return handler(
    new Request("https://example.test/functions/v1/x", {
      method: "POST",
      headers: { Authorization: "Bearer token" },
      body: JSON.stringify(body),
    })
  ).then(async (response) => ({ status: response.status, json: await response.json() }));
}

/* ---------- premium-content ---------- */
function premiumHarness(tier) {
  const queries = [];
  const handler = createPremiumContentHandler({
    authenticate: async () => ({ ok: true, user: { id: VIEWER } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async () => {
      if (tier instanceof Error) throw tier;
      return tier;
    },
    runQuery: async (action, params) => {
      queries.push({ action, params });
      return [{ id: "row" }];
    },
    logger: silentLogger,
  });
  return { queries, send: (body) => post(handler, body) };
}

test("free members get premium_required for every evidence and ranking action, with no data read", async () => {
  for (const body of [
    { action: "ranking_benefits" },
    { action: "benefit_ranking", benefitLabel: "Sleep" },
    { action: "supplement_evidence", supplementIds: ["11111111-1111-4111-8111-111111111111"] },
    { action: "benefit_label_scores", labels: ["Sleep"] },
    { action: "evidence_catalog" },
    {
      action: "product_benefit_rankings",
      args: { p_benefit_key: "sleep", p_calculation_version: "v1", p_limit: 25 },
    },
  ]) {
    const { queries, send } = premiumHarness({ ok: true, tier: "free" });
    const response = await send(body);
    assert.equal(response.status, 403, body.action);
    assert.equal(response.json.code, "premium_required");
    assert.deepEqual(queries, []);
  }
});

test("Premium members get the data; an entitlement outage is 503, not a paywall", async () => {
  const premium = premiumHarness({ ok: true, tier: "premium" });
  const response = await premium.send({ action: "benefit_ranking", benefitLabel: " Sleep " });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.data, [{ id: "row" }]);
  assert.deepEqual(premium.queries, [{ action: "benefit_ranking", params: { benefitLabel: "Sleep" } }]);

  const outage = premiumHarness(new Error("revenuecat down"));
  const unavailable = await outage.send({ action: "ranking_benefits" });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.json.code, "access_temporarily_unavailable");
});

test("premium-content only runs its fixed queries with bounded, typed parameters", () => {
  assert.equal(validatePremiumContentRequest({ action: "sql", query: "select 1" }).ok, false);
  assert.equal(validatePremiumContentRequest({ action: "supplement_evidence", supplementIds: [] }).ok, false);
  assert.equal(
    validatePremiumContentRequest({
      action: "supplement_evidence",
      supplementIds: Array.from({ length: 21 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`),
    }).ok,
    false
  );
  assert.equal(
    validatePremiumContentRequest({
      action: "product_benefit_rankings",
      args: { p_benefit_key: "sleep", p_calculation_version: "v1", p_limit: 500 },
    }).ok,
    false
  );
  assert.equal(
    validatePremiumContentRequest({
      action: "product_benefit_rankings",
      args: {
        p_benefit_key: "sleep",
        p_calculation_version: "v1",
        p_limit: 25,
        p_after_product_id: "'; drop table x; --",
      },
    }).ok,
    false
  );
});

/* ---------- Stack viewing (stacks-discovery) ---------- */
function stackHarness({ tier = { ok: true, tier: "free" }, rpcResult = null } = {}) {
  const calls = { rpc: [], tier: 0, premium: 0 };
  const handler = createStacksDiscoveryHandler({
    authenticate: async () => ({ ok: true, user: { id: VIEWER } }),
    verifyPremium: async () => {
      calls.premium += 1;
      return { ok: false, status: 403, body: { code: "premium_entitlement_required" } };
    },
    resolveTier: async () => {
      calls.tier += 1;
      if (tier instanceof Error) throw tier;
      return tier;
    },
    enforceQuota: async () => ({ ok: true }),
    callRpc: async (functionName, args) => {
      calls.rpc.push({ functionName, args });
      return typeof rpcResult === "function" ? rpcResult(functionName, args) : rpcResult;
    },
    logger: silentLogger,
  });
  return { calls, send: (body) => post(handler, body) };
}

const ITEMS = [{ type: "active_ingredient", id: "x", name: "Magnesium", evidence_score: 71 }];

test("previews are free, carry no Stack items and never open a viewing session", async () => {
  const { calls, send } = stackHarness({
    rpcResult: { public_id: PUBLIC_ID, username: "rhami", is_self: false, stack: { items: ITEMS } },
  });
  const response = await send({ action: "preview", publicId: PUBLIC_ID });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.preview, {
    publicId: PUBLIC_ID,
    username: "rhami",
    isSelf: false,
    avatarUrl: null,
    hasPublicStack: true,
    stackItemCount: 1,
  });
  assert.doesNotMatch(JSON.stringify(response.json), /Magnesium/);
  assert.deepEqual(calls.rpc.map((call) => call.functionName), ["get_stacks_profile"]);
  assert.equal(calls.tier, 0);
});

test("opening a Stack passes the verified tier and the viewing session to the metering function", async () => {
  const { calls, send } = stackHarness({
    rpcResult: {
      status: "ok",
      charged: true,
      sessionExpiresAt: "2026-11-28T12:15:00Z",
      usage: { limit: 1, used: 1, reserved: 0, resetsAt: "2026-12-01T00:00:00Z" },
      profile: { public_id: PUBLIC_ID, username: "rhami", is_self: false, stack: { items: ITEMS } },
    },
  });
  const response = await send({ action: "view_stack", publicId: PUBLIC_ID, sessionId: SESSION, isPremium: true });
  assert.equal(response.status, 200);
  assert.equal(response.json.status, "ok");
  assert.equal(response.json.charged, true);
  assert.equal(response.json.profile.stack.items[0].name, "Magnesium");
  assert.equal(response.json.usage.remaining, 0);
  assert.deepEqual(calls.rpc, [
    {
      functionName: "open_stack_view",
      args: {
        p_viewer: VIEWER,
        p_public_id: PUBLIC_ID,
        p_session_id: SESSION,
        p_is_premium: false,
        p_limit: 1,
        p_ttl_seconds: 900,
      },
    },
  ]);
});

test("a used allowance returns the paywall code with only a preview", async () => {
  const { send } = stackHarness({
    rpcResult: {
      status: "quota_exceeded",
      usage: { limit: 1, used: 1, reserved: 0, resetsAt: "2026-12-01T00:00:00Z" },
      profile: { public_id: PUBLIC_ID, username: "rhami", is_self: false },
    },
  });
  const response = await send({ action: "view_stack", publicId: PUBLIC_ID, sessionId: SESSION });
  assert.equal(response.status, 402);
  assert.equal(response.json.code, "stack_view_quota_exceeded");
  assert.equal(response.json.preview.username, "rhami");
  assert.equal(response.json.profile, undefined);
});

test("closed sessions, unavailable Stacks and empty Stacks are reported without contents", async () => {
  const closed = await stackHarness({ rpcResult: { status: "session_closed" } }).send({
    action: "view_stack",
    publicId: PUBLIC_ID,
    sessionId: SESSION,
  });
  assert.equal(closed.status, 409);
  assert.equal(closed.json.code, "stack_view_session_closed");

  const hidden = await stackHarness({ rpcResult: { status: "unavailable" } }).send({
    action: "view_stack",
    publicId: PUBLIC_ID,
    sessionId: SESSION,
  });
  assert.deepEqual(hidden.json, { status: "unavailable", profile: null });

  const empty = await stackHarness({
    rpcResult: {
      status: "preview_only",
      charged: false,
      profile: { public_id: PUBLIC_ID, username: "rhami", is_self: false },
    },
  }).send({ action: "view_stack", publicId: PUBLIC_ID, sessionId: SESSION });
  assert.equal(empty.json.status, "empty");
  assert.equal(empty.json.charged, false);
});

test("Premium viewers are flagged to the database; an outage never opens or charges", async () => {
  const premium = stackHarness({ tier: { ok: true, tier: "premium" }, rpcResult: { status: "unavailable" } });
  await premium.send({ action: "view_stack", publicId: PUBLIC_ID, sessionId: SESSION });
  assert.equal(premium.calls.rpc[0].args.p_is_premium, true);

  const outage = stackHarness({ tier: new Error("down") });
  const response = await outage.send({ action: "view_stack", publicId: PUBLIC_ID, sessionId: SESSION });
  assert.equal(response.status, 503);
  assert.equal(outage.calls.rpc.length, 0);
});

test("ending a viewing needs only the session id; view requests need both ids", async () => {
  const { calls, send } = stackHarness({ rpcResult: "ended" });
  const ended = await send({ action: "end_view", sessionId: SESSION });
  assert.equal(ended.status, 200);
  assert.deepEqual(calls.rpc[0], {
    functionName: "end_stack_view",
    args: { p_viewer: VIEWER, p_session_id: SESSION },
  });
  assert.equal((await send({ action: "view_stack", publicId: PUBLIC_ID })).status, 400);
  assert.equal((await send({ action: "end_view" })).status, 400);
});
