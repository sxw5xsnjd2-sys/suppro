import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import RevenueCatUI from "react-native-purchases-ui";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { AppButton } from "@/components/common/ui";
import { useRevenueCat } from "@/features/subscriptions/RevenueCatProvider";
import {
  PURCHASES_UNAVAILABLE_MESSAGE,
  resolveBackNavigationAction,
  resolveOnboardingPaywallViewState,
  toMemberPaywallErrorMessage,
} from "@/features/subscriptions/accessPolicy";
import { PREMIUM_BENEFITS } from "@/features/subscriptions/premiumBenefits";
import { setSubscriptionPaywallRouteActive } from "@/features/subscriptions/useSubscriptionAccess";
import { appTheme, typography } from "@/theme";
import { markOnboardingPremiumComplete } from "@src/lib/onboarding";

const SUBSCRIPTION_STATUS_ERROR_MESSAGE =
  "Unable to check subscription status. Please try again.";
const MISSING_OFFERING_ERROR_MESSAGE =
  "No subscription offering is available right now. Please try again.";
const MISSING_PACKAGE_ERROR_MESSAGE =
  "No subscription package is available right now. Please try again.";
const PAYWALL_UNAVAILABLE_ERROR_MESSAGE =
  "SUPPRO Premium couldn't open right now. Please try again.";
const PAYWALL_LOADING_TIMEOUT_MS = 15000;
const REOPEN_PAYWALL_LABEL = "Continue Suppro Premium";

function getPaywallTimeoutMessage(status) {
  if (status === "presenting_paywall") {
    return "The paywall took too long to open. Please try again.";
  }

  if (status === "restoring") {
    return "Restoring access took too long. Please try again.";
  }

  return "Subscription loading took too long. Please try again.";
}

function getPaywallStateErrorMessage(status) {
  if (status === "missing_offering") {
    return MISSING_OFFERING_ERROR_MESSAGE;
  }

  if (status === "missing_package") {
    return MISSING_PACKAGE_ERROR_MESSAGE;
  }

  return "";
}

function hasActivePremiumEntitlement(customerInfo, entitlementId) {
  if (typeof entitlementId !== "string" || !entitlementId.trim()) {
    return false;
  }

  return Boolean(customerInfo?.entitlements?.active?.[entitlementId]);
}

// origin=onboarding: the Premium offer between the intro slides and Create
// account. Purchasing is optional: closing the paywall (or "Continue without
// Premium" when it can't load) goes to Create account. A purchase made here
// belongs to RevenueCat's anonymous customer until the account is created,
// when RevenueCatProvider moves it to the new account.
// origin=app: the fallback for builds without the native paywall; closing it
// returns to the screen underneath.
// The X in the top right of the onboarding offer. RevenueCat's own close
// button (displayCloseButton) isn't drawn by paywalls designed in the
// RevenueCat dashboard, so SUPPRO draws its own. It's hidden while a purchase
// or restore is in progress, so a payment can't be abandoned half way.
function OnboardingOfferCloseButton({ onPress, disabled = false }) {
  const insets = useSafeAreaInsets();
  if (disabled) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close"
      accessibilityHint="Continues to creating your account without Premium"
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        styles.closeButton,
        { top: Math.max(insets.top, 12) + 8 },
        pressed && styles.closeButtonPressed,
      ]}
    >
      <Ionicons name="close" size={22} color={appTheme.colors.textPrimary} />
    </Pressable>
  );
}

