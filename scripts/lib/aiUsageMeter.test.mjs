// Phase 1 AI usage ledger: provider-reported usage, unknowns kept unknown,
// and recording that can never change, delay or fail the call it measures.
// TEST DATA: invented models, ids and token counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createAiUsageMeter,
  extractOpenAiUsage,
  USAGE_KINDS,
} from "../../supabase/functions/_shared/ai-usage.js";

const USER = "a0000000-0000-4000-8000-000000000001";
const GROUP = "9a000000-0000-4000-8000-000000000001";
const silentLogger = { warn() {}, log() {}, error() {} };

function harness({ response, error, record, context = { userId: USER, tier: "premium", requestGroupId: GROUP } } = {}) {
  const rows = [];
  const pending = [];
  const requests = [];
  let clock = 1000;
  const meter = createAiUsageMeter({
    record: record ?? (async (row) => { rows.push(row); }),
    waitUntil: (promise) => pending.push(promise),
    now: () => (clock += 120),
    fetchImpl: async (input, init) => {
      requests.push({ input, init });
      if (error) throw error;
      return typeof response === "function" ? response() : response;
    },
    context,
    logger: silentLogger,
  });
  const settle = async () => {
    // Background reads chain further writes; wait until nothing new appears.
    let seen = -1;
    while (seen !== pending.length) {
      seen = pending.length;
      await Promise.allSettled(pending);
    }
  };
  return { meter, rows, settle, requests };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const CHAT_BODY = {
  id: "chatcmpl-test",
  model: "test-model-2026-01-01",
  choices: [{ message: { role: "assistant", content: "PRIVATE ANSWER about my magnesium dose" } }],
  usage: {
    prompt_tokens: 6000,
    completion_tokens: 350,
    prompt_tokens_details: { cached_tokens: 2000 },
    completion_tokens_details: { reasoning_tokens: 0 },
  },
};

test("Chat Completions usage is read as the provider reported it", () => {
  assert.deepEqual(extractOpenAiUsage(CHAT_BODY), {
    model: "test-model-2026-01-01",
    inputTokens: 6000,
    cachedInputTokens: 2000,
    outputTokens: 350,
    reasoningTokens: 0,
    units: null,
    unitType: null,
    usageSource: "provider_reported",
  });
});

test("Responses API usage and web-search calls are read too", () => {
  const usage = extractOpenAiUsage({
    model: "test-model",
    output: [{ type: "web_search_call" }, { type: "web_search_call" }, { type: "message" }],
    usage: { input_tokens: 900, output_tokens: 120, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 64 } },
  });
  assert.equal(usage.inputTokens, 900);
  assert.equal(usage.cachedInputTokens, 0);
  assert.equal(usage.reasoningTokens, 64);
  assert.equal(usage.units, 2);
  assert.equal(usage.unitType, "web_search_call");
});

test("missing usage stays unknown, never zero", () => {
  const usage = extractOpenAiUsage({ model: "test-model", choices: [] });
  assert.equal(usage.inputTokens, null);
  assert.equal(usage.outputTokens, null);
  assert.equal(usage.cachedInputTokens, null);
  assert.equal(usage.usageSource, "not_reported");
  assert.equal(extractOpenAiUsage({ usage: { prompt_tokens: -1, completion_tokens: "9" } }).usageSource, "not_reported");
  assert.equal(extractOpenAiUsage({ model: "bad model name; drop table" }).model, null);
});

test("a metered call returns the provider's response untouched and records its usage", async () => {
  const { meter, rows, settle } = harness({ response: () => json(CHAT_BODY) });
  const response = await meter.fetch("https://api.openai.com/v1/chat/completions", { method: "POST", body: "{}" },
    { feature: "ai_chat", requestedModel: "test-model" });
  const body = await response.json();
  assert.equal(body.choices[0].message.content, "PRIVATE ANSWER about my magnesium dose", "the caller reads its own copy");
  await settle();
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { ...rows[0], latency_ms: undefined },
    {
      feature: "ai_chat",
      provider: "openai",
      requested_model: "test-model",
      model: "test-model-2026-01-01",
      status: "ok",
      http_status: 200,
      input_tokens: 6000,
      cached_input_tokens: 2000,
      output_tokens: 350,
      reasoning_tokens: 0,
      units: null,
      unit_type: null,
      usage_source: "provider_reported",
      latency_ms: undefined,
    }
  );
  assert.ok(rows[0].latency_ms > 0);
});

test("no prompt, message, answer or URL ever reaches the ledger", async () => {
  const { meter, rows, settle } = harness({ response: () => json(CHAT_BODY) });
  await meter.fetch("https://api.openai.com/v1/chat/completions?key=SECRET", {
    method: "POST",
    headers: { Authorization: "Bearer sk-SECRET" },
    body: JSON.stringify({ messages: [{ role: "user", content: "PRIVATE QUESTION: I take 400mg magnesium" }] }),
  }, { feature: "ai_chat", requestedModel: "test-model" });
  await settle();
  const stored = JSON.stringify(rows);
  for (const secret of ["PRIVATE", "magnesium", "SECRET", "sk-", "api.openai.com"]) {
    assert.equal(stored.includes(secret), false, `${secret} is not stored`);
  }
});

test("a refused request is recorded as failed with its status, and returned as before", async () => {
  const { meter, rows, settle } = harness({ response: () => json({ error: { message: "rate limited" } }, 429) });
  const response = await meter.fetch("https://api.openai.com/v1/chat/completions", {}, { feature: "home_summary", requestedModel: "test-model" });
  assert.equal(response.status, 429);
  await settle();
  assert.equal(rows[0].status, "http_error");
  assert.equal(rows[0].http_status, 429);
  assert.equal(rows[0].input_tokens, undefined, "no usage is invented");
  assert.equal(rows[0].usage_source, "not_reported");
});

