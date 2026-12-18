import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  describeProductAddition,
  formatAllowanceResetDate,
  formatScanAllowanceLabel,
  isFreeAction,
  isPaywallErrorCode,
  resolveMeteredAccess,
} from "../../features/subscriptions/featureAccess.js";

test("own Stack, search, product details and scanning are free actions", () => {
  for (const action of [
    "supplement_tracking",
    "supplement_search",
    "supplement_info",
    "scanner",
    "photo_rescue",
  ]) {
    assert.equal(isFreeAction(action), true, action);
  }
});

test("features outside the free tier keep their Premium rule, including unknown ones", () => {
  for (const action of [
    "benefit_ranking",
    "detailed_evidence",
    "ai_chat",
    "favourites",
    "health_metrics",
    "health_metric_entry",
    "health_metric_detail",
    "adherence",
    "something_new",
    "",
    undefined,
  ]) {
    assert.equal(isFreeAction(action), false, String(action));
  }
});

test("metered access follows the server's usage and Premium", () => {
  const access = {
    tier: "free",
    scans: { limit: 3, used: 1, reserved: 0, remaining: 2 },
    stackViews: { limit: 1, used: 1, reserved: 0, remaining: 0 },
  };
  assert.deepEqual(resolveMeteredAccess({ accountAccess: access, feature: "scan" }), {
    status: "available",
    remaining: 2,
    limit: 3,
  });
  assert.equal(resolveMeteredAccess({ accountAccess: access, feature: "stack_view" }).status, "exhausted");
  assert.equal(
    resolveMeteredAccess({ hasActiveAccess: true, accountAccess: access, feature: "stack_view" }).status,
    "unlimited"
  );
  assert.equal(
    resolveMeteredAccess({ accountAccess: { ...access, tier: "premium" }, feature: "scan" }).status,
    "unlimited"
  );
  // Not loaded yet or failed: let the server decide rather than blocking.
  assert.equal(resolveMeteredAccess({ accountAccess: null }).status, "unknown");
});

test("the scanner label shows remaining free scans only when known", () => {
  assert.equal(
    formatScanAllowanceLabel({ status: "available", remaining: 2, limit: 3 }),
    "2 of 3 free scans remaining this month"
  );
  assert.equal(
    formatScanAllowanceLabel({ status: "exhausted", remaining: 0, limit: 3 }),
    "No free scans left this month"
  );
  assert.equal(formatScanAllowanceLabel({ status: "unlimited" }), "");
  assert.equal(formatScanAllowanceLabel({ status: "unknown" }), "");
});

test("only quota and Premium answers open the paywall; outages never do", () => {
  assert.equal(isPaywallErrorCode("scan_quota_exceeded"), true);
  assert.equal(isPaywallErrorCode("stack_view_quota_exceeded"), true);
  assert.equal(isPaywallErrorCode("premium_required"), true);
  assert.equal(isPaywallErrorCode("access_temporarily_unavailable"), false);
  assert.equal(isPaywallErrorCode("provider_unavailable"), false);
  assert.equal(isPaywallErrorCode("rate_limit_exceeded"), false);
});

test("reset dates come from the server timestamp", () => {
  assert.match(formatAllowanceResetDate("2026-12-01T00:00:00+00:00"), /^(1 December|30 November)$/);
  assert.equal(formatAllowanceResetDate("not a date"), "");
});

/* ---------- Adding a product a scan didn't find ---------- */
const FREE_SCANS = { status: "available", remaining: 2, limit: 3 };

test("the scanner only promises a free addition when the server granted one", () => {
  assert.deepEqual(
    describeProductAddition({ recovery: { status: "recovery", recoveries: null }, scanAccess: FREE_SCANS }),
    { kind: "free", message: "Adding it won't use one of your free scans." }
  );
  // Not known yet, the request failed, or the product isn't eligible: no promise.
  for (const recovery of [null, { status: "not_eligible" }, { status: "unmetered" }]) {
    assert.deepEqual(describeProductAddition({ recovery, scanAccess: FREE_SCANS }), {
      kind: "none",
      message: "",
    });
  }
  // Premium has no limits to explain.
  assert.equal(
    describeProductAddition({
      recovery: { status: "recovery_limit", recoveries: { limit: 10, used: 10 } },
      scanAccess: { status: "unlimited" },
    }).kind,
    "none"
  );
});

test("with the monthly additions used up, the message uses the server's limit and reset date", () => {
  const result = describeProductAddition({
    recovery: {
      status: "recovery_limit",
      recoveries: { limit: 10, used: 10, remaining: 0, resetsAt: "2027-01-01T12:00:00Z" },
    },
    scanAccess: { status: "exhausted", remaining: 0, limit: 3 },
  });
  assert.equal(result.kind, "limit_reached");
  assert.equal(result.title, "Photo recovery limit reached");
  assert.equal(
    result.message,
    "You've used all 10 free photo recoveries this month. Your free recoveries reset on 1 January. SUPPRO Premium has no monthly limit on scans or photo recoveries."
  );
  assert.doesNotMatch(result.message, /won't use one of your free scans/u);

  // Without the server's figures nothing is guessed.
  assert.equal(
    describeProductAddition({ recovery: { status: "recovery_limit", recoveries: null } }).message,
    "You've used all your free photo recoveries this month. Your free recoveries reset next month. SUPPRO Premium has no monthly limit on scans or photo recoveries."
  );

  // Another limit from the server is shown as given, never a hard-coded 10.
  assert.match(
    describeProductAddition({
      recovery: { status: "recovery_limit", recoveries: { limit: 4, used: 4 } },
      scanAccess: FREE_SCANS,
    }).message,
    /used all 4 free photo recoveries this month/u
  );
});

test("the addition allowance stays hidden until someone past it tries to add a product", () => {
  // No count is ever shown while additions remain.
  const free = describeProductAddition({
    recovery: {
      status: "recovery",
      recoveries: { limit: 10, used: 3, remaining: 7, resetsAt: "2027-01-01T00:00:00Z" },
    },
    scanAccess: FREE_SCANS,
  });
  assert.doesNotMatch(free.message, /\d/u);
  assert.doesNotMatch(free.message, /remaining|left|additions/iu);

  const scanner = readFileSync(new URL("../../app/scanner/index.jsx", import.meta.url), "utf8");
  // The pop-up only ever shows the "free" note; the limit is explained from
  // the "Take pictures" handler, not when the pop-up opens.
  assert.match(scanner, /productAddition\.kind === PRODUCT_ADDITION_KINDS\.FREE \? \(/u);
  const handler = scanner.slice(
    scanner.indexOf("const handleTakePictures = async () => {"),
    scanner.indexOf("const handleManualBarcodeSubmit")
  );
  assert.match(
    handler,
    /if \(additionLimitReached\) \{\s*Alert\.alert\(productAddition\.title, productAddition\.message, \[\s*\{ text: "Not now", style: "cancel" \},\s*\{ text: "See SUPPRO Premium", onPress: \(\) => openSubscriptionPaywall\(\) \},/u
  );
  assert.doesNotMatch(scanner, /label="See SUPPRO Premium"/u);
  // Nothing else in the app reads the server's addition allowance.
  for (const path of [
    "features/subscriptions/components/PremiumSettingsCard.jsx",
    "app/(modals)/modal/settings.jsx",
    "app/scanner/photo-rescue.jsx",
  ]) {
    assert.doesNotMatch(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"), /recoveries/u, path);
  }
  // The three-scans counter is unchanged.
  assert.equal(formatScanAllowanceLabel({ status: "available", remaining: 2, limit: 3 }) !== "", true);
});
