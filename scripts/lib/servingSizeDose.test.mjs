// The Dose field starts from the product label's serving size. The wording and
// provenance rules are tested directly; the supplement form is rendered for
// real with a fake catalogue.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createComponentHarness } from "./componentHarness.mjs";
import {
  formatServingSizeAsDose,
  getLabelServingDose,
} from "../../features/supplements/servingSizeDose.js";
import { buildVerifiedDsldBody } from "../../supabase/functions/_shared/persist-product-policy.js";

const HELPER = "Based on the label’s serving size. Adjust if needed.";

test("label wording becomes plain dose text", () => {
  for (const [label, dose] of [
    ["2 Capsule(s)", "2 capsules"],
    ["1 Capsule(s)", "1 capsule"],
    ["2 Capsule(s) | servings per container: 60", "2 capsules"],
    ["2 Gummy(ies)", "2 gummies"],
    ["1 Softgel Capsule(s)", "1 softgel"],
    ["2 Vegetarian Capsule(s)", "2 vegetarian capsules"],
    ["1 tablet", "1 tablet"],
    ["Serving size: 3 Tablets", "3 tablets"],
    ["One (1) caplet", "1 caplet"],
    ["2 (two) softgels.", "2 softgels"],
    ["1 scoop (about 5 g)", "1 scoop"],
    ["1 capsule per serving", "1 capsule"],
    ["5 Gram(s)", "5 g"],
    ["2.5 mL", "2.5 ml"],
    ["½ teaspoon", "1/2 teaspoon"],
    ["1½ scoops", "1 1/2 scoops"],
    ["1.0 Tablet(s)", "1 tablet"],
    ["30 drops", "30 drops"],
  ]) {
    assert.equal(formatServingSizeAsDose(label), dose, label);
  }
});

test("missing, ambiguous and unknown wording is left blank, and no frequency is ever taken from it", () => {
  for (const label of [
    null, undefined, "", "   ", "not available", "1 serving", "Capsule(s)", "0 capsules",
    "1-2 capsules", "1 – 2 capsules", "1 to 2 Capsule(s)", "1 or 2 capsules", "up to 3 tablets",
    "2 Capsule(s) or 1 Capsule(s)", "1 capsule or 5 ml", "Adults: 2 capsules",
    "2 capsules daily", "2 capsules per day", "1 tablet twice a day", "Take 2 capsules", "1 capsule 3 times daily",
    "one (2) capsules", "per capsule", "500 mg", "2000 IU", "60 tablets", "2 blobs", "2 x 1 capsule",
  ]) {
    assert.equal(formatServingSizeAsDose(label), null, String(label));
  }
});

const row = (verification_status, name_source, serving_size_text = "2 Capsule(s)") =>
  ({ verification_status, name_source, serving_size_text });

test("only serving sizes read from the label are used; the verified flag alone isn't enough", () => {
  assert.equal(getLabelServingDose(row("dsld_verified", "dsld")), "2 capsules");
  assert.equal(getLabelServingDose(row("photo_verified", "photo_rescue_ai")), "2 capsules");
  for (const [status, source] of [
    ["verified", "ai"], ["verified", "raw"], ["verified", "curated"], ["verified", "dsld"], ["verified", null], [null, "ai"],
    ["go_upc_unverified", "go_upc"], ["ean_search_unverified", "ean_search"], ["open_food_facts_unverified", "open_food_facts"],
    ["healthcare_api_unverified", "healthcare_api"], ["photo_verified", "go_upc"], ["dsld_verified", "ai"], ["something_new", "dsld"],
  ]) {
    assert.equal(getLabelServingDose(row(status, source)), null, `${status} / ${source}`);
  }
  assert.equal(getLabelServingDose(null), null);
});

