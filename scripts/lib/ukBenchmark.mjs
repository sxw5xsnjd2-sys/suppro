// UK supplement barcode benchmark: validation, held-out split, scoring and
// comparison. Pure (no network, no clock unless passed in), so a run over the
// same products and observations always scores the same.
//
// Ground truth lives in benchmarks/uk-barcodes/products.json. Only entries
// with verificationStatus "verified" (checked against a genuine label or the
// manufacturer's own published information, with the source recorded) are
// scored. Nothing in this module invents products, barcodes or doses.

import { createHash } from "node:crypto";

export const BENCHMARK_SCHEMA_VERSION = 1;
export const HELD_OUT_SHARE = 0.25;
export const DOSE_TOLERANCE = 0.05;

export const CATEGORIES = Object.freeze({
  supermarket_own_brand: { label: "Supermarket and retailer own-brand", target: 80 },
  pharmacy_mainstream: { label: "Pharmacy and mainstream brands", target: 70 },
  sports_nutrition: { label: "Sports nutrition", target: 70 },
  specialist: { label: "Specialist brands", target: 40 },
  online_dtc: { label: "Online and direct-to-consumer", target: 40 },
  historical_failed_scan: { label: "Genuine historical failed scans", target: 100 },
});

export const SOURCE_TYPES = Object.freeze(["label_photo", "physical_label", "manufacturer_site", "manufacturer_data"]);
export const VERIFICATION_STATUSES = Object.freeze(["verified", "partially_verified", "unverified"]);
const DOSE_UNITS = Object.freeze(["g", "mg", "mcg", "iu", "cfu", "ml"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

// GS1 check digit for EAN-8, UPC-A (12), EAN-13 and GTIN-14.
export function hasValidGtinCheckDigit(barcode) {
  const value = trimString(barcode);
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) return false;
  const digits = value.split("").map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((digit, index) => {
    sum += digit * (index % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10 === check;
}

export function toGtin14(barcode) {
  const value = trimString(barcode);
  return /^\d{8,14}$/.test(value) ? value.padStart(14, "0") : null;
}

// GS1 restricted-circulation ranges (EAN-13 prefixes 20-29, and UPC-A
// number systems 2 and 4, i.e. EAN-13 02 and 04) are for in-store or test
// use, never a retail product: a sign of test or made-up data.
export function isRestrictedCirculation(barcode) {
  const gtin = toGtin14(barcode);
  if (!gtin || trimString(barcode).length === 8) return false;
  const ean13 = gtin.slice(1);
  return ean13.startsWith("2") || ean13.startsWith("02") || ean13.startsWith("04");
}

export function normalizeName(value) {
  return trimString(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(value) {
  return new Set(normalizeName(value).split(" ").filter((token) => token.length > 1));
}

export function nameSimilarity(a, b) {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  left.forEach((token) => {
    if (right.has(token)) shared += 1;
  });
  return shared / Math.min(left.size, right.size);
}

// ─── Validation ──────────────────────────────────────────────────────────────

export function validateProduct(entry) {
  const errors = [];
  const add = (message) => errors.push(message);
  if (!entry || typeof entry !== "object") return ["entry must be an object"];

  if (!hasValidGtinCheckDigit(entry.barcode)) add("barcode must be a retail GTIN (8, 12, 13 or 14 digits) with a valid check digit");
  if (isRestrictedCirculation(entry.barcode)) add("barcode is in a restricted-circulation/test range (prefix 2), not a retail product");
  if (!CATEGORIES[entry.category]) add(`category must be one of ${Object.keys(CATEGORIES).join(", ")}`);
  if (!["scored", "held_out"].includes(entry.split)) add("split must be scored or held_out (assigned by the add command)");
  if (!VERIFICATION_STATUSES.includes(entry.verificationStatus)) add(`verificationStatus must be one of ${VERIFICATION_STATUSES.join(", ")}`);

  const expected = entry.expected ?? {};
  if (!trimString(expected.brand)) add("expected.brand is required");
  if (!trimString(expected.productName)) add("expected.productName is required");
  if (expected.actives !== undefined && !Array.isArray(expected.actives)) add("expected.actives must be a list");
  const actives = Array.isArray(expected.actives) ? expected.actives : [];
  actives.forEach((active, index) => {
    if (!trimString(active?.name)) add(`expected.actives[${index}].name is required`);
    if (active?.aliases !== undefined && !Array.isArray(active.aliases)) add(`expected.actives[${index}].aliases must be a list`);
    if (active?.amount !== undefined && active?.amount !== null) {
      if (!(typeof active.amount === "number" && active.amount > 0)) add(`expected.actives[${index}].amount must be a positive number`);
      if (!DOSE_UNITS.includes(trimString(active.unit).toLowerCase())) add(`expected.actives[${index}].unit must be one of ${DOSE_UNITS.join(", ")}`);
    }
  });
  if (expected.serving !== undefined && expected.serving !== null && !trimString(expected.serving?.description)) {
    add("expected.serving.description is required when serving is given");
  }

  const source = entry.source ?? {};
  if (entry.verificationStatus === "verified" || entry.verificationStatus === "partially_verified") {
    if (!SOURCE_TYPES.includes(source.type)) add(`source.type must be one of ${SOURCE_TYPES.join(", ")} (crowd-sourced databases and retailer listings are not ground truth)`);
    if (!trimString(source.reference)) add("source.reference (where the label or manufacturer information can be checked) is required");
    if (!DATE.test(trimString(source.verifiedOn))) add("source.verifiedOn must be a date like 2026-12-14");
    if (!trimString(source.verifiedBy)) add("source.verifiedBy (who checked it) is required");
  }
  if (entry.verificationStatus === "verified" && actives.length === 0) {
    add("a verified entry lists its active ingredients from the label");
  }
  return errors;
}

export function validateBenchmark(file) {
  const problems = [];
  if (file?.schemaVersion !== BENCHMARK_SCHEMA_VERSION) problems.push(`schemaVersion must be ${BENCHMARK_SCHEMA_VERSION}`);
  const products = Array.isArray(file?.products) ? file.products : [];
  if (!Array.isArray(file?.products)) problems.push("products must be a list");
  const seen = new Map();
  products.forEach((entry, index) => {
    const label = `products[${index}] (${entry?.barcode ?? "no barcode"})`;
    validateProduct(entry).forEach((message) => problems.push(`${label}: ${message}`));
    const gtin = toGtin14(entry?.barcode);
    if (gtin && seen.has(gtin)) problems.push(`${label}: duplicate of products[${seen.get(gtin)}]`);
    if (gtin) seen.set(gtin, index);
  });
  return problems;
}

// ─── Held-out split ──────────────────────────────────────────────────────────
// Decided once, when a product is added, and stored with it: a quarter of
// each category is kept back (never used to tune lookups) so improvements can
// be checked on products nobody looked at. Deterministic: the same order of
// additions always gives the same split.
export function assignSplit(existingProducts, category) {
  const inCategory = (existingProducts ?? []).filter((entry) => entry?.category === category);
  const heldOut = inCategory.filter((entry) => entry.split === "held_out").length;
  const totalAfter = inCategory.length + 1;
  // At the two 70-product targets split the half-place in opposite directions.
  const share = totalAfter * HELD_OUT_SHARE;
  const target = category === "sports_nutrition" ? Math.ceil(share - 0.5) : Math.round(share);
  return heldOut < target ? "held_out" : "scored";
}

export function addProduct(file, entry) {
  const products = Array.isArray(file?.products) ? file.products : [];
  const gtin = toGtin14(entry?.barcode);
  if (gtin && products.some((existing) => toGtin14(existing.barcode) === gtin)) {
    return { ok: false, errors: ["this barcode is already in the benchmark"] };
  }
  const next = { ...entry, split: assignSplit(products, entry?.category) };
  const errors = validateProduct(next);
  if (errors.length) return { ok: false, errors };
  return { ok: true, file: { ...file, schemaVersion: BENCHMARK_SCHEMA_VERSION, products: [...products, next] }, entry: next };
}

export function fingerprintProducts(products) {
  const canonical = (products ?? [])
    .map((entry) => ({ barcode: toGtin14(entry.barcode), category: entry.category, split: entry.split, expected: entry.expected, status: entry.verificationStatus }))
    .sort((a, b) => String(a.barcode).localeCompare(String(b.barcode)));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

export function benchmarkStatus(file) {
  const products = Array.isArray(file?.products) ? file.products : [];
  return Object.entries(CATEGORIES).map(([key, category]) => {
    const rows = products.filter((entry) => entry.category === key);
    return {
      category: key,
      label: category.label,
      target: category.target,
      verified: rows.filter((entry) => entry.verificationStatus === "verified").length,
      partiallyVerified: rows.filter((entry) => entry.verificationStatus === "partially_verified").length,
      unverified: rows.filter((entry) => entry.verificationStatus === "unverified").length,
      heldOut: rows.filter((entry) => entry.split === "held_out").length,
    };
  });
}

// ─── Scoring ─────────────────────────────────────────────────────────────────
// An observation is what one lookup path answered for a barcode:
//   { barcode, found, productName, brand, ingredients: [{ name, amount, unit }] | null,
//     ingredientsText, servingSizeText, source, error }
// error set means the lookup failed (outage, rate limit): the product is
// counted as unavailable, never as a miss.

const UNIT_FACTORS = { g: 1e6, mg: 1e3, mcg: 1, ug: 1, "µg": 1, "μg": 1 };

function normalizeUnit(unit) {
  const value = trimString(unit).toLowerCase();
  if (value === "μg" || value === "µg" || value === "ug") return "mcg";
  if (value === "iu" || value === "i.u.") return "iu";
  return value;
}

export function sameDose(expected, observed, tolerance = DOSE_TOLERANCE) {
  if (!(typeof expected?.amount === "number") || !(typeof observed?.amount === "number")) return false;
  const expectedUnit = normalizeUnit(expected.unit);
  const observedUnit = normalizeUnit(observed.unit);
  let left = expected.amount;
  let right = observed.amount;
  if (expectedUnit !== observedUnit) {
    if (!(expectedUnit in UNIT_FACTORS) || !(observedUnit in UNIT_FACTORS)) return false;
    left *= UNIT_FACTORS[expectedUnit];
    right *= UNIT_FACTORS[observedUnit];
  }
  return Math.abs(left - right) <= Math.abs(left) * tolerance;
}

function activeNames(active) {
  return [active.name, ...(Array.isArray(active.aliases) ? active.aliases : [])].map(normalizeName).filter(Boolean);
}

function findActive(active, observation) {
  const names = activeNames(active);
  const structured = Array.isArray(observation?.ingredients) ? observation.ingredients : [];
  const match = structured.find((ingredient) => {
    const name = normalizeName(ingredient?.name);
    return names.some((candidate) =>
      name === candidate);
  });
  if (match) return { found: true, dose: typeof match.amount === "number" ? { amount: match.amount, unit: match.unit } : null };
  const text = ` ${normalizeName(observation?.ingredientsText)} `;
  const inText = names.some((candidate) => text.includes(` ${candidate} `));
  return { found: inText, dose: null };
}

export function scoreProduct(entry, observation) {
  const expected = entry.expected ?? {};
  const actives = Array.isArray(expected.actives) ? expected.actives : [];
  const base = { barcode: entry.barcode, verifiedDoses: actives.filter((a) => typeof a.amount === "number").length };
  if (!observation || observation.error === "not_recorded" || observation.error === "budget_reached") {
    return { ...base, outcome: "unobserved" };
  }
  if (observation.error || typeof observation.found !== "boolean") return { ...base, outcome: "unavailable" };
  if (!observation.found) return { ...base, outcome: "not_found", identified: false, correct: false };
  if (observation.barcode != null && toGtin14(observation.barcode) !== toGtin14(entry.barcode)) {
    return { ...base, outcome: "wrong_product", identified: true, correct: false };
  }

  // Require explicit identity evidence. Preserve single letters, numbers and
  // units. Ignore word order and an optional brand in the returned title.
  const quantities = (v) => [...String(v).toLowerCase().matchAll(
    /(?:^|[^a-z0-9])(\d+(?:[.,]\d+)?)\s*(mcg|[µμu]g|mg|kg|g|ml|iu|cfu|tablets?|capsules?|softgels?|gummies|servings?)\b/g
  )].map((m) => m[1].replace(",", ".") + m[2].replace(/^[µμu]g$/, "mcg")).sort().join("|");
  const expectedTitle = [expected.productName, expected.variant].filter(Boolean).join(" ");
  const observedTitle = [observation.productName, observation.variant].filter(Boolean).join(" ");
  const quantitiesAgree = quantities(expectedTitle) === quantities(observedTitle);
  const words = (v) => normalizeName(String(v ?? "").replace(/(\d)([a-zµμ])/gi, "$1 $2"))
    .split(" ").filter(Boolean);
  const expectedBrand = normalizeName(expected.brand);
  const brand = normalizeName(observation.brand);
  const observedName = normalizeName(observation.productName);
  const brandOk = brand ? brand === expectedBrand : (` ${observedName} `).includes(` ${expectedBrand} `);
  const withoutBrand = (v) => (` ${normalizeName(v)} `).replace(` ${expectedBrand} `, " ").trim();
  const observed = new Set(words(withoutBrand([observation.productName, observation.variant].filter(Boolean).join(" "))));
  const required = new Set(words(withoutBrand([expected.productName, expected.variant].filter(Boolean).join(" "))));
  const missing = [...required].filter((w) => !observed.has(w));
  const extra = [...observed].filter((w) => !required.has(w));
  const observedVariant = normalizeName(observation.variant);
  const expectedVariant = normalizeName(expected.variant);
  const explicitVariantConflict = observedVariant && expectedVariant && observedVariant !== expectedVariant;
  const correct = !explicitVariantConflict && quantitiesAgree && brandOk && observed.size > 0 && !missing.length && !extra.length;
  const wrong = explicitVariantConflict || (brand && !brandOk) || (missing.length && extra.length);
  const nameScore = nameSimilarity(observation.productName, expected.productName);

  const found = actives.map((active) => ({ active, ...findActive(active, observation) }));
  const activesFound = found.filter((row) => row.found).length;
  const withVerifiedDose = found.filter((row) => typeof row.active.amount === "number");
  const dosesCorrect = withVerifiedDose.filter((row) => row.dose && sameDose(row.active, row.dose)).length;
  const dosesPresent = withVerifiedDose.filter((row) => row.dose).length;
  return {
    ...base,
    outcome: correct ? "correct" : wrong ? "wrong_product" : "unconfirmed",
    identified: Boolean(trimString(observation.productName)),
    correct,
    brandOk,
    nameScore: Math.round(nameScore * 100) / 100,
    expectedActives: actives.length,
    activesFound,
    activesKnown: correct && activesFound > 0,
    allActivesFound: correct && actives.length > 0 && activesFound === actives.length,
    verifiedDoses: withVerifiedDose.length,
    dosesPresent,
    dosesCorrect,
    dosesUsable: correct && Boolean(expected.serving?.description) && normalizeName(observation.servingSizeText) === normalizeName(expected.serving.description) && withVerifiedDose.length > 0 && dosesCorrect === withVerifiedDose.length,
  };
}

function rate(k, n) {
  return n ? Math.round((k / n) * 1000) / 1000 : null;
}

function summarizeScores(scores) {
  const available = scores.filter((score) => !["unavailable", "unobserved"].includes(score.outcome));
  const n = available.length;
  const count = (predicate) => available.filter(predicate).length;
  const withDoses = available.filter((score) => score.verifiedDoses > 0);
  return {
    products: scores.length,
    unavailable: scores.filter((s) => s.outcome === "unavailable").length,
    unobserved: scores.filter((s) => s.outcome === "unobserved").length,
    unconfirmed: count((s) => s.outcome === "unconfirmed"),
    answered: n,
    identified: count((s) => s.identified),
    correctlyIdentified: count((s) => s.correct),
    wrongProduct: count((s) => s.outcome === "wrong_product"),
    activesKnown: count((s) => s.activesKnown),
    allActivesFound: count((s) => s.allActivesFound),
    productsWithVerifiedDoses: withDoses.length,
    dosesUsable: withDoses.filter((s) => s.dosesUsable).length,
    rates: {
      identified: rate(count((s) => s.identified), n),
      correctlyIdentified: rate(count((s) => s.correct), n),
      activesKnown: rate(count((s) => s.activesKnown), n),
      dosesUsable: rate(withDoses.filter((s) => s.dosesUsable).length, withDoses.length),
    },
  };
}

export function benchmarkProducts(file, includeHeldOut = false) {
  return file.products.filter((entry) => entry.verificationStatus === "verified" &&
    (includeHeldOut || entry.split === "scored"));
}

export async function collectObservations(file, lookup, { includeHeldOut = false, limit = Infinity } = {}) {
  const results = {};
  for (const entry of benchmarkProducts(file, includeHeldOut).slice(0, limit)) {
    const key = toGtin14(entry.barcode);
    try {
      results[key] = await lookup(entry);
    } catch {
      results[key] = { error: "lookup_failed" };
    }
  }
  return results;
}

// Scores verified products only. observations: Map or object keyed by GTIN-14.
export function scoreRun(file, observations, { includeHeldOut = false } = {}) {
  const lookup = observations instanceof Map ? observations : new Map(Object.entries(observations ?? {}));
  const verified = (file?.products ?? []).filter((entry) => entry.verificationStatus === "verified");
  const scores = benchmarkProducts(file, includeHeldOut).map((entry) => ({
    category: entry.category,
    split: entry.split,
    ...scoreProduct(entry, lookup.get(toGtin14(entry.barcode)) ?? null),
  }));
  const scored = scores.filter((score) => score.split === "scored");
  const heldOut = scores.filter((score) => score.split === "held_out");
  const byCategory = {};
  for (const key of Object.keys(CATEGORIES)) {
    const rows = scored.filter((score) => score.category === key);
    if (rows.length) byCategory[key] = summarizeScores(rows);
  }
  return {
    productsFingerprint: fingerprintProducts(benchmarkProducts(file, includeHeldOut)),
    scoringVersion: 2,
    verifiedProducts: verified.length,
    scored: summarizeScores(scored.filter((s) => s.category !== "historical_failed_scan")),
    historicalFailures: summarizeScores(scored.filter((s) => s.category === "historical_failed_scan")),
    byCategory,
    // Kept apart; only looked at when explicitly asked for.
    heldOut: includeHeldOut ? { ...summarizeScores(heldOut.filter((s) => s.category !== "historical_failed_scan")),
      historicalFailures: summarizeScores(heldOut.filter((s) => s.category === "historical_failed_scan")) }
      : { products: verified.filter((e) => e.split === "held_out").length },
    perProduct: scores,
  };
}

// Compares two runs on the products both scored.
export function compareRuns(before, after) {
  if (before?.scoringVersion !== 2 || after?.scoringVersion !== 2 || before.productsFingerprint !== after.productsFingerprint) {
    return { comparable: false, reason: "the runs used different benchmark product sets; re-run both on the same set" };
  }
  const index = new Map((before.perProduct ?? []).map((row) => [toGtin14(row.barcode), row]));
  const answered = (row) => row && !["unobserved", "unavailable"].includes(row.outcome);
  function paired(rows) {
    const pairs = rows.filter((s) => answered(s) && answered(index.get(toGtin14(s.barcode))));
    const initial = summarizeScores(pairs.map((s) => index.get(toGtin14(s.barcode))));
    const final = summarizeScores(pairs);
    const delta = Object.fromEntries(Object.keys(final.rates).map((key) => {
      const a = initial.rates[key], b = final.rates[key];
      return [key, a === null || b === null ? null : Math.round((b - a) * 1000) / 1000];
    }));
    const changes = pairs.flatMap((s) => {
      const prev = index.get(toGtin14(s.barcode));
      return prev.outcome === s.outcome && prev.dosesUsable === s.dosesUsable ? [] : [{
        barcode: s.barcode, category: s.category, before: prev.outcome, after: s.outcome,
        dosesBefore: prev.dosesUsable ?? null, dosesAfter: s.dosesUsable ?? null,
      }];
    });
    return { paired: pairs.length, excluded: rows.length - pairs.length, delta, changes,
      improved: changes.filter((c) => c.after === "correct" && c.before !== "correct"),
      regressed: changes.filter((c) => c.before === "correct" && c.after !== "correct") };
  }
  const rows = after.perProduct;
  const cohort = (split, historical) => paired(rows.filter((s) => s.split === split &&
    (s.category === "historical_failed_scan") === historical));
  return { comparable: true, ...cohort("scored", false), historicalFailures: cohort("scored", true),
    heldOut: { representative: cohort("held_out", false), historicalFailures: cohort("held_out", true) } };
}
