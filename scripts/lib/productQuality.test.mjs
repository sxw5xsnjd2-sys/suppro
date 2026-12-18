// Stage B product data quality: ingredient availability, usable dose coverage
// and score readiness, decided by SUPPRO's own dose normalisation and the
// product ranking worker's scoring (no second implementation).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  assessProductQuality,
  classifyScoredDose,
  createProductQualityLoader,
  identityBasisForStatus,
} from "../../supabase/functions/_shared/product-quality.js";
import {
  buildProductScoreCachePayload,
  scoreProductIngredients,
} from "../../supabase/functions/_shared/product-ranking-worker.js";
import { normalizeIngredientDose } from "../../features/supplements/doseNormalization.js";

function supplement(id, unit = "mg") {
  return {
    id,
    name: id,
    status: "approved",
    evidence_score: 80,
    recommended_dose_json: null,
    dose_scoring_profile_json: { effective_min_value: 100, target_min_value: 200, target_max_value: 400, unit },
    supplement_benefits: [{ label: "Sleep support", score: 80 }],
  };
}

function ingredient(supplementId, overrides = {}) {
  return {
    id: `${supplementId}-row`,
    product_id: "product-a",
    canonical_supplement_id: supplementId,
    raw_name: supplementId,
    canonical_name: supplementId,
    display_name: supplementId,
    dosage_value: 200,
    dosage_unit: "mg",
    dosage_original_text: null,
    chemical_form: null,
    amount_basis: "per_serving",
    dose_confidence: null,
    dose_review_reason: null,
    ...overrides,
  };
}

function master(overrides = {}) {
  return { product_id: "product-a", serving_size_text: "1 capsule", verification_status: "verified", ingredient_count: 1, ...overrides };
}

test("a curated product with usable doses is ready to score", () => {
  const quality = assessProductQuality({
    masterProduct: master(),
    ingredientRows: [ingredient("magnesium")],
    supplementRows: [supplement("magnesium")],
  });
  assert.deepEqual(quality, { ingredients: "matched", doses: "all", score: "ready", basis: "curated" });
});

test("a number alone is not a usable dose: unsupported units and missing doses are not counted", () => {
  const quality = assessProductQuality({
    masterProduct: master(),
    ingredientRows: [
      ingredient("magnesium"),
      ingredient("zinc", { dosage_unit: "ml" }),
      ingredient("iron", { dosage_value: null, dosage_unit: null }),
    ],
    supplementRows: [supplement("magnesium"), supplement("zinc"), supplement("iron")],
  });
  assert.equal(quality.ingredients, "matched");
  assert.equal(quality.doses, "partial");
});

test("unverified retailer or photo doses keep their scoring restriction and are reported as unverified", () => {
  const quality = assessProductQuality({
    masterProduct: master({ verification_status: "photo_verified" }),
    ingredientRows: [ingredient("magnesium", { dose_confidence: "unverified", dose_review_reason: "OCR mismatch" })],
    supplementRows: [supplement("magnesium")],
  });
  assert.equal(quality.doses, "unverified");
  assert.equal(quality.score, "evidence_only", "evidence is shown, never a dose-adjusted benefit score");
  assert.equal(quality.basis, "member_photos");
});

test("a provider listing with usable doses is scored but not ranked", () => {
  const quality = assessProductQuality({
    masterProduct: master({ verification_status: "go_upc_unverified" }),
    ingredientRows: [ingredient("magnesium")],
    supplementRows: [supplement("magnesium")],
  });
  assert.equal(quality.score, "unverified_product");
  assert.equal(quality.basis, "provider_listing");
});

test("label text without matched actives is text_only; no label data is none", () => {
  const textOnly = assessProductQuality({ masterProduct: master(), ingredientRows: [], supplementRows: [], rawIngredients: true });
  assert.equal(textOnly.ingredients, "text_only");
  assert.equal(textOnly.doses, null);
  assert.equal(textOnly.score, "not_ready");
  const none = assessProductQuality({ masterProduct: master({ ingredient_count: 0 }), ingredientRows: [], supplementRows: [] });
  assert.equal(none.ingredients, "none");
});

