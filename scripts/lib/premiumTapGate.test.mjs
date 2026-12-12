import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import {
  createPremiumTapGate,
  PENDING_PREMIUM_TAP_STATES,
  PREMIUM_TAP_CHECK_TIMEOUT_MS,
  PREMIUM_TAP_STATUS,
} from "../../features/subscriptions/premiumTapGate.js";

const { PREMIUM, FREE, CHECKING, UNAVAILABLE } = PREMIUM_TAP_STATUS;
const { IDLE, FAILED } = PENDING_PREMIUM_TAP_STATES;

// A paywall that stays open until the test closes it, like RevenueCat's
// presentPaywall, which resolves only when the paywall closes.
function createPaywall() {
  const presentations = [];
  const present = mock.fn(
    () =>
      new Promise((resolve) => {
        presentations.push(resolve);
      }),
  );
  return {
    present,
    // true: verified purchase or restore; false: dismissed.
    close: (unlocked) => presentations.shift()(unlocked),
  };
}

function createGate({ accountId = "account-a", routeKey = "screen-1" } = {}) {
  const context = { accountId, routeKey };
  const gate = createPremiumTapGate();
  const retryStatus = mock.fn(() => Promise.resolve());
  gate.configure({ getContext: () => ({ ...context }), retryStatus });
  return { gate, context, retryStatus };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("a paywall left open over 15 seconds still opens the tapped feature once after a purchase", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { gate } = createGate();
    const paywall = createPaywall();
    const openFeature = mock.fn();

    assert.equal(
      gate.request({ actionName: "ai_chat", onAccess: openFeature, statusView: FREE, present: paywall.present }),
      false,
    );
    await flush();
    mock.timers.tick(20000);
    await flush();

    // Still open after 20 seconds, and still the only one.
    assert.equal(gate.isPaywallOpen(), true);
    assert.equal(
      gate.request({ actionName: "ai_chat", onAccess: openFeature, statusView: FREE, present: paywall.present }),
      false,
    );
    gate.openPaywall({ present: paywall.present });
    await flush();
    assert.equal(paywall.present.mock.callCount(), 1);
    assert.equal(openFeature.mock.callCount(), 0);

    paywall.close(true);
    await flush();
    assert.equal(openFeature.mock.callCount(), 1);
    assert.equal(gate.isPaywallOpen(), false);
  } finally {
    mock.timers.reset();
  }
});

test("a paywall left open over 15 seconds opens the feature once after a restore", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { gate } = createGate();
    const paywall = createPaywall();
    const openFeature = mock.fn();

    const session = gate.openPaywall({ onAccess: openFeature, present: paywall.present });
    await flush();
    mock.timers.tick(30000);
    // A restore resolves the same way as a purchase: verified Premium.
    paywall.close(true);
    assert.equal(await session, true);
    assert.equal(openFeature.mock.callCount(), 1);
  } finally {
    mock.timers.reset();
  }
});

test("dismissing a paywall left open over 15 seconds returns without opening the feature", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { gate } = createGate();
    const paywall = createPaywall();
    const openFeature = mock.fn();

    const session = gate.openPaywall({ onAccess: openFeature, present: paywall.present });
    await flush();
    mock.timers.tick(20000);
    assert.equal(gate.isPaywallOpen(), true);
    paywall.close(false);
    assert.equal(await session, false);
    assert.equal(openFeature.mock.callCount(), 0);

    // The guard is released: the next tap opens a new paywall.
    gate.openPaywall({ present: paywall.present });
    await flush();
    assert.equal(paywall.present.mock.callCount(), 2);
  } finally {
    mock.timers.reset();
  }
});

test("a failed paywall releases the guard and opens nothing", async () => {
  const { gate } = createGate();
  const openFeature = mock.fn();
  const present = mock.fn(() => Promise.reject(new Error("PaywallsUnsupportedCode")));
  assert.equal(await gate.openPaywall({ onAccess: openFeature, present }), false);
  assert.equal(openFeature.mock.callCount(), 0);
  assert.equal(gate.isPaywallOpen(), false);
});

