import React, { useEffect, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useLocalSearchParams } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import {
  AppButton,
  AppHeader,
  ChatFloatingButton,
  PrimaryCard,
  StatusPill,
} from "@/components/common/ui";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { ProfilePhotoPreviewModal } from "@/features/stacks/components/ProfilePhotoPreviewModal";
import { useProfilePhotoEditor } from "@/features/stacks/ownProfilePhoto";
import {
  refreshPublicStack,
  usePublicStackState,
} from "@/features/stacks/publicStack";
import {
  buildPublicStackInput,
  describeStackVisibility,
  formatPublicUsername,
  getLocalDateKey,
  isPublicVisibility,
} from "@/features/stacks/stackPolicy";
import { useSupplementsStore } from "@/features/supplements/store";
import {
  getMeCompatibilityHref,
  ME_ROUTES,
} from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";
import AccountIcon from "@/assets/icons/profile/account.svg";
import SettingsIcon from "@/assets/icons/profile/settings.svg";
import { pluralise } from "@src/lib/pluralise";

function IoniconGlyph(name) {
  return function Glyph({ width, height, color }) {
    return <Ionicons name={name} size={Math.min(width, height)} color={color} />;
  };
}

const StackGlyph = IoniconGlyph("layers-outline");
const PeopleGlyph = IoniconGlyph("people-outline");
const AdherenceGlyph = IoniconGlyph("stats-chart-outline");
const HealthGlyph = IoniconGlyph("pulse-outline");

function VisibilityPill({ subject, visibility }) {
  const isPublic = isPublicVisibility(visibility);
  return (
    <StatusPill
      tone={isPublic ? "success" : "neutral"}
      label={`${subject} ${isPublic ? "public" : "private"}`}
    />
  );
}

const openPrivacy = () => router.push(ME_ROUTES.PRIVACY);

function ProfileHeader({ accountId, profile, profileStatus }) {
  const largeText = useLargeText();
  const handle = formatPublicUsername(profile?.username);
  const loading = profileStatus === "loading" && !profile;
  const failed = profileStatus === "error" && !profile;
  const photo = useProfilePhotoEditor({
    accountId,
    hasProfile: Boolean(profile?.username),
    onRequireUsername: openPrivacy,
  });
  const canEditPhoto = !loading && !failed;

  // Without a username nothing can be public; the real name is never shown.
  let title = "Set your username";
  let subtitle =
    "Choose a unique username to create your public profile. Everything stays private until you choose otherwise.";
  let actionLabel = "Set username";
  if (handle) {
    title = handle;
    subtitle = "";
    actionLabel = "Edit profile";
  } else if (loading) {
    title = "Loading your profile…";
    subtitle = "";
  } else if (failed) {
    title = "Couldn't load your profile";
    subtitle = "Check your connection and try again.";
    actionLabel = "Try again";
  }

  return (
    <View style={styles.profileHeader}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={photo.hasPhoto ? "Change profile picture" : "Add profile picture"}
        accessibilityHint={
          photo.hasPhoto
            ? "Choose a new photo or remove this one"
            : "Choose a photo from your library"
        }
        accessibilityState={{ disabled: !canEditPhoto, busy: photo.busy }}
        disabled={!canEditPhoto}
        onPress={photo.openPhotoOptions}
        style={({ pressed }) => [styles.avatarButton, pressed && styles.avatarButtonPressed]}
      >
        <ProfileAvatar
          username={profile?.username}
          imageUrl={photo.photoUrl}
          busy={photo.busy}
          size={96}
        />
        {canEditPhoto ? (
          <View pointerEvents="none" style={styles.avatarBadge}>
            <Ionicons
              name={photo.hasPhoto ? "pencil" : "camera"}
              size={16}
              color={appTheme.colors.textStrong}
            />
          </View>
        ) : null}
      </Pressable>
      <View style={styles.profileCopy}>
        <Text
          style={styles.profileName}
          numberOfLines={largeText && !handle ? undefined : 1}
          adjustsFontSizeToFit={largeText && Boolean(handle)}
          minimumFontScale={0.5}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.profileSubtitle} numberOfLines={largeText ? undefined : 3}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {!loading && !failed ? (
        <View style={styles.pillRow}>
          <VisibilityPill subject="Profile" visibility={profile?.profile_visibility} />
          <VisibilityPill subject="Stack" visibility={profile?.stack_visibility} />
        </View>
      ) : null}
      {!loading ? (
        <AppButton
          label={actionLabel}
          variant="accent"
          accessibilityLabel={
            failed ? "Try loading your profile again" : `${actionLabel} and privacy`
          }
          onPress={() => {
            if (failed) {
              refreshPublicStack();
              return;
            }
            openPrivacy();
          }}
          style={styles.profileAction}
          textStyle={styles.profileActionText}
        />
      ) : null}
      <ProfilePhotoPreviewModal username={profile?.username} {...photo.previewProps} />
    </View>
  );
}

