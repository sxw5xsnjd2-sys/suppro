import React, { useEffect, useSyncExternalStore } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { useNavigationContainerRef } from "expo-router";
import { FullWindowOverlay } from "react-native-screens";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { typography } from "@/theme";
import { markTapTiming } from "@src/lib/tapTiming";
import { useAccountAccessStore } from "../accountAccessStore";
import { PENDING_PREMIUM_TAP_STATES } from "../premiumTapGate";
import { premiumTapGate, useSubscriptionAccess } from "../useSubscriptionAccess";

// iOS shows native modals (the product page) above the app's root view; this
// overlay sits above them too. Elsewhere the root view is already on top.
const Overlay = Platform.OS === "ios" ? FullWindowOverlay : React.Fragment;

// Keeps premiumTapGate current (status, account, screen) and shows its
// feedback while a Premium tap waits for the subscription status. Mounted
// once, in the root layout.
export function PremiumTapGateHost() {
  const { subscriptionStatusView, retrySubscriptionStatus, presentSubscriptionPaywall } =
    useSubscriptionAccess();
  const accountId = useAccountAccessStore((state) => state.accountId);
  const navigationRef = useNavigationContainerRef();
  const pendingState = useSyncExternalStore(
    premiumTapGate.subscribe,
    premiumTapGate.getPendingState,
  );
  const insets = useSafeAreaInsets();

  useEffect(() => {
    premiumTapGate.configure({
      present: presentSubscriptionPaywall,
      retryStatus: retrySubscriptionStatus,
      getContext: () => ({
        accountId: useAccountAccessStore.getState().accountId ?? null,
        routeKey: navigationRef?.isReady?.()
          ? navigationRef.getCurrentRoute()?.key ?? null
          : null,
      }),
      onEvent: (event, details) => markTapTiming(event, details),
    });
  }, [navigationRef, presentSubscriptionPaywall, retrySubscriptionStatus]);

  useEffect(() => {
    premiumTapGate.update(subscriptionStatusView);
  }, [accountId, subscriptionStatusView]);

  // Leaving the screen drops a waiting tap.
  useEffect(
    () => navigationRef?.addListener?.("state", () => premiumTapGate.update()),
    [navigationRef],
  );

  useEffect(() => {
    if (pendingState === PENDING_PREMIUM_TAP_STATES.CHECKING) {
      AccessibilityInfo.announceForAccessibility?.("Checking SUPPRO Premium");
    } else if (pendingState === PENDING_PREMIUM_TAP_STATES.FAILED) {
      AccessibilityInfo.announceForAccessibility?.(
        "Couldn't check SUPPRO Premium. Try again or cancel.",
      );
    }
  }, [pendingState]);

  if (pendingState === PENDING_PREMIUM_TAP_STATES.IDLE) return null;

  const failed = pendingState === PENDING_PREMIUM_TAP_STATES.FAILED;

  return (
    <Overlay>
      <View
        pointerEvents="box-none"
        style={[styles.wrap, { top: insets.top + 10 }]}
      >
        <View style={styles.pill}>
          {failed ? null : <ActivityIndicator size="small" color="#FFFFFF" />}
          <Text style={styles.text}>
            {failed
              ? "Couldn't check SUPPRO Premium"
              : "Checking SUPPRO Premium…"}
          </Text>
          {failed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Try checking SUPPRO Premium again"
              hitSlop={8}
              onPress={() => premiumTapGate.retry()}
              style={({ pressed }) => [styles.action, pressed && styles.pressed]}
            >
              <Text style={styles.actionText}>Try again</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            hitSlop={8}
            onPress={() => premiumTapGate.cancel()}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={styles.actionText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Overlay>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    zIndex: 9999,
    elevation: 9999,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingLeft: 16,
    paddingRight: 6,
    borderRadius: 999,
    backgroundColor: "rgba(23,21,27,0.94)",
    shadowColor: "#1A1820",
    shadowOpacity: 0.16,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  text: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#FFFFFF",
  },
  action: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  actionText: {
    fontSize: 13,
    lineHeight: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: "#F4D58D",
  },
  pressed: {
    opacity: 0.7,
  },
});
