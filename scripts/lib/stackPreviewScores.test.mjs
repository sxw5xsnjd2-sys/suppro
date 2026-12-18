// Stack previews must show the evidence score Home and the product page show.
// The server's copy of a product's score is only filled in by a nightly job,
// so a newly added product arrives without one. The real screens, Stack
// payload, product loader and scoring run here against a fake catalogue.
import assert from "node:assert/strict";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";
import { buildProductScoreCachePayload } from "../../supabase/functions/_shared/product-ranking-worker.js";

const ACCOUNT_ID = "6c5b4534-0000-4000-8000-000000000001";
const PHOTO = "fd3f0891-6b63-4636-963f-4d9821807b37";
const NIH = "1bb8e87f-7332-4f68-9742-73bca973a0ee";
const STORED = "22222222-0000-4000-8000-000000000002";
const UNSCORABLE = "33333333-0000-4000-8000-000000000003";
const MAGNESIUM = "11111111-0000-4000-8000-000000000002";
const ZINC = "11111111-0000-4000-8000-000000000003";
const VITAMIN_C = "11111111-0000-4000-8000-000000000004";

const supplement = (id, name, score) => ({ id, name, status: "approved", evidence_score: score, recommended_dose_status: "missing" });
const ingredient = (productId, id, name, dose) => ({
  id: `${productId}:${name}`, product_id: productId, canonical_supplement_id: id, raw_name: name, canonical_name: name,
  display_name: name, ingredient_type: "active", dosage_value: dose, dosage_unit: "mg", dosage_original_text: `${dose} mg`,
  amount_basis: "per_serving", dose_confidence: "verified", dose_review_reason: null,
});
const product = (id, name, status, storedScore = null) => ({
  product_id: id, barcode: "2000000100111", display_name: name, serving_size_text: "1 tablet",
  active_ingredients_json: [], verification_status: status, overall_evidence_score: storedScore,
});
const TABLES = {
  supplements: [supplement(MAGNESIUM, "Magnesium", 70), supplement(ZINC, "Zinc", 65), supplement(VITAMIN_C, "Vitamin C", 60)],
  supplement_products_master: [
    product(PHOTO, "Photo product", "photo_verified"),
    product(NIH, "NIH product", "dsld_verified"),
    // Deliberately not what its ingredient works out to: a stored score wins.
    product(STORED, "Stored product", "verified", 88),
    product(UNSCORABLE, "Unscorable product", "go_upc_unverified"),
  ],
  product_active_ingredients: [
    ingredient(PHOTO, VITAMIN_C, "Vitamin C", 250),
    ingredient(PHOTO, ZINC, "Zinc", 15),
    ingredient(NIH, MAGNESIUM, "Magnesium", 200),
    ingredient(STORED, MAGNESIUM, "Magnesium", 200),
  ],
};

function createCatalogue() {
  const log = { productIds: [], columns: [], tables: new Set(), rpc: [] };
  const from = (table) => {
    log.tables.add(table);
    let rows = TABLES[table] ?? [];
    const query = {
      select(columns) { log.columns.push(`${table}: ${columns}`); return query; },
      eq(column, value) {
        if (table === "supplement_products_master") log.productIds.push(value);
        rows = rows.filter((row) => row[column] === value);
        return query;
      },
      in(column, values) { rows = rows.filter((row) => values.includes(row[column])); return query; },
      order: () => query,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return query;
  };
  return { log, from };
}

// What build_public_stack_items() returns: catalogue details by ID, with the
// stored score.
function serverItems(input) {
  return input.map((entry) => {
    if (entry.type === "custom") return { type: "custom", id: null, name: entry.name, evidence_score: null };
    const row = entry.type === "active_ingredient"
      ? TABLES.supplements.find(({ id }) => id === entry.id)
      : TABLES.supplement_products_master.find(({ product_id: id }) => id === entry.id);
    assert.ok(row, `the server was sent an ID it doesn't know: ${entry.id}`);
    return {
      type: entry.type, id: entry.id, name: row.display_name ?? row.name, brand: null, image_url: null,
      evidence_score: row.overall_evidence_score ?? (entry.type === "active_ingredient" ? row.evidence_score : null),
    };
  });
}

const tracked = (catalogId, name, extra = {}) => ({ id: `tracked-${name}`, catalogId, name, dose: "2 tablets", startDate: "2026-01-01", ...extra });
const STACK = [
  tracked(`product:${PHOTO}`, "Photo product"),
  tracked(`product:${NIH}`, "NIH product"),
  tracked(`product:${STORED}`, "Stored product"),
  tracked(`product:${UNSCORABLE}`, "Unscorable product"),
  tracked(MAGNESIUM, "Magnesium"),
  tracked("custom:abc", "My own mix"),
];

async function settle(view) {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    view.rerender();
  }
}

