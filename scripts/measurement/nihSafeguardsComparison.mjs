// NIH safeguards and the paid-provider budget, on vs off, under bursts,
// throttling, outages and slow providers. Offline and deterministic: the real
// scan-barcode handler, DSLD lookup and guard, with NIH, providers, the
// database and the quotas mocked (no network, no paid API).
//
//   node scripts/measurement/nihSafeguardsComparison.mjs [--json]
//
// "off" is the same code without the guard, budgets, coalescing or deadline
// (the Stage B release candidate before the safeguards also sent 3 more NIH
// searches per lookup and had no concurrency limit: see the per-scan table in
// stageBComparison.mjs and docs/measurement.md). Times are model times.
import { createScanBarcodeHandler } from "../../supabase/functions/_shared/scan-barcode-handler.js";
import { createMeasurementWriter } from "../../supabase/functions/_shared/aggregate-measurement.js";
import { lookupDsldScanMatch } from "../../supabase/functions/_shared/dsld-scan-match.js";
import { createDsldGuard, createInflightCoalescer, readDsldGuardConfig } from "../../supabase/functions/_shared/dsld-guard.js";
import { createFakeGuardDatabase, createFakeQuota } from "./fakeGuardDatabase.mjs";

const JSON_OUTPUT = process.argv.includes("--json");
const SCALE = 0.01; // real ms per model ms
const model = (ms) => ms * SCALE;
const sleep = (modelMs, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, model(modelMs));
  signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
});

