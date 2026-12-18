// UK supplement barcode benchmark CLI.
//
//   npm run benchmark:uk -- status
//   npm run benchmark:uk -- validate
//   npm run benchmark:uk -- add path/to/entry.json
//   npm run benchmark:uk -- run --source catalogue [--label before-phase2]
//   npm run benchmark:uk -- run --source open_food_facts
//   npm run benchmark:uk -- run --source observations --observations file.json
//   npm run benchmark:uk -- run --source go_upc --allow-paid --max-paid-requests 50
//   npm run benchmark:uk -- compare results/a.json results/b.json
//
// Free sources only by default. Go-UPC and EAN-Search use paid allowances:
// they run only with --allow-paid and a --max-paid-requests cap, and the run
// stops before the cap could be exceeded.
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addProduct,
  benchmarkStatus,
  benchmarkProducts,
  collectObservations,
  compareRuns,
  scoreRun,
  toGtin14,
  validateBenchmark,
} from "./lib/ukBenchmark.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const benchmarkDir = path.join(repoRoot, "benchmarks", "uk-barcodes");
const productsPath = path.join(benchmarkDir, "products.json");
const FREE_SOURCES = ["catalogue", "open_food_facts", "observations"];
const PAID_SOURCES = ["go_upc", "ean_search"];
// One lookup can make two requests (one retry).
const MAX_REQUESTS_PER_LOOKUP = 2;

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function writeJson(file, value, flag = "w") {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag });
}

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      flags._.push(arg);
      continue;
    }
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (["allow-paid", "include-held-out"].includes(key)) {
      if (inline !== undefined) throw new Error(`--${key} takes no value`);
      flags[key] = true;
    } else {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new Error(`--${key} needs a value`);
      flags[key] = value;
    }
  }
  return flags;
}

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

async function catalogueLookup() {
  const url = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("The catalogue source needs SUPABASE_URL and a key in the environment.");
  const { createClient } = await import("@supabase/supabase-js");
  const { createComponentHarness } = await import("./lib/componentHarness.mjs");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  // The app's own catalogue lookup (supplement_products_master, then off_products).
  const app = createComponentHarness({ stubs: { "@src/lib/supabase": { supabase } } });
  const { fetchLocalBarcodeScanProduct } = app.load("src/data/getLocalBarcodeScanProduct.js");
  return async (barcode, barcodeType) => {
    if (barcode.length === 14 && !barcode.startsWith("0")) return { error: "unsupported_catalogue_format" };
    const product = await fetchLocalBarcodeScanProduct(barcode.length === 14 ? barcode.slice(1) : barcode, barcodeType);
    if (!product) return { found: false };
    return {
      found: true,
      barcode: product.barcode ?? null,
      productName: product.productName ?? product.name ?? null,
      brand: product.brand ?? null,
      ingredients: Array.isArray(product.sourceIngredients)
        ? product.sourceIngredients.map((row) => ({
          name: typeof row === "string" ? row : row?.name ?? row?.ingredientName ?? null,
          amount: typeof row?.dosageValue === "number" ? row.dosageValue : null,
          unit: row?.dosageUnit ?? null,
        }))
        : null,
      ingredientsText: product.ingredientsText ?? null,
      servingSizeText: product.servingSizeText ?? null,
    };
  };
}

async function providerLookup(source, budget) {
  const providers = await import("../supabase/functions/_shared/barcode-providers.js");
  const config = providers.readBarcodeProviderConfig((name) => process.env[name]);
  const countingFetch = (...args) => {
    budget.used += 1;
    return fetch(...args);
  };
  const lookup = {
    open_food_facts: (args) => providers.lookupOpenFoodFacts(args),
    go_upc: (args) => providers.lookupGoUpc({ ...args, config: config.goUpc }),
    ean_search: (args) => providers.lookupEanSearch({ ...args, config: config.eanSearch }),
  }[source];
  return async (barcode, barcodeType) => {
    if (budget.max !== null && budget.used + MAX_REQUESTS_PER_LOOKUP > budget.max) {
      return { error: "budget_reached" };
    }
    const outcome = await lookup({ barcode, barcodeType, fetchImpl: countingFetch });
    if (outcome.status === "skipped") return { error: "not_configured" };
    if (outcome.measurementError) return { error: "invalid_provider_response" };
    if (outcome.status === "unavailable") return { error: outcome.code ?? "unavailable" };
    if (outcome.status !== "found") return { found: false };
    return {
      found: true,
      barcode: outcome.product.barcode ?? null,
      productName: outcome.product.productName ?? null,
      brand: outcome.product.brand ?? null,
      ingredients: null,
      ingredientsText: outcome.product.ingredientsText ?? null,
      servingSizeText: outcome.product.servingSizeText ?? null,
    };
  };
}