function MeMenuRow({ item, showBorder }) {
  const largeText = useLargeText();
  const IconComponent = item.Icon;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[item.label, item.detail, item.locked ? "Premium" : ""]
        .filter(Boolean)
        .join(". ")}
      onPress={item.onPress}
      style={({ pressed }) => [
        styles.menuRow,
        showBorder && styles.menuRowBorder,
        pressed && styles.menuRowPressed,
      ]}
    >
      <View style={styles.menuIconShell}>
        <IconComponent
          width={18}
          height={18}
          color={appTheme.colors.textStrong}
          fill={appTheme.colors.textStrong}
          stroke={appTheme.colors.textStrong}
          strokeWidth={0.55}
        />
      </View>
      <View style={styles.menuCopy}>
        <Text style={styles.menuLabel}>{item.label}</Text>
        {item.detail ? (
          <Text style={styles.menuDetail} numberOfLines={largeText ? undefined : 1}>
            {item.detail}
          </Text>
        ) : null}
      </View>
      {item.locked ? (
        <Ionicons
          name="lock-closed-outline"
          size={16}
          color={appTheme.colors.textSecondary}
          style={styles.menuLock}
        />
      ) : null}
      <Ionicons
        name="chevron-forward"
        size={18}
        color={appTheme.colors.textSecondary}
      />
    </Pressable>
  );
}

export default function ProfileScreen() {
  const { segment } = useLocalSearchParams();
  const { hasActiveAccess, runWithSubscriptionAccess } = useSubscriptionAccess();
  const { accountId, profile, profileStatus } = usePublicStackState();
  const supplements = useSupplementsStore((s) => s.supplements);
  const stackCount = useMemo(
    () => buildPublicStackInput(supplements, { today: getLocalDateKey() }).length,
    [supplements]
  );
  const stackVisibility = describeStackVisibility(profile);

  // Older links opened Stats or Health inside Me via ?segment=.
  const legacySegment = Array.isArray(segment) ? segment[0] : segment;
  useEffect(() => {
    if (!legacySegment) return;
    router.setParams({ segment: undefined });
    router.push(getMeCompatibilityHref(legacySegment));
  }, [legacySegment]);

  const openPremiumRoute = (actionName, href) =>
    runWithSubscriptionAccess(actionName, () => router.push(href));

  const menuItems = [
    {
      key: "stack",
      label: "My Stack",
      detail: `${pluralise(stackCount, "supplement")} · ${stackVisibility.label}`,
      Icon: StackGlyph,
      onPress: () => router.push(ME_ROUTES.STACK),
    },
    {
      key: "people",
      label: "Discover People",
      detail: "Find members and the Stacks they share",
      Icon: PeopleGlyph,
      // Searching and previews are free; opening other members' Stacks is
      // metered (one a month) unless Premium.
      onPress: () => router.push(ME_ROUTES.PEOPLE),
    },
    {
      key: "adherence",
      label: "Adherence",
      detail: "Streaks, consistency and evidence",
      Icon: AdherenceGlyph,
      locked: !hasActiveAccess,
      onPress: () => openPremiumRoute("me_adherence", ME_ROUTES.ADHERENCE),
    },
    {
      key: "health",
      label: "Health",
      detail: "Metrics and trends",
      Icon: HealthGlyph,
      locked: !hasActiveAccess,
      onPress: () => openPremiumRoute("me_health", ME_ROUTES.HEALTH),
    },
    {
      key: "privacy",
      label: "Profile & Privacy",
      detail: "Username and visibility",
      Icon: AccountIcon,
      onPress: () => router.push(ME_ROUTES.PRIVACY),
    },
    {
      key: "settings",
      label: "Settings",
      detail: "Account, subscription and reminders",
      Icon: SettingsIcon,
      onPress: () => router.push("/settings"),
    },
  ];

  return (
    <BackdropScreen
      contentStyle={styles.content}
      floatingSlot={hasActiveAccess ? <ChatFloatingButton /> : null}
      headerBehavior="collapsible"
      collapsedTitle="PROFILE"
      // No visible heading: the empty header only keeps the content clear of
      // the status bar. A compact "PROFILE" bar appears once you scroll.
      header={<AppHeader />}
      bottomInsetOffset={96}
      minBottomPadding={120}
    >
      <ProfileHeader accountId={accountId} profile={profile} profileStatus={profileStatus} />

      <PrimaryCard style={styles.menuCard}>
        {menuItems.map((item, index) => (
          <MeMenuRow
            key={item.key}
            item={item}
            showBorder={index < menuItems.length - 1}
          />
        ))}
      </PrimaryCard>
    </BackdropScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  profileHeader: {
    alignItems: "center",
    gap: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  avatarButton: {
    borderRadius: 48,
  },
  avatarButtonPressed: {
    opacity: 0.8,
  },
  avatarBadge: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.surfaceMuted,
    borderWidth: 2,
    borderColor: appTheme.screen.background,
  },
  profileCopy: {
    alignSelf: "stretch",
    alignItems: "center",
    gap: spacing.xs,
  },
  profileName: {
    fontSize: 24,
    lineHeight: 30,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.4,
    textAlign: "center",
  },
  profileSubtitle: {
    maxWidth: 320,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
    textAlign: "center",
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: spacing.xs,
  },
  profileAction: {
    minHeight: 44,
    minWidth: 160,
    borderRadius: 22,
    paddingHorizontal: spacing.lg,
  },
  profileActionText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  menuCard: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: "hidden",
  },
  menuRow: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  menuRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: appTheme.colors.borderSubtle,
  },
  menuRowPressed: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  menuIconShell: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.accentSoft,
  },
  menuCopy: {
    flex: 1,
    minWidth: 0,
  },
  menuLabel: {
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  menuDetail: {
    marginTop: 2,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  menuLock: {
    marginRight: -spacing.xs,
  },
});