test("an NIH label with a range or several servings is saved as such, so it stays blank", () => {
  const saved = (servingSizes) => buildVerifiedDsldBody({
    label: {
      id: 1, fullName: "Magnesium", upcSku: "0031604026165", servingSizes,
      ingredientRows: [{ name: "Magnesium", quantity: [{ quantity: 200, unit: "mg" }] }],
    },
    barcode: "0031604026165",
    barcodeType: "ean13",
  }).servingSizeText;
  const unit = "Capsule(s)";
  assert.equal(saved([{ minQuantity: 2, maxQuantity: 2, unit }]), "2 Capsule(s)");
  assert.equal(saved([{ minQuantity: 2, unit }, { minQuantity: 2, maxQuantity: 2, unit }]), "2 Capsule(s)");
  assert.equal(saved([{ minQuantity: 1, maxQuantity: 2, unit }]), "1 to 2 Capsule(s)");
  assert.equal(saved([{ minQuantity: 2, unit }, { minQuantity: 1, unit }]), "2 Capsule(s) or 1 Capsule(s)");
  for (const missing of [undefined, [], [{ unit }], [{ minQuantity: "", unit }], [{ minQuantity: 1 }]]) {
    assert.equal(saved(missing), null);
  }
  assert.equal(getLabelServingDose(row("dsld_verified", "dsld", saved([{ minQuantity: 1, maxQuantity: 2, unit }]))), null);
});

// ─── The form ─────────────────────────────────────────────────────────────────

const CATALOGUE = {
  nih: row("dsld_verified", "dsld"),
  photo: row("photo_verified", "photo_rescue_ai", "1 tablet"),
  retailer: row("go_upc_unverified", "go_upc"),
  imported: row("verified", "ai"),
  range: row("photo_verified", "photo_rescue_ai", "1-2 capsules"),
  none: row("photo_verified", "photo_rescue_ai", null),
};

function renderForm(params, { stack = [], offline = false } = {}) {
  const world = { params, stack, offline, added: [], updated: [], reads: [], held: null };
  const query = (table) => {
    let id;
    const chain = {
      select: () => chain,
      eq: (_column, value) => {
        id = value;
        return chain;
      },
      async maybeSingle() {
        assert.equal(table, "supplement_products_master");
        world.reads.push(id);
        await world.held?.[id];
        if (world.offline) throw new Error("offline");
        return { data: CATALOGUE[id] ?? null, error: null };
      },
    };
    return chain;
  };
  const supplements = () => ({
    supplements: world.stack,
    addSupplement: (item) => world.added.push(item),
    updateSupplement: (id, item) => world.updated.push({ id, ...item }),
    deleteSupplement() {},
  });
  const app = createComponentHarness({
    stubs: {
      "@src/lib/supabase": { supabase: { from: query } },
      "expo-web-browser": { maybeCompleteAuthSession() {} },
      "expo-router": {
        router: { push() {}, back() {}, replace() {} },
        useLocalSearchParams: () => world.params,
      },
      "features/supplements/store.js": {
        useSupplementsStore: (select) => select(supplements()),
      },
      "@src/data/getSupplement": {
        getSupplementProductLinkedIngredients: async () => [{ catalogId: "zinc", name: "Zinc" }],
      },
      "features/scanner/store.js": {
        useScannerStore: Object.assign((select) => select({ scanSessionId: 1 }), { getState: () => ({}) }),
      },
      "features/toast/toastStore.js": { useToastStore: (select) => select({ show() {} }) },
    },
  });
  const { default: SupplementModal } = app.load("app/(modals)/modal/supplement.jsx");
  const view = app.render(app.React.createElement(SupplementModal));
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      view.rerender();
    }
  };
  return {
    world, view, settle,
    field: () => view.findAllByType("TextInput")[0],
    dose: () => view.findAllByType("TextInput")[0].props.value,
    type: (text) => view.act(() => view.findAllByType("TextInput")[0].props.onChangeText(text)),
    helper: () => Boolean(view.queryByText(HELPER)),
    async choose(id) {
      world.params = chosen(id);
      view.rerender();
      await settle();
    },
    async save() {
      view.press(view.getByLabel("Save supplement"));
      await settle();
    },
  };
}

// What the product page, a scan, search, and the form's own search all send.
const chosen = (id, extra) => ({
  newCatalogId: `product:${id}`, newCatalogName: `Product ${id}`, newCatalogType: "supplement_product", ...extra,
});

test("a product with a label serving size starts with it, editable, and it's what gets saved", async () => {
  for (const [id, expected] of [["nih", "2 capsules"], ["photo", "1 tablet"]]) {
    const form = renderForm(chosen(id, { toastTarget: "supplement-info" }));
    await form.settle();
    assert.equal(form.dose(), expected);
    assert.ok(form.helper(), "says where it came from");
    assert.notEqual(form.field().props.editable, false);
    await form.save();
    assert.equal(form.world.added[0].dose, expected);
    // The amount only: the schedule is the form's usual default.
    assert.equal(form.world.added[0].scheduleType, "weekly");
  }
});

