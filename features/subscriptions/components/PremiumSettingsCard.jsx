import React, { useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { AppButton, PrimaryCard, StatusPill } from "@/components/common/ui";
import { SUBSCRIPTION_STATUS_VIEWS } from "@/features/subscriptions/accessPolicy";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import {
  formatAllowanceResetDate,
  formatScanAllowanceLabel,
} from "@/features/subscriptions/featureAccess";
import { PREMIUM_BENEFITS } from "@/features/subscriptions/premiumBenefits";
import { appTheme, spacing, typography } from "@/theme";


const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function formatDate(value) {
  const time = Date.parse(typeof value === "string" ? value : "");
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  return `${date.getDate()} ${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
}

// Wording comes from RevenueCat's entitlement, never assumed.
export function describePremiumStatus(entitlement) {
  if (!entitlement) return "Active";
  const date = formatDate(entitlement.expirationDate);
  const isTrial = String(entitlement.periodType ?? "").toUpperCase() === "TRIAL";
  if (!entitlement.expirationDate) return "Active · no end date";
  if (isTrial) {
    return entitlement.willRenew && date
      ? `Free trial · subscription starts ${date}`
      : date
        ? `Free trial · ends ${date}`
        : "Free trial";
  }
  if (entitlement.willRenew) return date ? `Active · renews ${date}` : "Active";
  return date ? `Active · ends ${date}` : "Active";
}

function getOfferPriceLine(yearlyPackage) {
  const product = yearlyPackage?.product;
  const price = typeof product?.priceString === "string" ? product.priceString : "";
  if (!price) return "";
  const hasFreeTrial =
    Number(product?.introPrice?.price) === 0 && product?.introPrice != null;
  return hasFreeTrial ? `${price} a year after a free trial` : `${price} a year`;
}

// The Premium section at the top of Settings, reachable without first hitting
// a locked feature. Free and expired members can upgrade or restore;
// subscribers see their status and can manage or restore. The status comes
// from resolveSubscriptionStatusView: an account checked by either RevenueCat
// on the device or the server is shown as Premium or Free; the warning only
// appears when neither check has succeeded.
export function PremiumSettingsCard() {
  const {
    accountAccess,
    openManageSubscription,
    openSubscriptionPaywall,
    premiumEntitlement,
    refreshAccountAccess,
    restorePurchases,
    retrySubscriptionStatus,
    scanAccess,
    subscriptionStatusView,
    yearlyPackage,
  } = useSubscriptionAccess();
  const [busy, setBusy] = useState("");

  const handleRetry = async () => {
    if (busy) return;
    setBusy("retry");
    try {
      await retrySubscriptionStatus();
    } finally {
      setBusy("");
    }
  };

  const handleRestore = async () => {
    if (busy) return;
    setBusy("restore");
    try {
      const result = await restorePurchases();
      if (result?.error) {
        Alert.alert("Restore failed", result.error);
        return;
      }
      if (result?.hasPremiumAccess) {
        await refreshAccountAccess({ force: true, refreshEntitlement: true });
        Alert.alert("Purchases restored", "Your SUPPRO Premium access is active.");
        return;
      }
      Alert.alert("No active subscription found");
    } finally {
      setBusy("");
    }
  };

  const handleManage = async () => {
    if (busy) return;
    setBusy("manage");
    try {
      const result = await openManageSubscription();
      if (!result?.opened) {
        Alert.alert("Manage subscription error", result?.error || "Please try again.");
      }
    } finally {
      setBusy("");
    }
  };

  const handleUpgrade = async () => {
    if (busy) return;
    setBusy("upgrade");
    try {
      await openSubscriptionPaywall();
    } finally {
      setBusy("");
    }
  };

  const restoreButton = (
    <AppButton
      label={busy === "restore" ? "Restoring…" : "Restore purchases"}
      variant="overlay"
      disabled={Boolean(busy)}
      onPress={handleRestore}
      style={styles.button}
    />
  );

  if (subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS.CHECKING) {
    return (
      <PrimaryCard variant="accent" style={styles.card}>
        <Text style={styles.title}>SUPPRO Premium</Text>
        <View style={styles.loadingRow}>
          <ActivityIndicator color={appTheme.colors.textStrong} />
          <Text style={styles.body}>Checking your subscription…</Text>
        </View>
      </PrimaryCard>
    );
  }

  if (subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS.PREMIUM) {
    return (
      <PrimaryCard variant="accent" style={styles.card}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>SUPPRO Premium</Text>
          <StatusPill tone="success" label="Active" />
        </View>
        <Text style={styles.body}>{describePremiumStatus(premiumEntitlement)}</Text>
        <AppButton
          label={busy === "manage" ? "Opening…" : "Manage subscription"}
          variant="primary"
          disabled={Boolean(busy)}
          onPress={handleManage}
          style={styles.button}
        />
        {restoreButton}
      </PrimaryCard>
    );
  }

  if (subscriptionStatusView === SUBSCRIPTION_STATUS_VIEWS.UNAVAILABLE) {
    return (
      <PrimaryCard variant="accent" style={styles.card}>
        <Text style={styles.title}>SUPPRO Premium</Text>
        <Text style={styles.body}>
          We couldn&apos;t check your subscription right now. If you already
          subscribe, your access hasn&apos;t changed.
        </Text>
        <AppButton
          label={busy === "retry" ? "Checking…" : "Try again"}
          variant="primary"
          disabled={Boolean(busy)}
          onPress={handleRetry}
          style={styles.button}
        />
        {restoreButton}
      </PrimaryCard>
    );
  }

  const usageLabel = formatScanAllowanceLabel(scanAccess);
  const resetDate = formatAllowanceResetDate(accountAccess?.resetsAt);
  const priceLine = getOfferPriceLine(yearlyPackage);

  return (
    <PrimaryCard variant="accent" style={styles.card}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>SUPPRO Premium</Text>
        <StatusPill tone="neutral" label="Free plan" />
      </View>
      <View style={styles.benefits}>
        {PREMIUM_BENEFITS.map((benefit) => (
          <View key={benefit} style={styles.benefitRow}>
            <Ionicons name="checkmark-circle" size={16} color={appTheme.colors.accentInk} />
            <Text style={styles.benefitText}>{benefit}</Text>
          </View>
        ))}
      </View>
      {usageLabel ? (
        <Text style={styles.usage}>
          {resetDate ? `${usageLabel} · resets ${resetDate}` : usageLabel}
        </Text>
      ) : null}
      {priceLine ? <Text style={styles.price}>{priceLine}</Text> : null}
      <AppButton
        label={busy === "upgrade" ? "Opening…" : "Upgrade to Premium"}
        variant="primary"
        disabled={Boolean(busy)}
        onPress={handleUpgrade}
        style={styles.button}
      />
      {restoreButton}
    </PrimaryCard>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
    paddingHorizontal: 20,
    paddingVertical: 20,
    gap: 12,
  },
  titleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  title: {
    flexShrink: 1,
    fontSize: 20,
    lineHeight: 24,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
  },
  body: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 21,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  benefits: {
    gap: 8,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  benefitText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textStrong,
  },
  usage: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textSecondary,
  },
  price: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  button: {
    minHeight: 48,
  },
});
