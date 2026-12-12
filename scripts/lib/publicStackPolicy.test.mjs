import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function loadModule(relativePath, dependencies, exportNames) {
  const source = readFileSync(
    new URL(`../../${relativePath}`, import.meta.url),
    "utf8"
  );
  const transformed = source
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/^export (const|function|async function) /gm, "$1 ");
  const names = Object.keys(dependencies);
  const factory = new Function(
    ...names,
    `${transformed}\nreturn { ${exportNames.join(", ")} };`
  );
  return factory(...names.map((name) => dependencies[name]));
}

const catalog = loadModule("features/supplements/catalog.js", {}, [
  "CATALOG_TYPES",
  "getCatalogType",
  "SUPPLEMENT_PRODUCT_PREFIX",
]);
const { isCustomTrackedSupplement } = loadModule(
  "features/supplements/isCustomTrackedSupplement.js",
  {},
  ["isCustomTrackedSupplement"]
);
const policy = loadModule(
  "features/stacks/stackPolicy.js",
  { ...catalog, isCustomTrackedSupplement },
  [
    "buildPublicStackInput",
    "canShareStack",
    "describeStackVisibility",
    "getMakeProfilePrivatePatch",
    "getPublishStackPatch",
    "formatPublicUsername",
    "getLocalDateKey",
    "getProfileInitials",
    "getPublicProfileErrorMessage",
    "getPublicStackSignature",
    "getStackVisibilityState",
    "getUsernameError",
    "isStackPublishBlockedError",
    "MAX_PUBLIC_STACK_ITEMS",
    "normalizePublicStackItems",
    "normalizeUsernameInput",
    "STACK_VISIBILITY_STATES",
  ]
);

const PRODUCT_ID = "11111111-2222-4333-8444-555555555555";
const INGREDIENT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function tracked(overrides = {}) {
  return {
    id: "1",
    name: "Vitamin D3",
    catalogId: INGREDIENT_ID,
    catalogType: "active_ingredient",
    dose: "2000 IU",
    time: "08:00",
    timeMinutes: 480,
    daysOfWeek: [1, 3, 5],
    scheduleType: "weekly",
    frequencyLabel: "Mon, Wed, Fri",
    startDate: "2026-01-01",
    endDate: null,
    linkedIngredients: [{ catalogId: INGREDIENT_ID, dose: 2000 }],
    servingSizeText: "1 capsule",
    ...overrides,
  };
}

