// NIH DSLD safeguards: the lookup's request discipline (fewer searches, at
// most three in flight, stop on the first failure, throttling and Retry-After,
// admission before each phase, the deadline) and the shared guard (budget,
// circuit breaker, per-account budget, coalescing). Mocked NIH only.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DSLD_MAX_CANDIDATE_LABELS,
  DSLD_SERVER_CONCURRENCY,
  dsldSearchQueries,
  lookupDsldScanMatch,
  parseRetryAfterSeconds,
  runWithConcurrency,
} from "../../supabase/functions/_shared/dsld-scan-match.js";
import {
  DSLD_GUARD_API,
  createDsldGuard,
  createGuardedLabelFetcher,
  createInflightCoalescer,
  dsldBucketLimit,
  readDsldGuardConfig,
} from "../../supabase/functions/_shared/dsld-guard.js";
import { resolveBarcodeFromProviders } from "../../supabase/functions/_shared/barcode-providers.js";

const UPC_A = "012345678905";
const EAN_13 = "0012345678905";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function label(id, upcSku, { offMarket = 0, rows = true, servings = true, name = `Label ${id}` } = {}) {
  return {
    id,
    fullName: name,
    brandName: "Brand",
    upcSku,
    offMarket,
    servingSizes: servings ? [{ minQuantity: 1, unit: "Capsule(s)" }] : [],
    ingredientRows: rows ? [{ name: "Zinc", category: "mineral", quantity: [{ quantity: 15, unit: "mg" }] }] : [],
  };
}

// A mocked NIH API that records concurrency. hits: query -> label ids.
// respond(url) may return { status, headers } to fail a request.
function nih({ hits = {}, labels = {}, respond = () => null, latencyMs = 5 } = {}) {
  const requests = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = async (url, init) => {
    requests.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, latencyMs);
        init?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
      });
      const failure = respond(url);
      if (failure) {
        return {
          ok: false,
          status: failure.status,
          headers: new Headers(failure.headers ?? {}),
          body: { cancel: async () => {} },
          json: async () => ({}),
        };
      }
      if (url.includes("/label/")) {
        const id = url.split("/label/")[1];
        return { ok: true, status: 200, headers: new Headers(), json: async () => labels[id] };
      }
      const q = new URL(url).searchParams.get("q");
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hits: (hits[q] ?? []).map((id) => ({ _id: id })) }) };
    } finally {
      inFlight -= 1;
    }
  };
  return { fetchImpl, requests, get maxInFlight() { return maxInFlight; } };
}

const searches = (requests) => requests.filter((url) => url.includes("search-filter"));
const labelFetches = (requests) => requests.filter((url) => url.includes("/label/"));

/* ---------- Fewer requests, same answers ---------- */

test("one search per barcode spelling: UPC-A 4 (was 7), EAN-13 2 (was 4), EAN-8 1 (was 2)", () => {
  assert.deepEqual(dsldSearchQueries(UPC_A, "upc_a"), [
    "012345678905", "\"0 12345 67890 5\"", "0012345678905", "00012345678905",
  ]);
  assert.equal(dsldSearchQueries("5012345678900", "ean13").length, 2);
  assert.equal(dsldSearchQueries("12345670", "ean8").length, 1);
  for (const query of dsldSearchQueries(UPC_A, "upc_a")) {
    assert.ok(!/^"\d+"$/.test(query), "no quoted copy of an unspaced code");
  }
});