// Book-offer props are left over from the former onboarding paywall; that
// step no longer exists, so a cancelled purchase simply stays here.
export default function OnboardingPaywallScreen({
  hasShownBookAfterPaymentCancel = false,
  hasShownBookAfterPaymentCancelRef = { current: false },
  onPurchaseCancelled = () => false,
}) {
  const params = useLocalSearchParams();
  const originParam = Array.isArray(params.origin)
    ? params.origin[0]
    : params.origin;
  const modeParam = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const returnsToApp = originParam === "app";
  const returnsToLogin = originParam === "login";
  const isOnboardingOffer = originParam === "onboarding";
  const usesEmbeddedPaywall = modeParam !== "retake" && !returnsToApp;
  const {
    isReady,
    isLoading,
    isRefreshing,
    isRestoring,
    isPresentingPaywall,
    isIdentitySyncing,
    configurationError: sdkConfigurationError,
    purchasesUnavailable,
    statusCheckError,
    actionError,
    refreshState,
    retryConfiguration,
    presentPremiumPaywall,
    currentOffering,
    lapsedOffering,
    premiumActive,
    uiAvailable,
    entitlementId,
  } = useRevenueCat();
  // A failed status check blocks purchasing here just like a configuration
  // problem, and clears itself when a retry succeeds.
  const configurationError = sdkConfigurationError || statusCheckError;
  const isCompletingRef = useRef(false);
  const hasRefreshedAccessRef = useRef(false);
  const [hasAttemptedPaywall, setHasAttemptedPaywall] = useState(false);
  const [timedOutStatus, setTimedOutStatus] = useState("");
  const [embeddedPaywallError, setEmbeddedPaywallError] = useState("");
  // A purchase or restore started from the embedded paywall.
  const [isTransactionInProgress, setIsTransactionInProgress] = useState(false);

  const paywallOffering = returnsToApp ? lapsedOffering : currentOffering;
  const hasPaywallPackages = Array.isArray(paywallOffering?.availablePackages)
    ? paywallOffering.availablePackages.length > 0
    : false;
  const viewState = useMemo(
    () =>
      resolveOnboardingPaywallViewState({
        origin: originParam,
        hasActiveAccess: premiumActive,
        isReady,
        isLoading,
        isRefreshing,
        isRestoring,
        isPresentingPaywall,
        isIdentitySyncing,
        configurationError,
        purchasesUnavailable,
        hasCurrentOffering: Boolean(paywallOffering),
        hasPaywallPackages,
        hasDismissedPaywall: !usesEmbeddedPaywall && hasAttemptedPaywall,
      }),
    [
      configurationError,
      hasAttemptedPaywall,
      hasPaywallPackages,
      isIdentitySyncing,
      isLoading,
      isPresentingPaywall,
      isReady,
      isRefreshing,
      isRestoring,
      originParam,
      paywallOffering,
      premiumActive,
      purchasesUnavailable,
      usesEmbeddedPaywall,
    ],
  );

  useEffect(() => {
    if (!__DEV__) return;
    console.log("[PAYWALL_DEBUG] state", {
      status: viewState.status,
      hasAttemptedPaywall,
      usesEmbeddedPaywall,
      premiumActive,
      isReady,
      isLoading,
      isRefreshing,
      isRestoring,
      isPresentingPaywall,
      isIdentitySyncing,
      configurationError,
      actionError,
      originParam,
      paywallOfferingId: paywallOffering?.identifier,
    });
  }, [
    viewState.status,
    hasAttemptedPaywall,
    usesEmbeddedPaywall,
    premiumActive,
    isReady,
    isLoading,
    isRefreshing,
    isRestoring,
    isPresentingPaywall,
    isIdentitySyncing,
    configurationError,
    actionError,
    originParam,
    paywallOffering?.identifier,
  ]);

  const continueToAccount = useCallback(async () => {
    if (isCompletingRef.current) return;

    isCompletingRef.current = true;
    try {
      await markOnboardingPremiumComplete();
      router.replace(
        returnsToApp
          ? "/"
          : returnsToLogin
            ? "/login?mode=login"
            : "/login?mode=create",
      );
    } finally {
      isCompletingRef.current = false;
    }
  }, [returnsToApp, returnsToLogin]);

  // Close: back to the screen underneath (origin=app), or on to the account
  // step the offer came before. Every state of this screen offers it.
  const leavePaywall = useCallback(() => {
    if (!returnsToApp) {
      continueToAccount();
      return;
    }
    const action = resolveBackNavigationAction({
      canGoBack: router.canGoBack(),
      fallbackHref: "/",
    });
    if (action.type === "back") router.back();
    else router.replace(action.href);
  }, [continueToAccount, returnsToApp]);

  // Premium buttons elsewhere don't open the fallback paywall again while
  // this one is showing.
  useEffect(() => {
    if (!returnsToApp) return undefined;
    setSubscriptionPaywallRouteActive(true);
    return () => setSubscriptionPaywallRouteActive(false);
  }, [returnsToApp]);

  useEffect(() => {
    if (hasRefreshedAccessRef.current) {
      return;
    }

    hasRefreshedAccessRef.current = true;
    refreshState({
      silent: true,
      invalidateCustomerInfo: true,
    }).catch(() => {
      hasRefreshedAccessRef.current = false;
    });
  }, [refreshState]);

  useEffect(() => {
    if (!viewState.showActivity) {
      setTimedOutStatus("");
      return undefined;
    }

    const timeoutId = setTimeout(() => {
      setTimedOutStatus(viewState.status);
    }, PAYWALL_LOADING_TIMEOUT_MS);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [viewState.showActivity, viewState.status]);

  useEffect(() => {
    if (viewState.shouldAutoContinue) {
      continueToAccount();
    }
  }, [continueToAccount, viewState.shouldAutoContinue]);

  const handleOpenPaywall = useCallback(async () => {
    if (usesEmbeddedPaywall) {
      return;
    }

    setHasAttemptedPaywall(true);

    if (__DEV__) {
      console.log("[PAYWALL_DEBUG] presentPremiumPaywall: calling", {
        offeringId: paywallOffering?.identifier,
      });
    }

    const unlocked = await presentPremiumPaywall({
      ifNeeded: false,
      offering: paywallOffering,
      checkExistingSubscription: true,
      restoreExistingSubscription: true,
    });

    if (__DEV__) {
      console.log("[PAYWALL_DEBUG] presentPremiumPaywall: resolved", {
        unlocked,
      });
    }

    if (unlocked) {
      await continueToAccount();
    }
  }, [
    continueToAccount,
    paywallOffering,
    presentPremiumPaywall,
    usesEmbeddedPaywall,
  ]);

  useEffect(() => {
    if (usesEmbeddedPaywall) {
      return;
    }

    if (viewState.status !== "ready_to_purchase" || hasAttemptedPaywall) {
      return;
    }

    handleOpenPaywall();
  }, [
    handleOpenPaywall,
    hasAttemptedPaywall,
    usesEmbeddedPaywall,
    viewState.status,
  ]);

  const handleEmbeddedEntitlementUpdate = useCallback(
    async (customerInfo) => {
      setEmbeddedPaywallError("");

      const nextState = await refreshState({
        silent: true,
        invalidateCustomerInfo: true,
        syncPurchases: true,
      });
      const nextCustomerInfo = nextState?.customerInfo ?? customerInfo;

      if (hasActivePremiumEntitlement(nextCustomerInfo, entitlementId)) {
        await continueToAccount();
      }
    },
    [continueToAccount, entitlementId, refreshState],
  );

  const handleEmbeddedPaywallError = useCallback(({ error } = {}) => {
    setIsTransactionInProgress(false);
    setEmbeddedPaywallError(
      error?.message || "The paywall could not complete that action.",
    );
  }, []);

  const handleEmbeddedPurchaseCancelled = useCallback(() => {
    setIsTransactionInProgress(false);
    setEmbeddedPaywallError("");

    if (
      hasShownBookAfterPaymentCancel ||
      hasShownBookAfterPaymentCancelRef.current
    ) {
      return;
    }

    onPurchaseCancelled(originParam);
  }, [
    hasShownBookAfterPaymentCancel,
    hasShownBookAfterPaymentCancelRef,
    onPurchaseCancelled,
    originParam,
  ]);

  // Runs RevenueCat's setup again if it failed, otherwise re-checks the
  // status (as before). Either way the screen shows activity, then the
  // paywall or this error again.
  const handleRetry = useCallback(() => {
    setTimedOutStatus("");
    setHasAttemptedPaywall(false);
    Promise.resolve(retryConfiguration()).catch(() => null);
  }, [retryConfiguration]);

  const spinnerTimedOut = Boolean(timedOutStatus);
  const statusErrorMessage = getPaywallStateErrorMessage(viewState.status);
  const errorMessage =
    (spinnerTimedOut ? getPaywallTimeoutMessage(timedOutStatus) : "") ||
    toMemberPaywallErrorMessage(
      embeddedPaywallError ||
        (usesEmbeddedPaywall && !uiAvailable
          ? PAYWALL_UNAVAILABLE_ERROR_MESSAGE
          : "") ||
        actionError ||
        configurationError ||
        statusErrorMessage ||
        SUBSCRIPTION_STATUS_ERROR_MESSAGE,
    );

  const showPurchasesUnavailable =
    viewState.status === "purchases_unavailable";
  const showError =
    !showPurchasesUnavailable &&
    (spinnerTimedOut ||
    (!viewState.showActivity &&
      !viewState.shouldAutoContinue &&
      Boolean(
        configurationError ||
        actionError ||
        statusErrorMessage ||
        embeddedPaywallError ||
        (usesEmbeddedPaywall && !uiAvailable),
      )));

  if (
    usesEmbeddedPaywall &&
    !showError &&
    viewState.status === "ready_to_purchase"
  ) {
    return (
      <View style={styles.embeddedPaywallScreen}>
        <RevenueCatUI.Paywall
          options={{
            offering: paywallOffering,
            // SUPPRO draws the X itself (OnboardingOfferCloseButton).
            displayCloseButton: false,
          }}
          onDismiss={isOnboardingOffer ? () => continueToAccount() : undefined}
          onPurchaseStarted={() => setIsTransactionInProgress(true)}
          onRestoreStarted={() => setIsTransactionInProgress(true)}
          onPurchaseCompleted={({ customerInfo }) => {
            setIsTransactionInProgress(false);
            handleEmbeddedEntitlementUpdate(customerInfo).catch((error) => {
              setEmbeddedPaywallError(
                error?.message || "Could not confirm premium access.",
              );
            });
          }}
          onRestoreCompleted={({ customerInfo }) => {
            setIsTransactionInProgress(false);
            handleEmbeddedEntitlementUpdate(customerInfo).catch((error) => {
              setEmbeddedPaywallError(
                error?.message || "Could not confirm premium access.",
              );
            });
          }}
          onPurchaseError={handleEmbeddedPaywallError}
          onPurchaseCancelled={handleEmbeddedPurchaseCancelled}
          onRestoreError={handleEmbeddedPaywallError}
        />
        {isOnboardingOffer ? (
          <OnboardingOfferCloseButton
            onPress={() => continueToAccount()}
            disabled={isTransactionInProgress}
          />
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <BackdropScreen scrollable={false}>
        <View style={styles.screen}>
          {showPurchasesUnavailable ? (
            // Shown at once in builds that can't sell Premium (no
            // RevenueCat key or purchases module): what Premium includes,
            // why it can't be bought here, and a way out. No purchase or
            // restore buttons, since neither can work.
            <View style={styles.errorState}>
              <Text style={styles.errorTitle}>SUPPRO Premium</Text>
              <View style={styles.benefitList}>
                {PREMIUM_BENEFITS.map((benefit) => (
                  <View key={benefit} style={styles.benefitRow}>
                    <Ionicons
                      name="checkmark-circle"
                      size={18}
                      color={appTheme.colors.accentInk}
                    />
                    <Text style={styles.benefitText}>{benefit}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.bodyText}>{PURCHASES_UNAVAILABLE_MESSAGE}</Text>
              <AppButton
                label={isOnboardingOffer ? "Continue without Premium" : "Close"}
                variant="primary"
                size="md"
                onPress={leavePaywall}
                style={styles.retryButton}
                textStyle={styles.retryButtonText}
              />
            </View>
          ) : showError ? (
            <View style={styles.errorState}>
              <Text style={styles.errorTitle}>{errorMessage}</Text>
              <AppButton
                label={isRefreshing ? "Trying again..." : "Try again"}
                variant="primary"
                size="md"
                onPress={handleRetry}
                disabled={
                  isRefreshing || (!spinnerTimedOut && viewState.isBusy)
                }
                style={styles.retryButton}
                textStyle={styles.retryButtonText}
              />
              {isOnboardingOffer ? (
                // Premium is optional, so a paywall that can't load never
                // blocks creating an account.
                <AppButton
                  label="Continue without Premium"
                  variant="ghost"
                  size="md"
                  onPress={() => continueToAccount()}
                  style={styles.retryButton}
                  textStyle={styles.retryButtonText}
                />
              ) : (
                <AppButton
                  label="Close"
                  variant="ghost"
                  size="md"
                  onPress={leavePaywall}
                  style={styles.retryButton}
                  textStyle={styles.retryButtonText}
                />
              )}
            </View>
          ) : viewState.status === "paywall_dismissed" ? (
            <View style={styles.errorState}>
              <AppButton
                label={REOPEN_PAYWALL_LABEL}
                variant="primary"
                size="md"
                onPress={handleOpenPaywall}
                style={styles.retryButton}
                textStyle={styles.retryButtonText}
              />
              {returnsToApp ? (
                // SUPPRO's free features don't need a purchase, so declining
                // always returns to the app.
                <AppButton
                  label="Not now"
                  variant="ghost"
                  size="md"
                  onPress={leavePaywall}
                  style={styles.retryButton}
                  textStyle={styles.retryButtonText}
                />
              ) : null}
            </View>
          ) : (
            <View style={styles.loadingState}>
              <ActivityIndicator size="small" />
              {!isOnboardingOffer ? (
                // Loading is bounded (the screen times out to Try again),
                // but leaving never has to wait for it.
                <AppButton
                  label="Close"
                  variant="ghost"
                  size="md"
                  onPress={leavePaywall}
                  style={styles.retryButton}
                  textStyle={styles.retryButtonText}
                />
              ) : null}
            </View>
          )}
        </View>
      </BackdropScreen>
      {isOnboardingOffer ? (
        // Also while the offer loads or can't be shown.
        <OnboardingOfferCloseButton onPress={() => continueToAccount()} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  embeddedPaywallScreen: {
    flex: 1,
    backgroundColor: appTheme.colors.surface,
  },
  closeButton: {
    position: "absolute",
    right: 16,
    zIndex: 10,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.92)",
    borderWidth: 1,
    borderColor: "rgba(20,20,20,0.08)",
    shadowColor: "#141414",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 4,
  },
  closeButtonPressed: {
    opacity: 0.7,
  },
  screen: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: appTheme.screen.sidePadding,
  },
  loadingState: {
    minHeight: 120,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  errorState: {
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    gap: 16,
  },
  errorTitle: {
    fontSize: 18,
    lineHeight: 26,
    fontFamily: typography.fontFamily.heading,
    color: appTheme.colors.textPrimary,
    textAlign: "center",
  },
  retryButton: {
    minHeight: 52,
    minWidth: 160,
    borderRadius: 18,
  },
  benefitList: {
    alignSelf: "stretch",
    gap: 10,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  benefitText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textPrimary,
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
    textAlign: "center",
  },
  retryButtonText: {
    fontSize: 16,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
});