test("a timeout is recorded as an unknown outcome and the error still reaches the caller", async () => {
  const timeout = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
  const { meter, rows, settle } = harness({ error: timeout });
  await assert.rejects(meter.fetch("https://api.openai.com/v1/responses", {}, { feature: "ingredient_research" }), /timed out/);
  await settle();
  assert.equal(rows[0].status, "timeout");
  const network = harness({ error: new TypeError("fetch failed") });
  await assert.rejects(network.meter.fetch("https://x.test", {}, { feature: "ai_chat" }), /fetch failed/);
  await network.settle();
  assert.equal(network.rows[0].status, "network_error");
});

test("an unreadable body is recorded as an invalid response without affecting the caller", async () => {
  const { meter, rows, settle } = harness({ response: () => new Response("not json", { status: 200 }) });
  const response = await meter.fetch("https://api.openai.com/v1/chat/completions", {}, { feature: "photo_extraction" });
  assert.equal(await response.text(), "not json");
  await settle();
  assert.equal(rows[0].status, "invalid_response");
});

test("Azure pages and SerpAPI searches are counted as one billable unit per successful request", async () => {
  const azure = harness({ response: () => new Response(null, { status: 202 }) });
  await azure.meter.fetch("https://azure.test/analyze", {}, { feature: "photo_ocr", kind: USAGE_KINDS.AZURE_PAGE, requestedModel: "prebuilt-layout" });
  await azure.settle();
  assert.deepEqual([azure.rows[0].provider, azure.rows[0].units, azure.rows[0].unit_type, azure.rows[0].usage_source],
    ["azure_document_intelligence", 1, "page", "request_count"]);
  const serp = harness({ response: () => json({ images_results: [] }) });
  await serp.meter.fetch("https://serpapi.test/search", {}, { feature: "product_image_search", kind: USAGE_KINDS.SERPAPI_SEARCH, requestedModel: "google_images" });
  await serp.settle();
  assert.deepEqual([serp.rows[0].provider, serp.rows[0].units, serp.rows[0].unit_type], ["serpapi", 1, "search"]);
});

test("a failing or hanging ledger never fails, delays or changes the call", async () => {
  const failing = harness({ response: () => json(CHAT_BODY), record: async () => { throw new Error("db down"); } });
  const response = await failing.meter.fetch("https://api.openai.com/v1/chat/completions", {}, { feature: "ai_chat" });
  assert.equal((await response.json()).usage.prompt_tokens, 6000);
  await failing.settle();

  const throwing = harness({ response: () => json(CHAT_BODY), record: () => { throw new Error("sync"); } });
  assert.equal((await throwing.meter.fetch("https://x.test", {}, { feature: "ai_chat" })).status, 200);
  await throwing.settle();

  const hanging = harness({ response: () => json(CHAT_BODY), record: () => new Promise(() => {}) });
  const result = await Promise.race([
    hanging.meter.fetch("https://x.test", {}, { feature: "ai_chat" }),
    new Promise((resolve) => setTimeout(() => resolve("timed out"), 500)),
  ]);
  assert.notEqual(result, "timed out");
});

test("each provider call is metered once: retries are separate requests, never double-counted", async () => {
  const { meter, rows, settle, requests } = harness({ response: () => json(CHAT_BODY) });
  await Promise.all([
    meter.fetch("https://x.test", {}, { feature: "ai_chat" }),
    meter.fetch("https://x.test", {}, { feature: "ai_chat" }),
  ]);
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(rows.length, 2, "one row per provider request");
  assert.doesNotMatch(JSON.stringify(rows), /user_id|user_tier|request_group_id/);
});

test("account metadata is always dropped and unknown features become other", async () => {
  const { meter, rows, settle } = harness({ response: () => json(CHAT_BODY), context: { userId: "someone@example.test", tier: "vip" } });
  await meter.fetch("https://x.test", {}, { feature: "made_up" });
  await settle();
  assert.equal(rows[0].user_id, undefined);
  assert.equal(rows[0].user_tier, undefined);
  assert.equal(rows[0].feature, "other");
});

test("every paid AI and search call site in the Edge Functions is metered", () => {
  const sites = {
    "supabase/functions/ai-supplement/index.ts": ['feature: "ai_chat"', 'feature: "home_summary"'],
    "supabase/functions/scan-supplement-photos/index.ts": ['feature: "photo_ocr"', 'feature: "photo_extraction"', 'feature: "photo_dose_verification"'],
    "supabase/functions/persist-go-upc-product/index.ts": ['feature: "product_enrichment"'],
    "supabase/functions/research-pending-supplements/index.ts": ['feature: "ingredient_research"'],
    "supabase/functions/enrich-product-image/index.ts": ['feature: "product_image_search"'],
  };
  // Not billed per request: Azure's result polling (billed per analysed page
  // at the metered POST) and the internal review-processor trigger.
  const unmeteredAllowed = { "supabase/functions/scan-supplement-photos/index.ts": 2 };
  for (const [file, features] of Object.entries(sites)) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    for (const feature of features) assert.ok(source.includes(feature), `${file} meters ${feature}`);
    // Bare fetch( calls left: only the free ones listed below.
    const bare = source.match(/(?<![.\w])fetch\(/g)?.length ?? 0;
    assert.equal(bare, unmeteredAllowed[file] ?? 0, `${file} has no unmetered paid call`);
  }
});
