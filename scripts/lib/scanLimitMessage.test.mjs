import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as featureAccess from "../../features/subscriptions/featureAccess.js";
import {
  isScanQuotaExceededFailure,
  isScanRecoveryLimitFailure,
} from "../../src/lib/scannerFailure.js";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing: ${end}`);
  return source.slice(from, to);
};

test("standard scans at the limit open the paywall directly, with no alert in between", () => {
  const scanner = read("app/scanner/index.jsx");
  // The intermediate monthly-limit alert is gone.
  assert.equal(featureAccess.describeScanLimit, undefined);
  assert.doesNotMatch(scanner, /Monthly scan limit reached|describeScanLimit|showScanLimitAlert/u);
  // So is the old silent gate.
  assert.doesNotMatch(scanner, /requireMeteredAccess/u);

  const camera = between(scanner, "const handleBarcodeScanned = async", "hasScannedRef.current = true;");
  assert.match(
    camera,
    /if \(scanAccess\.status === "exhausted"\) \{\s*openScanLimitPaywall\(\);\s*return;\s*\}/u
  );
  const manual = between(scanner, "const handleManualBarcodeSubmit = async", "const handleBarcodeScanned = async");
  assert.match(
    manual,
    /if \(scanAccess\.status === "exhausted"\) \{\s*Keyboard\.dismiss\(\);\s*openScanLimitPaywall\(\{ immediate: true \}\);\s*return;\s*\}/u
  );
  const serverRefused = between(
    scanner,
    'if (scannerStatus !== "quota_exceeded") return;',
    "}, [openScanLimitPaywall, refreshAccountAccess, resetScan, scannerStatus]);"
  );
  assert.match(serverRefused, /resetScan\(\);[\s\S]*hasScannedRef\.current = false;[\s\S]*refreshAccountAccess\(\);\s*openScanLimitPaywall\(\{ immediate: true \}\);/u);
});

test("the scan-limit paywall opens once, pauses after closing and leaves the camera live", () => {
  const scanner = read("app/scanner/index.jsx");
  const open = between(scanner, "const openScanLimitPaywall = useCallback(", "useEffect(");
  // One at a time: the camera keeps reporting a barcode while it is in view.
  assert.match(open, /if \(paywallState\.open\) return;/u);
  // The pause applies to the camera, not to a typed barcode or the server.
  assert.match(
    open,
    /if \(\s*!immediate &&\s*Date\.now\(\) - paywallState\.closedAt < SCAN_LIMIT_PAYWALL_PAUSE_MS\s*\) \{\s*return;\s*\}/u
  );
  assert.match(scanner, /const SCAN_LIMIT_PAYWALL_PAUSE_MS = 4000;/u);
  // Closed (native paywall) or left (in-app paywall screen): the pause starts then.
  assert.match(
    open,
    /Promise\.resolve\(openSubscriptionPaywall\(\)\)\s*\.catch\(\(\) => false\)\s*\.finally\(\(\) => \{\s*paywallState\.open = false;\s*paywallState\.closedAt = Date\.now\(\);/u
  );
  const focus = between(scanner, "useEffect(() => {\n    if (!isFocused) {", "}, [isFocused, refreshAccountAccess, resetScan]);");
  assert.match(
    focus,
    /if \(paywallState\.openedSinceFocus\) \{\s*paywallState\.openedSinceFocus = false;\s*paywallState\.closedAt = Date\.now\(\);\s*\}[\s\S]*?resetScan\(\);\s*setHasScanned\(false\);\s*hasScannedRef\.current = false;/u
  );
  // The one return that keeps the scan is Privacy Settings opened from a
  // missing product (scannerPrivacyReturn.test.mjs), never the paywall.
  assert.match(
    focus,
    /if \(\s*kept &&[^{]*\{\s*refreshAccountAccess\(\);\s*return;\s*\}\s*resetScan\(\);/u
  );
  // Detection is never switched off by the allowance.
  assert.match(scanner, /onBarcodeScanned=\{isProcessingScan \? undefined : handleBarcodeScanned\}/u);
  assert.match(scanner, /const isProcessingScan = hasScanned \|\| scannerStatus === "processing";/u);
});

test("the paywall falls back to the in-app screen when RevenueCat can't show its own", () => {
  const access = read("features/subscriptions/useSubscriptionAccess.js");
  const present = between(
    access,
    "const presentSubscriptionPaywall = useCallback(",
    "const openSubscriptionPaywall = useCallback("
  );
  assert.match(
    present,
    /if \(!uiAvailable \|\| !isReady \|\| configurationError\) \{\s*markTapTiming\("paywall route requested"\);[\s\S]*?else router\.push\(SUBSCRIPTION_PAYWALL_HREF\);\s*return false;\s*\}/u
  );
  assert.match(present, /\[\s*configurationError,/u);
  // A second request while the in-app paywall is showing doesn't stack another.
  assert.match(present, /if \(subscriptionPaywallRouteActive\) \{[\s\S]*?return false;\s*\}/u);
  // The shared metered gate used elsewhere is unchanged.
  assert.match(access, /if \(metered\.status !== "exhausted"\) return true;\s*openSubscriptionPaywall\(\);\s*return false;/u);
});

test("photo recoveries keep their own limit alert, with the requested wording", () => {
  const limit = featureAccess.describeProductAddition({
    recovery: {
      status: "recovery_limit",
      recoveries: { limit: 10, used: 10, remaining: 0, resetsAt: "2027-01-01T00:00:00+00:00" },
    },
    scanAccess: { status: "exhausted", remaining: 0, limit: 3 },
  });
  const resetDate = featureAccess.formatAllowanceResetDate("2027-01-01T00:00:00+00:00");
  assert.equal(limit.title, "Photo recovery limit reached");
  assert.equal(
    limit.message,
    `You've used all 10 free photo recoveries this month. Your free recoveries reset on ${resetDate}. SUPPRO Premium has no monthly limit on scans or photo recoveries.`
  );

  const buttons =
    /Alert\.alert\((?:productAddition|recoveryLimit)\.title, (?:productAddition|recoveryLimit)\.message, \[\s*\{ text: "Not now", style: "cancel" \},\s*\{ text: "See SUPPRO Premium", onPress: \(\) => openSubscriptionPaywall\(\) \},\s*\]\);/u;
  // "Take pictures" on the scanner, "Take label photos" on the product
  // screen, and a refusal while on the photo screen all use it.
  for (const path of [
    "app/scanner/index.jsx",
    "app/(modals)/modal/supplement-info.jsx",
    "app/scanner/photo-rescue.jsx",
  ]) {
    const source = read(path);
    assert.match(source, buttons, path);
    assert.doesNotMatch(source, /Monthly limit for adding products/u, path);
  }

  const rescue = read("app/scanner/photo-rescue.jsx");
  assert.match(
    rescue,
    /isScanRecoveryLimitFailure\(photoRescueError\)\s*\? describeProductAddition\(\{\s*recovery: \{ \.\.\.scanRecovery, status: "recovery_limit" \},\s*\}\)/u
  );
  // Shown once per refusal, not on every render.
  assert.match(rescue, /if \(!recoveryLimit \|\| recoveryLimitAlertedRef\.current === photoRescueError\) \{\s*return;\s*\}\s*recoveryLimitAlertedRef\.current = photoRescueError;/u);

  assert.equal(isScanRecoveryLimitFailure({ code: "scan_recovery_limit" }), true);
  assert.equal(isScanRecoveryLimitFailure({ code: "scan_quota_exceeded" }), false);
  assert.equal(isScanQuotaExceededFailure({ code: "scan_recovery_limit" }), false);
});
