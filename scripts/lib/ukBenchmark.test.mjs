// UK barcode benchmark core. TEST DATA ONLY: the barcodes below
// (0000000000017 ...) are synthetic codes with valid check digits, the
// brands and doses are invented, and none of this is in products.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addProduct,
  assignSplit,
  benchmarkStatus,
  compareRuns,
  collectObservations,
  hasValidGtinCheckDigit,
  isRestrictedCirculation,
  sameDose,
  scoreProduct,
  scoreRun,
  toGtin14,
  validateBenchmark,
  validateProduct,
} from "./ukBenchmark.mjs";

function entry(barcode, overrides = {}) {
  return {
    barcode,
    category: "pharmacy_mainstream",
    verificationStatus: "verified",
    expected: {
      brand: "Testbrand",
      productName: "Vitamin D3 Tablets",
      variant: "90 tablets",
      actives: [
        { name: "Vitamin D3", aliases: ["Cholecalciferol"], amount: 25, unit: "mcg" },
        { name: "Zinc", amount: 10, unit: "mg" },
      ],
      serving: { description: "1 tablet" },
    },
    source: { type: "physical_label", reference: "test fixture", verifiedOn: "2026-12-14", verifiedBy: "test" },
    ...overrides,
  };
}

const EMPTY = { schemaVersion: 1, products: [] };

test("barcodes: check digits are enforced and test ranges are refused", () => {
  assert.equal(hasValidGtinCheckDigit("0000000000017"), true);
  assert.equal(hasValidGtinCheckDigit("0000000000018"), false);
  assert.equal(hasValidGtinCheckDigit("5012345678900"), true);
  assert.equal(hasValidGtinCheckDigit("012345678905"), true, "UPC-A");
  assert.equal(hasValidGtinCheckDigit("ABC"), false);
  assert.equal(isRestrictedCirculation("2000000000017"), true, "in-store range");
  assert.equal(isRestrictedCirculation("5012345678900"), false);
  assert.equal(toGtin14("012345678905"), "00012345678905");
});

test("an entry needs a genuine source, a verifier, a date and the label's actives", () => {
  assert.deepEqual(validateProduct({ ...entry("0000000000017"), split: "scored" }), []);
  const crowd = validateProduct({ ...entry("0000000000017"), split: "scored", source: { type: "open_food_facts", reference: "x", verifiedOn: "2026-12-14", verifiedBy: "x" } });
  assert.ok(crowd.some((m) => /crowd-sourced/.test(m)));
  assert.ok(validateProduct({ ...entry("0000000000017"), split: "scored", source: {} }).length >= 3);
  assert.ok(validateProduct({ ...entry("2000000000017"), split: "scored" }).some((m) => /restricted/.test(m)));
  assert.ok(validateProduct({ ...entry("0000000000017"), split: "scored", expected: { brand: "B", productName: "P", actives: [] } })
    .some((m) => /lists its active ingredients/.test(m)));
  assert.ok(validateProduct({ ...entry("0000000000017"), split: "scored", expected: { brand: "B", productName: "P", actives: [{ name: "Zinc", amount: 10, unit: "grains" }] } })
    .some((m) => /unit/.test(m)));
  // An unverified lead needs no source yet; it is never scored.
  assert.deepEqual(validateProduct({ barcode: "0000000000024", category: "historical_failed_scan", split: "scored", verificationStatus: "unverified", expected: { brand: "?", productName: "?" } }), []);
});

test("the example template can never be added by mistake", () => {
  const template = JSON.parse(readFileSync(new URL("../../benchmarks/uk-barcodes/example-entry.json", import.meta.url), "utf8"));
  const { _readme, ...rest } = template;
  assert.equal(addProduct(EMPTY, rest).ok, false);
});

test("the shipped benchmark file is valid and contains no test data", () => {
  const file = JSON.parse(readFileSync(new URL("../../benchmarks/uk-barcodes/products.json", import.meta.url), "utf8"));
  assert.deepEqual(validateBenchmark(file), []);
  for (const product of file.products) {
    assert.equal(product.verificationStatus === "verified" ? product.source.reference === "test fixture" : false, false);
  }
});

