import assert from "node:assert/strict";
import test from "node:test";
import {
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
