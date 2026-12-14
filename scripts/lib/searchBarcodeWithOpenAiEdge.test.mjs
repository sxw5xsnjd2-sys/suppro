import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildRetiredBarcodeSearchResult,
  readRetiredRequestBarcode,
  sanitizeRetiredBarcode,
} from "../../supabase/functions/_shared/barcode-ai-search-retired.js";

// search-barcode-with-openai is retired (Phase 0 security). The former AI
// lookup and its tests are in git history; these tests pin the retirement.

const edgeSource = readFileSync(
  new URL("../../supabase/functions/search-barcode-with-openai/index.ts", import.meta.url),
  "utf8",
);

test("the retired function returns the former empty result for any request", () => {
  assert.deepEqual(buildRetiredBarcodeSearchResult("5012345678900"), {
    barcode: "5012345678900",
    product_name: null,
    brand: null,
    serving_size: null,
    ingredients_text: null,
    ingredients: [],
    source_urls: [],
    confidence: "low",
    verification_status: "openai_unverified",
    persisted: false,
  });
  assert.equal(readRetiredRequestBarcode('{"barcode":"5012345678900","productName":"x"}'), "5012345678900");
  assert.equal(readRetiredRequestBarcode("not json"), "");
  assert.equal(readRetiredRequestBarcode('{"barcode":{"$gt":""}}'), "");
  assert.equal(sanitizeRetiredBarcode("<script>50123</script>"), "50123");
  assert.equal(sanitizeRetiredBarcode("1".repeat(40)).length, 14);
});

test("older app builds read the empty result as nothing found", () => {
  // The August app maps product_name || brand; with neither it returns null
  // and the scanner continues to photo recovery.
  const result = buildRetiredBarcodeSearchResult("5012345678900");
  assert.equal(result.product_name || result.brand || "", "");
  assert.deepEqual(result.ingredients, []);
});

test("the retired function makes no AI calls, catalogue writes or secret reads", () => {
  assert.doesNotMatch(edgeSource, /api\.openai\.com|OPENAI_API_KEY|createClient|\.insert\(|\.upsert\(|SERVICE_ROLE/u);
  assert.match(edgeSource, /buildRetiredBarcodeSearchResult\(readRetiredRequestBarcode\(rawBodyText\)\)/u);
});
