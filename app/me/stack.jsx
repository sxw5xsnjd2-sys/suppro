import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Share,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import {
  AppButton,
  EmptyStateCard,
  PrimaryCard,
  SectionTitle,
  StatusPill,
} from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { PublicStackItemRow } from "@/features/stacks/components/PublicStackItemRow";
import {
  getPublicProfileShareUrl,
  getStackShareContent,
} from "@/features/stacks/discoveryPolicy";
import { STACK_LINK_ORIGIN } from "@src/lib/runtimeConfig";
import {
  previewPublicStack,
  updatePublicProfile,
} from "@/features/stacks/publicProfileApi";
import {
  applyPublicProfile,
  usePublicStackState,
} from "@/features/stacks/publicStack";
import { fillMissingStackScores } from "@/features/stacks/stackEvidenceScores";
import {
  buildPublicStackInput,
  describeStackVisibility,
  getLocalDateKey,
  getPublicProfileErrorMessage,
  getPublicStackSignature,
  getPublishStackPatch,
  hasAcceptedCommunityTerms,
  isPublicVisibility,
  normalizePublicStackItems,
  STACK_VISIBILITY_STATES,
  VISIBILITY,
} from "@/features/stacks/stackPolicy";
import { useSupplementsStore } from "@/features/supplements/store";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";
import { pluralise } from "@src/lib/pluralise";

const NEVER_SHARED_COPY =
  "Doses, timing, schedules, dose logs and adherence always stay private.";

function getVisibilityTone(state) {
  if (state === STACK_VISIBILITY_STATES.PUBLIC) return "success";
  return "neutral";
}