test("dropping the quoted duplicates keeps the same candidates and the same label (NIH answers them identically)", async () => {
  // The former query list: every unspaced code was also sent quoted, and NIH
  // returned the same hits for both (verified against the live API).
  const hits = {
    "012345678905": ["11", "22"],
    "\"0 12345 67890 5\"": ["22", "33"],
    "0012345678905": [],
    "00012345678905": ["44"],
  };
  const labels = { 11: label(11, "0 12345 67890 5"), 22: label(22, "999"), 33: label(33, UPC_A), 44: label(44, "other") };
  const legacyHits = { ...hits };
  for (const [query, ids] of Object.entries(hits)) if (!query.startsWith("\"")) legacyHits[`"${query}"`] = ids;
  const legacyQueries = ["012345678905", "\"012345678905\"", "\"0 12345 67890 5\"", "0012345678905", "\"0012345678905\"", "00012345678905", "\"00012345678905\""];
  const legacyIds = [];
  for (const q of legacyQueries) for (const id of legacyHits[q] ?? []) if (!legacyIds.includes(id)) legacyIds.push(id);
  const after = nih({ hits, labels });
  const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: after.fetchImpl, parallel: true });
  assert.deepEqual(labelFetches(after.requests).map((u) => u.split("/label/")[1]), legacyIds.slice(0, DSLD_MAX_CANDIDATE_LABELS),
    "the same candidate labels, in the same order");
  assert.equal(searches(after.requests).length, 4);
  assert.equal(result.dsldMatch.dsld_id, 11, "the first exact barcode match ranks first, as before");
});

test("reformulations and other strengths: every candidate is fetched and the most complete exact match wins", async () => {
  // Three labels share the barcode: an off-market old formula first, a
  // label without serving sizes, then the current on-market label.
  const hits = { [EAN_13]: ["1", "2", "3"], "012345678905": ["4"] };
  const labels = {
    1: label(1, UPC_A, { offMarket: 1, name: "Zinc 15 mg (old formula)" }),
    2: label(2, UPC_A, { servings: false, name: "Zinc 30 mg" }),
    3: label(3, UPC_A, { name: "Zinc 15 mg" }),
    4: label(4, "another product"),
  };
  const sequential = await lookupDsldScanMatch({ barcode: EAN_13, barcodeType: "ean13", fetchImpl: nih({ hits, labels }).fetchImpl });
  const api = nih({ hits, labels });
  const server = await lookupDsldScanMatch({ barcode: EAN_13, barcodeType: "ean13", fetchImpl: api.fetchImpl, parallel: true });
  assert.equal(labelFetches(api.requests).length, 4, "no early stop after the first exact match");
  assert.equal(server.dsldMatch.dsld_id, 3, "the on-market label with serving sizes outranks the others");
  assert.deepEqual(server.dsldMatch, sequential.dsldMatch, "server and app pick the same label");
});

test("at most three NIH requests are in flight, for searches and labels", async () => {
  const ids = ["1", "2", "3", "4", "5", "6", "7"];
  const labels = Object.fromEntries(ids.map((id) => [id, label(Number(id), id === "6" ? UPC_A : "x")]));
  const api = nih({ hits: { "012345678905": ids }, labels, latencyMs: 15 });
  const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true, timeoutMs: 4000 });
  assert.equal(DSLD_SERVER_CONCURRENCY, 3);
  assert.equal(api.maxInFlight, 3);
  assert.equal(labelFetches(api.requests).length, DSLD_MAX_CANDIDATE_LABELS);
  assert.equal(result.dsldMatch.dsld_id, 6);
  assert.equal(result.network.requests, api.requests.length);
});

test("the concurrency runner keeps order, the limit, and stops starting work after a failure", async () => {
  const started = [];
  let inFlight = 0;
  let max = 0;
  const tasks = Array.from({ length: 8 }, (_, i) => async () => {
    started.push(i);
    inFlight += 1;
    max = Math.max(max, inFlight);
    await delay(5);
    inFlight -= 1;
    if (i === 1) throw new Error("boom");
    return i;
  });
  let aborted = 0;
  await assert.rejects(runWithConcurrency(tasks, 3, () => { aborted += 1; }), /boom/);
  assert.ok(max <= 3);
  assert.ok(started.length <= 4, `no new task after the failure (started ${started.length})`);
  assert.equal(aborted, 1);
  assert.deepEqual(await runWithConcurrency([async () => "a", async () => "b"], 3), ["a", "b"]);
});

/* ---------- Failures, throttling and the deadline ---------- */

test("the first failed request stops the lookup: no further requests, reported as a failure, never a miss", async () => {
  const api = nih({ hits: { "012345678905": ["1"] }, respond: (url) => url.includes("00012345678905") ? { status: 502 } : null, latencyMs: 10 });
  const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true });
  assert.equal(result.lookupError, true);
  assert.equal(result.dsldMatch, null);
  assert.equal(result.network.failed, true);
  assert.equal(result.network.throttled, false);
  assert.equal(labelFetches(api.requests).length, 0, "no label is fetched once a search failed");
});

