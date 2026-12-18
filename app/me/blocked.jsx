import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import { useFocusEffect } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { AppButton, EmptyStateCard, PrimaryCard } from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import {
  listBlockedProfiles,
  unblockPublicProfile,
} from "@/features/stacks/discoveryApi";
import { getDiscoveryErrorMessage } from "@/features/stacks/discoveryPolicy";
import { formatPublicUsername } from "@/features/stacks/stackPolicy";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";

// Available without Premium so members can always manage who they've blocked.
export default function BlockedUsersScreen() {
  const [state, setState] = useState({ status: "loading", blocks: [], error: null });
  const [unblockingId, setUnblockingId] = useState(null);
  const requestIdRef = useRef(0);
  const largeText = useLargeText();

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    try {
      const blocks = await listBlockedProfiles();
      if (requestIdRef.current !== requestId) return;
      setState({ status: "ready", blocks, error: null });
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setState({ status: "error", blocks: [], error });
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const unblock = async (block) => {
    setUnblockingId(block.publicId);
    try {
      await unblockPublicProfile(block.publicId);
      await load();
    } catch (error) {
      Alert.alert("Couldn't unblock", getDiscoveryErrorMessage(error));
    } finally {
      setUnblockingId(null);
    }
  };

  const confirmUnblock = (block) => {
    const name = formatPublicUsername(block.username) || "this member";
    Alert.alert(
      `Unblock ${name}?`,
      "You'll be able to see each other in Discover People again, if your profiles are public.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Unblock", onPress: () => unblock(block) },
      ]
    );
  };

  const renderBody = () => {
    if (state.status === "loading") {
      return <ActivityIndicator color={appTheme.colors.textStrong} />;
    }

    if (state.status === "error") {
      return (
        <PrimaryCard style={styles.messageCard}>
          <Text style={styles.messageText}>
            {getDiscoveryErrorMessage(state.error)}
          </Text>
          <AppButton
            label="Try again"
            variant="accent"
            onPress={load}
            style={styles.button}
            textStyle={styles.buttonText}
          />
        </PrimaryCard>
      );
    }

    if (state.blocks.length === 0) {
      return (
        <EmptyStateCard
          title="No blocked members"
          description="Members you block from their profile appear here."
        />
      );
    }

    return (
      <View style={styles.list}>
        {state.blocks.map((block) => {
          const handle = formatPublicUsername(block.username);
          const busy = unblockingId === block.publicId;
          return (
            <PrimaryCard key={block.publicId} style={styles.rowCard}>
              <View style={[styles.row, largeText && styles.wrappedRow]}>
                <ProfileAvatar username={block.username} size={40} />
                <Text style={styles.name} numberOfLines={largeText ? undefined : 1}>
                  {handle || "Private profile"}
                </Text>
                <AppButton
                  label={busy ? "Unblocking…" : "Unblock"}
                  variant="accent"
                  size="sm"
                  disabled={Boolean(unblockingId)}
                  onPress={() => confirmUnblock(block)}
                  accessibilityLabel={`Unblock ${handle || "private profile"}`}
                  style={[styles.unblockButton, largeText && styles.ownLine]}
                  textStyle={styles.buttonText}
                />
              </View>
            </PrimaryCard>
          );
        })}
      </View>
    );
  };

  return (
    <BackdropScreen
      contentStyle={styles.content}
      header={
        <MeSubpageHeader
          title="BLOCKED USERS"
          subtitle="Blocked members can't find or view you, and you can't see them"
          fallbackHref={ME_ROUTES.PRIVACY}
          backLabel="Go back to Profile & Privacy"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {renderBody()}
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  list: {
    gap: spacing.sm,
  },
  rowCard: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  name: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textPrimary,
  },
  // At large text sizes the button gets a line of its own.
  wrappedRow: {
    flexWrap: "wrap",
    paddingVertical: spacing.xs,
  },
  ownLine: {
    width: "100%",
  },
  unblockButton: {
    minHeight: 44,
    borderRadius: 16,
    paddingHorizontal: spacing.md,
  },
  messageCard: {
    gap: spacing.sm,
  },
  messageText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.textBody,
  },
  button: {
    minHeight: 44,
    borderRadius: 18,
  },
  buttonText: {
    color: appTheme.colors.textStrong,
    fontSize: 14,
    lineHeight: 19,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
});
