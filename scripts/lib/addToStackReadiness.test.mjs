import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ADD_LABEL_FIRST_MESSAGE,
  ADD_TO_STACK_ACTIONS,
  SCAN_LABEL_TO_ADD_MESSAGE,
  getAddToStackAction,
} from "../../features/scanner/addToStackReadiness.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("a scanned catalogue product without linked ingredients offers label photos instead of a dead end", () => {
  assert.equal(
    getAddToStackAction({ isSupplementProduct: true, hasLinkedIngredientRows: false, canImproveWithPhotos: true }),
    ADD_TO_STACK_ACTIONS.OFFER_PHOTOS,
  );
  assert.equal(
    getAddToStackAction({ isSupplementProduct: true, hasLinkedIngredientRows: false, canImproveWithPhotos: false }),
    ADD_TO_STACK_ACTIONS.EXPLAIN,
  );
});

test("products with linked ingredients, ingredients themselves and unknown states keep the normal Add to Stack", () => {
  for (const state of [
    { isSupplementProduct: true, hasLinkedIngredientRows: true, canImproveWithPhotos: true },
    { isSupplementProduct: true, hasLinkedIngredientRows: undefined, canImproveWithPhotos: true },
    { isSupplementProduct: false, hasLinkedIngredientRows: false, canImproveWithPhotos: true },
  ]) {
    assert.equal(getAddToStackAction(state), ADD_TO_STACK_ACTIONS.ADD, JSON.stringify(state));
  }
});

test("the messages say what to do and never claim ingredients are known", () => {
  assert.match(ADD_LABEL_FIRST_MESSAGE, /photos of the label/);
  assert.match(SCAN_LABEL_TO_ADD_MESSAGE, /Scan its barcode/);
  assert.doesNotMatch(ADD_LABEL_FIRST_MESSAGE + SCAN_LABEL_TO_ADD_MESSAGE, /linked active ingredients/);
});

test("the product detail reports real linked rows separately from the display-only listing fallback", () => {
  const source = read("src/data/getSupplement.js");
  const flag = source.indexOf("const hasLinkedIngredientRows = linkedIngredients.length > 0;");
  const fallback = source.indexOf("loadMasterJsonIngredientSets(data.active_ingredients_json");
  assert.ok(flag > 0 && fallback > flag, "computed before the listing fallback can fill linkedIngredients");
  assert.match(source, /\n\s+hasLinkedIngredientRows,\n/);
});

test("scan results and the Add form use the readiness check and offer photo improvement", () => {
  const info = read("app/(modals)/modal/supplement-info.jsx");
  assert.match(info, /getAddToStackAction\(\{[\s\S]*?hasLinkedIngredientRows: data\?\.hasLinkedIngredientRows,[\s\S]*?canImproveWithPhotos: canImproveScanWithPhotos,/);
  assert.match(info, /\{ text: "Take label photos", onPress: handleImproveScanWithPhotos \}/);
  const form = read("app/(modals)/modal/supplement.jsx");
  assert.match(form, /Alert\.alert\(ADD_LABEL_FIRST_TITLE, SCAN_LABEL_TO_ADD_MESSAGE\)/);
  assert.doesNotMatch(form, /does not have linked active ingredients yet/);
});