test("429 and 403 are throttling, with Retry-After in seconds or as a date", async () => {
  for (const [status, header, expected] of [[429, "120", 120], [403, null, null], [429, new Date(Date.now() + 90_000).toUTCString(), 90]]) {
    const api = nih({ respond: () => ({ status, headers: header ? { "retry-after": header } : {} }) });
    const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true });
    assert.equal(result.lookupError, true);
    assert.equal(result.network.throttled, true, String(status));
    if (expected === null) assert.equal(result.network.retryAfterSeconds, null);
    else assert.ok(Math.abs(result.network.retryAfterSeconds - expected) <= 2, `${status} ${header}`);
    assert.ok(api.requests.length <= DSLD_SERVER_CONCURRENCY, "nothing is sent after NIH throttles");
  }
  assert.equal(parseRetryAfterSeconds("  "), null);
  assert.equal(parseRetryAfterSeconds("nonsense"), null);
});

test("a withdrawn label (404) is not an outage for the circuit breaker", async () => {
  const api = nih({ hits: { "012345678905": ["1"] }, respond: (url) => url.includes("/label/") ? { status: 404 } : null });
  const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true });
  assert.equal(result.lookupError, true);
  assert.equal(result.network.rejected, true);
  assert.equal(result.network.failed, false);
});

test("the deadline's signal aborts requests in flight and is not counted as an NIH failure", async () => {
  const controller = new AbortController();
  const api = nih({ hits: { "012345678905": ["1"] }, latencyMs: 200 });
  setTimeout(() => controller.abort(), 20);
  const started = Date.now();
  const result = await lookupDsldScanMatch({ barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true, signal: controller.signal });
  assert.ok(Date.now() - started < 150);
  assert.equal(result.lookupError, true);
  assert.equal(result.network.aborted, true);
  assert.equal(result.network.failed, false);
});

/* ---------- Admission (budgets and the circuit breaker) ---------- */

test("admission is asked before each phase with the request count; a refusal sends nothing and is not a miss", async () => {
  const asked = [];
  const api = nih({ hits: { "012345678905": ["1", "2"] }, labels: { 1: label(1, UPC_A), 2: label(2, "x") } });
  const ok = await lookupDsldScanMatch({
    barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true,
    admitRequests: async (request) => { asked.push(request); return { allowed: true }; },
  });
  assert.deepEqual(asked, [{ phase: "search", requests: 4 }, { phase: "labels", requests: 2 }]);
  assert.equal(ok.dsldMatch.dsld_id, 1);

  for (const reason of ["circuit_open", "global_budget", "account_budget"]) {
    const refused = nih();
    const result = await lookupDsldScanMatch({
      barcode: UPC_A, barcodeType: "upc_a", fetchImpl: refused.fetchImpl, parallel: true,
      admitRequests: async () => ({ allowed: false, reason }),
    });
    assert.equal(refused.requests.length, 0, reason);
    assert.equal(result.lookupError, true);
    assert.equal(result.skipped, reason);
    assert.equal(result.dsldMatch, null);
  }
});

test("a refusal before the labels keeps the searches' count; a broken guard skips NIH", async () => {
  const api = nih({ hits: { "012345678905": ["1"] }, labels: { 1: label(1, UPC_A) } });
  const result = await lookupDsldScanMatch({
    barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true,
    admitRequests: async ({ phase }) => ({ allowed: phase === "search", reason: "global_budget" }),
  });
  assert.equal(result.skipped, "global_budget");
  assert.equal(result.network.requests, 4);
  assert.equal(labelFetches(api.requests).length, 0);

  const broken = nih();
  const failed = await lookupDsldScanMatch({
    barcode: UPC_A, barcodeType: "upc_a", fetchImpl: broken.fetchImpl, parallel: true,
    admitRequests: async () => { throw new Error("db down"); },
  });
  assert.equal(failed.skipped, "guard_unavailable");
  assert.equal(broken.requests.length, 0);
});

