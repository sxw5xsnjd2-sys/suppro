import React, { useState } from "react";
import { StyleSheet } from "react-native";
import Svg, { Path } from "react-native-svg";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { AppButton, ChatFloatingButton } from "@/components/common/ui";
import { AddMetricModal } from "@/features/health/components/AddMetricModal";
import { HealthContent } from "@/features/health/components/HealthContent";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { PremiumLockedCard } from "@/features/me/components/PremiumLockedCard";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { appTheme, spacing } from "@/theme";

function PlusIcon({ size = 16, color = appTheme.colors.textStrong }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M8 3v10M3 8h10"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </Svg>
  );
}

export default function MeHealthScreen() {
  const {
    hasActiveAccess,
    openSubscriptionPaywall,
    requireSubscriptionAccess,
  } = useSubscriptionAccess();
  const [metricPickerOpen, setMetricPickerOpen] = useState(false);

  const openMetricPicker = () => {
    if (!requireSubscriptionAccess("health_metrics")) {
      return;
    }

    setMetricPickerOpen(true);
  };

  return (
    <BackdropScreen
      contentStyle={styles.content}
      floatingSlot={hasActiveAccess ? <ChatFloatingButton /> : null}
      header={
        <MeSubpageHeader
          title="HEALTH"
          subtitle="Track metrics alongside your supplements"
          rightSlot={
            hasActiveAccess ? (
              <AppButton
                onPress={openMetricPicker}
                variant="overlay"
                size="icon"
                accessibilityLabel="Add health metric"
              >
                <PlusIcon />
              </AppButton>
            ) : null
          }
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {hasActiveAccess ? (
        <>
          <HealthContent
            requireSubscriptionAccess={requireSubscriptionAccess}
            onAddMetric={openMetricPicker}
          />
          <AddMetricModal
            visible={metricPickerOpen}
            onClose={() => setMetricPickerOpen(false)}
          />
        </>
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