test("usernames normalise to the server format and reject unsafe values", () => {
  assert.equal(policy.normalizeUsernameInput("  @@Sam_Lifts "), "sam_lifts");
  assert.equal(policy.getUsernameError("sam_lifts"), "");
  assert.equal(policy.getUsernameError("abc"), "");
  assert.match(policy.getUsernameError(""), /Choose a username/u);
  assert.match(policy.getUsernameError("ab"), /at least 3/u);
  assert.match(policy.getUsernameError("a".repeat(21)), /up to 20/u);
  assert.match(policy.getUsernameError("sam.lifts"), /lowercase letters/u);
  assert.match(policy.getUsernameError("sam lifts"), /lowercase letters/u);
  assert.match(policy.getUsernameError("admin"), /isn't available/u);
  assert.match(policy.getUsernameError("the_suppro_team"), /isn't available/u);
});

test("the username is the whole public identity, with a placeholder until one is set", () => {
  assert.equal(policy.formatPublicUsername("rhami"), "@rhami");
  assert.equal(policy.formatPublicUsername(" @FitnessFan "), "@fitnessfan");
  assert.equal(policy.formatPublicUsername(""), "");
  assert.equal(policy.formatPublicUsername(undefined), "");
});

test("initials come from the username only", () => {
  assert.equal(policy.getProfileInitials("rhami"), "R");
  assert.equal(policy.getProfileInitials("supplement_guru"), "SG");
  assert.equal(policy.getProfileInitials("@__gym_rat_lifts"), "GR");
  assert.equal(policy.getProfileInitials("99_problems"), "9P");
  assert.equal(policy.getProfileInitials(""), "?");
  assert.equal(policy.getProfileInitials(undefined), "?");
});

test("profile and Stack visibility are independent and default to private", () => {
  const { STACK_VISIBILITY_STATES: states } = policy;

  assert.equal(policy.getStackVisibilityState(null), states.NO_PROFILE);
  assert.equal(
    policy.getStackVisibilityState({
      profile_visibility: "public",
      stack_visibility: "private",
    }),
    states.PRIVATE
  );
  assert.equal(
    policy.getStackVisibilityState({
      profile_visibility: "private",
      stack_visibility: "public",
    }),
    states.HIDDEN
  );
  assert.equal(
    policy.getStackVisibilityState({
      profile_visibility: "public",
      stack_visibility: "public",
    }),
    states.PUBLIC
  );
  assert.equal(
    policy.getStackVisibilityState({ profile_visibility: "PUBLIC" }),
    states.PRIVATE
  );
  assert.equal(policy.describeStackVisibility(null).label, "Private");
  assert.match(
    policy.describeStackVisibility({
      profile_visibility: "private",
      stack_visibility: "public",
    }).detail,
    /profile is private/u
  );
});

test("the public Stack payload carries only catalogue references and names", () => {
  const items = policy.buildPublicStackInput(
    [
      tracked(),
      tracked({
        id: "2",
        name: "Magnesium Glycinate",
        catalogId: `product:${PRODUCT_ID}`,
        catalogType: "supplement_product",
      }),
      tracked({
        id: "3",
        name: "  My   pre-workout ",
        catalogId: "custom:99999999-0000-4000-8000-000000000000",
        catalogType: "custom",
        customSupplementId: "99999999-0000-4000-8000-000000000000",
      }),
    ],
    { today: "2026-11-14" }
  );

  assert.deepEqual(items, [
    {
      type: "supplement_product",
      id: PRODUCT_ID,
      name: "Magnesium Glycinate",
    },
    { type: "custom", name: "My pre-workout" },
    { type: "active_ingredient", id: INGREDIENT_ID, name: "Vitamin D3" },
  ]);

  const serialised = JSON.stringify(items);
  for (const privateField of [
    "dose",
    "time",
    "schedule",
    "daysOfWeek",
    "frequency",
    "startDate",
    "endDate",
    "linkedIngredients",
    "servingSize",
    "taken",
    "custom:",
    "product:",
  ]) {
    assert.equal(serialised.includes(privateField), false, privateField);
  }
});

test("only supplements active today are included, once each", () => {
  const items = policy.buildPublicStackInput(
    [
      tracked({ id: "a" }),
      tracked({ id: "b", time: "20:00" }),
      tracked({
        id: "future",
        name: "Creatine",
        catalogId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        startDate: "2026-12-01",
      }),
      tracked({
        id: "ended",
        name: "Zinc",
        catalogId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        endDate: "2026-11-13",
      }),
      tracked({
        id: "last-day",
        name: "Iron",
        catalogId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        endDate: "2026-11-14",
      }),
      tracked({ id: "custom-1", name: "Tea", catalogId: "custom:1", catalogType: "custom" }),
      tracked({ id: "custom-2", name: "tea", catalogId: "custom:2", catalogType: "custom" }),
      tracked({ id: "nameless", name: " ", catalogId: "custom:3", catalogType: "custom" }),
      null,
      "bad",
    ],
    { today: "2026-11-14" }
  );

  assert.deepEqual(
    items.map((item) => item.name),
    ["Iron", "Tea", "Vitamin D3"]
  );
});

test("the public Stack payload is capped and its signature is stable", () => {
  const many = Array.from({ length: 60 }, (_, index) =>
    tracked({
      id: String(index),
      name: `Supplement ${String(index).padStart(2, "0")}`,
      catalogId: `custom:${index}`,
      catalogType: "custom",
    })
  );
  const items = policy.buildPublicStackInput(many, { today: "2026-11-14" });

  assert.equal(items.length, policy.MAX_PUBLIC_STACK_ITEMS);
  assert.equal(
    policy.getPublicStackSignature(items),
    policy.getPublicStackSignature(
      policy.buildPublicStackInput([...many].reverse(), { today: "2026-11-14" })
    )
  );
  assert.equal(policy.getPublicStackSignature(null), "[]");
});

test("server-built items are normalised for display without trusting unsafe images", () => {
  assert.deepEqual(
    policy.normalizePublicStackItems([
      {
        type: "supplement_product",
        id: PRODUCT_ID,
        name: "Magnesium",
        brand: "Acme",
        image_url: "https://images.example/m.png",
        evidence_score: 71.6,
      },
      {
        type: "active_ingredient",
        id: INGREDIENT_ID,
        name: "Vitamin D3",
        brand: null,
        image_url: "http://insecure.example/x.png",
        evidence_score: null,
      },
      { type: "unknown", name: "Tea" },
      { type: "custom", name: "" },
      null,
    ]),
    [
      {
        key: `supplement_product:${PRODUCT_ID}`,
        type: "supplement_product",
        id: PRODUCT_ID,
        name: "Magnesium",
        brand: "Acme",
        imageUrl: "https://images.example/m.png",
        evidenceScore: 72,
      },
      {
        key: `active_ingredient:${INGREDIENT_ID}`,
        type: "active_ingredient",
        id: INGREDIENT_ID,
        name: "Vitamin D3",
        brand: null,
        imageUrl: null,
        evidenceScore: null,
      },
      {
        key: "custom:2:Tea",
        type: "custom",
        id: null,
        name: "Tea",
        brand: null,
        imageUrl: null,
        evidenceScore: null,
      },
    ]
  );
});

test("database errors map to clear profile messages", () => {
  assert.match(
    policy.getPublicProfileErrorMessage({ code: "23505" }),
    /already taken/u
  );
  assert.match(
    policy.getPublicProfileErrorMessage({
      code: "23514",
      message: 'violates check constraint "public_profiles_username_reserved_check"',
    }),
    /isn't available/u
  );
  assert.match(
    policy.getPublicProfileErrorMessage({ code: "23503" }),
    /Finish setting up/u
  );
  assert.equal(
    policy.getPublicProfileErrorMessage(new Error("offline"), "Fallback"),
    "Fallback"
  );
  assert.equal(policy.isStackPublishBlockedError({ code: "42501" }), true);
  assert.equal(
    policy.isStackPublishBlockedError({
      message: 'new row violates row-level security policy for table "stacks"',
    }),
    true
  );
  assert.equal(policy.isStackPublishBlockedError({ code: "08006" }), false);
});

test("local date keys use YYYY-MM-DD in local time", () => {
  assert.equal(policy.getLocalDateKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

/* ---------- Profile privacy and Stack sharing ---------- */
const PRIVATE_PROFILE = {
  profile_visibility: "private",
  stack_visibility: "private",
  community_terms_accepted_at: "2026-11-15T00:00:00Z",
};
const PUBLIC_PROFILE = { ...PRIVATE_PROFILE, profile_visibility: "public" };

test("a Stack can only be shared from a public profile; a public profile can keep it private", () => {
  assert.equal(policy.canShareStack(PRIVATE_PROFILE), false);
  assert.equal(policy.canShareStack(PUBLIC_PROFILE), true);
  assert.equal(policy.canShareStack(null), false);
  // Public profile, private Stack is a valid choice.
  assert.equal(policy.getStackVisibilityState(PUBLIC_PROFILE), policy.STACK_VISIBILITY_STATES.PRIVATE);
});

test("publishing from a private profile needs an explicit choice to make it public", () => {
  assert.equal(policy.getPublishStackPatch(PRIVATE_PROFILE), null);
  assert.deepEqual(policy.getPublishStackPatch(PRIVATE_PROFILE, { makeProfilePublic: true }), {
    stack_visibility: "public",
    profile_visibility: "public",
  });
  assert.deepEqual(policy.getPublishStackPatch(PUBLIC_PROFILE), { stack_visibility: "public" });
  // Guidelines acceptance is still added when it's missing.
  const patch = policy.getPublishStackPatch(
    { ...PUBLIC_PROFILE, community_terms_accepted_at: null },
    {}
  );
  assert.equal(typeof patch.community_terms_version, "string");
});

test("making a profile private also stops sharing its Stack, and never touches anything else", () => {
  assert.deepEqual(
    policy.getMakeProfilePrivatePatch({ ...PUBLIC_PROFILE, stack_visibility: "public" }),
    { profile_visibility: "private", stack_visibility: "private" }
  );
  assert.deepEqual(policy.getMakeProfilePrivatePatch(PUBLIC_PROFILE), { profile_visibility: "private" });
});

test("the server's refusal is explained, and legacy hidden Stacks read as not shared", () => {
  assert.equal(
    policy.getPublicProfileErrorMessage({ code: "23514", message: "stack_requires_public_profile" }),
    "Make your profile public before sharing your Stack."
  );
  const hidden = policy.describeStackVisibility({ ...PRIVATE_PROFILE, stack_visibility: "public" });
  assert.equal(hidden.state, policy.STACK_VISIBILITY_STATES.HIDDEN);
  assert.equal(hidden.label, "Not shared");
});

test("Profile & Privacy asks before going public and turns sharing off when going private", () => {
  const privacy = readFileSync(new URL("../../app/me/privacy.jsx", import.meta.url), "utf8");
  assert.match(privacy, /updateVisibility\(getMakeProfilePrivatePatch\(profile\)\)/u);
  assert.match(privacy, /if \(!canShareStack\(profile\)\) \{\s*confirmMakeProfilePublic\(/u);
  assert.match(privacy, /Your profile needs to be public/u);
  // The sync never publishes for a private profile.
  const sync = readFileSync(
    new URL("../../features/stacks/publicStackSyncController.js", import.meta.url),
    "utf8"
  );
  assert.match(sync, /if \(!accountId \|\| !isStackShared\(profile\)\) \{/u);
});