test("known status takes the fast path", async () => {
  const { gate } = createGate();
  const paywall = createPaywall();
  const states = [];
  gate.subscribe(() => states.push(gate.getPendingState()));

  // Premium: the caller runs the action now; nothing is shown.
  assert.equal(gate.request({ actionName: "ai_chat", statusView: PREMIUM, present: paywall.present }), true);
  // Free: the paywall opens straight away.
  assert.equal(gate.request({ actionName: "ai_chat", statusView: FREE, present: paywall.present }), false);
  await flush();
  assert.equal(paywall.present.mock.callCount(), 1);
  assert.deepEqual(states, []);
});

test("repeated taps while the status loads remember one tap and act once (Free)", async () => {
  const { gate } = createGate();
  const paywall = createPaywall();
  const first = mock.fn();
  const latest = mock.fn();

  gate.update(CHECKING);
  assert.equal(gate.request({ actionName: "ai_chat", onAccess: first, present: paywall.present }), false);
  assert.equal(gate.getPendingState(), PENDING_PREMIUM_TAP_STATES.CHECKING);
  gate.request({ actionName: "ai_chat", onAccess: first, present: paywall.present });
  gate.request({ actionName: "favourites", onAccess: latest, present: paywall.present });
  assert.equal(paywall.present.mock.callCount(), 0);

  gate.update(FREE);
  await flush();
  assert.equal(gate.getPendingState(), IDLE);
  assert.equal(paywall.present.mock.callCount(), 1);
  // A later status change doesn't act on the tap again.
  gate.update(FREE);
  await flush();
  assert.equal(paywall.present.mock.callCount(), 1);

  paywall.close(true);
  await flush();
  assert.equal(first.mock.callCount(), 0);
  assert.equal(latest.mock.callCount(), 1);
});

test("repeated taps while the status loads open the feature once for Premium", () => {
  const { gate } = createGate();
  const openFeature = mock.fn();
  gate.update(CHECKING);
  gate.request({ actionName: "ai_chat", onAccess: openFeature });
  gate.request({ actionName: "ai_chat", onAccess: openFeature });
  gate.request({ actionName: "ai_chat", onAccess: openFeature });

  gate.update(PREMIUM);
  gate.update(PREMIUM);
  assert.equal(openFeature.mock.callCount(), 1);
  assert.equal(gate.getPendingState(), IDLE);
});

test("an account change while waiting drops the tap", async () => {
  const { gate, context } = createGate();
  const paywall = createPaywall();
  const openFeature = mock.fn();
  gate.update(CHECKING);
  gate.request({ actionName: "ai_chat", onAccess: openFeature, present: paywall.present });

  context.accountId = "account-b";
  gate.update();
  assert.equal(gate.getPendingState(), IDLE);

  // The new account's status arriving acts on nothing.
  gate.update(PREMIUM);
  gate.update(FREE);
  await flush();
  assert.equal(openFeature.mock.callCount(), 0);
  assert.equal(paywall.present.mock.callCount(), 0);
});

test("signing out while waiting drops the tap", () => {
  const { gate, context } = createGate();
  const openFeature = mock.fn();
  gate.update(CHECKING);
  gate.request({ actionName: "ai_chat", onAccess: openFeature });
  context.accountId = null;
  gate.update(PREMIUM);
  assert.equal(openFeature.mock.callCount(), 0);
  assert.equal(gate.getPendingState(), IDLE);
});

test("leaving the screen while waiting drops the tap", () => {
  const { gate, context } = createGate();
  const openFeature = mock.fn();
  gate.update(CHECKING);
  gate.request({ actionName: "benefit_ranking", onAccess: openFeature });
  context.routeKey = "screen-2";
  gate.update();
  gate.update(PREMIUM);
  assert.equal(openFeature.mock.callCount(), 0);
  assert.equal(gate.getPendingState(), IDLE);
});

test("a failed check offers retry; retrying asks again and then acts", async () => {
  const { gate, retryStatus } = createGate();
  const openFeature = mock.fn();

  gate.update(UNAVAILABLE);
  gate.request({ actionName: "ai_chat", onAccess: openFeature });
  assert.equal(gate.getPendingState(), FAILED);

  gate.retry();
  assert.equal(gate.getPendingState(), PENDING_PREMIUM_TAP_STATES.CHECKING);
  await flush();
  assert.equal(retryStatus.mock.callCount(), 1);

  gate.update(CHECKING);
  gate.update(PREMIUM);
  assert.equal(openFeature.mock.callCount(), 1);
});

