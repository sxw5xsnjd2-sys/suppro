import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import {
  AI_ENRICHMENT_GLOBAL_QUOTA_USER_ID,
  buildVerifiedDsldBody,
  createAiEnrichmentGate,
  createPersistRequestAuthorizer,
  isSameBarcode,
  isTrustedImageUrl,
  PERSIST_GLOBAL_QUOTA_USER_ID,
  planUserPersistence,
  readPersistSecurityConfig,
} from "../../supabase/functions/_shared/persist-product-policy.js";

const SERVICE_ROLE_JWT = [
  "eyJhbGciOiJIUzI1NiJ9",
  Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
  "signature",
].join(".");
const ANON_JWT = [
  "eyJhbGciOiJIUzI1NiJ9",
  Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url"),
  "signature",
].join(".");
const USER_ID = "11111111-1111-4111-8111-111111111111";
const BARCODE = "0031604026165";

const DSLD_LABEL = {
  id: 12345,
  fullName: "Magnesium Glycinate 200 mg",
  brandName: "Example Labs",
  upcSku: "0 31604 02616 5",
  servingSizes: [{ minQuantity: 2, unit: "Capsule(s)" }],
  ingredientRows: [
    { name: "Magnesium", category: "mineral", quantity: [{ quantity: 200, unit: "mg" }] },
  ],
};

function okQuota() {
  return mock.fn(async () => ({ ok: true }));
}

function createAuthorizer(overrides = {}) {
  const deps = {
    authenticateUser: mock.fn(async () => ({ ok: true, user: { id: USER_ID } })),
    enforceQuota: okQuota(),
    fetchDsldLabel: mock.fn(async () => DSLD_LABEL),
    lookupOpenFoodFacts: mock.fn(async () => ({ status: "not_found" })),
    config: readPersistSecurityConfig(() => ""),
    serviceRoleKey: SERVICE_ROLE_JWT,
    internalServiceRoleKey: "",
    ...overrides,
  };
  return { deps, authorize: createPersistRequestAuthorizer(deps) };
}

const userAuth = { authorizationHeader: "Bearer user-session-token" };

test("configuration: 500 saves a day by default, AI enrichment off unless switched on", () => {
  const defaults = readPersistSecurityConfig(() => "");
  assert.equal(defaults.globalDailyLimit, 500);
  assert.equal(defaults.aiEnrichmentEnabled, false);
  assert.equal(defaults.aiEnrichmentGlobalDailyLimit, 100);
  const env = { PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT: "750", PERSIST_AI_ENRICHMENT_ENABLED: "TRUE" };
  const custom = readPersistSecurityConfig((name) => env[name] ?? "");
  assert.equal(custom.globalDailyLimit, 750);
  assert.equal(custom.aiEnrichmentEnabled, true);
  for (const bad of ["0", "-5", "lots", "1.5e9x", "12.5", "9999999999"]) {
    assert.equal(
      readPersistSecurityConfig((name) => (name === "PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT" ? bad : "")).globalDailyLimit,
      500,
      bad
    );
  }
  assert.equal(readPersistSecurityConfig((name) => (name === "PERSIST_AI_ENRICHMENT_ENABLED" ? "yes" : "")).aiEnrichmentEnabled, false);
});

test("requests without a token, with the anon key, or from guests are refused", async () => {
  const { authorize, deps } = createAuthorizer({
    authenticateUser: mock.fn(async (header) =>
      header.includes(ANON_JWT) || header.includes("guest")
        ? { ok: false, status: 401, body: { error: "Unauthorized" } }
        : { ok: true, user: { id: USER_ID } }
    ),
  });
  for (const authorizationHeader of ["", `Bearer ${ANON_JWT}`, "Bearer guest-session"]) {
    const result = await authorize({ authorizationHeader, body: { source: "dsld", dsldId: 12345 } });
    assert.equal(result.ok, false, authorizationHeader);
    assert.equal(result.status, 401);
    assert.deepEqual(result.body, { error: "Unauthorized" });
  }
  assert.equal(deps.enforceQuota.mock.callCount(), 0, "no quota is used by refused callers");
  assert.equal(deps.fetchDsldLabel.mock.callCount(), 0);
});

test("an unavailable auth service refuses the save", async () => {
  const { authorize } = createAuthorizer({
    authenticateUser: mock.fn(async () => {
      throw new Error("auth down");
    }),
  });
  const result = await authorize({ ...userAuth, body: { source: "dsld", dsldId: 1 } });
  assert.equal(result.status, 401);
});

