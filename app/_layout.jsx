import { useEffect, useMemo, useRef, useState } from "react";
import { DefaultTheme, ThemeProvider } from "@react-navigation/native";
import { Stack, router, useGlobalSearchParams, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  Exo_300Light,
  Exo_400Regular,
  Exo_500Medium,
  Exo_600SemiBold,
  Exo_700Bold,
  useFonts as useExoFonts,
} from "@expo-google-fonts/exo";
import {
  Exo2_300Light,
  Exo2_400Regular,
  Exo2_500Medium,
  Exo2_600SemiBold,
  Exo2_700Bold,
  Exo2_900Black,
  useFonts as useExo2Fonts,
} from "@expo-google-fonts/exo-2";
import {
  GeistMono_400Regular,
  GeistMono_500Medium,
  useFonts as useGeistMonoFonts,
} from "@expo-google-fonts/geist-mono";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  RevenueCatProvider,
  useRevenueCat,
} from "@/features/subscriptions/RevenueCatProvider";
import {
  syncSupplementsStoreAccountScope,
  useSupplementsStore,
} from "@/features/supplements/store";
import {
  consumeSupplementTrackerOpen,
  getTodayDateKey,
  hasPendingSupplementTrackerOpen,
  initializeSupplementReminders,
  IS_SUPPLEMENT_REMINDERS_SUPPORTED,
  maybePromptForSupplementReminderPermission,
  setSupplementReminderAccount,
  subscribeSupplementTrackerOpen,
} from "@/features/reminders/supplementReminders";
import {
  initializePublicStackSync,
  setPublicStackAccount,
} from "@/features/stacks/publicStack";
import {
  getPublicProfileHref,
  isPublicProfileId,
} from "@/features/stacks/discoveryPolicy";
import { GlobalToast } from "@/components/common/ui/GlobalToast";
import { PremiumTapGateHost } from "@/features/subscriptions/components/PremiumTapGateHost";
import { syncChatAccount } from "@/features/ai/store";
import { useAccountAccessStore } from "@/features/subscriptions/accountAccessStore";
import { clearProductRankingSessionCache } from "@/features/supplements/productRankingSessionCache";
import { hasNonAnonymousUser } from "@src/lib/authState";
import {
  getOnboardingGateState,
  isSignedOutOnboardingRouteAllowed,
  ONBOARDING_GATE_STATES,
  subscribeOnboardingGateChange,
} from "@src/lib/onboarding";
import {
  clearNavigationHandoff,
  getNavigationHandoff,
  NAVIGATION_HANDOFFS,
  subscribeNavigationHandoff,
} from "@src/lib/navigationHandoff";
import { IS_APPLE_HEALTH_SUPPORTED_PLATFORM } from "@/features/health/platform";
import { provisionOnboardingSelections } from "@src/lib/onboardingProvisioning";
import { clearAnonymousSessionIfPresent, supabase } from "@src/lib/supabase";
import { tapTimingTransitionListeners } from "@src/lib/tapTiming";
import * as WebBrowser from "expo-web-browser";

WebBrowser.maybeCompleteAuthSession();

SplashScreen.preventAutoHideAsync();

initializeSupplementReminders();
initializePublicStackSync();

export const unstable_settings = {
  anchor: "(tabs)",
};

const FALLBACK_GATE_STATE = ONBOARDING_GATE_STATES.NEEDS_INTRO;
// Lets the home screen settle before the one-time notification prompt.
const REMINDER_PERMISSION_PROMPT_DELAY_MS = 1200;
// The longest the first allowance check waits for RevenueCat to switch to a
// newly signed-in account (see the account-access effect below).
const REVENUECAT_IDENTITY_WAIT_MS = 10000;
// Signed in, finishing the short profile setup.
const SIGNED_IN_SETUP_GATE_STATES = new Set([
  ONBOARDING_GATE_STATES.NEEDS_PRIVACY,
  ONBOARDING_GATE_STATES.NEEDS_PROFILE,
  ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH,
  ONBOARDING_GATE_STATES.NEEDS_NOTIFICATIONS,
]);

