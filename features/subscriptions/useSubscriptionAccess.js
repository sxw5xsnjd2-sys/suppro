import { useCallback, useMemo } from "react";
import { router, useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import {
  countTapTimingEvent,
  finishTapTiming,
  hasRecentTapTiming,
  markTapTiming,
  startTapTiming,
  TAP_TIMING_BEFORE_FIX,
} from "@src/lib/tapTiming";
import { useRevenueCat } from "./RevenueCatProvider";
import {
  resolveBackNavigationAction,
  resolveRevenueCatAccessState,
  resolveSubscriptionStatusView,
  SUBSCRIPTION_STATUS_VIEWS,
} from "./accessPolicy";
import { useAccountAccessStore } from "./accountAccessStore";
import {
  isFreeAction,
  METERED_FEATURES,
  resolveMeteredAccess,
} from "./featureAccess";
import { createPremiumTapGate } from "./premiumTapGate";

// Fallback when the native paywall UI isn't available (e.g. Expo Go).
export const SUBSCRIPTION_PAYWALL_HREF =
  "/onboarding?mode=first_run&step=paywall&origin=app";

// Premium taps across every screen: one paywall at a time, and one tap
// remembered while the status loads (see premiumTapGate.js). The root
// layout's PremiumTapGateHost keeps it current and shows its feedback.
export const premiumTapGate = createPremiumTapGate();

// Set by the fallback paywall route (origin=app) while it is showing, so it
// isn't opened again on top of itself. It is read when a paywall is
// requested instead of through route hooks: those re-render every screen
// using this hook on every navigation, which delayed each tap.
let subscriptionPaywallRouteActive = false;

export function setSubscriptionPaywallRouteActive(active) {
  subscriptionPaywallRouteActive = Boolean(active);
}

// Temporary (see TAP_TIMING_BEFORE_FIX): subscribes to the route as before
// the fix, for timing comparisons only.
const useRouteSubscriptionBeforeFix = TAP_TIMING_BEFORE_FIX
  ? () => {
      useSegments();
      usePathname();
      useGlobalSearchParams();
    }
  : () => {};

export function useSubscriptionAccess() {
  useRouteSubscriptionBeforeFix();
  countTapTimingEvent("subscriptionAccessRenders");
  const revenueCat = useRevenueCat();
  const accountAccess = useAccountAccessStore((state) => state.access);
  const accountAccessStatus = useAccountAccessStore((state) => state.status);
  const accessAccountId = useAccountAccessStore((state) => state.accountId);
  const refreshAccountAccess = useAccountAccessStore((state) => state.refresh);

  const clientAccessState = useMemo(
    () =>
      resolveRevenueCatAccessState({
        isReady: revenueCat.isReady,
        isLoading: revenueCat.isLoading,
        isIdentitySyncing: revenueCat.isIdentitySyncing,
        configurationError: revenueCat.configurationError,
        statusCheckError: revenueCat.statusCheckError,
        premiumActive: revenueCat.premiumActive,
      }),
    [
      revenueCat.configurationError,
      revenueCat.isIdentitySyncing,
      revenueCat.isLoading,
      revenueCat.isReady,
      revenueCat.premiumActive,
      revenueCat.statusCheckError,
    ]
  );

  // The server's answer (RevenueCat REST, checked with the secret key) also
  // counts, so a device-side SDK failure doesn't hide verified access. The
  // store only holds what account-access returned for this account.
  // RevenueCat on the device only speaks for this account once it has
  // switched to it; until then its "no entitlement" says nothing about the
  // account.
  const clientSpeaksForAccount =
    !accessAccountId || revenueCat.appUserId === accessAccountId;
  const subscriptionStatusView = useMemo(
    () =>
      resolveSubscriptionStatusView({
        client: {
          ...clientAccessState,
          isResolved: clientAccessState.isResolved && clientSpeaksForAccount,
        },
        server: { status: accountAccessStatus, access: accountAccess },
      }),
    [accountAccess, accountAccessStatus, clientAccessState, clientSpeaksForAccount]
  );
  const accessState = useMemo(() => {
    const serverChecked = accountAccessStatus === "ready" && Boolean(accountAccess);
    const serverPremium = serverChecked && accountAccess.tier === "premium";
    return {
      ...clientAccessState,
      hasActiveAccess: clientAccessState.hasActiveAccess || serverPremium,
      isResolved: clientAccessState.isResolved || serverChecked,
      shouldBlockPremiumAction: !(clientAccessState.hasActiveAccess || serverPremium),
      needsPaywall: !(clientAccessState.hasActiveAccess || serverPremium),
    };
  }, [accountAccess, accountAccessStatus, clientAccessState]);

  const {
    configurationError,
    customerInfo,
    isReady,
    currentOffering,
    entitlementId,
    lapsedOffering,
    presentPremiumPaywall,
    refreshState,
    uiAvailable,
  } = revenueCat;

  // "Try again" for a genuine failure: re-asks both RevenueCat on the device
  // and the server, which re-checks RevenueCat instead of using its cache.
  const retrySubscriptionStatus = useCallback(
    () =>
      Promise.all([
        refreshState({ silent: false, invalidateCustomerInfo: true }).catch(() => null),
        refreshAccountAccess({ force: true, refreshEntitlement: true }),
      ]),
    [refreshAccountAccess, refreshState]
  );

  // Presents the existing RevenueCat paywall over the current screen and
  // resolves to true once a purchase or restore is verified. Former
  // subscribers see the lapsed offering, as before; everyone else sees the
  // current offering. Cancelling simply returns to the screen underneath.
  // With replace, the caller is a screen that can't be used without Premium,
  // so a dismissal leaves that screen.
  //
  // It opens at once from the status already held: the device's RevenueCat
  // customer info (kept current by its listener) and the server's
  // account-access answer, which decided the member isn't Premium. Members
  // whose subscription isn't on this account yet use Restore on the paywall.
  // Re-checking purchases with RevenueCat first took several seconds.
  const presentSubscriptionPaywall = useCallback(
    async ({ replace = false } = {}) => {
      if (subscriptionPaywallRouteActive) {
        finishTapTiming("paywall already showing");
        return false;
      }

      // RevenueCat's own paywall only opens once RevenueCat is set up and
      // has checked the status (isReady); before that presentPremiumPaywall
      // returns at once with nothing on screen. Otherwise the in-app paywall
      // screen opens instead, and it never waits on a RevenueCat that can't
      // load: builds without purchases (purchasesUnavailable) see what
      // Premium includes and Close at once; a failed setup or status check
      // (configurationError, statusCheckError) gets Try again and Close; a
      // RevenueCat still starting up shows brief activity, then its paywall.
      if (!uiAvailable || !isReady || configurationError) {
        markTapTiming("paywall route requested");
        // With replace (a Premium-only screen), the paywall screen takes its
        // place, so closing it leaves that screen as a dismissal would.
        if (replace) router.replace(SUBSCRIPTION_PAYWALL_HREF);
        else router.push(SUBSCRIPTION_PAYWALL_HREF);
        return false;
      }

      const hadEntitlementBefore = Boolean(
        customerInfo?.entitlements?.all?.[entitlementId]
      );
      const offering = hadEntitlementBefore
        ? lapsedOffering ?? currentOffering
        : currentOffering ?? lapsedOffering;

      let unlocked = false;
      try {
        unlocked = await presentPremiumPaywall({
          ifNeeded: false,
          offering,
          checkExistingSubscription: TAP_TIMING_BEFORE_FIX,
          refreshBeforePresenting: TAP_TIMING_BEFORE_FIX,
          restoreExistingSubscription: false,
        });
      } catch {
        unlocked = false;
      }

      if (unlocked) {
        // The server re-checks RevenueCat so Premium-only data unlocks now.
        await refreshAccountAccess({ force: true, refreshEntitlement: true });
      } else if (replace) {
        const action = resolveBackNavigationAction({
          canGoBack: router.canGoBack(),
          fallbackHref: "/",
        });
        if (action.type === "back") router.back();
        else router.replace(action.href);
      }
      return unlocked;
    },
    [
      configurationError,
      currentOffering,
      customerInfo,
      entitlementId,
      isReady,
      lapsedOffering,
      presentPremiumPaywall,
      refreshAccountAccess,
      uiAvailable,
    ]
  );

  // Opens the paywall now (an upsell button, or a Premium-only screen with
  // replace). Taps while one is open share it. onAccess runs once after a
  // verified purchase or restore.
  const openSubscriptionPaywall = useCallback(
    ({ replace = false, onAccess } = {}) => {
      if (!hasRecentTapTiming()) startTapTiming("premium:paywall");
      if (premiumTapGate.isPaywallOpen()) finishTapTiming("paywall already open");
      return premiumTapGate.openPaywall({
        replace,
        onAccess,
        present: presentSubscriptionPaywall,
      });
    },
    [presentSubscriptionPaywall]
  );

  // Free actions always pass. Premium actions pass once Premium is known;
  // Free members get the paywall. While the status is loading the tap is
  // remembered and acted on when it arrives. onAccess is the action to run
  // later: after that, or after a verified purchase or restore.
  const requireSubscriptionAccess = useCallback(
    (actionName, { replace = false, onAccess } = {}) => {
      if (isFreeAction(actionName)) return true;
      if (subscriptionStatusView !== SUBSCRIPTION_STATUS_VIEWS.PREMIUM) {
        startTapTiming(`premium:${actionName}`);
      }
      const allowed = premiumTapGate.request({
        actionName,
        onAccess,
        replace,
        statusView: subscriptionStatusView,
        present: presentSubscriptionPaywall,
      });
      if (
        subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS.CHECKING ||
        subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS.UNAVAILABLE
      ) {
        markTapTiming("waiting for subscription status", {
          status: subscriptionStatusView,
        });
      }
      return allowed;
    },
    [presentSubscriptionPaywall, subscriptionStatusView]
  );

  // runWithSubscriptionAccess("ai_chat", openChat): runs it now, or once the
  // status arrives as Premium, or after a verified purchase or restore.
  const runWithSubscriptionAccess = useCallback(
    (actionName, action, { replace = false } = {}) => {
      if (requireSubscriptionAccess(actionName, { replace, onAccess: action })) {
        action();
      }
    },
    [requireSubscriptionAccess]
  );

  const scanAccess = useMemo(
    () =>
      resolveMeteredAccess({
        hasActiveAccess: accessState.hasActiveAccess,
        accountAccess,
        feature: METERED_FEATURES.SCAN,
      }),
    [accessState.hasActiveAccess, accountAccess]
  );

  const stackViewAccess = useMemo(
    () =>
      resolveMeteredAccess({
        hasActiveAccess: accessState.hasActiveAccess,
        accountAccess,
        feature: METERED_FEATURES.STACK_VIEW,
      }),
    [accessState.hasActiveAccess, accountAccess]
  );

  // Offers the paywall before starting metered work the member has no
  // allowance left for. Unknown usage passes: the server decides.
  const requireMeteredAccess = useCallback(
    (feature) => {
      const metered =
        feature === METERED_FEATURES.STACK_VIEW ? stackViewAccess : scanAccess;
      if (metered.status !== "exhausted") return true;
      openSubscriptionPaywall();
      return false;
    },
    [openSubscriptionPaywall, scanAccess, stackViewAccess]
  );

  return {
    ...revenueCat,
    ...accessState,
    accountAccess,
    accountAccessStatus,
    refreshAccountAccess,
    retrySubscriptionStatus,
    subscriptionStatusView,
    scanAccess,
    stackViewAccess,
    canViewDetailedEvidence: accessState.hasActiveAccess,
    canViewRankings: accessState.hasActiveAccess,
    openSubscriptionPaywall,
    presentSubscriptionPaywall,
    requireSubscriptionAccess,
    runWithSubscriptionAccess,
    requireMeteredAccess,
    guardPremiumAction: requireSubscriptionAccess,
  };
}
