import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PAYWALL_LOAD_ERROR_MESSAGE,
  PURCHASES_UNAVAILABLE_MESSAGE,
  resolveOnboardingPaywallViewState,
  toMemberPaywallErrorMessage,
} from "../../features/subscriptions/accessPolicy.js";
import { PREMIUM_BENEFITS } from "../../features/subscriptions/premiumBenefits.js";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing: ${end}`);
  return source.slice(from, to);
};

// What RevenueCatProvider holds once its setup has finished in each case.
const SETUP_FINISHED = { isReady: false, isLoading: false, origin: "app" };

test("a build without purchases shows the fallback paywall at once, never a spinner", () => {
  // No API key: the provider stops loading with a configuration error and
  // never becomes ready. Before the fix this was "checking_access" until the
  // screen's 15 s timeout ("Subscription loading took too long").
  const view = resolveOnboardingPaywallViewState({
    ...SETUP_FINISHED,
    configurationError: "Missing RevenueCat configuration.",
    purchasesUnavailable: true,
  });
  assert.equal(view.status, "purchases_unavailable");
  assert.equal(view.showActivity, false);
  assert.equal(view.isBusy, false);
  assert.equal(view.showPurchaseButton, false);
  assert.equal(view.showRestoreButton, false);
  // Premium already active still continues.
  assert.equal(
    resolveOnboardingPaywallViewState({ ...SETUP_FINISHED, hasActiveAccess: true, purchasesUnavailable: true }).status,
    "active"
  );
});

test("a failed RevenueCat setup or status check shows Try again at once, not after a timeout", () => {
  for (const configurationError of [
    "RevenueCat failed to initialize.",
    "Unable to check subscription status. Please try again.",
  ]) {
    const view = resolveOnboardingPaywallViewState({ ...SETUP_FINISHED, configurationError });
    assert.equal(view.status, "configuration_error", configurationError);
    assert.equal(view.showActivity, false);
    assert.equal(view.showRetryButton, true);
  }
  // While a retry is running the screen shows activity, as before.
  assert.equal(
    resolveOnboardingPaywallViewState({ ...SETUP_FINISHED, isLoading: true, configurationError: "x" }).status,
    "checking_access"
  );
  assert.equal(
    resolveOnboardingPaywallViewState({ ...SETUP_FINISHED, isRefreshing: true, configurationError: "x" }).status,
    "checking_access"
  );
  // RevenueCat still starting (no error yet): brief activity, then the paywall.
  assert.equal(resolveOnboardingPaywallViewState({ ...SETUP_FINISHED, isLoading: true }).status, "checking_access");
  assert.equal(
    resolveOnboardingPaywallViewState({
      origin: "app",
      isReady: true,
      hasCurrentOffering: true,
      hasPaywallPackages: true,
    }).status,
    "ready_to_purchase"
  );
});

test("members never see technical RevenueCat or set-up messages", () => {
  for (const technical of [
    "Missing RevenueCat configuration. Set EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY for iOS builds.",
    "RevenueCat is unavailable in this build.",
    "RevenueCat failed to initialize.",
    "The RevenueCat paywall could not be presented.",
    "RevenueCat took too long to refresh cached customer info.",
    "Cannot read property 'x' of undefined",
    "",
    null,
  ]) {
    assert.equal(toMemberPaywallErrorMessage(technical), PAYWALL_LOAD_ERROR_MESSAGE, String(technical));
  }
  for (const plain of [
    "Unable to check subscription status. Please try again.",
    "No subscription offering is available right now. Please try again.",
    "SUPPRO Premium couldn't open right now. Please try again.",
    "Your payment was declined.",
  ]) {
    assert.equal(toMemberPaywallErrorMessage(plain), plain);
  }
  assert.doesNotMatch(PAYWALL_LOAD_ERROR_MESSAGE + PURCHASES_UNAVAILABLE_MESSAGE, /revenuecat|api key/iu);
});

test("every Premium entry point opens RevenueCat's paywall only when it can, else the in-app screen", () => {
  const access = read("features/subscriptions/useSubscriptionAccess.js");
  const present = between(
    access,
    "const presentSubscriptionPaywall = useCallback(",
    "const openSubscriptionPaywall = useCallback("
  );
  // Not ready yet (still starting, or its setup or first check failed),
  // unavailable in this build, or no native paywall UI: the in-app screen,
  // which can always be closed.
  assert.match(
    present,
    /if \(!uiAvailable \|\| !isReady \|\| configurationError\) \{\s*markTapTiming\("paywall route requested"\);[\s\S]*?if \(replace\) router\.replace\(SUBSCRIPTION_PAYWALL_HREF\);\s*else router\.push\(SUBSCRIPTION_PAYWALL_HREF\);\s*return false;\s*\}/u
  );
  // Otherwise RevenueCat's paywall at once, with purchase and restore as before.
  assert.match(present, /unlocked = await presentPremiumPaywall\(\{/u);
  assert.match(present, /await refreshAccountAccess\(\{ force: true, refreshEntitlement: true \}\);/u);
  assert.match(present, /\[\s*configurationError,[\s\S]*isReady,/u);

  // The scanner, AI chat, the Home AI summary and every other Premium tap
  // reach it through the shared gate; nothing else calls RevenueCat's
  // paywall directly.
  const host = read("features/subscriptions/components/PremiumTapGateHost.jsx");
  assert.match(host, /present: presentSubscriptionPaywall/u);
  assert.match(read("components/common/ui/ChatFloatingButton.jsx"), /runWithSubscriptionAccess\("ai_chat"/u);
  assert.match(read("app/(tabs)/index.jsx"), /requireSubscriptionAccess\("ai_summary"\)/u);
  assert.match(read("app/(modals)/modal/ai-chat.jsx"), /openSubscriptionPaywall\(\{ replace: true \}\)/u);
  assert.match(read("app/scanner/index.jsx"), /Promise\.resolve\(openSubscriptionPaywall\(\)\)/u);
  for (const path of [
    "app/(tabs)/index.jsx",
    "app/(modals)/modal/ai-chat.jsx",
    "app/scanner/index.jsx",
    "components/common/ui/ChatFloatingButton.jsx",
    "features/subscriptions/components/PremiumSettingsCard.jsx",
  ]) {
    assert.doesNotMatch(read(path), /presentPremiumPaywall/u, path);
  }
});

test("the in-app paywall screen always offers a way out and a real retry", () => {
  const screen = read("src/features/onboarding/OnboardingPaywallScreen.jsx");
  assert.match(screen, /purchasesUnavailable,\s*hasCurrentOffering: Boolean\(paywallOffering\)/u);

  // Builds without purchases: what Premium includes, why it can't be bought
  // here, and Close. No purchase or restore buttons.
  const unavailable = between(screen, "{showPurchasesUnavailable ? (", ") : showError ? (");
  assert.match(unavailable, /PREMIUM_BENEFITS\.map/u);
  assert.match(unavailable, /\{PURCHASES_UNAVAILABLE_MESSAGE\}/u);
  assert.match(unavailable, /label=\{isOnboardingOffer \? "Continue without Premium" : "Close"\}/u);
  assert.match(unavailable, /onPress=\{leavePaywall\}/u);
  assert.doesNotMatch(unavailable, /handleOpenPaywall|restorePurchases|purchaseYearly|presentPremiumPaywall|label="Restore/u);
  assert.ok(PREMIUM_BENEFITS.includes("Unlimited barcode and photo scans"));
  assert.ok(PREMIUM_BENEFITS.includes("AI chat and your personal AI summary"));

  // Errors: a member-facing message, Try again and Close.
  assert.match(screen, /toMemberPaywallErrorMessage\(\s*embeddedPaywallError \|\|/u);
  const error = between(screen, ") : showError ? (", ') : viewState.status === "paywall_dismissed" ? (');
  assert.match(error, /onPress=\{handleRetry\}/u);
  assert.match(error, /label="Close"[\s\S]*onPress=\{leavePaywall\}/u);
  // Try again re-runs a failed setup (or re-checks the status once set up).
  assert.match(screen, /const handleRetry = useCallback\(\(\) => \{[\s\S]*?retryConfiguration\(\)[\s\S]*?\}, \[retryConfiguration\]\);/u);

  // Loading never traps anyone: Close is there too, and the timeout stays.
  const loading = between(screen, "<View style={styles.loadingState}>", "</BackdropScreen>");
  assert.match(loading, /label="Close"[\s\S]*onPress=\{leavePaywall\}/u);
  assert.match(screen, /const PAYWALL_LOADING_TIMEOUT_MS = 15000;/u);

  // Close returns to the screen underneath (the scanner, chat, Home…).
  assert.match(
    screen,
    /const leavePaywall = useCallback\(\(\) => \{\s*if \(!returnsToApp\) \{\s*continueToAccount\(\);\s*return;\s*\}\s*const action = resolveBackNavigationAction\(/u
  );
  // While it shows, other Premium taps don't stack a second one.
  assert.match(screen, /setSubscriptionPaywallRouteActive\(true\);/u);
});

test("RevenueCat reports a build without purchases, and a failed setup can be retried", () => {
  const provider = read("features/subscriptions/RevenueCatProvider.jsx");
  assert.match(
    provider,
    /setPurchasesUnavailable\(\s*!revenueCatSdk\.purchasesAvailable \|\| !selection\.apiKey,\s*\);/u
  );
  const retry = between(provider, "const retryConfiguration = async () => {", "const restorePurchases = async () => {");
  // Once configured, a retry re-checks the status (as Try again did before).
  assert.match(retry, /if \(hasConfiguredRef\.current\) \{\s*return refreshState\(\{/u);
  // Nothing to retry without purchases.
  assert.match(retry, /!revenueCatSdk\.purchasesAvailable \|\|\s*!getRevenueCatApiKeySelection\(\)\.apiKey/u);
  // One setup at a time.
  assert.match(retry, /if \(configurationPromiseRef\.current\) return configurationPromiseRef\.current;/u);
  assert.match(provider, /configureRevenueCatRef\.current = configureRevenueCat;/u);
  assert.match(provider, /purchasesUnavailable,\s*statusCheckError,\s*actionError,/u);
  assert.match(provider, /refreshState,\s*retryConfiguration,/u);
});