test("the dose stays blank, with no helper text, when the label's serving size isn't known", async () => {
  for (const id of ["retailer", "imported", "range", "none", "unknown"]) {
    const form = renderForm(chosen(id));
    await form.settle();
    assert.equal(form.dose(), "", id);
    assert.equal(form.helper(), false, id);
    await form.save();
    assert.equal(form.world.added[0].dose, undefined, id);
  }
  const offline = renderForm(chosen("nih"), { offline: true });
  await offline.settle();
  assert.equal(offline.dose(), "");
});

test("ingredients and the member's own custom supplements are never looked up or prefilled", async () => {
  for (const params of [
    {},
    { newCatalogId: "11111111-0000-4000-8000-000000000003", newCatalogName: "Zinc", newCatalogType: "active_ingredient" },
    { newCatalogId: "custom:mine", newCatalogName: "Mine", newCatalogType: "custom", newCustomSupplementId: "mine" },
  ]) {
    const form = renderForm(params);
    await form.settle();
    assert.equal(form.dose(), "");
    assert.deepEqual(form.world.reads, []);
  }
});

test("a typed dose is never overwritten: not by a slow answer, nor by choosing another product", async () => {
  let arrive;
  const form = renderForm({});
  form.world.held = { nih: new Promise((resolve) => { arrive = resolve; }) };
  await form.choose("nih");
  form.type("3 capsules");
  arrive();
  await form.settle();
  assert.equal(form.dose(), "3 capsules");
  assert.equal(form.helper(), false);

  await form.choose("photo");
  assert.equal(form.dose(), "3 capsules");
  await form.save();
  assert.equal(form.world.added[0].dose, "3 capsules");
});

test("editing or clearing a prefilled dose makes it the member's own", async () => {
  const form = renderForm(chosen("nih"));
  await form.settle();
  form.type("1 capsule");
  assert.equal(form.dose(), "1 capsule");
  assert.equal(form.helper(), false, "it no longer comes from the label");
  form.type("");
  await form.settle();
  assert.equal(form.dose(), "", "a cleared dose isn't filled in again");
  await form.choose("photo");
  assert.equal(form.dose(), "");
});

test("choosing another product replaces an untouched serving size, and a late answer for the first is ignored", async () => {
  const form = renderForm(chosen("nih"));
  await form.settle();
  await form.choose("photo");
  assert.equal(form.dose(), "1 tablet");
  await form.choose("retailer");
  assert.equal(form.dose(), "", "the last product's serving size doesn't stay behind");
  assert.equal(form.helper(), false);

  let arrive;
  form.world.held = { nih: new Promise((resolve) => { arrive = resolve; }) };
  await form.choose("nih");
  await form.choose("photo");
  arrive();
  await form.settle();
  assert.equal(form.dose(), "1 tablet");
});

test("an existing Stack entry keeps its own dose, blank or not, even when its product changes", async () => {
  for (const dose of ["4 capsules", undefined]) {
    const entry = { id: "entry", name: "Magnesium", catalogId: "product:nih", catalogType: "supplement_product", dose };
    const form = renderForm({ id: "entry" }, { stack: [entry] });
    await form.settle();
    assert.equal(form.dose(), dose ?? "");
    form.world.params = { id: "entry", ...chosen("photo") };
    form.view.rerender();
    await form.settle();
    assert.equal(form.dose(), dose ?? "");
    assert.equal(form.helper(), false);
    assert.deepEqual(form.world.reads, []);
    await form.save();
    assert.equal(form.world.updated[0].dose, dose);
  }
});

test("every way of adding a product opens this form with the product itself", () => {
  for (const path of [
    "app/(modals)/modal/supplement-info.jsx",
    "features/search/components/SupplementSearchContent.jsx",
  ]) {
    const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
    assert.match(source, /pathname: "\/\(modals\)\/modal\/supplement",\s*params: \{\s*newCatalogId: (?:data|item)\.id,/u, path);
  }
});