test("a quarter of each category is held back, decided once at addition and stable", () => {
  let file = EMPTY;
  const barcodes = ["0000000000017", "0000000000024", "0000000000031", "0000000000048", "0000000000055", "0000000000062", "0000000000079", "0000000000086"];
  for (const barcode of barcodes) {
    const added = addProduct(file, entry(barcode));
    assert.equal(added.ok, true, added.errors?.join());
    file = added.file;
  }
  const splits = file.products.map((p) => p.split);
  assert.equal(splits.filter((s) => s === "held_out").length, 2, "2 of 8");
  // Replaying the same additions gives the same split.
  let replay = EMPTY;
  for (const barcode of barcodes) replay = addProduct(replay, entry(barcode)).file;
  assert.deepEqual(replay.products.map((p) => p.split), splits);
  assert.equal(addProduct(file, entry("0000000000017")).ok, false, "no duplicates");
  assert.equal(assignSplit(file.products, "sports_nutrition"), "scored", "categories are split separately");
  const status = benchmarkStatus(file).find((row) => row.category === "pharmacy_mainstream");
  assert.deepEqual([status.verified, status.heldOut, status.target], [8, 2, 70]);
});

test("doses compare across units within 5%", () => {
  assert.equal(sameDose({ amount: 25, unit: "mcg" }, { amount: 0.025, unit: "mg" }), true);
  assert.equal(sameDose({ amount: 25, unit: "mcg" }, { amount: 25, unit: "µg" }), true);
  assert.equal(sameDose({ amount: 1000, unit: "iu" }, { amount: 25, unit: "mcg" }), false, "IU is never converted");
  assert.equal(sameDose({ amount: 10, unit: "mg" }, { amount: 10.4, unit: "mg" }), true);
  assert.equal(sameDose({ amount: 10, unit: "mg" }, { amount: 11, unit: "mg" }), false);
});

test("scoring tells a correct product from a wrong one, a miss and an outage", () => {
  const expected = { ...entry("0000000000017"), split: "scored" };
  const correct = scoreProduct(expected, {
    found: true, productName: "Testbrand Vitamin D3 90 Tablets", brand: "Testbrand", servingSizeText: "1 tablet",
    ingredients: [{ name: "Cholecalciferol", amount: 0.025, unit: "mg" }, { name: "Zinc", amount: 10, unit: "mg" }],
  });
  assert.deepEqual([correct.outcome, correct.activesFound, correct.dosesCorrect, correct.dosesUsable], ["correct", 2, 2, true]);
  const nameOnly = scoreProduct(expected, { found: true, productName: "Vitamin D3 Tablets", brand: "Testbrand", ingredients: null });
  assert.deepEqual([nameOnly.outcome, nameOnly.activesKnown, nameOnly.dosesUsable], ["unconfirmed", false, false]);
  const fromText = scoreProduct(expected, { found: true, productName: "Vitamin D3 Tablets", brand: "Testbrand", ingredientsText: "Calcium carbonate, cholecalciferol, zinc oxide" });
  assert.deepEqual([fromText.activesFound, fromText.dosesPresent], [2, 0], "ingredients from label text, no doses");
  const wrong = scoreProduct(expected, { found: true, productName: "Fish Oil 1000mg", brand: "Otherbrand" });
  assert.deepEqual([wrong.outcome, wrong.identified, wrong.correct, wrong.activesKnown], ["wrong_product", true, false, false]);
  assert.equal(scoreProduct(expected, { found: false }).outcome, "not_found");
  assert.equal(scoreProduct(expected, { error: "go_upc_timeout" }).outcome, "unavailable");
});