test("internal callers keep their trusted body, with the member's quota when named", async () => {
  const { authorize, deps } = createAuthorizer();
  const body = { source: "go_upc", productName: "Server copy", onBehalfOfUserId: USER_ID };
  const result = await authorize({ authorizationHeader: `Bearer ${SERVICE_ROLE_JWT}`, body });
  assert.equal(result.ok, true);
  assert.equal(result.callerKind, "internal");
  assert.equal(result.userId, USER_ID);
  assert.equal(result.body, body);
  assert.deepEqual(
    deps.enforceQuota.mock.calls.map((call) => call.arguments[0].policyKey),
    ["persist-product", "persist-product-global"]
  );

  // A missing member on an old internal request fails closed.
  const resolve = createAuthorizer();
  const plain = await resolve.authorize({ authorizationHeader: `Bearer ${SERVICE_ROLE_JWT}`, body: { source: "dsld" } });
  assert.equal(plain.ok, false);
  assert.equal(plain.status, 403);
  assert.equal(resolve.deps.enforceQuota.mock.callCount(), 0);
});

test("members can't claim to act for someone else", async () => {
  const { authorize } = createAuthorizer();
  const result = await authorize({
    ...userAuth,
    body: { source: "dsld", dsldId: 12345, barcode: BARCODE, onBehalfOfUserId: "22222222-2222-4222-8222-222222222222" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.userId, USER_ID);
});

test("Go-UPC, EAN-Search and Healthcare API data from the app is declined without a provider request or global save slot", async () => {
  for (const source of ["go_upc", "go_upc_plus_openai", "ean_search", "ean_search_plus_openai", "healthcare_api", "", "made_up"]) {
    const { authorize, deps } = createAuthorizer();
    const result = await authorize({ ...userAuth, body: { source, productName: "Fake", barcode: BARCODE } });
    assert.equal(result.ok, false, source);
    assert.equal(result.status, 200, "old apps keep showing their product");
    assert.deepEqual(result.body, { persisted: false, code: "unverified_source" });
    assert.equal(deps.enforceQuota.mock.callCount(), 1);
    assert.equal(deps.fetchDsldLabel.mock.callCount(), 0);
    assert.equal(deps.lookupOpenFoodFacts.mock.callCount(), 0);
  }
  assert.equal(planUserPersistence("DSLD"), "verify_dsld");
});

test("DSLD saves use the server's copy of the label and ignore the app's ingredients", async () => {
  const { authorize, deps } = createAuthorizer();
  const result = await authorize({
    ...userAuth,
    body: {
      source: "dsld",
      dsldId: 12345,
      barcode: BARCODE,
      barcodeType: "ean13",
      productName: "Totally Real Product",
      sourceIngredients: [{ name: "Invented", dosageValue: 9999, dosageUnit: "mg" }],
      exactBarcodeMatch: true,
      dsldConfidence: "high",
      imageUrl: "https://go-upc.s3.amazonaws.com/images/1.png",
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.callerKind, "user");
  assert.equal(deps.fetchDsldLabel.mock.calls[0].arguments[0], "12345");
  assert.equal(result.body.productName, "Magnesium Glycinate 200 mg");
  assert.equal(result.body.brand, "Example Labs");
  assert.equal(result.body.servingSizeText, "2 Capsule(s)");
  assert.deepEqual(result.body.sourceIngredients, [
    { name: "Magnesium", dosageValue: 200, dosageUnit: "mg", dosageDisplay: "200 mg", ingredientType: "mineral", parentBlend: null },
  ]);
  assert.equal(result.body.imageUrl, null, "the app cannot associate an unrelated photo with a verified label");
});

test("DSLD saves are declined when the label doesn't match, is missing or can't be fetched", async () => {
  const cases = [
    { label: { ...DSLD_LABEL, upcSku: "0 99999 99999 9" }, why: "different barcode" },
    { label: null, why: "NIH unreachable or no such label" },
    { label: { ...DSLD_LABEL, ingredientRows: [] }, why: "no ingredients" },
  ];
  for (const { label, why } of cases) {
    const { authorize } = createAuthorizer({ fetchDsldLabel: mock.fn(async () => label) });
    const result = await authorize({ ...userAuth, body: { source: "dsld", dsldId: 12345, barcode: BARCODE } });
    assert.equal(result.status, 200, why);
    assert.deepEqual(result.body, { persisted: false, code: "dsld_label_unverified" }, why);
  }
  const noId = createAuthorizer({ fetchDsldLabel: mock.fn(async (id) => (id ? DSLD_LABEL : null)) });
  const missing = await noId.authorize({ ...userAuth, body: { source: "dsld", dsldId: "../etc", barcode: BARCODE } });
  assert.deepEqual(missing.body, { persisted: false, code: "dsld_label_unverified" });
});

test("Open Food Facts saves use the server's own Open Food Facts copy", async () => {
  const { authorize } = createAuthorizer({
    lookupOpenFoodFacts: mock.fn(async () => ({
      status: "found",
      product: {
        barcode: BARCODE, productName: "Vitamin C 1000mg",
        brand: "Example",
        ingredientsText: "Vitamin C (ascorbic acid) 1000 mg",
        servingSizeText: "60 tablets",
        imageUrl: "https://images.openfoodfacts.org/images/products/1.jpg",
      },
    })),
  });
  const result = await authorize({
    ...userAuth,
    body: { source: "open_food_facts_plus_openai", barcode: BARCODE, productName: "Edited", ingredientsText: "Invented 5000 mg" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.body.source, "open_food_facts");
  assert.equal(result.body.productName, "Vitamin C 1000mg");
  assert.equal(result.body.ingredientsText, "Vitamin C (ascorbic acid) 1000 mg");
  assert.equal(result.body.imageProvider, "open_food_facts");

  const missing = createAuthorizer({ lookupOpenFoodFacts: mock.fn(async () => ({ status: "unavailable" })) });
  const declined = await missing.authorize({ ...userAuth, body: { source: "open_food_facts", barcode: BARCODE } });
  assert.deepEqual(declined.body, { persisted: false, code: "open_food_facts_unverified" });
});

test("quota limits apply per member and globally, and an unavailable quota service refuses", async () => {
  const limited = createAuthorizer({
    enforceQuota: mock.fn(async ({ policyKey }) =>
      policyKey === "persist-product-global"
        ? { ok: false, status: 429, body: { error: "Product saving is paused for today.", code: "daily_quota_exceeded" }, headers: { "Retry-After": "60" } }
        : { ok: true }
    ),
  });
  const result = await limited.authorize({ ...userAuth, body: { source: "dsld", dsldId: 12345, barcode: BARCODE } });
  assert.equal(result.status, 429);
  assert.equal(limited.deps.fetchDsldLabel.mock.callCount(), 0);
  assert.equal(result.headers["Retry-After"], "60");
  const globalCall = limited.deps.enforceQuota.mock.calls[1].arguments[0];
  assert.equal(globalCall.userId, PERSIST_GLOBAL_QUOTA_USER_ID);
  assert.equal(globalCall.dailyLimitOverride, 500);

  const down = createAuthorizer({
    enforceQuota: mock.fn(async () => ({ ok: false, status: 500, body: { error: "Rate limit check failed." } })),
  });
  const refused = await down.authorize({ ...userAuth, body: { source: "dsld", dsldId: 12345, barcode: BARCODE } });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 500);
});

test("verification waits for admission to both persistence quotas", async () => {
  const order = [];
  let releaseQuota;
  const quotaGate = new Promise((resolve) => (releaseQuota = resolve));
  const { authorize } = createAuthorizer({
    enforceQuota: mock.fn(async () => {
      order.push("quota");
      await quotaGate;
      return { ok: true };
    }),
    fetchDsldLabel: mock.fn(async () => {
      order.push("label");
      return DSLD_LABEL;
    }),
  });
  const pending = authorize({ ...userAuth, body: { source: "dsld", dsldId: 12345, barcode: BARCODE } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["quota"], "a blocked member cannot fan out provider work");
  releaseQuota();
  assert.equal((await pending).ok, true);
  assert.deepEqual(order, ["quota", "quota", "label"]);
});

test("paid AI enrichment stays off by default and fails closed", async () => {
  const quota = okQuota();
  const off = createAiEnrichmentGate({ config: readPersistSecurityConfig(() => ""), enforceQuota: quota });
  assert.equal(await off({ userId: USER_ID, barcode: BARCODE, barcodeType: "ean13" }), false);
  assert.equal(quota.mock.callCount(), 0);

  const onConfig = readPersistSecurityConfig((name) => (name === "PERSIST_AI_ENRICHMENT_ENABLED" ? "true" : ""));
  const on = createAiEnrichmentGate({ config: onConfig, enforceQuota: okQuota(), claimProduct: async () => true });
  assert.equal(await on({ userId: USER_ID, barcode: BARCODE, barcodeType: "ean13" }), true);

  const capped = createAiEnrichmentGate({
    config: onConfig,
    enforceQuota: mock.fn(async ({ userId }) => ({ ok: userId !== AI_ENRICHMENT_GLOBAL_QUOTA_USER_ID })),
  });
  assert.equal(await capped({ userId: USER_ID, barcode: BARCODE, barcodeType: "ean13" }), false);
  const broken = createAiEnrichmentGate({
    config: onConfig,
    enforceQuota: mock.fn(async () => {
      throw new Error("quota down");
    }),
  });
  assert.equal(await broken({ userId: USER_ID, barcode: BARCODE, barcodeType: "ean13" }), false);
});


test("paid research rejects unsupported barcode types before consuming quota", async () => {
  const config = readPersistSecurityConfig(
    (name) => name === "PERSIST_AI_ENRICHMENT_ENABLED" ? "true" : ""
  );

  const quota = okQuota();
  const claim = mock.fn(async () => true);

  const gate = createAiEnrichmentGate({
    config,
    enforceQuota: quota,
    claimProduct: claim
  });

  for (const barcodeType of ["code128", "code39", "code93", "", undefined]) {
    assert.equal(
      await gate({ userId: USER_ID, barcode: BARCODE, barcodeType }),
      false
    );
  }

  assert.equal(quota.mock.callCount(), 0);
  assert.equal(claim.mock.callCount(), 0);

  assert.equal(
    await gate({ userId: USER_ID, barcode: BARCODE, barcodeType: "ean13" }),
    true
  );
});

test("barcode matching and image hosts", () => {
  assert.equal(isSameBarcode("0 31604 02616 5", "031604026165"), true);
  assert.equal(isSameBarcode("031604026165", "0031604026165"), true);
  assert.equal(isSameBarcode("031604026166", "031604026165"), false);
  assert.equal(isSameBarcode("", ""), false);
  assert.equal(isTrustedImageUrl("https://go-upc.s3.amazonaws.com/a.png"), true);
  assert.equal(isTrustedImageUrl("https://images.openfoodfacts.org/a.jpg"), true);
  assert.equal(isTrustedImageUrl("http://go-upc.s3.amazonaws.com/a.png"), false);
  assert.equal(isTrustedImageUrl("https://evil.example/a.png"), false);
  assert.equal(isTrustedImageUrl("https://go-upc.s3.amazonaws.com.evil.example/a.png"), false);
  assert.equal(buildVerifiedDsldBody({ label: DSLD_LABEL, barcode: BARCODE, barcodeType: "ean13", requestBody: { imageUrl: "https://evil.example/x.png" } }).imageUrl, null);
});

test("persist-go-upc-product authorises before reading product data, and gates AI enrichment", () => {
  const source = readFileSync(
    new URL("../../supabase/functions/persist-go-upc-product/index.ts", import.meta.url),
    "utf8"
  );
  const authorizeIndex = source.indexOf("await authorizePersistRequest({");
  assert.ok(authorizeIndex > 0);
  assert.ok(authorizeIndex < source.indexOf("const barcodeType = canonicalizeBarcodeType(body?.barcodeType);"));
  assert.match(source, /body = authorization\.body;/u);
  assert.match(source, /!ingredientsText &&\s*\(await allowAiEnrichment\(\{ userId: authorization\.userId, barcode: storageBarcode, barcodeType \}\)\)/u);
  assert.doesNotMatch(source, /details:\s*error/u);
});


test("retail and alphanumeric identifiers keep their identity", () => {
  assert.equal(isSameBarcode("RX-1234", "RX-1234", "code128"), true);
  assert.equal(isSameBarcode("RX-1234", "1234", "code128"), false);
  assert.equal(isSameBarcode("12-3456", "123456", "code39"), false);
  assert.equal(isSameBarcode("00001234", "1234"), false);
  assert.equal(isSameBarcode("0042100005264", "04252614", "upc_e"), true);
  assert.equal(isSameBarcode("0042100005264", "425261", "upc_e"), true);
  assert.equal(isSameBarcode("0042100005264", "04252613", "upc_e"), false);
  assert.equal(isSameBarcode("0042100005264", "04252614", "ean8"), false);
});
