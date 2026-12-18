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

function source(relativePath) {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");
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
const stackPolicy = loadModule(
  "features/stacks/stackPolicy.js",
  { ...catalog, isCustomTrackedSupplement },
  [
    "COMMUNITY_TERMS_VERSION",
    "getPublicProfileErrorMessage",
    "hasAcceptedCommunityTerms",
    "needsCommunityTermsForDiscovery",
    "STACK_ITEM_TYPES",
    "withCommunityTermsAcceptance",
  ]
);
const discovery = loadModule(
  "features/stacks/discoveryPolicy.js",
  {
    STACK_ITEM_TYPES: stackPolicy.STACK_ITEM_TYPES,
    SUPPLEMENT_PRODUCT_PREFIX: catalog.SUPPLEMENT_PRODUCT_PREFIX,
  },
  [
    "DISCOVERY_ERROR_KINDS",
    "DISCOVERY_MAX_RESULTS",
    "DISCOVERY_SEARCH_DEBOUNCE_MS",
    "DISCOVERY_SEARCH_MIN_LENGTH",
    "getDiscoveryErrorKind",
    "getDiscoveryQueryState",
    "getPublicProfileHref",
    "getPublicProfileShareUrl",
    "getStackItemDetailsRoute",
    "getStackShareContent",
    "normalizeDiscoveryQuery",
    "REPORT_REASONS",
  ]
);

const PUBLIC_ID = "b598f788-4091-4c7c-a978-f116310e2e4b";

test("search settings match the agreed behaviour", () => {
  assert.equal(discovery.DISCOVERY_SEARCH_MIN_LENGTH, 2);
  assert.equal(discovery.DISCOVERY_SEARCH_DEBOUNCE_MS, 300);
  assert.equal(discovery.DISCOVERY_MAX_RESULTS, 20);
  assert.equal(discovery.normalizeDiscoveryQuery("  @@RHAMI_ "), "rhami_");
  assert.equal(discovery.getDiscoveryQueryState("r"), "idle");
  assert.equal(discovery.getDiscoveryQueryState("@r"), "idle");
  assert.equal(discovery.getDiscoveryQueryState("Rh"), "ready");
  assert.equal(discovery.getDiscoveryQueryState("rh_"), "ready");
  assert.equal(discovery.getDiscoveryQueryState("rh%"), "invalid");
  assert.equal(discovery.getDiscoveryQueryState("rh mi"), "invalid");
  assert.equal(discovery.getDiscoveryQueryState("x".repeat(21)), "invalid");
});

test("server errors map to Premium, sign-in, rate limit, offline and generic states", () => {
  const kinds = discovery.DISCOVERY_ERROR_KINDS;
  const kind = discovery.getDiscoveryErrorKind;
  assert.equal(kind({ status: 403, code: "premium_entitlement_required" }), kinds.PREMIUM);
  assert.equal(kind({ status: 401 }), kinds.SIGNED_OUT);
  assert.equal(kind({ status: 429, isQuotaLimited: true }), kinds.RATE_LIMITED);
  assert.equal(kind({ status: null }), kinds.OFFLINE);
  assert.equal(kind({ status: 503, code: "revenuecat_entitlement_unavailable" }), kinds.UNAVAILABLE);
  assert.equal(kind({ status: 500 }), kinds.UNAVAILABLE);
});

test("profiles are linked by stable public id, and Stack items open existing product pages", () => {
  assert.equal(discovery.getPublicProfileHref(PUBLIC_ID), `/people/${PUBLIC_ID}`);
  assert.deepEqual(
    discovery.getStackItemDetailsRoute({
      type: "supplement_product",
      id: "c0000000-0000-4000-8000-00000000000c",
      name: "Magnesium",
    }),
    {
      pathname: "/modal/supplement-info",
      params: { id: "product:c0000000-0000-4000-8000-00000000000c", name: "Magnesium" },
    }
  );
  assert.deepEqual(
    discovery.getStackItemDetailsRoute({ type: "active_ingredient", id: "d0", name: "Vitamin D3" }),
    { pathname: "/modal/supplement-info", params: { id: "d0", name: "Vitamin D3" } }
  );
  assert.equal(discovery.getStackItemDetailsRoute({ type: "custom", id: null, name: "Tea" }), null);
});

test("report reasons cover usernames, custom supplement names, photos and impersonation", () => {
  assert.deepEqual(
    discovery.REPORT_REASONS.map((reason) => reason.value),
    [
      "offensive_username",
      "offensive_supplement_name",
      "inappropriate_photo",
      "impersonation",
      "spam",
      "other",
    ]
  );
  const serverReasons = source("supabase/functions/_shared/stacks-discovery-policy.js");
  for (const reason of discovery.REPORT_REASONS) {
    assert.match(serverReasons, new RegExp(`"${reason.value}"`, "u"));
  }
});

test("Community Guidelines must be accepted before publishing", () => {
  const { COMMUNITY_TERMS_VERSION } = stackPolicy;
  const migration = source("supabase/migrations/202611150001_add_stacks_safety.sql");
  assert.match(migration, new RegExp(`select '${COMMUNITY_TERMS_VERSION}'::text`, "u"));

  const notAccepted = { profile_visibility: "private", stack_visibility: "private", community_terms_accepted_at: null };
  const accepted = { ...notAccepted, community_terms_accepted_at: "2026-11-15T10:00:00Z" };
  assert.equal(stackPolicy.hasAcceptedCommunityTerms(notAccepted), false);
  assert.equal(stackPolicy.hasAcceptedCommunityTerms(accepted), true);
  assert.deepEqual(
    stackPolicy.withCommunityTermsAcceptance(notAccepted, { stack_visibility: "public" }),
    { stack_visibility: "public", community_terms_version: COMMUNITY_TERMS_VERSION }
  );
  assert.deepEqual(
    stackPolicy.withCommunityTermsAcceptance(accepted, { stack_visibility: "public" }),
    { stack_visibility: "public" }
  );

  // Phase 1 profiles that went public before the guidelines existed.
  assert.equal(stackPolicy.needsCommunityTermsForDiscovery({ ...notAccepted, profile_visibility: "public" }), true);
  assert.equal(stackPolicy.needsCommunityTermsForDiscovery({ ...accepted, profile_visibility: "public" }), false);
  assert.equal(stackPolicy.needsCommunityTermsForDiscovery(notAccepted), false);

  assert.match(
    stackPolicy.getPublicProfileErrorMessage({ code: "23514", message: "community_terms_required" }),
    /Community Guidelines/u
  );
  assert.match(
    stackPolicy.getPublicProfileErrorMessage({ code: "23514", message: "username_not_allowed" }),
    /isn't available/u
  );
});

test("Discover People is free to open; full Stacks go through the metered viewing session", () => {
  const me = source("app/(tabs)/profile.jsx");
  assert.match(me, /label: "Discover People"/u);
  assert.match(me, /key: "people",[\s\S]*?onPress: \(\) => router\.push\(ME_ROUTES\.PEOPLE\)/u);
  assert.doesNotMatch(me, /key: "people",[^}]*locked:/u);

  const access = source("features/subscriptions/accessPolicy.js");
  assert.doesNotMatch(access, /PREMIUM_TOP_LEVEL_ROUTES = new Set\(\[[^\]]*"people"/u);

  const search = source("app/people/index.jsx");
  assert.doesNotMatch(search, /PremiumLockedCard/u);

  const profile = source("app/people/[publicId].jsx");
  assert.match(profile, /fetchPublicProfilePreview\(publicId\)/u);
  assert.match(profile, /viewPublicStack\(publicId, sessionIdRef\.current\)/u);
  assert.match(profile, /endPublicStackView\(sessionIdRef\.current\)/u);
  assert.match(profile, /DISCOVERY_ERROR_KINDS\.STACK_VIEW_LIMIT/u);
  // The unmetered legacy action is never used by this app version.
  assert.doesNotMatch(source("features/stacks/discoveryApi.js"), /action: "profile"/u);
});

test("other members' data is fetched fresh and never stored on the device", () => {
  const files = [
    "features/stacks/discoveryApi.js",
    "app/people/index.jsx",
    "app/people/[publicId].jsx",
    "app/me/blocked.jsx",
  ];
  for (const file of files) {
    const code = source(file);
    assert.doesNotMatch(code, /AsyncStorage|persist\(|zustand|SecureStore|MMKV/u, file);
    assert.doesNotMatch(code, /user_id|userId|display_?name|profiles\.name/u, file);
    assert.doesNotMatch(code, /updated_?at|updatedAt|toLocale(Date|Time)?String/u, `${file} must not show update times`);
  }

  const profileScreen = source("app/people/[publicId].jsx");
  assert.match(profileScreen, /useFocusEffect\(/u);
  assert.match(profileScreen, /This Stack is private\./u);
  assert.match(profileScreen, /This profile isn't available/u);
  assert.match(profileScreen, /label="Report profile"/u);
  assert.match(profileScreen, /label="Block user"/u);
  assert.match(profileScreen, /SHARED_STACK_NOTE/u);

  const api = source("features/stacks/discoveryApi.js");
  assert.match(api, /invokeAccountFunction\(STACKS_DISCOVERY_FUNCTION/u);
  assert.doesNotMatch(api, /\.from\(|\.rpc\(/u, "discovery must not query tables or RPCs directly");
});

test("My Stack no longer shows update timestamps and describes the Stack as shared information", () => {
  const stack = source("app/me/stack.jsx");
  assert.doesNotMatch(stack, /stackUpdatedAt|Last updated|toLocaleString/u);
  assert.match(stack, /Shared supplement information/u);
  assert.match(stack, /getPublishStackPatch\(profile, \{ makeProfilePublic \}\)/u);
  assert.match(source("features/stacks/stackPolicy.js"), /withCommunityTermsAcceptance\(profile, patch\)/u);
});

test("the supplement Search tab is unchanged", () => {
  const search = source("app/(tabs)/search.jsx");
  assert.doesNotMatch(search, /people|discover|stacks/iu);
});

test("support contact and blocked users are reachable from Profile & Privacy", () => {
  const privacy = source("app/me/privacy.jsx");
  assert.match(privacy, /router\.push\(ME_ROUTES\.BLOCKED\)/u);
  assert.match(privacy, /router\.push\(ME_ROUTES\.COMMUNITY\)/u);
  const community = source("app/me/community.jsx");
  assert.match(community, /mailto:\$\{SUPPORT_EMAIL\}/u);
  assert.match(source("features/stacks/stackPolicy.js"), /SUPPORT_EMAIL = "hello@suppro\.co\.uk"/u);
});

test("sharing a Stack shares a link and nothing else", () => {
  const link = discovery.getPublicProfileShareUrl(PUBLIC_ID);
  assert.equal(link, `suppro://people/${PUBLIC_ID}`);
  assert.deepEqual(discovery.getStackShareContent(link, "ios"), { url: link });
  assert.deepEqual(discovery.getStackShareContent(link, "android"), { message: link });
  const share = source("app/me/stack.jsx");
  assert.match(share, /Share\.share\(getStackShareContent\(shareUrl, Platform\.OS\)\)/u);
});

test("web links are used only once a valid https website is configured", () => {
  const link = (origin) => discovery.getPublicProfileShareUrl(PUBLIC_ID, { origin });
  assert.equal(link("https://www.suppro.co.uk/"), `https://www.suppro.co.uk/people/${PUBLIC_ID}`);
  for (const origin of ["", undefined, "http://www.suppro.co.uk", "https://localhost", "https://a.example/path", "javascript:alert(1)"]) {
    assert.equal(link(origin), `suppro://people/${PUBLIC_ID}`, String(origin));
  }
  for (const id of ["", null, "../me", "phoneatest123"]) {
    assert.equal(discovery.getPublicProfileShareUrl(id), "");
  }
});

test("a shared Stack opened while signed out is kept and reopened after signing in", () => {
  const layout = source("app/_layout.jsx");
  assert.match(layout, /if \(sharedProfileId\) pendingSharedProfileRef\.current = sharedProfileId;/u);
  assert.match(layout, /pendingSharedProfileRef\.current = null;\s+router\.push\(getPublicProfileHref\(publicId\)\);/u);
});