export default function MyStackScreen() {
  const { accountId, profile, profileStatus, syncStatus } =
    usePublicStackState();
  const supplements = useSupplementsStore((s) => s.supplements);
  const stackInput = useMemo(
    () => buildPublicStackInput(supplements, { today: getLocalDateKey() }),
    [supplements]
  );
  const inputSignature = getPublicStackSignature(stackInput);
  const [preview, setPreview] = useState({ signature: null, items: [], failed: false });
  const [updating, setUpdating] = useState(false);
  const [actionError, setActionError] = useState("");
  const visibility = describeStackVisibility(profile);
  const profileIsPublic = isPublicVisibility(profile?.profile_visibility);
  // Shared only while the profile is public too (older records could have a
  // "public" Stack on a private profile, which nobody could see).
  const stackIsPublic =
    profileIsPublic && isPublicVisibility(profile?.stack_visibility);

  useEffect(() => {
    let active = true;
    previewPublicStack(stackInput)
      .then((rows) => fillMissingStackScores(normalizePublicStackItems(rows)))
      .then((items) => {
        if (!active) return;
        setPreview({
          signature: inputSignature,
          items,
          failed: false,
        });
      })
      .catch((error) => {
        if (!active) return;
        console.warn("Failed to preview public stack", error);
        setPreview({
          signature: inputSignature,
          items: normalizePublicStackItems(stackInput),
          failed: true,
        });
      });
    return () => {
      active = false;
    };
    // stackInput is derived from inputSignature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputSignature]);

  const previewLoading = preview.signature !== inputSignature;
  const itemCount = previewLoading ? stackInput.length : preview.items.length;

  const setStackVisibility = async (nextVisibility, { makeProfilePublic = false } = {}) => {
    if (!accountId || updating) return;
    const patch =
      nextVisibility === VISIBILITY.PUBLIC
        ? getPublishStackPatch(profile, { makeProfilePublic })
        : { stack_visibility: nextVisibility };
    if (!patch) return;
    setUpdating(true);
    setActionError("");

    try {
      const nextProfile = await updatePublicProfile(accountId, patch);
      // Applying a public setting uploads the Stack straight away.
      const result = await applyPublicProfile(nextProfile);

      if (nextVisibility === VISIBILITY.PUBLIC && result?.status === "error") {
        setActionError(
          "Your Stack is public, but the latest version didn't upload. We'll retry automatically."
        );
      }
    } catch (error) {
      setActionError(
        getPublicProfileErrorMessage(
          error,
          nextVisibility === VISIBILITY.PUBLIC
            ? "Couldn't publish your Stack. Please try again."
            : "Couldn't make your Stack private. Please try again."
        )
      );
    } finally {
      setUpdating(false);
    }
  };

  const confirmPublish = () => {
    // A shared Stack lives on the public profile. A private profile is only
    // made public when the member chooses that here.
    const makesProfilePublic = !profileIsPublic;
    const profileNote = makesProfilePublic
      ? "\n\nYour profile is private. Publishing makes your profile public too, so Premium members can find your username in Discover People."
      : "";
    const needsTerms = !hasAcceptedCommunityTerms(profile);
    const termsNote = needsTerms
      ? "\n\nBy publishing, you agree to the SUPPRO Community Guidelines."
      : "";
    const publishLabel = makesProfilePublic ? "Make public and publish" : "Publish";

    Alert.alert(
      makesProfilePublic ? "Make your profile public and publish?" : "Publish your Stack?",
      `${pluralise(itemCount, "supplement")} will be shared with Premium members, with their names, brands, images and SUPPRO evidence scores, exactly as previewed. ${NEVER_SHARED_COPY}\n\nYour shared Stack follows your Tracker when SUPPRO syncs, so it may not always be current. You can make it private at any time.${profileNote}${termsNote}`,
      [
        { text: "Cancel", style: "cancel" },
        ...(needsTerms
          ? [{ text: "Read guidelines", onPress: () => router.push(ME_ROUTES.COMMUNITY) }]
          : []),
        {
          text: needsTerms ? `Agree and ${publishLabel.toLowerCase()}` : publishLabel,
          onPress: () =>
            setStackVisibility(VISIBILITY.PUBLIC, {
              makeProfilePublic: makesProfilePublic,
            }),
        },
      ]
    );
  };

  // Update times are never shown: a shared Stack isn't real-time information.
  let syncLabel = "";
  if (stackIsPublic) {
    if (syncStatus === "syncing") syncLabel = "Updating your shared Stack…";
    else if (syncStatus === "error") syncLabel = "Couldn't update. We'll retry when you reopen SUPPRO.";
    else if (syncStatus === "synced") syncLabel = "Your shared Stack matches your Tracker.";
  }

  const renderAction = () => {
    if (profileStatus === "loading" && !profile) {
      return <ActivityIndicator color={appTheme.colors.textStrong} />;
    }

    if (!profile) {
      return (
        <AppButton
          label="Set your username to share"
          variant="accent"
          onPress={() => router.push(ME_ROUTES.PRIVACY)}
          style={styles.actionButton}
          textStyle={styles.actionButtonText}
        />
      );
    }

    if (stackIsPublic) {
      // Sharing is free. The link opens the same profile screen as Discover
      // People, so other members need to sign in and their monthly Stack-view
      // rules apply; making the Stack private stops it working.
      const shareUrl = profileIsPublic
        ? getPublicProfileShareUrl(profile.public_id, { origin: STACK_LINK_ORIGIN })
        : "";
      return (
        <>
          {shareUrl ? (
            <AppButton
              label="Share my Stack"
              variant="primary"
              onPress={() => {
                Share.share(getStackShareContent(shareUrl, Platform.OS)).catch(
                  () => {},
                );
              }}
              style={styles.actionButton}
              textStyle={styles.publishButtonText}
            />
          ) : null}
          <AppButton
            label={updating ? "Updating…" : "Make Stack private"}
            variant="accent"
            disabled={updating}
            onPress={() => setStackVisibility(VISIBILITY.PRIVATE)}
            style={[styles.actionButton, updating && styles.disabledButton]}
            textStyle={styles.actionButtonText}
          />
        </>
      );
    }

    return (
      <AppButton
        label={updating ? "Publishing…" : "Publish Stack"}
        variant="primary"
        disabled={updating || previewLoading}
        onPress={confirmPublish}
        style={[
          styles.actionButton,
          (updating || previewLoading) && styles.disabledButton,
        ]}
        textStyle={styles.publishButtonText}
      />
    );
  };

  return (
    <BackdropScreen
      contentStyle={styles.content}
      header={
        <MeSubpageHeader
          title="MY STACK"
          subtitle="Shared supplement information from your Tracker, as others would see it"
        />
      }
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      <PrimaryCard style={styles.statusCard}>
        <View style={styles.statusHeader}>
          <Text style={styles.statusTitle}>Visibility</Text>
          <StatusPill
            tone={getVisibilityTone(visibility.state)}
            label={visibility.label}
          />
        </View>
        <Text style={styles.statusDetail}>{visibility.detail}</Text>
        <View style={styles.privateNote}>
          <Ionicons
            name="lock-closed-outline"
            size={14}
            color={appTheme.colors.textSecondary}
          />
          <Text style={styles.privateNoteText}>{NEVER_SHARED_COPY}</Text>
        </View>
        {syncLabel ? <Text style={styles.syncText}>{syncLabel}</Text> : null}
        {actionError ? <Text style={styles.errorText}>{actionError}</Text> : null}
        {renderAction()}
        {profile && !stackIsPublic ? (
          <Text style={styles.statusFootnote}>
            You’ll be asked to confirm before anything is published.
          </Text>
        ) : null}
      </PrimaryCard>

      <SectionTitle
        title="Preview"
        subtitle={
          previewLoading
            ? "Loading catalogue details…"
            : pluralise(itemCount, "supplement")
        }
      />

      {preview.failed && !previewLoading ? (
        <Text style={styles.previewWarning}>
          Couldn’t load brands, images and scores right now. Names are shown
          instead.
        </Text>
      ) : null}

      {!previewLoading && preview.items.length === 0 ? (
        <EmptyStateCard
          title="Your Stack is empty"
          description="Supplements you're actively tracking on Home appear here automatically."
        />
      ) : null}

      {previewLoading ? (
        <ActivityIndicator color={appTheme.colors.textStrong} />
      ) : (
        <View style={styles.itemList}>
          {preview.items.map((item) => (
            <PublicStackItemRow key={item.key} item={item} />
          ))}
        </View>
      )}
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  statusCard: {
    gap: spacing.sm,
  },
  statusHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  statusTitle: {
    fontSize: 18,
    lineHeight: 23,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
  },
  statusDetail: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textBody,
  },
  privateNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  privateNoteText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  syncText: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.danger,
  },
  actionButton: {
    minHeight: 52,
    borderRadius: 18,
    marginTop: spacing.xs,
  },
  actionButtonText: {
    color: appTheme.colors.textStrong,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  publishButtonText: {
    color: "#FFFFFF",
    fontSize: 16,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  disabledButton: {
    opacity: 0.55,
  },
  statusFootnote: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  previewWarning: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  itemList: {
    gap: spacing.sm,
  },
});
