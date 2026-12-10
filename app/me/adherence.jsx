import React from "react";
import { StyleSheet } from "react-native";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { ChatFloatingButton } from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { PremiumLockedCard } from "@/features/me/components/PremiumLockedCard";
import { StatsContent } from "@/features/stats/components/StatsContent";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { spacing } from "@/theme";

export default function AdherenceScreen() {
  const { hasActiveAccess, openSubscriptionPaywall } = useSubscriptionAccess();

  return (
    <BackdropScreen
      contentStyle={styles.content}
      floatingSlot={hasActiveAccess ? <ChatFloatingButton /> : null}
      header={
        <MeSubpageHeader
          title="ADHERENCE"
          subtitle="How consistently you follow your routine"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {hasActiveAccess ? (
        <StatsContent />
      ) : (
        <PremiumLockedCard
          body="Restore or restart Premium to unlock your adherence score, streaks and personalised insights."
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
