import React from "react";
import { StyleSheet } from "react-native";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { ChatFloatingButton } from "@/components/common/ui";
import { HealthContent } from "@/features/health/components/HealthContent";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { PremiumLockedCard } from "@/features/me/components/PremiumLockedCard";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { spacing } from "@/theme";

export default function MeHealthScreen() {
  const {
    hasActiveAccess,
    openSubscriptionPaywall,
    requireSubscriptionAccess,
  } = useSubscriptionAccess();

  return (
    <BackdropScreen
      contentStyle={styles.content}
      floatingSlot={hasActiveAccess ? <ChatFloatingButton /> : null}
      header={
        <MeSubpageHeader
          title="HEALTH"
          subtitle="Track metrics alongside your supplements"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {hasActiveAccess ? (
        <HealthContent requireSubscriptionAccess={requireSubscriptionAccess} />
      ) : (
        <PremiumLockedCard
          body="Restore or restart Premium to unlock your health tracking, charts and personalised profile insights."
          onOpenPremium={() => openSubscriptionPaywall()}
        />
      )}
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
});
