import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

// Exercise the actual Deno entry points. Only the runtime registration and
// Supabase transport are replaced. No URL is passed to the native fetch.
let admin;
let installed;
let transport;
const originalFetch = globalThis.fetch;
const originalDeno = globalThis.Deno;
const fixtureUser = "a0000000-0000-4000-8000-000000000003";
const barcode = "0031604026165";
const settings = {
  SUPABASE_URL: "https://backend.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  OPENAI_API_KEY: "fixture-model",
  REVENUECAT_SECRET_API_KEY: "fixture-subscriptions",
  GO_UPC_API_KEY: "fixture-provider",
};
globalThis.__phase0Client = () => admin;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("jsr:@supabase/functions-js/")) return { url: "data:text/javascript,export{}", shortCircuit: true };
    if (specifier.startsWith("https://esm.sh/@supabase/supabase-js")) {
      return { url: "data:text/javascript,export const createClient=globalThis.__phase0Client", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
globalThis.Deno = { env: { get: (key) => settings[key] }, serve: (handler) => { installed = handler; } };
globalThis.fetch = (url, options) => transport(String(url), options);
after(() => {
  hooks.deregister();
  globalThis.fetch = originalFetch;
  if (originalDeno) globalThis.Deno = originalDeno;
  else delete globalThis.Deno;
  delete globalThis.__phase0Client;
});

let generation = 0;
async function handler(name, user = { id: fixtureUser }) {
  const calls = [];
  admin = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from(table) {
      calls.push({ table });
      if (table === "supplements") return { select: () => ({ in: () => ({ limit: async () => ({ data: [{ id: "mineral", name: "Catalogue fixture" }] }) }) }) };
      if (table === "account_entitlement_cache") return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }), upsert: async () => ({}) };
      if (table === "supplement_product_source_links") return { upsert: async (rows) => { calls.push({ links: rows }); return {}; } };
      if (table === "supplement_products_master") return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
      throw new Error("Unexpected table " + table);
    },
    rpc(rpc, args) {
      calls.push({ rpc, args });
      if (rpc === "enforce_edge_function_quota") return { single: async () => ({ data: { allowed: true } }) };
      if (rpc === "persist_scan_catalogue_product") return Promise.resolve({ data: {
        written: true, productId: "fixture-product", createdProduct: true, ingredientsText: args.p_data.ingredientsText,
        linkedIngredientCount: args.p_data.linkLabelIngredients ? args.p_data.activeIngredients.length : 0,
        master: { display_name: args.p_name, active_ingredients_json: args.p_data.activeIngredients, verification_status: args.p_source === "dsld" ? "dsld_verified" : "go_upc_unverified" },
      } });
      if (rpc === "enqueue_product_score_refresh") return Promise.resolve({});
      throw new Error("Unexpected RPC " + rpc);
    },
  };
  const network = [];
  transport = async (url) => { network.push(url); throw new Error("Fixture transport is closed"); };
  await import(`../../supabase/functions/${name}/index.ts?fixture=${++generation}`);
  const serve = installed;
  return {
    calls, network,
    async send(payload, auth = "fixture-member", headers = {}) {
      const response = await serve(new Request("https://edge.invalid", {
        method: "POST", headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

test("released barcode clients receive a normal miss and old member submissions remain displayable", async () => {
  const retired = await handler("search-barcode-with-openai");
  const miss = await retired.send({ barcode, productName: "July fixture" });
  assert.equal(miss.status, 200);
  assert.deepEqual(miss.body.ingredients, []);
  assert.equal(miss.body.persisted, false);
  assert.deepEqual(retired.calls, []);
  assert.deepEqual(retired.network, []);
  const persist = await handler("persist-go-upc-product");
  const declined = await persist.send({ source: "ean_search", barcode, productName: "October fixture", active_ingredients_json: [{ name: "Client input" }] });
  assert.deepEqual(declined, { status: 200, body: { persisted: false, code: "unverified_source" } });
  assert.equal(persist.calls.some((c) => c.rpc === "persist_scan_catalogue_product"), false);
  assert.deepEqual(persist.network, []);
});

test("guest onboarding may display its lookup but its optional catalogue write is rejected before work", async () => {
  const edge = await handler("persist-go-upc-product", { id: fixtureUser, is_anonymous: true });
  assert.equal((await edge.send({ source: "dsld", dsldId: 2, barcode })).status, 401);
  assert.deepEqual(edge.calls, []);
  assert.deepEqual(edge.network, []);
});

test("the DSLD entry point writes only its matched NIH label even with both old and current ingredient fields", async () => {
  const edge = await handler("persist-go-upc-product");
  transport = async (url) => {
    assert.match(url, /^https:\/\/api\.ods\.od\.nih\.gov\/dsld\/v9\/label\/42$/);
    return Response.json({ id: 42, fullName: "Provider label", upcSku: barcode.slice(1),
      ingredientRows: [{ name: "Provider mineral", quantity: [{ quantity: null, unit: "mg" }] }] });
  };
  const answer = await edge.send({ source: "dsld", dsldId: 42, barcode, barcodeType: "ean13", productName: "Client",
    sourceIngredients: [{ name: "Client", dosageValue: 99 }], activeIngredientsJson: [{ name: "Client" }], dsldConfidence: "high" });
  assert.equal(answer.status, 200);
  const args = edge.calls.find((c) => c.rpc === "persist_scan_catalogue_product").args;
  assert.equal(args.p_name, "Provider label");
  assert.equal(args.p_data.activeIngredients[0].dosageValue, null);
  assert.doesNotMatch(JSON.stringify(args), /Client/);
  assert.equal(answer.body.productId, "fixture-product");
  assert.equal(args.p_data.linkLabelIngredients, true, "NIH label rows are linked for Add to Stack");
});

test("a provider label saved by scan-barcode is linked for Add to Stack with its stated doses", async () => {
  const edge = await handler("persist-go-upc-product");
  const answer = await edge.send({
    source: "go_upc", barcode, barcodeType: "ean13", productName: "Zinc fixture",
    ingredientsText: "Zinc (as zinc picolinate) 25 mg", onBehalfOfUserId: fixtureUser,
  }, "fixture-service", { apikey: "fixture-service" });
  assert.equal(answer.status, 200);
  const args = edge.calls.find((c) => c.rpc === "persist_scan_catalogue_product").args;
  assert.equal(args.p_data.linkLabelIngredients, true);
  assert.deepEqual(
    args.p_data.activeIngredients.map((row) => [row.name, row.dosageValue, row.dosageUnit]),
    [["Zinc (as zinc picolinate)", 25, "mg"]],
  );
  assert.equal(answer.body.linkedIngredientCount, 1);
  assert.deepEqual(edge.network, []);
});

test("ingredient text that came from AI research is stored for display but never linked", async () => {
  const edge = await handler("persist-go-upc-product");
  const answer = await edge.send({
    source: "go_upc_plus_openai", barcode, barcodeType: "ean13", productName: "Researched fixture",
    ingredientsText: "Zinc 25 mg", onBehalfOfUserId: fixtureUser,
  }, "fixture-service", { apikey: "fixture-service" });
  assert.equal(answer.status, 200);
  const args = edge.calls.find((c) => c.rpc === "persist_scan_catalogue_product").args;
  assert.equal(args.p_data.linkLabelIngredients, false);
  assert.equal(answer.body.linkedIngredientCount, 0);
});

test("federated search only persists a provider match and attributes the save and source link to the verified identities", async () => {
  const edge = await handler("resolve-supplement-product");
  let found = false;
  const saves = [];
  transport = async (url, options) => {
    if (url.startsWith("https://go-upc.com/")) return found ? Response.json({ code: barcode, product: { name: "Go fixture" } }) : new Response(null, { status: 404 });
    if (url === "https://backend.invalid/functions/v1/persist-go-upc-product") {
      saves.push(JSON.parse(options.body));
      return Response.json({ productId: "fixture-product" });
    }
    throw Error("Unknown fixture provider");
  };
  const body = { candidate: { provider: "ean_search", providerStableId: barcode, barcode, name: "App fallback", brand: "App brand", verificationStatus: "verified" } };
  assert.equal((await edge.send(body)).body.status, "incomplete");
  assert.equal(saves.length, 0);
  found = true;
  assert.equal((await edge.send(body)).body.status, "resolved");
  assert.equal(saves[0].onBehalfOfUserId, fixtureUser);
  assert.equal(saves[0].productName, "Go fixture");
  assert.doesNotMatch(JSON.stringify(saves), /App fallback|App brand/);
  const link = edge.calls.find((c) => c.links).links[0];
  assert.equal(link.provider_stable_id, barcode);
  assert.equal(link.source_metadata.verificationStatus, "go_upc_unverified");
});

test("Premium chat and summary support historical bodies, protected context, native refusals and subscription outages", async () => {
  const edge = await handler("ai-supplement");
  let entitlement = "free";
  let message = { content: JSON.stringify({ decision: "answer", reply: "Your sleep reading is in your tracked data." }) };
  let model;
  let count = 0;
  transport = async (url, opts) => {
    if (url.startsWith("https://api.revenuecat.com/")) {
      if (entitlement === "outage") return new Response("personal detail", { status: 500 });
      return Response.json({ subscriber: { entitlements: entitlement === "premium" ? { "Suppro Premium": { expires_date: null } } : {} } });
    }
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    model = JSON.parse(opts.body);
    count++;
    return Response.json({ choices: [{ message }] });
  };
  const historical = { mode: "chat", question: "How has my sleep changed?", conversation: [{ role: "assistant", content: "Earlier fixture" }],
    stats: { evidenceCatalog: { bySupplement: { fake: "Old app catalogue" } }, supplements: [{ name: "Member fixture", daysOfWeek: [0] }] } };
  assert.equal((await edge.send(historical)).status, 403);
  entitlement = "outage";
  const unavailable = await edge.send(historical);
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(JSON.stringify(unavailable.body), /personal detail/);
  assert.equal(count, 0);
  entitlement = "premium";
  assert.equal((await edge.send(historical)).body.decision, "answer");
  assert.doesNotMatch(JSON.stringify(model.messages.filter((m) => m.role === "system")), /Member fixture|Earlier fixture|Catalogue fixture/);
  assert.doesNotMatch(JSON.stringify(model.messages), /Old app catalogue/);
  assert.match(JSON.stringify(model.messages), /Catalogue fixture/);
  message = { refusal: "Fixture refusal", content: JSON.stringify({ decision: "answer", reply: "This text must be discarded" }) };
  const refusal = await edge.send({ ...historical, question: "Should I stop my prescription?" });
  assert.equal(refusal.body.decision, "refuse");
  assert.doesNotMatch(refusal.body.reply, /discarded/);
  const refusedSummary = await edge.send({ generatedForDate: "2026-12-12", stats: {} });
  assert.match(refusedSummary.body.summary, /safe summary/);
  message = { content: JSON.stringify({ summary: "A fixture daily summary", recommendations: [] }) };
  assert.deepEqual((await edge.send({ generatedForDate: "2026-12-12", stats: { adherence: { score: 0 } } })).body, { summary: "A fixture daily summary", recommendations: [] });
  assert.equal(edge.calls.filter((c) => c.table === "supplements").length, 1);
});