test("a DSLD cache hit never asks for admission or NIH", async () => {
  let asked = 0;
  const api = nih();
  const result = await lookupDsldScanMatch({
    barcode: UPC_A, barcodeType: "upc_a", fetchImpl: api.fetchImpl, parallel: true,
    readCache: async () => ({ dsld_id: 7, confidence: "high", source: "dsld" }),
    admitRequests: async () => { asked += 1; return { allowed: true }; },
  });
  assert.equal(result.cacheHit, true);
  assert.equal(asked, 0);
  assert.equal(api.requests.length, 0);
});

/* ---------- The shared guard ---------- */

// An in-memory stand-in for the two RPCs with the migration's rules, so the
// guard's handling can be checked without Postgres (pgTAP covers the SQL).
function guardDatabase({ nowMs }) {
  const state = { openUntil: 0, failures: 0, bucket: null, used: 0 };
  const calls = [];
  async function rpc(name, args) {
    calls.push({ name, args });
    assert.equal(args.p_api, DSLD_GUARD_API);
    const now = nowMs();
    if (name === "reserve_external_api_requests") {
      if (state.openUntil > now) {
        return { data: { allowed: false, reason: "circuit_open", retry_after_seconds: Math.ceil((state.openUntil - now) / 1000), consecutive_failures: state.failures }, error: null };
      }
      const bucket = Math.floor(now / 1000 / args.p_bucket_seconds);
      if (bucket !== state.bucket) { state.bucket = bucket; state.used = 0; }
      if (state.used + args.p_requests > args.p_bucket_limit) {
        return { data: { allowed: false, reason: "budget_exhausted", retry_after_seconds: 60, consecutive_failures: state.failures }, error: null };
      }
      state.used += args.p_requests;
      return { data: { allowed: true, reason: "ok", retry_after_seconds: null, consecutive_failures: state.failures }, error: null };
    }
    if (args.p_outcome === "throttled") {
      const rest = Math.min(3600, Math.max(30, args.p_retry_after_seconds ?? 600));
      state.openUntil = Math.max(state.openUntil, now + rest * 1000);
      state.failures = 0;
    } else if (args.p_outcome === "failed") {
      state.failures += 1;
      if (state.failures >= args.p_failure_threshold) {
        state.openUntil = Math.max(state.openUntil, now + args.p_failure_cooldown_seconds * 1000);
        state.failures = 0;
      }
    } else {
      state.failures = 0;
    }
    return { data: { open_until: state.openUntil ? new Date(state.openUntil).toISOString() : null, consecutive_failures: state.failures }, error: null };
  }
  return { rpc, calls, state };
}

const quiet = { warn() {}, error() {} };

test("configuration: 700 an hour by default, never above NIH's 1,000, in 10-minute buckets of 116", () => {
  const defaults = readDsldGuardConfig(() => undefined);
  assert.equal(defaults.globalHourlyLimit, 700);
  assert.equal(defaults.accountHourlyLimit, 30);
  assert.equal(dsldBucketLimit(defaults), 116);
  assert.ok(dsldBucketLimit(defaults) * 7 < 1000, "even back-to-back full buckets stay under NIH's hourly limit");
  const env = { SCAN_DSLD_GLOBAL_HOURLY_LIMIT: "5000", SCAN_DSLD_ACCOUNT_HOURLY_LIMIT: "12" };
  const custom = readDsldGuardConfig((name) => env[name]);
  assert.equal(custom.globalHourlyLimit, 1000);
  assert.equal(custom.accountHourlyLimit, 12);
  assert.equal(readDsldGuardConfig((name) => ({ SCAN_DSLD_ACCOUNT_HOURLY_LIMIT: "-3" })[name]).accountHourlyLimit, 30);
});

test("the shared budget refuses once the bucket is full and admits again in the next bucket", async () => {
  let now = 1_000_000;
  const db = guardDatabase({ nowMs: () => now });
  const guard = createDsldGuard({ rpc: db.rpc, config: readDsldGuardConfig(), nowMs: () => now, logger: quiet });
  const admit = guard.admitter("member-a");
  let admitted = 0;
  for (let i = 0; i < 40; i += 1) {
    const decision = await admit({ phase: "search", requests: 4 });
    if (decision.allowed) admitted += 1;
    else assert.equal(decision.reason, "global_budget");
  }
  assert.equal(admitted, Math.floor(116 / 4));
  now += 600_000;
  assert.equal((await admit({ phase: "search", requests: 4 })).allowed, true);
});