test("a check that fails while waiting turns into retry or cancel; cancel forgets the tap", () => {
  const { gate } = createGate();
  const openFeature = mock.fn();
  gate.update(CHECKING);
  gate.request({ actionName: "ai_chat", onAccess: openFeature });
  gate.update(UNAVAILABLE);
  assert.equal(gate.getPendingState(), FAILED);

  gate.cancel();
  assert.equal(gate.getPendingState(), IDLE);
  gate.update(PREMIUM);
  assert.equal(openFeature.mock.callCount(), 0);
});

test("a check that takes too long offers retry", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { gate } = createGate();
    gate.update(CHECKING);
    gate.request({ actionName: "ai_chat", onAccess: () => {} });
    mock.timers.tick(PREMIUM_TAP_CHECK_TIMEOUT_MS - 1);
    assert.equal(gate.getPendingState(), PENDING_PREMIUM_TAP_STATES.CHECKING);
    mock.timers.tick(1);
    assert.equal(gate.getPendingState(), FAILED);
  } finally {
    mock.timers.reset();
  }
});

test("a purchase doesn't open the feature on another screen or account", async () => {
  const { gate, context } = createGate();
  const paywall = createPaywall();
  const openFeature = mock.fn();
  const session = gate.openPaywall({ onAccess: openFeature, present: paywall.present });
  await flush();
  context.routeKey = "screen-2";
  paywall.close(true);
  assert.equal(await session, true);
  assert.equal(openFeature.mock.callCount(), 0);
});

test("the app wires the gate: no presentation timeout, feedback host, Premium taps continue", () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const provider = read("features/subscriptions/RevenueCatProvider.jsx");
  // RevenueCat resolves presentPaywall only when the paywall closes.
  assert.doesNotMatch(provider, /REVENUECAT_PAYWALL_TIMEOUT_MS/u);
  assert.match(provider, /await revenueCatSdk\.RevenueCatUI\.presentPaywall\(options\);/u);
  assert.match(provider, /markTapTimingFollowUp\(paywallTrace, "paywall closed"/u);
  // A purchase is verified from the listener's customer info if the check fails.
  assert.match(provider, /nextCustomerState\?\.customerInfo \?\? latestCustomerInfoRef\.current/u);
  assert.match(provider, /latestCustomerInfoRef\.current = nextCustomerInfo;\s*if \(isMountedRef\.current\) \{\s*setCustomerInfo\(nextCustomerInfo\);/u);
  // Purchases before sign-up still move to the new account.
  assert.match(provider, /if \(purchasedBeforeSignIn && !isPremiumActive\(result\.customerInfo\)\) \{\s*await syncPurchasesQuietly\(\);/u);

  const hook = read("features/subscriptions/useSubscriptionAccess.js");
  assert.match(hook, /export const premiumTapGate = createPremiumTapGate\(\);/u);
  assert.match(hook, /premiumTapGate\.request\(\{\s*actionName,\s*onAccess,/u);
  assert.doesNotMatch(hook, /paywallInFlight|!accessState\.isResolved/u);

  const layout = read("app/_layout.jsx");
  assert.match(layout, /<PremiumTapGateHost \/>/u);
  const host = read("features/subscriptions/components/PremiumTapGateHost.jsx");
  assert.match(host, /premiumTapGate\.update\(subscriptionStatusView\);\s*\}, \[accountId, subscriptionStatusView\]\);/u);
  assert.match(host, /addListener\?\.\("state", \(\) => premiumTapGate\.update\(\)\)/u);

  // The Premium buttons reachable on Free hand over what to open later.
  assert.match(read("components/common/ui/ChatFloatingButton.jsx"), /runWithSubscriptionAccess\("ai_chat", \(\) => router\.push\("\/ai-chat"\)\)/u);
  assert.match(read("app/(tabs)/profile.jsx"), /runWithSubscriptionAccess\(actionName, \(\) => router\.push\(href\)\)/u);
  assert.match(read("app/(tabs)/rankings.jsx"), /requireSubscriptionAccess\("benefit_ranking", \{ onAccess: openRanking \}\)/u);
  const detail = read("app/(modals)/modal/supplement-info.jsx");
  assert.match(detail, /runWithSubscriptionAccess\("favourites", toggleFavourite\)/u);
  assert.equal(detail.match(/runWithSubscriptionAccess\("benefit_ranking", \(\) => \{/gu)?.length, 2);
});
