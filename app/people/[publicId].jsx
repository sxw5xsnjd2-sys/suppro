import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import {
  AppButton,
  EmptyStateCard,
  PrimaryCard,
  SectionTitle,
} from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { PremiumLockedCard } from "@/features/me/components/PremiumLockedCard";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { PublicStackItemRow } from "@/features/stacks/components/PublicStackItemRow";
import { ReportReasonSheet } from "@/features/stacks/components/ReportReasonSheet";
import {
  blockPublicProfile,
  createStackViewSessionId,
  endPublicStackView,
  fetchPublicProfilePreview,
  reportPublicProfile,
  unblockPublicProfile,
  viewPublicStack,
} from "@/features/stacks/discoveryApi";
import {
  DISCOVERY_ERROR_KINDS,
  getDiscoveryErrorKind,
  getDiscoveryErrorMessage,
  getReportReasons,
  getStackItemDetailsRoute,
} from "@/features/stacks/discoveryPolicy";
import {
  formatPublicUsername,
  SHARED_STACK_NOTE,
} from "@/features/stacks/stackPolicy";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import {
  formatAllowanceResetDate,
  METERED_FEATURES,
} from "@/features/subscriptions/featureAccess";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";
import { pluralise } from "@src/lib/pluralise";

function asString(value) {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default function PublicProfileScreen() {
  const publicId = asString(useLocalSearchParams().publicId);
  const {
    accountAccess,
    hasActiveAccess,
    isResolved,
    openSubscriptionPaywall,
    requireMeteredAccess,
    requireSubscriptionAccess,
    stackViewAccess,
  } = useSubscriptionAccess();
  // status: "loading" | "preview" | "ready" | "limit" | "unavailable" |
  // "blocked" | "error". "preview" shows who the member is before their Stack
  // is opened; "limit" means this month's free Stack view is used up.
  const [state, setState] = useState({
    status: "loading",
    preview: null,
    profile: null,
    error: null,
  });
  const [acting, setActing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [reporting, setReporting] = useState(false);
  const requestIdRef = useRef(0);
  // One viewing session for as long as this screen is open. Refreshing it is
  // free; leaving ends it, and opening the Stack again later is a new view.
  const sessionIdRef = useRef(null);
  if (!sessionIdRef.current) sessionIdRef.current = createStackViewSessionId();

  useEffect(
    () => () => {
      endPublicStackView(sessionIdRef.current);
    },
    []
  );

  const openStack = useCallback(
    async ({ refresh = false } = {}) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      if (!refresh) setOpening(true);
      try {
        const result = await viewPublicStack(publicId, sessionIdRef.current);
        if (requestIdRef.current !== requestId) return;
        setState((current) =>
          result.profile && result.status !== "unavailable"
            ? { status: "ready", preview: current.preview, profile: result.profile, error: null }
            : { status: "unavailable", preview: null, profile: null, error: null }
        );
      } catch (error) {
        if (requestIdRef.current !== requestId) return;
        const kind = getDiscoveryErrorKind(error);
        if (kind === DISCOVERY_ERROR_KINDS.STACK_VIEW_LIMIT) {
          setState((current) => ({
            status: "limit",
            preview: current.preview ?? error.body?.preview ?? null,
            profile: null,
            error: null,
          }));
        } else if (kind === DISCOVERY_ERROR_KINDS.SESSION_CLOSED) {
          // The viewing expired; showing the Stack again needs a new view.
          sessionIdRef.current = createStackViewSessionId();
          setState((current) => ({
            status: current.preview ? "preview" : "loading",
            preview: current.preview,
            profile: null,
            error: null,
          }));
        } else {
          setState((current) => ({ ...current, status: "error", error }));
        }
      } finally {
        if (requestIdRef.current === requestId) setOpening(false);
      }
    },
    [publicId]
  );

  const load = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setState((current) =>
      current.status === "ready"
        ? current
        : { status: "loading", preview: null, profile: null, error: null }
    );

    try {
      const preview = await fetchPublicProfilePreview(publicId);
      if (requestIdRef.current !== requestId) return;
      if (!preview) {
        setState({ status: "unavailable", preview: null, profile: null, error: null });
        return;
      }
      // Own profile, Premium and Stacks with nothing shared are never counted,
      // so they open straight away. A free member chooses when to use their view.
      if (preview.isSelf || hasActiveAccess || !preview.hasPublicStack) {
        setState((current) => ({ ...current, preview }));
        await openStack({ refresh: true });
        return;
      }
      setState({ status: "preview", preview, profile: null, error: null });
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setState({ status: "error", preview: null, profile: null, error });
    }
  }, [hasActiveAccess, openStack, publicId]);

  // Visibility is re-checked by the server every time the screen is shown. An
  // open Stack is refreshed within its viewing session (not another view).
  const stateStatusRef = useRef(state.status);
  stateStatusRef.current = state.status;
  useFocusEffect(
    useCallback(() => {
      if (!isResolved) return undefined;
      if (stateStatusRef.current === "ready") {
        openStack({ refresh: true });
      } else {
        load();
      }
      return () => {
        requestIdRef.current += 1;
      };
    }, [isResolved, load, openStack])
  );

  const handleViewStack = () => {
    if (!requireMeteredAccess(METERED_FEATURES.STACK_VIEW)) {
      setState((current) => ({ ...current, status: "limit" }));
      return;
    }
    openStack();
  };

  const profile = state.profile;
  const preview = state.preview;
  const handle = formatPublicUsername(profile?.username ?? preview?.username);
  const resetDate = formatAllowanceResetDate(accountAccess?.resetsAt);

  const runAction = async (action, failureMessage) => {
    if (acting) return null;
    setActing(true);
    try {
      return await action();
    } catch (error) {
      Alert.alert(failureMessage, getDiscoveryErrorMessage(error));
      return null;
    } finally {
      setActing(false);
    }
  };

  const block = async () => {
    const status = await runAction(
      () => blockPublicProfile(publicId),
      "Couldn't block this member"
    );
    if (status === "blocked") {
      setState({ status: "blocked", profile, error: null });
    } else if (status) {
      setState({ status: "unavailable", profile: null, error: null });
    }
  };

  const confirmBlock = () => {
    Alert.alert(
      `Block ${handle}?`,
      "You won't see each other in Discover People, and neither of you can open the other's profile. They won't be told. You can unblock them in Profile & Privacy.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Block", style: "destructive", onPress: block },
      ]
    );
  };

  const unblock = async () => {
    const status = await runAction(
      () => unblockPublicProfile(publicId),
      "Couldn't unblock this member"
    );
    if (status) load();
  };

  const submitReport = async (reason) => {
    const status = await runAction(
      () => reportPublicProfile(publicId, { reason }),
      "Couldn't send your report"
    );
    if (!status) return;
    if (status === "unavailable") {
      setState({ status: "unavailable", profile: null, error: null });
      return;
    }

    Alert.alert(
      status === "already_reported" ? "Already reported" : "Thanks for reporting",
      `We'll review ${handle}. You can also block them so you no longer see each other.`,
      [
        { text: "Done", style: "cancel" },
        { text: `Block ${handle}`, style: "destructive", onPress: block },
      ]
    );
  };

  const chooseReportReason = (reason) => {
    setReporting(false);
    submitReport(reason);
  };

  const openItem = (item) => {
    const route = getStackItemDetailsRoute(item);
    if (!route || !requireSubscriptionAccess("supplement_info")) return;
    router.push(route);
  };

  const renderStack = () => {
    if (!profile.stack) {
      return (
        <EmptyStateCard
          title="This Stack is private."
          description={`${handle} hasn't shared their supplements.`}
        />
      );
    }

    if (profile.stack.items.length === 0) {
      return (
        <EmptyStateCard
          title="Nothing shared yet"
          description={`${handle} isn't sharing any supplements right now.`}
        />
      );
    }

    return (
      <View style={styles.itemList}>
        {profile.stack.items.map((item) => (
          <PublicStackItemRow
            key={item.key}
            item={item}
            onPress={getStackItemDetailsRoute(item) ? () => openItem(item) : undefined}
          />
        ))}
      </View>
    );
  };

  const renderIdentity = (member) => (
    <View style={styles.identity}>
      <ProfileAvatar username={member.username} imageUrl={member.avatarUrl} size={128} />
      <Text style={styles.handle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
        {handle}
      </Text>
      {member.isSelf ? (
        <Text style={styles.selfNote}>
          This is how other members see your profile.
        </Text>
      ) : null}
    </View>
  );

  const renderBody = () => {
    if (state.status === "preview" && preview) {
      const remaining = stackViewAccess.remaining;
      return (
        <>
          {renderIdentity(preview)}
          <PrimaryCard style={styles.messageCard}>
            <Text style={styles.messageTitle}>
              {`${handle} shares ${pluralise(preview.stackItemCount, "supplement")}`}
            </Text>
            <Text style={styles.messageText}>
              {Number.isFinite(remaining)
                ? `Opening their Stack uses your free Stack view for this month (${remaining} left). SUPPRO Premium includes unlimited views.`
                : "Opening their Stack uses your free Stack view for this month. SUPPRO Premium includes unlimited views."}
            </Text>
            <AppButton
              label={opening ? "Opening…" : "View Stack"}
              variant="accent"
              disabled={opening}
              onPress={handleViewStack}
              style={styles.actionButton}
              textStyle={styles.actionButtonText}
            />
          </PrimaryCard>
        </>
      );
    }

    if (state.status === "limit") {
      return (
        <>
          {preview ? renderIdentity(preview) : null}
          <PremiumLockedCard
            title="No free Stack views left"
            body={`You've used your free Stack view for this month${resetDate ? `; it resets on ${resetDate}` : ""}. SUPPRO Premium includes unlimited Stack views.`}
            actionLabel="Upgrade to Premium"
            onOpenPremium={() => openSubscriptionPaywall()}
          />
        </>
      );
    }

    if (state.status === "loading") {
      return (
        <ActivityIndicator
          color={appTheme.colors.textStrong}
          accessibilityLabel="Loading profile"
        />
      );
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
            style={styles.actionButton}
            textStyle={styles.actionButtonText}
          />
        </PrimaryCard>
      );
    }

    if (state.status === "blocked") {
      return (
        <PrimaryCard style={styles.messageCard}>
          <Text style={styles.messageTitle}>You blocked {handle}</Text>
          <Text style={styles.messageText}>
            You won&apos;t see each other in Discover People.
          </Text>
          <AppButton
            label={acting ? "Unblocking…" : "Unblock"}
            variant="accent"
            disabled={acting}
            onPress={unblock}
            style={styles.actionButton}
            textStyle={styles.actionButtonText}
          />
        </PrimaryCard>
      );
    }

    if (state.status === "unavailable" || !profile) {
      return (
        <EmptyStateCard
          title="This profile isn't available"
          description="It may be private, or the account may no longer exist."
        />
      );
    }

    return (
      <>
        {renderIdentity(profile)}

        <SectionTitle
          title="Stack"
          subtitle={
            profile.stack ? pluralise(profile.stack.items.length, "supplement") : ""
          }
        />
        {renderStack()}
        {profile.stack ? (
          <View style={styles.note}>
            <Ionicons
              name="information-circle-outline"
              size={14}
              color={appTheme.colors.textSecondary}
            />
            <Text style={styles.noteText}>{SHARED_STACK_NOTE}</Text>
          </View>
        ) : null}

        {!profile.isSelf ? (
          <View style={styles.safetyActions}>
            <AppButton
              label="Report profile"
              variant="accent"
              disabled={acting}
              onPress={() => setReporting(true)}
              accessibilityLabel={`Report ${handle}`}
              style={styles.actionButton}
              textStyle={styles.actionButtonText}
            />
            <AppButton
              label="Block user"
              variant="accent"
              disabled={acting}
              onPress={confirmBlock}
              accessibilityLabel={`Block ${handle}`}
              style={styles.actionButton}
              textStyle={styles.dangerText}
            />
          </View>
        ) : null}
      </>
    );
  };

  return (
    <BackdropScreen
      contentStyle={styles.content}
      header={
        <MeSubpageHeader
          title="PROFILE"
          fallbackHref={ME_ROUTES.PEOPLE}
          backLabel="Go back"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      {renderBody()}
      <ReportReasonSheet
        visible={reporting && Boolean(profile) && state.status === "ready"}
        title={`Report ${handle}`}
        reasons={getReportReasons({ hasPhoto: Boolean(profile?.avatarUrl) })}
        onSelect={chooseReportReason}
        onCancel={() => setReporting(false)}
      />
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  identity: {
    alignItems: "center",
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  handle: {
    fontSize: 24,
    lineHeight: 30,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.4,
    textAlign: "center",
  },
  selfNote: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
    textAlign: "center",
  },
  itemList: {
    gap: spacing.sm,
  },
  note: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  noteText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  messageCard: {
    gap: spacing.sm,
  },
  messageTitle: {
    fontSize: 18,
    lineHeight: 23,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
  },
  messageText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.textBody,
  },
  safetyActions: {
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  actionButton: {
    minHeight: 48,
    borderRadius: 18,
  },
  actionButtonText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  dangerText: {
    color: appTheme.colors.danger,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
});
