import React from "react";
import { StyleSheet } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { AppButton, AppHeader } from "@/components/common/ui";
import { resolveBackNavigationAction } from "@/features/subscriptions/accessPolicy";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, typography } from "@/theme";

function goBack(fallbackHref) {
  const action = resolveBackNavigationAction({
    canGoBack: typeof router.canGoBack === "function" && router.canGoBack(),
    fallbackHref,
  });

  if (action.type === "back") {
    router.back();
    return;
  }

  router.replace(action.href);
}

export function MeSubpageHeader({
  title,
  subtitle,
  rightSlot = null,
  fallbackHref = ME_ROUTES.HOME,
  backLabel = "Go back to Profile",
}) {
  return (
    <AppHeader
      leftSlot={
        <AppButton
          onPress={() => goBack(fallbackHref)}
          variant="overlay"
          size="icon"
          accessibilityLabel={backLabel}
        >
          <Ionicons
            name="chevron-back"
            size={20}
            color={appTheme.colors.textStrong}
          />
        </AppButton>
      }
      rightSlot={rightSlot}
      title={title}
      titleStyle={styles.headerTitle}
      bottomSlot={
        subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null
      }
      bottomSlotStyle={styles.headerBottom}
    />
  );
}

const styles = StyleSheet.create({
  headerTitle: {
    color: appTheme.colors.textPrimary,
  },
  headerBottom: {
    marginTop: 6,
  },
  headerSubtitle: {
    fontSize: 14,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
});