test("dose classes come from SUPPRO's own normalisation, as the app renders them", () => {
  const rows = [
    ingredient("magnesium"),
    ingredient("zinc", { dosage_unit: "ml" }),
    ingredient("iron", { dose_confidence: "unverified" }),
    ingredient("calcium", { amount_basis: "per_100g" }),
  ];
  const supplements = rows.map((row) => supplement(row.canonical_supplement_id));
  const scored = scoreProductIngredients({ masterProduct: master(), ingredientRows: rows, supplementRows: supplements });
  for (const entry of scored.scoredIngredients) {
    const row = rows.find((r) => r.canonical_supplement_id === entry.catalogSupplementId || r.canonical_supplement_id === entry.matchedSupplementId) ?? null;
    const expected = entry.normalizedDose?.isScoringEligible ? "usable"
      : entry.normalizedDose?.unavailableReason === "dose_not_verified" ? "unverified" : "unusable";
    assert.equal(classifyScoredDose(entry), expected);
    if (row) {
      const appView = normalizeIngredientDose({
        dosageValue: row.dosage_value, dosageUnit: row.dosage_unit, amountBasis: row.amount_basis, doseConfidence: row.dose_confidence,
      });
      assert.equal(classifyScoredDose(entry) === "usable", appView.isScoringEligible === true && entry.normalizedDose.isScoringEligible === true);
    }
  }
});

test("score readiness agrees with the ranking worker's cached payload for every fixture", () => {
  const fixtures = [
    [master(), [ingredient("magnesium")]],
    [master({ verification_status: "go_upc_unverified" }), [ingredient("magnesium")]],
    [master(), [ingredient("magnesium", { dosage_unit: "ml" })]],
    [master({ verification_status: "dsld_verified" }), [ingredient("magnesium")]],
    [master(), []],
  ];
  for (const [masterProduct, ingredientRows] of fixtures) {
    const supplementRows = [supplement("magnesium")];
    const payload = buildProductScoreCachePayload({ masterProduct, ingredientRows, supplementRows });
    const quality = assessProductQuality({ masterProduct, ingredientRows, supplementRows });
    assert.equal(quality.score === "ready", payload.benefitRows.length > 0 && payload.rankingEligible);
  }
});

test("identity basis follows the catalogue's verification status", () => {
  assert.equal(identityBasisForStatus("verified"), "curated");
  assert.equal(identityBasisForStatus(""), "curated", "the app treats a blank status as verified");
  assert.equal(identityBasisForStatus("dsld_verified"), "nih_label");
  assert.equal(identityBasisForStatus("photo_verified"), "member_photos");
  assert.equal(identityBasisForStatus("ean_search_unverified"), "provider_listing");
  assert.equal(identityBasisForStatus("something_new"), "unknown");
});

test("the loader reads one product with the ranking worker's queries and is cancellable", async () => {
  const reads = [];
  const signals = [];
  // A supabase-js query builder: every filter chains; awaiting it answers.
  const query = (table, data) => {
    const q = new Proxy({}, {
      get(_, name) {
        if (name === "then") return (resolve) => resolve({ data, error: null });
        if (name === "in") return (_column, ids) => { reads.push([table, ids]); return q; };
        if (name === "abortSignal") return (signal) => { signals.push(signal); return q; };
        return () => q;
      },
    });
    return q;
  };
  const admin = {
    from(table) {
      if (table === "supplement_products_master") return query(table, [master()]);
      if (table === "product_active_ingredients") return query(table, [ingredient("magnesium")]);
      return query(table, [supplement("magnesium")]);
    },
  };
  const signal = new AbortController().signal;
  const load = createProductQualityLoader(admin);
  const quality = await load({ productId: "product-a", signal });
  assert.equal(quality?.ingredients, "matched");
  assert.ok(reads.length >= 2);
  assert.ok(signals.length > 0 && signals.every((s) => s === signal));
  assert.equal(await load({ productId: "" }), null);
});

test("product-quality has no scoring rules of its own", () => {
  const source = readFileSync(new URL("../../supabase/functions/_shared/product-quality.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /target_min_value|effective_min_value|validatedDoseFactor|doseFactor\s*=/u);
});
