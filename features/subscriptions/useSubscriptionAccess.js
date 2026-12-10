import { useCallback, useMemo } from "react";
import { router, useGlobalSearchParams, usePathname, useSegments } from "expo-router";
import { useRevenueCat } from "./RevenueCatProvider";
import {
  getSubscriptionRouteAccessPolicy,
  resolveBackNavigationAction,
  resolveRevenueCatAccessState,
} from "./accessPolicy";
import { useAccountAccessStore } from "./accountAccessStore";
import {
  isFreeAction,
  METERED_FEATURES,
  resolveMeteredAccess,
} from "./featureAccess";

// Fallback when the native paywall UI isn't available (e.g. Expo Go).
export const SUBSCRIPTION_PAYWALL_HREF =
  "/onboarding?mode=first_run&step=paywall&origin=app";

// One paywall at a time across every screen and repeated taps.
let paywallInFlight = null;

export function useSubscriptionAccess() {
  const segments = useSegments();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const revenueCat = useRevenueCat();
  const accountAccess = useAccountAccessStore((state) => state.access);
  const accountAccessStatus = useAccountAccessStore((state) => state.status);
  const refreshAccountAccess = useAccountAccessStore((state) => state.refresh);
  const stepParam = Array.isArray(params.step) ? params.step[0] : params.step;
  const originParam = Array.isArray(params.origin)
    ? params.origin[0]
    : params.origin;
  const isSubscriptionPaywallRoute =
    pathname === "/onboarding" && stepParam === "paywall" && originParam === "app";

  const routeAccessPolicy = useMemo(
    () => getSubscriptionRouteAccessPolicy(segments),
    [segments]
  );

  const accessState = useMemo(
    () =>
      resolveRevenueCatAccessState({
        isReady: revenueCat.isReady,
        isLoading: revenueCat.isLoading,
        isIdentitySyncing: revenueCat.isIdentitySyncing,
        configurationError: revenueCat.configurationError,
        premiumActive: revenueCat.premiumActive,
      }),
    [
      revenueCat.configurationError,
      revenueCat.isIdentitySyncing,
      revenueCat.isLoading,
      revenueCat.isReady,
      revenueCat.premiumActive,
    ]
  );

  const {
    customerInfo,
    currentOffering,
    entitlementId,
    lapsedOffering,
    presentPremiumPaywall,
    uiAvailable,
  } = revenueCat;

  // Presents the existing RevenueCat paywall over the current screen and
  // resolves to true once Premium is active. Former subscribers see the
  // lapsed offering, as before; everyone else sees the current offering.
  // Cancelling simply returns to the screen underneath. With replace, the
  // caller is a screen that can't be used without Premium, so a dismissal
  // leaves that screen.
  const openSubscriptionPaywall = useCallback(
    ({ replace = false } = {}) => {
      if (isSubscriptionPaywallRoute) {
        return Promise.resolve(false);
      }
      if (paywallInFlight) {
        return paywallInFlight;
      }

      if (!uiAvailable) {
        router.push(SUBSCRIPTION_PAYWALL_HREF);
        return Promise.resolve(false);
      }

      const hadEntitlementBefore = Boolean(
        customerInfo?.entitlements?.all?.[entitlementId]
      );
      const offering = hadEntitlementBefore
        ? lapsedOffering ?? currentOffering
        : currentOffering ?? lapsedOffering;

      paywallInFlight = (async () => {
        let unlocked = false;
        try {
          unlocked = await presentPremiumPaywall({
            ifNeeded: false,
            offering,
            checkExistingSubscription: true,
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
      })().finally(() => {
        paywallInFlight = null;
      });

      return paywallInFlight;
    },
    [
      currentOffering,
      customerInfo,
      entitlementId,
      isSubscriptionPaywallRoute,
      lapsedOffering,
      presentPremiumPaywall,
      refreshAccountAccess,
      uiAvailable,
    ]
  );

  // Free actions always pass. Premium actions pass with an active
  // entitlement; otherwise the paywall opens (once access has resolved).
  const requireSubscriptionAccess = useCallback(
    (actionName, { replace = false } = {}) => {
      if (isFreeAction(actionName) || accessState.hasActiveAccess) {
        return true;
      }

      if (!accessState.isResolved) {
        return false;
      }

      openSubscriptionPaywall({ replace });
      return false;
    },
    [
      accessState.hasActiveAccess,
      accessState.isResolved,
      openSubscriptionPaywall,
    ]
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
    routeAccessPolicy,
    accountAccess,
    accountAccessStatus,
    refreshAccountAccess,
    scanAccess,
    stackViewAccess,
    canViewDetailedEvidence: accessState.hasActiveAccess,
    canViewRankings: accessState.hasActiveAccess,
    openSubscriptionPaywall,
    requireSubscriptionAccess,
    requireMeteredAccess,
    guardPremiumAction: requireSubscriptionAccess,
  };
}