function createApp({ premium = false, visibility = "private", loadScores = null } = {}) {
  const catalogue = createCatalogue();
  const requests = [];
  const access = {
    hasActiveAccess: premium, isResolved: true, accountAccess: null, stackViewAccess: { remaining: 1 },
    openSubscriptionPaywall() {}, requireMeteredAccess: () => true, requireSubscriptionAccess: () => true,
  };
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": {
        supabase: {
          from: catalogue.from,
          rpc: async (name, args) => {
            catalogue.log.rpc.push({ name, args });
            return { data: serverItems(args.p_items), error: null };
          },
          auth: { getSession: async () => ({ data: { session: null }, error: null }) },
        },
      },
      "@/features/stacks/publicStack": {
        applyPublicProfile: async () => ({ status: "skipped" }),
        usePublicStackState: () => ({
          accountId: ACCOUNT_ID, profileStatus: "ready", syncStatus: "idle",
          profile: { user_id: ACCOUNT_ID, public_id: "p", username: "me", profile_visibility: visibility, stack_visibility: visibility },
        }),
      },
      "@/features/subscriptions/useSubscriptionAccess": { useSubscriptionAccess: () => access },
      "@/features/subscriptions/accountAccessStore": { useAccountAccessStore: { getState: () => ({ applyUsage() {} }) } },
      "@src/lib/invokeAccountFunction": {
        invokeAccountFunction: async (_name, body) => {
          requests.push(body.action);
          if (body.action === "preview") {
            return { preview: { publicId: "other", username: "other", hasPublicStack: true, stackItemCount: 5 } };
          }
          if (body.action === "view_stack") {
            const items = serverItems(app.load("features/stacks/stackPolicy.js").buildPublicStackInput(STACK));
            return { status: "ok", charged: !premium, profile: { publicId: "other", username: "other", stack: { items } } };
          }
          return {};
        },
      },
      "expo-crypto": { randomUUID: () => "session-1" },
      "expo-router": {
        router: { push() {}, back() {}, replace() {}, canGoBack: () => true },
        useLocalSearchParams: () => ({ publicId: "other" }),
        useFocusEffect: (callback) => app.React.useEffect(callback, [callback]),
      },
      ...(loadScores
        ? { "@/features/supplements/getTrackedSupplementEvidenceScores": { getTrackedSupplementEvidenceScores: loadScores } }
        : {}),
    },
  });
  return { app, requests, log: catalogue.log };
}

function shownRatings(view) {
  return Object.fromEntries(
    view
      .findAll((node) => node.name === "PublicStackItemRow")
      .map((node) => [node.props.item.name, node.props.item.evidenceScore]),
  );
}

async function renderMyStack(options) {
  const context = createApp(options);
  context.app.load("features/supplements/store.js").useSupplementsStore.setState({ supplements: STACK });
  const view = context.app.render(context.app.React.createElement(context.app.load("app/me/stack.jsx").default));
  await settle(view);
  return { ...context, view };
}

async function renderOtherMember(options) {
  const context = createApp(options);
  const view = context.app.render(context.app.React.createElement(context.app.load("app/people/[publicId].jsx").default));
  await settle(view);
  if (!options.premium) {
    view.findAll((node) => node.name === "AppButton" && node.props.label === "View Stack")[0].props.onPress();
    await settle(view);
  }
  return { ...context, view };
}

async function homeScores() {
  const { app } = createApp();
  const { getTrackedSupplementEvidenceScores } = app.load("features/supplements/getTrackedSupplementEvidenceScores.js");
  const scores = await getTrackedSupplementEvidenceScores(STACK);
  return Object.fromEntries(STACK.map(({ id, name }) => [name, scores[id]]));
}

