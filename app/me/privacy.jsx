import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  View,
} from "react-native";
import { useLargeText } from "@/components/common/layout/useLargeText";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import {
  AppButton,
  AppFormField,
  AppTextInput,
  PrimaryCard,
} from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { useOwnProfilePhotoUrl } from "@/features/stacks/ownProfilePhoto";
import {
  createPublicProfile,
  updatePublicProfile,
} from "@/features/stacks/publicProfileApi";
import {
  applyPublicProfile,
  refreshPublicStack,
  usePublicStackState,
} from "@/features/stacks/publicStack";
import {
  canShareStack,
  formatPublicUsername,
  formatUsernameChangeDate,
  getPublicProfileErrorMessage,
  getUsernameChangeAvailableAt,
  COMMUNITY_TERMS_VERSION,
  getMakeProfilePrivatePatch,
  getUsernameError,
  hasAcceptedCommunityTerms,
  isPublicVisibility,
  needsCommunityTermsForDiscovery,
  normalizeUsernameInput,
  USERNAME_MAX_LENGTH,
  VISIBILITY,
  withCommunityTermsAcceptance,
} from "@/features/stacks/stackPolicy";
import { ME_ROUTES } from "@src/lib/routeCompatibility";
import { appTheme, spacing, typography } from "@/theme";

const SWITCH_TRACK_COLORS = { false: "#D9D4CF", true: "#3D8CE8" };

function GroupLabel({ children }) {
  return (
    <Text style={styles.groupLabel} accessibilityRole="header">
      {children}
    </Text>
  );
}

function RowIcon({ name }) {
  return (
    <View style={styles.rowIconShell}>
      <Ionicons name={name} size={18} color={appTheme.colors.textStrong} />
    </View>
  );
}

function LinkRow({ label, detail, icon, onPress, showBorder }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[label, detail].filter(Boolean).join(". ")}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        showBorder && styles.rowBorder,
        pressed && styles.rowPressed,
      ]}
    >
      <RowIcon name={icon} />
      <View style={styles.rowCopy}>
        <Text style={styles.rowLabel}>{label}</Text>
        {detail ? <Text style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      <Ionicons
        name="chevron-forward"
        size={18}
        color={appTheme.colors.textSecondary}
      />
    </Pressable>
  );
}

function VisibilityRow({ label, detail, icon, value, onValueChange, disabled, showBorder }) {
  const largeText = useLargeText();
  const copy = (
    <View style={largeText ? styles.rowCopyStacked : styles.rowCopy}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowDetail}>{detail}</Text>
    </View>
  );

  return (
    <View
      style={[
        styles.row,
        largeText && styles.rowStacked,
        showBorder && styles.rowBorder,
      ]}
    >
      <RowIcon name={icon} />
      {largeText ? null : copy}
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={SWITCH_TRACK_COLORS}
        thumbColor="#FFFFFF"
        ios_backgroundColor={SWITCH_TRACK_COLORS.false}
      />
      {largeText ? copy : null}
    </View>
  );
}