async function resolveAccountScopedStores(sessionUser) {
  let user = sessionUser;

  if (user === undefined) {
    const { data } = await supabase.auth.getSession();
    user = data?.session?.user ?? null;
  }

  const scopedUser = hasNonAnonymousUser(user) ? user : null;
  await syncSupplementsStoreAccountScope(scopedUser);
  return scopedUser;
}

function LoadingScreen({ overlay = false }) {
  return (
    <View
      style={[styles.loadingScreen, overlay && styles.loadingOverlay]}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading Suppro"
    >
      <Text style={styles.loadingBrand}>SUPPRO</Text>
      <ActivityIndicator color="#141414" />
    </View>
  );
}

function routeMatchesNavigationHandoffTarget({
  handoff,
  isLoginRoute,
  isOnboardingRoute,
  isRetakeOnboarding,
  modeParam,
  segments,
  stepParam,
}) {
  const target = handoff?.target;

  if (!target || typeof target !== "object") {
    return false;
  }

  if (target.pathname === "authenticated_app") {
    return !isLoginRoute && !(isOnboardingRoute && !isRetakeOnboarding);
  }

  if (segments[0] !== target.pathname) {
    return false;
  }

  if (
    typeof target.mode === "string" &&
    (modeParam === "retake" ? "retake" : "first_run") !== target.mode
  ) {
    return false;
  }

  if (typeof target.step === "string") {
    return stepParam === target.step;
  }

  return true;
}

