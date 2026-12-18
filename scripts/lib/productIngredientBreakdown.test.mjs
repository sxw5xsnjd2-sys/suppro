// A product page must describe every ingredient it lists. The real page and
// the real product loader run against a fake catalogue holding a photo-added
// product (barcodes E and F in the device tests) whose two ingredients have
// the same description.
import assert from "node:assert/strict";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";

const PRODUCT_ID = "d15349d2-939a-4a2a-9bf9-6f8f6019134f";
const DESCRIPTION = "Local test supplement";
const ingredient = (id, name, dose) => ({
  product_id: PRODUCT_ID, canonical_supplement_id: id, raw_name: name, canonical_name: name, display_name: name,
  ingredient_type: "active", dosage_value: dose, dosage_unit: "mg", dosage_original_text: `${dose} mg`,
  amount_basis: "per_serving", resolution_status: "matched", dose_confidence: "verified", dose_review_reason: null,
});
const supplement = (id, name, score) => ({
  id, name, status: "approved", evidence_score: score, what_is_it: DESCRIPTION, risks_and_interactions: DESCRIPTION,
  recommended_dose_status: "missing",
});
const TABLES = {
  supplement_products_master: [{
    product_id: PRODUCT_ID, barcode: "2000000100036", display_name: "Zinc + Vitamin C", serving_size_text: "1 tablet",
    active_ingredients_json: [], verification_status: "photo_verified", photo_improvement_revision: 1,
  }],
  product_active_ingredients: [ingredient("c", "Vitamin C", 250), ingredient("z", "Zinc", 15)],
  supplements: [supplement("c", "Vitamin C", 60), supplement("z", "Zinc", 65)],
};

function fakeQuery(table) {
  const rows = TABLES[table] ?? [];
  const result = Promise.resolve({ data: rows, error: null });
  const query = new Proxy({}, {
    get(_target, property) {
      if (property === "then") return result.then.bind(result);
      if (property === "maybeSingle" || property === "single") return async () => ({ data: rows[0] ?? null, error: null });
      return () => query;
    },
  });
  return query;
}

async function renderProductPage({ premium }) {
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": {
        supabase: {
          from: fakeQuery,
          auth: { getUser: async () => ({ data: { user: null }, error: null }), getSession: async () => ({ data: { session: null }, error: null }) },
        },
      },
      "expo-web-browser": { maybeCompleteAuthSession() {} },
      "react-native-reanimated": {
        __esModule: true,
        default: { View: "View", Text: "Text", createAnimatedComponent: (component) => component },
        Easing: new Proxy({}, { get: () => () => (value) => value }),
        cancelAnimation() {},
        ReduceMotion: { System: "system", Always: "always", Never: "never" },
        interpolate: (value) => value,
        runOnJS: (callback) => callback,
        useAnimatedProps: (build) => build(),
        useAnimatedReaction() {},
        useAnimatedStyle: (build) => build(),
        useDerivedValue: (build) => ({ value: build() }),
        useReducedMotion: () => true,
        useSharedValue: (value) => ({ value }),
        withDelay: (_delay, value) => value,
        withTiming: (value) => value,
      },
      "expo-router": {
        router: { push() {}, back() {}, replace() {}, canGoBack: () => true },
        useLocalSearchParams: () => ({ id: `product:${PRODUCT_ID}`, name: "Zinc + Vitamin C" }),
      },
      "@/features/subscriptions/useSubscriptionAccess": {
        useSubscriptionAccess: () => ({
          hasActiveAccess: premium, isResolved: true, openSubscriptionPaywall() {}, requireSubscriptionAccess: () => true,
          runWithSubscriptionAccess: (_action, run) => run(), scanAccess: { status: "available" },
        }),
      },
    },
  });
  const page = app.load("app/(modals)/modal/supplement-info.jsx");
  const view = app.render(app.React.createElement(page.default));
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    view.rerender();
  }
  return view;
}

test("the page lists and describes both ingredients, on Free and on Premium", async () => {
  for (const premium of [false, true]) {
    const tier = premium ? "Premium" : "Free";
    const view = await renderProductPage({ premium });
    view.getByText("Ingredients");
    view.getByText("250 mg");
    view.getByText("15 mg");
    for (const section of ["Ingredient breakdown", "Risks & Interactions"]) {
      view.getByText(section);
      const entries = view
        .findAll((node) => typeof node.type === "string" && node.props.accessibilityLabel?.endsWith(` in ${section}`))
        .map((node) => node.props.accessibilityLabel);
      assert.deepEqual(entries, [
        `Expand details for Vitamin C in ${section}`,
        `Expand details for Zinc in ${section}`,
      ], `${tier}: ${section}`);
    }
    view.press(view.getByLabel("Expand details for Zinc in Ingredient breakdown"));
    view.getByText(DESCRIPTION);
  }
});