export default function ProfilePrivacyScreen() {
  const largeText = useLargeText();
  const { accountId, profile, profileStatus } = usePublicStackState();
  const photoUrl = useOwnProfilePhotoUrl(profile?.username ? accountId : null);
  const [username, setUsername] = useState(profile?.username ?? "");
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);
  const [formError, setFormError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");

  // Fill the form once the server profile arrives (or changes elsewhere).
  useEffect(() => {
    setUsername(profile?.username ?? "");
  }, [profile?.username]);

  const normalizedUsername = normalizeUsernameInput(username);
  const usernameError = getUsernameError(normalizedUsername);
  const isNewProfile = !profile;
  const hasChanges = isNewProfile || normalizedUsername !== profile.username;
  const loadingProfile = profileStatus === "loading" && !profile;
  const loadFailed = profileStatus === "error" && !profile;
  const busy = saving || updatingVisibility;
  const canSave = Boolean(accountId) && hasChanges && !busy && !loadingProfile;
  const handle = formatPublicUsername(normalizedUsername);
  // Usernames can change once every 30 days. The server enforces this; here it
  // only decides whether the field is editable.
  const usernameAvailableAt = getUsernameChangeAvailableAt(profile);
  const usernameLocked = Boolean(usernameAvailableAt);
  const usernameHelperText = usernameLocked
    ? `You can change your username again on ${formatUsernameChangeDate(usernameAvailableAt)}.`
    : "3 to 20 characters: lowercase letters, numbers and underscores. You can change it once every 30 days.";

  const clearMessages = () => {
    setFormError("");
    setSaveMessage("");
  };

  const saveUsername = async () => {
    setSaving(true);
    try {
      const nextProfile = isNewProfile
        ? await createPublicProfile(accountId, { username: normalizedUsername })
        : await updatePublicProfile(accountId, { username: normalizedUsername });
      await applyPublicProfile(nextProfile);
      setShowErrors(false);
      setSaveMessage(isNewProfile ? "Profile created. It's private." : "Saved.");
    } catch (error) {
      setFormError(
        getPublicProfileErrorMessage(error, "Couldn't save your profile. Please try again.")
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (!canSave || usernameLocked) return;
    setShowErrors(true);
    clearMessages();
    if (usernameError) return;

    Alert.alert(
      isNewProfile
        ? `Choose ${formatPublicUsername(normalizedUsername)}?`
        : `Change to ${formatPublicUsername(normalizedUsername)}?`,
      "You won't be able to change your username again for 30 days.",
      [
        { text: "Cancel", style: "cancel" },
        { text: isNewProfile ? "Create profile" : "Change username", onPress: saveUsername },
      ]
    );
  };

  const updateVisibility = async (patch) => {
    if (!accountId || busy) return;
    setUpdatingVisibility(true);
    clearMessages();
    try {
      const nextProfile = await updatePublicProfile(accountId, patch);
      await applyPublicProfile(nextProfile);
      return nextProfile;
    } catch (error) {
      setFormError(
        getPublicProfileErrorMessage(
          error,
          "Couldn't update your privacy settings. Please try again."
        )
      );
      return null;
    } finally {
      setUpdatingVisibility(false);
    }
  };

  // Asks before making the profile public; never done without this choice.
  const confirmMakeProfilePublic = ({ title, intro = "", actionLabel, onDone }) => {
    const needsTerms = !hasAcceptedCommunityTerms(profile);
    Alert.alert(
      title,
      `${intro}Premium members will be able to find your username in Discover People. Your real name, email and health details are never shown.${
        needsTerms
          ? "\n\nBy continuing, you agree to the SUPPRO Community Guidelines."
          : ""
      }`,
      [
        { text: "Cancel", style: "cancel" },
        ...(needsTerms
          ? [{ text: "Read guidelines", onPress: () => router.push(ME_ROUTES.COMMUNITY) }]
          : []),
        {
          text: needsTerms ? `Agree and ${actionLabel.toLowerCase()}` : actionLabel,
          onPress: async () => {
            const updated = await updateVisibility(
              withCommunityTermsAcceptance(profile, {
                profile_visibility: VISIBILITY.PUBLIC,
              })
            );
            if (updated) onDone?.();
          },
        },
      ]
    );
  };

  const handleProfileVisibilityChange = (makePublic) => {
    if (!makePublic) {
      if (!isPublicVisibility(profile?.stack_visibility)) {
        updateVisibility({ profile_visibility: VISIBILITY.PRIVATE });
        return;
      }
      // A private profile can't share a Stack, so both go private together.
      Alert.alert(
        "Make your profile private?",
        "Your Stack will stop being shared as well. Links you've shared and anyone viewing your Stack right now will lose access.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Make private",
            style: "destructive",
            onPress: () =>
              updateVisibility(getMakeProfilePrivatePatch(profile)),
          },
        ]
      );
      return;
    }

    confirmMakeProfilePublic({
      title: "Make your profile public?",
      actionLabel: "Make public",
    });
  };

  const acceptCommunityTerms = () => {
    Alert.alert(
      "Agree to the Community Guidelines?",
      "Your public profile and Stack appear in Discover People once you agree.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Read guidelines", onPress: () => router.push(ME_ROUTES.COMMUNITY) },
        {
          text: "Agree",
          onPress: () =>
            updateVisibility({ community_terms_version: COMMUNITY_TERMS_VERSION }),
        },
      ]
    );
  };

  const handleStackVisibilityChange = (makePublic) => {
    if (!makePublic) {
      updateVisibility({ stack_visibility: VISIBILITY.PRIVATE });
      return;
    }

    // A shared Stack lives on the public profile, so a private profile is
    // made public first, but only if the member chooses to.
    if (!canShareStack(profile)) {
      confirmMakeProfilePublic({
        title: "Your profile needs to be public",
        intro:
          "Your Stack is shared on your public profile, so your profile must be public before you can share it.\n\n",
        actionLabel: "Make profile public",
        onDone: () => router.push(ME_ROUTES.STACK),
      });
      return;
    }

    // Publishing always goes through the preview and confirmation.
    router.push(ME_ROUTES.STACK);
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <BackdropScreen
        contentStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        header={
          <MeSubpageHeader
            title="PROFILE & PRIVACY"
            subtitle="Choose how you appear and what you share"
          />
        }
        bottomInsetOffset={96}
        minBottomPadding={120}
      >
        {loadingProfile ? (
          <ActivityIndicator color={appTheme.colors.textStrong} />
        ) : null}

        {loadFailed ? (
          <PrimaryCard onPress={() => refreshPublicStack()} style={styles.noticeCard}>
            <Text style={styles.noticeText}>
              Couldn’t load your profile. Tap to try again.
            </Text>
          </PrimaryCard>
        ) : null}

        <View style={styles.identity}>
          <ProfileAvatar username={normalizedUsername} imageUrl={photoUrl} size={88} />
          <Text
            style={styles.identityName}
            numberOfLines={largeText && !handle ? undefined : 1}
            adjustsFontSizeToFit={largeText && Boolean(handle)}
            minimumFontScale={0.5}
          >
            {handle || "Choose your username"}
          </Text>
          <Text style={styles.identityDetail}>
            Your public identity on SUPPRO. Your real name is never shown.
          </Text>
        </View>

        <View style={styles.group}>
          <GroupLabel>Username</GroupLabel>
          <PrimaryCard style={styles.formCard}>
            <AppFormField
              label="Username"
              helperText={usernameHelperText}
              errorText={showErrors && !usernameLocked ? usernameError : ""}
            >
              <AppTextInput
                value={normalizedUsername}
                onChangeText={(value) => {
                  setUsername(normalizeUsernameInput(value));
                  clearMessages();
                }}
                leftAccessory={<Text style={styles.atSign}>@</Text>}
                rightAccessory={
                  usernameLocked ? (
                    <Ionicons
                      name="lock-closed-outline"
                      size={16}
                      color={appTheme.colors.textSecondary}
                    />
                  ) : null
                }
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="none"
                maxLength={USERNAME_MAX_LENGTH + 1}
                editable={!busy && !loadingProfile && !usernameLocked}
                placeholder="username"
                accessibilityLabel="Username"
                accessibilityHint={usernameLocked ? usernameHelperText : undefined}
              />
            </AppFormField>

            {formError ? <Text style={styles.errorText}>{formError}</Text> : null}
            {!formError && saveMessage ? (
              <Text style={styles.successText}>{saveMessage}</Text>
            ) : null}

            {/* Only shown when there is something to save. */}
            {hasChanges && !usernameLocked ? (
              <AppButton
                label={
                  saving ? "Saving…" : isNewProfile ? "Create profile" : "Save changes"
                }
                variant="accent"
                onPress={handleSave}
                disabled={!canSave}
                style={[styles.saveButton, !canSave && styles.disabledButton]}
                textStyle={styles.saveButtonText}
              />
            ) : null}
          </PrimaryCard>
        </View>

        {profile ? (
          <View style={styles.group}>
            <GroupLabel>Visibility</GroupLabel>
            <PrimaryCard style={styles.listCard}>
              <VisibilityRow
                label="Public profile"
                detail="Lets Premium members find you by username. When off, everything is hidden, including your Stack."
                icon="person-circle-outline"
                value={isPublicVisibility(profile.profile_visibility)}
                onValueChange={handleProfileVisibilityChange}
                disabled={busy}
                showBorder
              />
              <VisibilityRow
                label="Public Stack"
                detail={
                  isPublicVisibility(profile.profile_visibility)
                    ? "Shares your active supplements with their names, brands, images and evidence scores. You'll see a preview first. Your profile can stay public with a private Stack."
                    : "Needs a public profile. Shares your active supplements with their names, brands, images and evidence scores, after a preview."
                }
                icon="layers-outline"
                value={canShareStack(profile) && isPublicVisibility(profile.stack_visibility)}
                onValueChange={handleStackVisibilityChange}
                disabled={busy}
                showBorder
              />
              <LinkRow
                label="Preview My Stack"
                detail="See what other members see"
                icon="eye-outline"
                onPress={() => router.push(ME_ROUTES.STACK)}
                showBorder={needsCommunityTermsForDiscovery(profile)}
              />
              {needsCommunityTermsForDiscovery(profile) ? (
                <View style={styles.termsNotice}>
                  <Text style={styles.rowDetail}>
                    You won’t appear in Discover People until you agree to the
                    Community Guidelines.
                  </Text>
                  <AppButton
                    label="Review and agree"
                    variant="accent"
                    disabled={busy}
                    onPress={acceptCommunityTerms}
                    style={styles.saveButton}
                    textStyle={styles.saveButtonText}
                  />
                </View>
              ) : null}
            </PrimaryCard>
          </View>
        ) : (
          <Text style={styles.footnote}>
            Your profile and Stack start private. You can choose what to share
            after setting your username.
          </Text>
        )}

        <View style={styles.group}>
          <GroupLabel>Safety</GroupLabel>
          <PrimaryCard style={styles.listCard}>
            <LinkRow
              label="Blocked users"
              detail="Manage members you've blocked"
              icon="remove-circle-outline"
              onPress={() => router.push(ME_ROUTES.BLOCKED)}
              showBorder
            />
            <LinkRow
              label="Community Guidelines"
              detail="Rules for profiles and Stacks, and how to contact us"
              icon="shield-checkmark-outline"
              onPress={() => router.push(ME_ROUTES.COMMUNITY)}
            />
          </PrimaryCard>
        </View>

        <View style={styles.neverShared}>
          <Ionicons
            name="lock-closed-outline"
            size={14}
            color={appTheme.colors.textSecondary}
          />
          <Text style={styles.footnote}>
            Never shared: your real name, email, age, sex, height, weight,
            doses, timing, schedules, dose logs and adherence.
          </Text>
        </View>
      </BackdropScreen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    gap: spacing.md,
  },
  noticeCard: {
    paddingVertical: spacing.md,
  },
  noticeText: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.colors.textBody,
  },
  identity: {
    alignItems: "center",
    gap: spacing.xs,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  identityName: {
    marginTop: spacing.xs,
    fontSize: 22,
    lineHeight: 28,
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textPrimary,
    letterSpacing: -0.4,
    textAlign: "center",
  },
  identityDetail: {
    maxWidth: 300,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
    textAlign: "center",
  },
  group: {
    gap: spacing.xs,
  },
  groupLabel: {
    paddingHorizontal: spacing.xs,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textSecondary,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  formCard: {
    gap: spacing.xs,
  },
  atSign: {
    fontSize: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textSecondary,
  },
  errorText: {
    color: appTheme.colors.danger,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodyMedium,
  },
  successText: {
    color: appTheme.colors.successStrong,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodyMedium,
  },
  saveButton: {
    minHeight: 52,
    borderRadius: 18,
    marginTop: spacing.xs,
  },
  saveButtonText: {
    color: appTheme.colors.textStrong,
    fontSize: 16,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  disabledButton: {
    opacity: 0.55,
  },
  // Grouped lists match the Me tab menu.
  listCard: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    overflow: "hidden",
  },
  row: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: appTheme.colors.borderSubtle,
  },
  rowPressed: {
    backgroundColor: appTheme.colors.surfaceMuted,
  },
  rowIconShell: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.colors.accentSoft,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  // Large text: the icon and switch share a line and the words get the full
  // width below.
  rowStacked: {
    flexWrap: "wrap",
    justifyContent: "space-between",
    rowGap: spacing.sm,
    paddingVertical: spacing.md,
  },
  rowCopyStacked: {
    width: "100%",
    gap: 2,
  },
  rowLabel: {
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textStrong,
  },
  rowDetail: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
  termsNotice: {
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  neverShared: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  footnote: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
  },
});