async function assertMatchesHome(ratings, label) {
  const home = await homeScores();
  for (const name of ["Photo product", "NIH product"]) {
    assert.ok(Number.isFinite(home[name]), `${name} has a score on Home`);
    assert.equal(ratings[name], Math.round(home[name]), `${label}: ${name}`);
  }
  assert.equal(ratings["Stored product"], 88, `${label}: a stored score is kept`);
  assert.equal(ratings.Magnesium, 70, `${label}: ingredients are unchanged`);
  assert.equal(ratings["Unscorable product"], null, `${label}: no score is made up`);
  assert.equal(ratings["My own mix"], null, `${label}: custom supplements aren't rated`);
}

test("My Stack shows Home's scores, private or public, Free or Premium", async () => {
  for (const premium of [false, true]) {
    for (const visibility of ["private", "public"]) {
      const { view } = await renderMyStack({ premium, visibility });
      await assertMatchesHome(shownRatings(view), `${visibility}, ${premium ? "Premium" : "Free"}`);
      view.getByText("88 out of 100");
    }
  }
});

test("another member's Stack shows the same scores, on Free and on Premium", async () => {
  for (const premium of [false, true]) {
    const { view, requests } = await renderOtherMember({ premium });
    await assertMatchesHome(shownRatings(view), premium ? "Premium" : "Free");
    assert.equal(requests.filter((action) => action === "view_stack").length, 1, "opened once");
  }
});

test("a free member sees no scores before using their Stack view", async () => {
  const context = createApp({ premium: false });
  const view = context.app.render(context.app.React.createElement(context.app.load("app/people/[publicId].jsx").default));
  await settle(view);
  view.getByText("View Stack");
  assert.deepEqual(shownRatings(view), {});
  assert.deepEqual(context.requests, ["preview"]);
  assert.deepEqual(context.log.productIds, []);
});

test("catalogue product IDs survive from the Tracker to the score lookup", async () => {
  const { log } = await renderMyStack();
  const sent = log.rpc[0].args.p_items.filter((item) => item.type === "supplement_product").map((item) => item.id);
  assert.deepEqual(sent.toSorted(), [PHOTO, NIH, STORED, UNSCORABLE].toSorted());
  // Only products without a stored score are looked up, by their own ID.
  assert.deepEqual([...new Set(log.productIds)].toSorted(), [PHOTO, NIH, UNSCORABLE].toSorted());
  // Doses and schedules still never leave the device.
  for (const item of log.rpc[0].args.p_items) {
    assert.ok(Object.keys(item).every((key) => ["type", "id", "name"].includes(key)));
  }
});

test("no Premium evidence is requested", async () => {
  for (const premium of [false, true]) {
    const { log } = await renderMyStack({ premium });
    assert.equal(log.tables.has("supplement_benefits"), false);
    assert.ok(log.columns.every((entry) => !/supplement_benefits|(^|[\s,])evidence\s*(,|$)/u.test(entry.replace(/^\w+: /u, ""))));
  }
});

test("the filled-in score is the one the nightly job will store", async () => {
  const { view } = await renderMyStack();
  const ratings = shownRatings(view);
  for (const masterProduct of TABLES.supplement_products_master.filter(({ product_id: id }) => [PHOTO, NIH].includes(id))) {
    const payload = buildProductScoreCachePayload({
      masterProduct, ingredientRows: TABLES.product_active_ingredients, supplementRows: TABLES.supplements,
    });
    assert.equal(ratings[masterProduct.display_name], Math.round(payload.overallEvidenceScore));
  }
});

test("a failed or slow score lookup still shows the Stack", async () => {
  const failing = await renderMyStack({ loadScores: async () => { throw new Error("offline"); } });
  assert.equal(shownRatings(failing.view)["Photo product"], null);
  assert.equal(shownRatings(failing.view)["Stored product"], 88);

  const { app } = createApp();
  const { fillMissingStackScores } = app.load("features/stacks/stackEvidenceScores.js");
  const items = [{ key: "a", type: "supplement_product", id: PHOTO, name: "Photo product", evidenceScore: null }];
  assert.deepEqual(await fillMissingStackScores(items, { loadScores: () => new Promise(() => {}), waitMs: 5 }), items);
});