test("the member's hourly NIH budget is spent once per uncached lookup, before any shared reservation", async () => {
  const db = guardDatabase({ nowMs: () => 0 });
  const spent = new Map();
  const guard = createDsldGuard({
    rpc: db.rpc,
    enforceAccountBudget: async (userId) => {
      spent.set(userId, (spent.get(userId) ?? 0) + 1);
      return { ok: spent.get(userId) <= 30 };
    },
    nowMs: () => 0,
    logger: quiet,
  });
  for (let i = 0; i < 30; i += 1) {
    assert.equal((await guard.admitter("heavy")({ phase: "search", requests: 1 })).allowed, true);
    assert.equal((await guard.admitter("heavy")({ phase: "labels", requests: 1 })).allowed, true);
  }
  const reservationsBefore = db.calls.length;
  assert.deepEqual(await guard.admitter("heavy")({ phase: "search", requests: 1 }), { allowed: false, reason: "account_budget" });
  assert.equal(db.calls.length, reservationsBefore, "a member over budget uses none of the shared budget");
  assert.equal((await guard.admitter("someone-else")({ phase: "search", requests: 1 })).allowed, true, "other members are unaffected");
  assert.equal(spent.get("heavy"), 31, "labels never spend the member's budget");
});

test("circuit breaker: NIH throttling opens it for Retry-After across instances, then closes", async () => {
  let now = 5_000_000;
  const db = guardDatabase({ nowMs: () => now });
  const instanceA = createDsldGuard({ rpc: db.rpc, nowMs: () => now, logger: quiet });
  const instanceB = createDsldGuard({ rpc: db.rpc, nowMs: () => now, logger: quiet });
  await instanceA.report({ requests: 3, throttled: true, retryAfterSeconds: 120 });
  assert.deepEqual(await instanceA.admitter("m")({ phase: "search", requests: 4 }), { allowed: false, reason: "circuit_open" });
  const callsBefore = db.calls.length;
  assert.deepEqual(await instanceA.admitter("m")({ phase: "search", requests: 4 }), { allowed: false, reason: "circuit_open" });
  assert.equal(db.calls.length, callsBefore, "the instance that saw it open skips the database");
  assert.deepEqual(await instanceB.admitter("m")({ phase: "search", requests: 4 }), { allowed: false, reason: "circuit_open" },
    "another instance learns it from the shared state");
  now += 121_000;
  assert.equal((await instanceB.admitter("m")({ phase: "search", requests: 4 })).allowed, true);
});

test("circuit breaker: no Retry-After rests NIH for 10 minutes; Retry-After is clamped to 30 s .. 1 h", async () => {
  for (const [retryAfter, restSeconds] of [[null, 600], [5, 30], [86_400, 3600]]) {
    let now = 0;
    const db = guardDatabase({ nowMs: () => now });
    const guard = createDsldGuard({ rpc: db.rpc, nowMs: () => now, logger: quiet });
    await guard.report({ requests: 1, throttled: true, retryAfterSeconds: retryAfter });
    assert.equal(db.state.openUntil, restSeconds * 1000, String(retryAfter));
  }
});

test("circuit breaker: three failed lookups in a row rest NIH; a success in between resets the count", async () => {
  let now = 0;
  const db = guardDatabase({ nowMs: () => now });
  const guard = createDsldGuard({ rpc: db.rpc, nowMs: () => now, logger: quiet });
  const admit = guard.admitter("m");
  await guard.report({ requests: 2, failed: true });
  await guard.report({ requests: 2, failed: true });
  assert.equal((await admit({ phase: "search", requests: 1 })).allowed, true);
  await guard.report({ requests: 4, failed: false });
  assert.equal(db.state.failures, 0, "a success resets the count");
  await guard.report({ requests: 2, failed: true });
  await guard.report({ requests: 2, failed: true });
  await guard.report({ requests: 2, failed: true });
  assert.equal((await admit({ phase: "search", requests: 1 })).reason, "circuit_open");
  now += 121_000;
  assert.equal((await admit({ phase: "search", requests: 1 })).allowed, true);
});