function barcodeTypeOf(barcode) {
  const length = String(barcode).length;
  return length === 8 ? "ean8" : length === 12 ? "upc_a" : "ean13";
}

async function run(flags) {
  const source = flags.source;
  if (!FREE_SOURCES.includes(source) && !PAID_SOURCES.includes(source)) {
    throw new Error(`--source must be one of ${[...FREE_SOURCES, ...PAID_SOURCES].join(", ")}`);
  }
  const budget = { used: 0, max: null };
  if (PAID_SOURCES.includes(source)) {
    const max = Number(flags["max-paid-requests"]);
    if (!flags["allow-paid"] || !Number.isInteger(max) || max < 1) {
      throw new Error(`${source} uses a paid allowance. Re-run with --allow-paid --max-paid-requests N once the spend is approved.`);
    }
    budget.max = max;
  }
  const file = await readJson(productsPath);
  const problems = validateBenchmark(file);
  if (problems.length) throw new Error(`Fix the benchmark first:\n${problems.join("\n")}`);
  const includeHeldOut = Boolean(flags["include-held-out"]);
  const products = benchmarkProducts(file, includeHeldOut);
  if (products.length === 0) {
    console.log("No eligible verified products: nothing to run. Add genuine products first (see benchmarks/uk-barcodes/README.md).");
    return;
  }
  if (!flags["include-held-out"]) {
    console.log("Held-out products excluded from lookups and results.");
  }

  let lookup;
  if (PAID_SOURCES.includes(source)) {
    lookup = await providerLookup(source, budget);
  } else if (source === "open_food_facts") {
    lookup = await providerLookup(source, budget);
  } else if (source === "catalogue") {
    lookup = await catalogueLookup();
  } else {
    if (!flags.observations) throw new Error("--source observations needs --observations FILE");
    const recorded = await readJson(flags.observations);
    lookup = async (barcode) => recorded[toGtin14(barcode)] ?? recorded[barcode] ?? { error: "not_recorded" };
  }

  const limit = flags.limit ? Number(flags.limit) : products.length;
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer");
  const observations = await collectObservations(file, (entry) =>
    lookup(entry.barcode, barcodeTypeOf(entry.barcode)), { includeHeldOut, limit });

  const score = scoreRun(file, observations, { includeHeldOut: Boolean(flags["include-held-out"]) });
  const startedOn = new Date().toISOString().slice(0, 10);
  const label = String(flags.label ?? source).replace(/[^A-Za-z0-9_-]+/g, "-");
  const result = {
    schemaVersion: 1,
    ranOn: startedOn,
    label,
    source,
    gitCommit: gitCommit(),
    paidRequests: PAID_SOURCES.includes(source) ? budget.used : 0,
    requests: budget.used,
    observations,
    score,
  };
  const out = path.join(benchmarkDir, "results", `${startedOn}-${label}.json`);
  await writeJson(out, result, "wx");
  console.log(JSON.stringify({ written: path.relative(repoRoot, out), scored: score.scored, heldOut: score.heldOut,
    requests: budget.used }, null, 2));
}

// ─── Commands ────────────────────────────────────────────────────────────────

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const [command, ...rest] = flags._;
  switch (command) {
    case "status": {
      const file = await readJson(productsPath);
      const rows = benchmarkStatus(file);
      console.table(rows.map((row) => ({ category: row.label, target: row.target, verified: row.verified,
        partial: row.partiallyVerified, unverified: row.unverified, heldOut: row.heldOut })));
      console.log(`Verified products: ${rows.reduce((sum, row) => sum + row.verified, 0)} of 400 planned.`);
      return;
    }
    case "validate": {
      const problems = validateBenchmark(await readJson(productsPath));
      if (problems.length) {
        console.error(problems.join("\n"));
        process.exitCode = 1;
      } else {
        console.log("Benchmark products are valid.");
      }
      return;
    }
    case "add": {
      if (!rest[0]) throw new Error("add needs an entry file");
      const { _readme: _ignored, ...entry } = await readJson(rest[0]);
      const added = addProduct(await readJson(productsPath), entry);
      if (!added.ok) {
        console.error(added.errors.join("\n"));
        process.exitCode = 1;
        return;
      }
      await writeJson(productsPath, added.file);
      console.log(`Added ${added.entry.barcode} to ${added.entry.category} (${added.entry.split}).`);
      return;
    }
    case "run":
      return run(flags);
    case "compare": {
      if (rest.length < 2) throw new Error("compare needs two result files");
      const [before, after] = await Promise.all(rest.slice(0, 2).map((file) => readJson(file)));
      console.log(JSON.stringify(compareRuns(before.score, after.score), null, 2));
      return;
    }
    default:
      console.log(fileUsage());
  }
}

function fileUsage() {
  return "Usage: npm run benchmark:uk -- status | validate | add <entry.json> | run --source <catalogue|open_food_facts|observations|go_upc|ean_search> | compare <a> <b>";
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