const DSLD_BARCODE = "0012345678905";
const LABEL = {
  id: 4242, fullName: "NIH Zinc", brandName: "Brand", upcSku: "0 12345 67890 5", offMarket: 0,
  servingSizes: [{ minQuantity: 1, unit: "Capsule(s)" }],
  ingredientRows: [{ name: "Zinc", category: "mineral", quantity: [{ quantity: 15, unit: "mg" }] }],
};
const userId = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const operationId = (n) => `5ca70000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Distinct valid EAN-13 codes (check digit computed).
function ean13(n) {
  const body = `50${String(n).padStart(10, "0")}`;
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

function scenarioServer({ safeguards, nih = "miss", providers = "miss", startMs = Date.UTC(2026, 11, 14, 10, 0, 0) }) {
  const counts = { nih: 0, providerHttp: 0, charges: 0, outcomes: {} };
  let clock = startMs;
  const nowMs = () => clock;
  const guardDb = createFakeGuardDatabase({ nowMs });
  const config = readDsldGuardConfig();
  const guard = createDsldGuard({
    rpc: guardDb.rpc,
    enforceAccountBudget: createFakeQuota({ shortWindowSeconds: 3600, shortWindowLimit: config.accountHourlyLimit, dailyLimit: config.accountDailyLimit, nowMs }),
    config,
    nowMs,
    logger: { warn() {}, error() {} },
  });
  const providerBudget = createFakeQuota({ shortWindowSeconds: 600, shortWindowLimit: 30, dailyLimit: 200, nowMs });
  const coalesce = createInflightCoalescer();

  const nihFetch = async (url, init) => {
    counts.nih += 1;
    if (nih === "throttled") {
      await sleep(200);
      return new Response("{}", { status: 429, headers: { "retry-after": "600" } });
    }
    if (nih === "hang") {
      await sleep(60_000, init?.signal);
    }
    await sleep(260, init?.signal);
    if (url.includes("/label/")) return new Response(JSON.stringify(LABEL));
    const q = new URL(url).searchParams.get("q");
    return new Response(JSON.stringify({ hits: nih === "label" && q === DSLD_BARCODE ? [{ _id: String(LABEL.id) }] : [] }));
  };
  const lookupDsld = async ({ barcode, barcodeType, userId: member }) => {
    const run = async () => {
      const result = await lookupDsldScanMatch({
        barcode, barcodeType, fetchImpl: nihFetch, parallel: true, timeoutMs: model(4000),
        admitRequests: safeguards ? guard.admitter(member) : null,
        // "off": every request at once, as before the safeguards.
        concurrency: safeguards ? 3 : 20,
      });
      if (safeguards) await guard.report(result.network);
      return result;
    };
    return safeguards ? coalesce(`${barcodeType}:${barcode}`, run) : run();
  };
  const lookupProviders = async ({ signal }) => {
    const attempts = [];
    for (const provider of ["healthcare_api", "go_upc", "ean_search", "open_food_facts"]) {
      if (signal?.aborted) { attempts.push({ provider, status: "unavailable" }); continue; }
      counts.providerHttp += 1;
      try {
        // "slow": each provider times out twice (6 s + retry), as in barcode-providers.js.
        await sleep(providers === "slow" ? 12_300 : 350, signal);
        attempts.push({ provider, status: providers === "slow" ? "unavailable" : "not_found", durationMs: 350, requests: 1 });
      } catch {
        attempts.push({ provider, status: "unavailable" });
      }
    }
    return { status: attempts.some((a) => a.status === "unavailable") ? "unavailable" : "not_found", attempts };
  };
  const rows = [];
  const tasks = [];
  const measurementAdmin = {
    from() {
      const q = { select: () => q, eq: () => q, abortSignal: () => q, maybeSingle: async () => ({ data: { enabled: true }, error: null }) };
      return q;
    },
    rpc: (_name, args) => ({ abortSignal: async () => { rows.push(...args.p_rows); } }),
  };
  const operations = new Map();
  const handler = createScanBarcodeHandler({
    authenticate: async (header) => ({ ok: true, user: { id: header.replace("Bearer ", "") } }),
    enforceQuota: async () => ({ ok: true }),
    resolveTier: async () => ({ ok: true, tier: "free" }),
    admit: async ({ operationId: id }) => {
      const op = operations.get(id);
      if (op === "succeeded") return { status: "already_succeeded" };
      operations.set(id, "reserved");
      return { status: "reserved", usage: { used: 0, reserved: 1 } };
    },
    finalize: async ({ operationId: id }) => {
      if (operations.get(id) === "succeeded") return { status: "already_succeeded" };
      operations.set(id, "succeeded");
      counts.charges += 1;
      return { status: "succeeded" };
    },
    release: async () => ({ status: "released" }),
    grantRecovery: async () => ({ status: "recovery", recoveries: { limit: 10, used: 1, remaining: 9 } }),
    findCatalogProduct: async () => ({ found: false, hasIngredients: false }),
    findCatalogRows: async () => [],
    lookupDsld,
    fetchDsldLabel: async () => LABEL,
    persistDsldLabel: async () => ({ productId: "prod-dsld" }),
    persistProviderProduct: async () => null,
    loadProductQuality: async () => null,
    lookupProviders,
    ...(safeguards ? { admitProviderLookup: providerBudget, resolveDeadlineMs: model(25_000) } : { resolveDeadlineMs: 10 ** 9 }),
    measurement: createMeasurementWriter({ admin: measurementAdmin, enabled: "true", waitUntil: (p) => tasks.push(p) }),
    logger: { log() {}, warn() {}, error() {} },
  });
  async function scan({ member, barcode, op }) {
    const started = performance.now();
    const response = await handler(new Request("https://example.test/functions/v1/scan-barcode", {
      method: "POST",
      headers: { Authorization: `Bearer ${member}` },
      body: JSON.stringify({ action: "resolve", operationId: op, barcode, barcodeType: "ean13" }),
    }));
    const body = await response.json();
    const key = response.status === 200 ? body.status : `${response.status} ${body.code ?? ""}`.trim();
    counts.outcomes[key] = (counts.outcomes[key] ?? 0) + 1;
    return (performance.now() - started) / SCALE;
  }
  async function settle() {
    for (let i = 0; i < 5; i += 1) await Promise.all(tasks.splice(0));
    const resolution = {};
    for (const row of rows) if (row.metric === "resolution" && row.cohort === "all") resolution[row.bucket] = (resolution[row.bucket] ?? 0) + 1;
    counts.measured = resolution;
  }
  return { scan, settle, counts, advance: (ms) => { clock += ms; } };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor((sorted.length - 1) / 2)]);
};

const SCENARIOS = {
  // One scripted account scans 60 different unknown barcodes in 10 minutes.
  abusive_account_60_misses: async (server) => {
    const times = [];
    for (let i = 0; i < 60; i += 1) {
      times.push(await server.scan({ member: userId(1), barcode: ean13(i), op: operationId(i) }));
      server.advance(10_000);
    }
    return times;
  },
  // A legitimate cupboard session: 15 new products in 10 minutes.
  member_cupboard_15_new: async (server) => {
    const times = [];
    for (let i = 0; i < 15; i += 1) {
      times.push(await server.scan({ member: userId(2), barcode: ean13(1000 + i), op: operationId(1000 + i) }));
      server.advance(40_000);
    }
    return times;
  },
  // NIH throttles every request: 20 members scan 20 new products.
  nih_throttling_20_scans: async (server) => {
    const times = [];
    for (let i = 0; i < 20; i += 1) {
      times.push(await server.scan({ member: userId(100 + i), barcode: ean13(2000 + i), op: operationId(2000 + i) }));
      server.advance(5_000);
    }
    return times;
  },
  // NIH stops answering (each request times out after 4 s).
  nih_outage_10_scans: async (server) => {
    const times = [];
    for (let i = 0; i < 10; i += 1) {
      times.push(await server.scan({ member: userId(200 + i), barcode: ean13(3000 + i), op: operationId(3000 + i) }));
      server.advance(5_000);
    }
    return times;
  },
  // Five members scan the same new NIH product at the same moment.
  same_product_5_at_once: async (server) => Promise.all(
    Array.from({ length: 5 }, (_, i) => server.scan({ member: userId(300 + i), barcode: DSLD_BARCODE, op: operationId(4000 + i) }))
  ),
  // Every provider times out (and retries): the deadline answers first.
  slow_providers_1_scan: async (server) => [await server.scan({ member: userId(400), barcode: ean13(5000), op: operationId(5000) })],
};
const SETUP = {
  abusive_account_60_misses: {},
  member_cupboard_15_new: {},
  nih_throttling_20_scans: { nih: "throttled" },
  nih_outage_10_scans: { nih: "hang" },
  same_product_5_at_once: { nih: "label" },
  slow_providers_1_scan: { providers: "slow" },
};

const results = [];
for (const [name, run] of Object.entries(SCENARIOS)) {
  for (const safeguards of [false, true]) {
    const server = scenarioServer({ safeguards, ...SETUP[name] });
    const times = await run(server);
    await server.settle();
    results.push({
      scenario: name,
      safeguards: safeguards ? "on" : "off",
      nihRequests: server.counts.nih,
      providerHttp: server.counts.providerHttp,
      charges: server.counts.charges,
      answers: server.counts.outcomes,
      measured: server.counts.measured,
      medianMs: median(times),
      maxMs: Math.round(Math.max(...times)),
    });
  }
}
// Let aborted or abandoned mock timers finish before printing.
await new Promise((resolve) => setTimeout(resolve, model(70_000)));

if (JSON_OUTPUT) {
  console.log(JSON.stringify(results, null, 2));
} else {
  console.log("NIH safeguards and paid-provider budget: off vs on (model times; mocked NIH, providers and database).\n");
  const header = ["scenario", "safeguards", "NIH requests", "provider HTTP", "charges", "answers", "measured resolution", "median ms", "max ms"];
  const fmt = (object) => Object.entries(object ?? {}).map(([k, v]) => `${k}:${v}`).join(" ") || "-";
  const table = results.map((r) => [r.scenario, r.safeguards, r.nihRequests, r.providerHttp, r.charges, fmt(r.answers), fmt(r.measured), r.medianMs, r.maxMs]);
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((row) => String(row[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join("  ");
  console.log(line(header));
  for (const row of table) console.log(line(row));
}