test("runs are reproducible, keep held-out products apart and compare only like with like", () => {
  let file = EMPTY;
  for (const barcode of ["0000000000017", "0000000000024", "0000000000031", "0000000000048"]) file = addProduct(file, entry(barcode)).file;
  const good = { found: true, productName: "Vitamin D3 90 Tablets", servingSizeText: "1 tablet", brand: "Testbrand", ingredients: [{ name: "Vitamin D3", amount: 25, unit: "mcg" }, { name: "Zinc", amount: 10, unit: "mg" }] };
  // Additions 1-4 put the second product (…024) in the held-out set.
  assert.deepEqual(file.products.map((p) => p.split), ["scored", "held_out", "scored", "scored"]);
  const before = { "00000000000017": good, "00000000000024": good, "00000000000031": { error: "timeout" }, "00000000000048": { found: false } };
  const after = { ...before, "00000000000048": good };
  const runA = scoreRun(file, before);
  assert.deepEqual(scoreRun(file, before), runA, "same inputs, same score");
  assert.equal(runA.scored.products + runA.heldOut.products, 4);
  assert.equal(runA.heldOut.correctlyIdentified, undefined, "held-out results are hidden unless asked for");
  assert.equal(scoreRun(file, before, { includeHeldOut: true }).heldOut.correctlyIdentified, 1);
  assert.equal(runA.scored.unavailable, 1, "an outage is not a miss");
  assert.deepEqual([runA.scored.answered, runA.scored.correctlyIdentified, runA.scored.rates.correctlyIdentified], [2, 1, 0.5]);
  const runB = scoreRun(file, after);
  const diff = compareRuns(runA, runB);
  assert.equal(diff.comparable, true);
  assert.deepEqual(diff.improved.map((c) => c.barcode), ["0000000000048"]);
  assert.equal(diff.regressed.length, 0);
  assert.equal(diff.delta.correctlyIdentified, 0.5);
  const otherSet = scoreRun(addProduct(file, entry("0000000000055")).file, after);
  assert.equal(compareRuns(runA, otherSet).comparable, false);
});

test("paid providers are refused without explicit approval and a cap", () => {
  const source = readFileSync(new URL("../ukBenchmark.mjs", import.meta.url), "utf8");
  assert.match(source, /uses a paid allowance\. Re-run with --allow-paid --max-paid-requests N/);
  assert.match(source, /budget\.used \+ MAX_REQUESTS_PER_LOOKUP > budget\.max/);
});

test("ordinary runs never call the lookup for a held-out GTIN or expose it in saved observations", async () => {
  const file = { products: [entry("0000000000017", { split: "held_out" }), entry("0000000000024", { split: "scored" })] };
  const calls = [];
  const lookup = async (p) => { calls.push(p.barcode); return { found: false }; };
  const observations = await collectObservations(file, lookup, { limit: 1 });
  assert.deepEqual(calls, ["0000000000024"]);
  assert.deepEqual(Object.keys(observations), [toGtin14(calls[0])]);
  assert.deepEqual(scoreRun(file, observations).perProduct.map((p) => p.barcode), calls);
  await collectObservations(file, lookup, { includeHeldOut: true });
  assert.deepEqual(calls.slice(1), file.products.map((p) => p.barcode));
});

test("wrong strength, variant and pack size cannot confirm a match", () => {
  const product = entry("0000000000017");
  const exact = { found: true, brand: "Testbrand", productName: "Vitamin D3 90 Tablets" };
  assert.equal(scoreProduct(product, { ...exact, barcode: "0000000000024" }).outcome, "wrong_product");
  assert.equal(scoreProduct(product, { ...exact, variant: "60 tablets" }).outcome, "wrong_product");
  for (const title of ["Vitamin D2 90 Tablets", "Vitamin D3 60 Tablets", "Vitamin D3 90 Tablets Extra Strength"]) {
    assert.equal(scoreProduct(product, { found: true, brand: "Testbrand", productName: title }).correct, false);
  }
});

test("paired changes exclude outages and missing observations, with historical failures separate", () => {
  const file = { products: [entry("0000000000017", { split: "scored" }),
    entry("0000000000024", { split: "scored", category: "historical_failed_scan" })] };
  const before = scoreRun(file, { "00000000000024": {found:false} });
  const after = scoreRun(file, { "00000000000017": {found:false}, "00000000000024": {error:"outage"} });
  assert.equal(before.scored.unobserved, 1);
  assert.equal(before.scored.answered, 0);
  assert.equal(before.historicalFailures.answered, 1);
  assert.equal(compareRuns(before, after).delta.correctlyIdentified, null);
  assert.equal(compareRuns(before, after).historicalFailures.paired, 0);
});