test("reports: aborted lookups and skipped lookups record nothing; a success records only after failures", async () => {
  const db = guardDatabase({ nowMs: () => 0 });
  const guard = createDsldGuard({ rpc: db.rpc, nowMs: () => 0, logger: quiet });
  await guard.report(null);
  await guard.report({ requests: 2, aborted: true, failed: false });
  await guard.report({ requests: 4, failed: false });
  assert.equal(db.calls.length, 0);
  const broken = createDsldGuard({ rpc: async () => { throw new Error("db down"); }, nowMs: () => 0, logger: quiet });
  await broken.report({ requests: 1, throttled: true });
  await assert.rejects(broken.admitter("m")({ phase: "labels", requests: 1 }));
});

test("identical lookups in flight share one NIH lookup, and nothing is kept afterwards", async () => {
  const coalesce = createInflightCoalescer();
  let runs = 0;
  const work = async () => { runs += 1; await delay(10); return { runs }; };
  const [a, b, c] = await Promise.all([coalesce("ean13:1", work), coalesce("ean13:1", work), coalesce("ean13:2", work)]);
  assert.equal(a, b);
  assert.equal(runs, 2);
  assert.notEqual(a, c);
  await coalesce("ean13:1", work);
  assert.equal(runs, 3, "a later lookup runs again: no result is cached");
  await assert.rejects(coalesce("x", async () => { throw new Error("nih down"); }));
  assert.equal((await coalesce("x", async () => "ok")), "ok", "a failure isn't kept either");
});

test("single label reads (cache-hit saves, member DSLD saves) stay inside the budget and report throttling", async () => {
  let now = 0;
  const db = guardDatabase({ nowMs: () => now });
  const guard = createDsldGuard({ rpc: db.rpc, nowMs: () => now, logger: quiet });
  const fetched = [];
  const fetchLabel = async ({ labelId, fetchImpl }) => {
    const response = await fetchImpl(`https://api.ods.od.nih.gov/dsld/v9/label/${labelId}`, {});
    return response.ok ? { id: labelId } : null;
  };
  const throttling = createGuardedLabelFetcher({
    guard,
    fetchLabel,
    fetchImpl: async (url) => { fetched.push(url); return { ok: false, status: 429, headers: new Headers({ "retry-after": "60" }) }; },
  });
  assert.equal(await throttling("42"), null);
  assert.equal(fetched.length, 1);
  assert.equal(await throttling("43"), null);
  assert.equal(fetched.length, 1, "no NIH request while the circuit is open");
  assert.equal(await createGuardedLabelFetcher({ guard: null, fetchLabel, fetchImpl: async () => assert.fail() })("1"), null);
});

/* ---------- Providers stop at the deadline ---------- */

test("providers: nothing is asked once the deadline has passed, and a cascade stops when it fires", async () => {
  const config = { order: ["go_upc", "ean_search", "open_food_facts"], goUpc: { apiKey: "k" }, eanSearch: { token: "t" } };
  const aborted = new AbortController();
  aborted.abort();
  const none = [];
  const skipped = await resolveBarcodeFromProviders({
    barcode: "5012345678900", barcodeType: "ean13", config,
    fetchImpl: async (url) => { none.push(url); return new Response("{}"); },
    signal: aborted.signal,
  });
  assert.equal(none.length, 0);
  assert.equal(skipped.status, "unavailable", "an unasked provider is never a definitive miss");

  const deadline = new AbortController();
  const asked = [];
  const pending = resolveBarcodeFromProviders({
    barcode: "5012345678900", barcodeType: "ean13", config,
    fetchImpl: (url, init) => {
      asked.push(url);
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    },
    signal: deadline.signal,
  });
  setTimeout(() => deadline.abort(), 20);
  const outcome = await pending;
  assert.equal(outcome.status, "unavailable");
  assert.equal(asked.length, 1, "the first provider's request was aborted and no other provider was asked");
});