function RootNavigator() {
  const segments = useSegments();
  const params = useGlobalSearchParams();
  const {
    appUserId: revenueCatAppUserId,
    configurationError: revenueCatConfigurationError,
    isIdentitySyncing: isRevenueCatIdentitySyncing,
    isLoading: isRevenueCatLoading,
    premiumActive,
    statusCheckError: revenueCatStatusCheckError,
  } = useRevenueCat();
  const [gateState, setGateState] = useState(null);
  const [gateResolved, setGateResolved] = useState(false);
  const [activeNavigationHandoff, setActiveNavigationHandoff] = useState(() =>
    getNavigationHandoff(),
  );
  const [hasPendingReminderOpen, setHasPendingReminderOpen] = useState(() =>
    hasPendingSupplementTrackerOpen(),
  );
  const gateRequestRef = useRef(0);
  const lastRedirectHrefRef = useRef(null);
  const pendingSharedProfileRef = useRef(null);
  const isOnboardingRoute = segments[0] === "onboarding";
  const isLoginRoute = segments[0] === "login";
  const isVerifyEmailRoute = segments[0] === "verify-email";
  const isResetPasswordRoute = segments[0] === "reset-password";
  const isTabsRoute = segments[0] === "(tabs)";
  const sharedProfileId =
    segments[0] === "people" && isPublicProfileId(params.publicId)
      ? params.publicId
      : null;
  const modeParam = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const stepParam = Array.isArray(params.step) ? params.step[0] : params.step;
  const sourceParam = Array.isArray(params.source)
    ? params.source[0]
    : params.source;
  const originParam = Array.isArray(params.origin)
    ? params.origin[0]
    : params.origin;
  const isRetakeOnboarding = isOnboardingRoute && modeParam === "retake";
  const isAppSubscriptionGateRoute =
    isOnboardingRoute &&
    !isRetakeOnboarding &&
    stepParam === "paywall" &&
    originParam === "app";
  const isOnboardingScannerFlow =
    (segments[0] === "scanner" &&
      (sourceParam === "onboarding" || originParam === "onboarding")) ||
    ((segments[0] === "(modals)" || segments[0] === "modal") &&
      originParam === "onboarding");
  useEffect(() => {
    let mounted = true;
    let subscription = null;
    let unsubscribeGateChange = null;

    const resolveGate = async (sessionUser) => {
      const requestId = gateRequestRef.current + 1;
      gateRequestRef.current = requestId;

      try {
        clearAnonymousSessionIfPresent().catch((error) => {
          console.error("Failed to clear anonymous app session", error);
        });

        const scopedUser = await resolveAccountScopedStores(sessionUser);
        const nextState = await getOnboardingGateState({
          requiresAppleHealthStep: IS_APPLE_HEALTH_SUPPORTED_PLATFORM,
          requiresNotificationsStep: IS_SUPPLEMENT_REMINDERS_SUPPORTED,
        });
        if (mounted && requestId === gateRequestRef.current) {
          setSupplementReminderAccount(
            nextState === "complete" ? scopedUser?.id ?? null : null,
          );
          // The profile step claims a username and photo, so the public Stack
          // and allowances follow the account from then on.
          const signedInAccountId =
            nextState === "complete" || SIGNED_IN_SETUP_GATE_STATES.has(nextState)
              ? scopedUser?.id ?? null
              : null;
          setPublicStackAccount(signedInAccountId);
          const accessAccountId = signedInAccountId;
          if (useAccountAccessStore.getState().accountId !== accessAccountId) {
            clearProductRankingSessionCache();
          }
          syncChatAccount(accessAccountId);
          useAccountAccessStore.getState().setAccount(accessAccountId);
          setGateState(nextState);
        }
        if (nextState === "complete") {
          provisionOnboardingSelections(scopedUser).catch((error) => {
            console.error("Failed to provision onboarding selections", error);
          });
        }
      } catch (error) {
        console.error("Failed to resolve onboarding gate", error);
        if (mounted && requestId === gateRequestRef.current) {
          setGateState((current) => current ?? FALLBACK_GATE_STATE);
        }
      } finally {
        if (mounted && requestId === gateRequestRef.current) {
          setGateResolved(true);
        }
      }
    };

    resolveGate();
    unsubscribeGateChange = subscribeOnboardingGateChange(() => {
      resolveGate();
    });

    try {
      const authListener = supabase.auth.onAuthStateChange((event, session) => {
        if (event === "SIGNED_OUT") {
          resolveGate(null);
          return;
        }

        resolveGate(session?.user ?? null);
      });
      subscription = authListener?.data?.subscription ?? null;
    } catch (error) {
      console.error("Failed to subscribe to auth state changes", error);
    }

    return () => {
      mounted = false;
      unsubscribeGateChange?.();
      subscription?.unsubscribe?.();
    };
  }, []);

  useEffect(
    () =>
      subscribeNavigationHandoff((nextNavigationHandoff) => {
        setActiveNavigationHandoff(nextNavigationHandoff);
      }),
    [],
  );

  useEffect(
    () => subscribeSupplementTrackerOpen(setHasPendingReminderOpen),
    [],
  );

  // Free allowances and the server's view of Premium follow the signed-in
  // account; when RevenueCat reports a change (purchase, restore, expiry) the
  // server re-checks rather than waiting for its cache to lapse. The first
  // check waits until RevenueCat on the device has switched to this account,
  // so a purchase made before signing up has been moved to it before the
  // server looks. If RevenueCat can't be used on the device, the server is
  // asked anyway.
  const accessAccountId = useAccountAccessStore((state) => state.accountId);
  const [revenueCatIdentityWaitExpired, setRevenueCatIdentityWaitExpired] =
    useState(false);
  useEffect(() => {
    setRevenueCatIdentityWaitExpired(false);
    if (!accessAccountId) return undefined;
    const timer = setTimeout(
      () => setRevenueCatIdentityWaitExpired(true),
      REVENUECAT_IDENTITY_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [accessAccountId]);
  const revenueCatIdentitySettled =
    revenueCatIdentityWaitExpired ||
    Boolean(revenueCatConfigurationError || revenueCatStatusCheckError) ||
    (!isRevenueCatLoading &&
      !isRevenueCatIdentitySyncing &&
      revenueCatAppUserId === accessAccountId);
  useEffect(() => {
    if (!accessAccountId || !revenueCatIdentitySettled) return;
    useAccountAccessStore.getState().refresh({
      force: true,
      refreshEntitlement: premiumActive === true,
    });
  }, [accessAccountId, premiumActive, revenueCatIdentitySettled]);

  const effectiveGateState = useMemo(() => {
    if (
      !IS_APPLE_HEALTH_SUPPORTED_PLATFORM &&
      gateState === ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH
    ) {
      return ONBOARDING_GATE_STATES.COMPLETE;
    }

    if (
      !IS_SUPPLEMENT_REMINDERS_SUPPORTED &&
      gateState === ONBOARDING_GATE_STATES.NEEDS_NOTIFICATIONS
    ) {
      return ONBOARDING_GATE_STATES.COMPLETE;
    }

    return gateState;
  }, [gateState]);

  // The short onboarding: intro slides -> the Premium offer (dismissible) ->
  // create account (or log in) -> privacy choices (once per account, until
  // every choice is recorded) -> missing profile details -> for a new
  // account, optional Apple Health (iOS) and reminders -> the free home
  // screen. Old step links (rating, referral, book offer) are no longer routes
  // here, so they fall through to whichever of these applies.
  const gatedHref = useMemo(() => {
    const gatedRoutes = {
      [ONBOARDING_GATE_STATES.NEEDS_INTRO]: "/onboarding?mode=first_run",
      [ONBOARDING_GATE_STATES.NEEDS_PAYWALL]:
        "/onboarding?mode=first_run&step=paywall&origin=onboarding",
      [ONBOARDING_GATE_STATES.NEEDS_SIGNUP]: "/login?mode=create",
      [ONBOARDING_GATE_STATES.NEEDS_LOGIN]: "/login?mode=login",
      [ONBOARDING_GATE_STATES.NEEDS_PRIVACY]:
        "/onboarding?mode=first_run&step=privacy",
      [ONBOARDING_GATE_STATES.NEEDS_PROFILE]:
        "/onboarding?mode=first_run&step=profile",
      [ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH]:
        "/onboarding?mode=first_run&step=apple-health",
      [ONBOARDING_GATE_STATES.NEEDS_NOTIFICATIONS]:
        "/onboarding?mode=first_run&step=notifications",
    };

    return gatedRoutes[effectiveGateState];
  }, [effectiveGateState]);

  const matchesNavigationHandoffTarget = useMemo(
    () =>
      routeMatchesNavigationHandoffTarget({
        handoff: activeNavigationHandoff,
        isLoginRoute,
        isOnboardingRoute,
        isRetakeOnboarding,
        modeParam,
        segments,
        stepParam,
      }),
    [
      activeNavigationHandoff,
      isLoginRoute,
      isOnboardingRoute,
      isRetakeOnboarding,
      modeParam,
      segments,
      stepParam,
    ],
  );

  const shouldAllowDirectOnboardingHandoffRoute =
    activeNavigationHandoff?.blocking === false &&
    matchesNavigationHandoffTarget;

  const isOnRequiredGateRoute = useMemo(() => {
    if (!effectiveGateState) return false;

    if (effectiveGateState === ONBOARDING_GATE_STATES.COMPLETE) {
      return true;
    }

    if (shouldAllowDirectOnboardingHandoffRoute) {
      return true;
    }

    if (effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_PRIVACY) {
      return isOnboardingRoute && !isRetakeOnboarding && stepParam === "privacy";
    }

    if (effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_PROFILE) {
      return isOnboardingRoute && !isRetakeOnboarding && stepParam === "profile";
    }

    if (effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_APPLE_HEALTH) {
      return (
        isOnboardingRoute && !isRetakeOnboarding && stepParam === "apple-health"
      );
    }

    if (effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_NOTIFICATIONS) {
      return (
        isOnboardingRoute && !isRetakeOnboarding && stepParam === "notifications"
      );
    }

    // Signed out: sign-in, sign-up, email verification and password reset
    // stay reachable from any of these states.
    if (isLoginRoute || isVerifyEmailRoute || isResetPasswordRoute) {
      return true;
    }

    if (
      effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_INTRO &&
      isOnboardingScannerFlow
    ) {
      return true;
    }

    return (
      isOnboardingRoute &&
      !isRetakeOnboarding &&
      isSignedOutOnboardingRouteAllowed({
        gateState: effectiveGateState,
        stepParam,
        originParam,
      })
    );
  }, [
    effectiveGateState,
    isLoginRoute,
    isOnboardingRoute,
    isOnboardingScannerFlow,
    isResetPasswordRoute,
    isRetakeOnboarding,
    isVerifyEmailRoute,
    originParam,
    stepParam,
    shouldAllowDirectOnboardingHandoffRoute,
  ]);

  const shouldShowGateOverlay = activeNavigationHandoff?.blocking === true;

  useEffect(() => {
    if (!gateResolved || !activeNavigationHandoff) {
      return;
    }

    if (activeNavigationHandoff.blocking) {
      if (
        activeNavigationHandoff.reason === NAVIGATION_HANDOFFS.AUTH_SUCCESS.reason &&
        effectiveGateState === ONBOARDING_GATE_STATES.COMPLETE &&
        matchesNavigationHandoffTarget
      ) {
        clearNavigationHandoff(activeNavigationHandoff.reason);
        return;
      }

      // Signing in can land on the profile or Apple Health step first.
      if (
        activeNavigationHandoff.reason === NAVIGATION_HANDOFFS.AUTH_SUCCESS.reason &&
        SIGNED_IN_SETUP_GATE_STATES.has(effectiveGateState) &&
        isOnRequiredGateRoute
      ) {
        clearNavigationHandoff(activeNavigationHandoff.reason);
        return;
      }

      if (
        activeNavigationHandoff.reason ===
          NAVIGATION_HANDOFFS.ACCOUNT_DELETION.reason &&
        effectiveGateState === ONBOARDING_GATE_STATES.NEEDS_INTRO &&
        matchesNavigationHandoffTarget
      ) {
        clearNavigationHandoff(activeNavigationHandoff.reason);
      }
    }
  }, [
    activeNavigationHandoff,
    effectiveGateState,
    gateResolved,
    isOnRequiredGateRoute,
    matchesNavigationHandoffTarget,
  ]);

  useEffect(() => {
    if (!gateResolved || !effectiveGateState) return;

    let nextRedirectHref = null;

    if (effectiveGateState === "complete") {
      if ((isOnboardingRoute && !isRetakeOnboarding) || isLoginRoute) {
        if (isAppSubscriptionGateRoute) {
          lastRedirectHrefRef.current = null;
          return;
        }
        nextRedirectHref = "/";
      }
    } else if (!isOnRequiredGateRoute && gatedHref) {
      nextRedirectHref = gatedHref;
      // A shared Stack opened while signed out: reopened after signing in.
      if (sharedProfileId) pendingSharedProfileRef.current = sharedProfileId;
    }

    if (!nextRedirectHref) {
      lastRedirectHrefRef.current = null;
      return;
    }

    if (lastRedirectHrefRef.current === nextRedirectHref) {
      return;
    }

    lastRedirectHrefRef.current = nextRedirectHref;
    router.replace(nextRedirectHref);
  }, [
    effectiveGateState,
    gatedHref,
    gateResolved,
    isAppSubscriptionGateRoute,
    isLoginRoute,
    isOnRequiredGateRoute,
    isOnboardingRoute,
    isRetakeOnboarding,
    sharedProfileId,
  ]);

  useEffect(() => {
    if (
      !pendingSharedProfileRef.current ||
      !gateResolved ||
      effectiveGateState !== "complete" ||
      activeNavigationHandoff ||
      !isTabsRoute
    ) {
      return;
    }
    const publicId = pendingSharedProfileRef.current;
    pendingSharedProfileRef.current = null;
    router.push(getPublicProfileHref(publicId));
  }, [activeNavigationHandoff, effectiveGateState, gateResolved, isTabsRoute]);

  // Reminder taps wait for the normal auth/onboarding gate, then open today's
  // tracker on the home tab.
  useEffect(() => {
    if (
      !hasPendingReminderOpen ||
      !gateResolved ||
      effectiveGateState !== "complete" ||
      activeNavigationHandoff ||
      isLoginRoute ||
      (isOnboardingRoute && !isRetakeOnboarding)
    ) {
      return;
    }

    if (!consumeSupplementTrackerOpen()) return;

    useSupplementsStore.getState().setSelectedDate(getTodayDateKey());
    if (isTabsRoute) {
      router.navigate("/");
    } else {
      router.dismissTo("/");
    }
  }, [
    activeNavigationHandoff,
    effectiveGateState,
    gateResolved,
    hasPendingReminderOpen,
    isLoginRoute,
    isOnboardingRoute,
    isRetakeOnboarding,
    isTabsRoute,
  ]);

  // Onboarding owns the Apple Health, rating and camera prompts, so the
  // notification prompt only appears once the signed-in home tabs are showing.
  useEffect(() => {
    if (
      !gateResolved ||
      effectiveGateState !== "complete" ||
      !isTabsRoute ||
      activeNavigationHandoff
    ) {
      return;
    }

    const timer = setTimeout(() => {
      maybePromptForSupplementReminderPermission();
    }, REMINDER_PERMISSION_PROMPT_DELAY_MS);

    return () => clearTimeout(timer);
  }, [activeNavigationHandoff, effectiveGateState, gateResolved, isTabsRoute]);

  return (
    <>
      <Stack
        screenOptions={{ headerShown: false }}
        screenListeners={tapTimingTransitionListeners}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="onboarding"
          options={{ headerShown: false, gestureEnabled: false }}
        />
        <Stack.Screen
          name="login"
          options={{ headerShown: false, gestureEnabled: false }}
        />
        <Stack.Screen
          name="verify-email"
          options={{ headerShown: false, gestureEnabled: false }}
        />
        <Stack.Screen
          name="(modals)"
          options={{ presentation: "modal", headerShown: false }}
        />
        <Stack.Screen name="ai-chat" options={{ headerShown: false }} />
        <Stack.Screen name="scanner" options={{ headerShown: false }} />
        <Stack.Screen
          name="photo-rescue"
          options={{
            presentation: "fullScreenModal",
            headerShown: false,
            gestureEnabled: false,
          }}
        />
        <Stack.Screen name="benefit-ranking" options={{ headerShown: false }} />
        <Stack.Screen name="account" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ headerShown: false }} />
        <Stack.Screen name="privacy-settings" options={{ headerShown: false }} />
        <Stack.Screen name="connections" options={{ headerShown: false }} />
        <Stack.Screen name="favourites" options={{ headerShown: false }} />
        <Stack.Screen name="health" options={{ headerShown: false }} />
      </Stack>
      <GlobalToast />
      <PremiumTapGateHost />
      {shouldShowGateOverlay ? <LoadingScreen overlay /> : undefined}
    </>
  );
}

export default function RootLayout() {
  const [exoLoaded] = useExoFonts({
    Exo_300Light,
    Exo_400Regular,
    Exo_500Medium,
    Exo_600SemiBold,
    Exo_700Bold,
  });
  const [exo2Loaded] = useExo2Fonts({
    Exo2_300Light,
    Exo2_400Regular,
    Exo2_500Medium,
    Exo2_600SemiBold,
    Exo2_700Bold,
    Exo2_900Black,
  });
  const [geistMonoLoaded] = useGeistMonoFonts({
    GeistMono_400Regular,
    GeistMono_500Medium,
  });

  const fontsLoaded = exoLoaded && exo2Loaded && geistMonoLoaded;

  useEffect(() => {
    if (!fontsLoaded) return;
    SplashScreen.hideAsync();
  }, [fontsLoaded]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider value={DefaultTheme}>
          <RevenueCatProvider>
            {fontsLoaded ? <RootNavigator /> : <LoadingScreen />}
          </RevenueCatProvider>
          <StatusBar style="dark" />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    backgroundColor: "#F7F5EF",
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
  },
  loadingBrand: {
    color: "#141414",
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: 1,
  },
});
