import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { uploadOwnProfilePhoto } from "@/features/stacks/profilePhotoApi";
import { pickProfilePhoto } from "@/features/stacks/profilePhotoPicker";
import { getProfilePhotoErrorMessage } from "@/features/stacks/profilePhotoPolicy";
import { createPublicProfile } from "@/features/stacks/publicProfileApi";
import { applyPublicProfile } from "@/features/stacks/publicStack";
import {
  getPublicProfileErrorMessage,
  getUsernameError,
  normalizeUsernameInput,
  USERNAME_MAX_LENGTH,
} from "@/features/stacks/stackPolicy";
import { typography } from "@/theme";
import { getUserDisplayName, signOutAndClearLocalState } from "@src/lib/account";
import {
  getMissingProfileFields,
  loadOwnProfileRequirements,
  MAX_PROFILE_AGE,
  MIN_PROFILE_AGE,
  normalizeProfileAge,
  notifyOnboardingGateChange,
} from "@src/lib/onboarding";
import { supabase } from "@src/lib/supabase";
import {
  OnboardingCTA,
  OnboardingShell,
  QuestionHero,
  onboardingV6,
} from "./v6Primitives";

const MAX_NAME_LENGTH = 60;

function Field({ label, hint, error, children }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
      {error ? (
        <Text style={styles.fieldError} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text style={styles.fieldHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

// The short profile step after signing in: name, age and a username, plus an
// optional profile picture. Only fields the account is missing are asked
// for, so existing members who just need a username see only that. Nothing
// here involves health data or a purchase.
export default function OnboardingProfileScreen() {
  const [state, setState] = useState({ status: "loading", accountId: null, missing: [] });
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [username, setUsername] = useState("");
  const [photo, setPhoto] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, status: "loading" }));
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user ?? null;
        if (!user?.id) throw new Error("signed_out");
        const requirements = await loadOwnProfileRequirements(user.id);
        if (!active) return;
        setName(getUserDisplayName({ user, profileName: requirements.profile?.name }));
        setState({
          status: "ready",
          accountId: user.id,
          missing: getMissingProfileFields(requirements),
        });
      } catch {
        if (active) setState({ status: "error", accountId: null, missing: [] });
      }
    })();
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  const asks = useMemo(() => new Set(state.missing), [state.missing]);
  const normalizedUsername = normalizeUsernameInput(username);

  const choosePhoto = async () => {
    try {
      const picked = await pickProfilePhoto();
      if (picked) setPhoto(picked);
    } catch (error) {
      Alert.alert("Couldn't use that photo", getProfilePhotoErrorMessage(error));
    }
  };

  const validate = () => {
    const nextErrors = {};
    if (asks.has("name")) {
      const trimmed = name.trim();
      if (!trimmed) nextErrors.name = "Enter your name.";
      else if (trimmed.length > MAX_NAME_LENGTH) nextErrors.name = "That name is too long.";
    }
    if (asks.has("age") && normalizeProfileAge(age) === null) {
      nextErrors.age = `Enter an age from ${MIN_PROFILE_AGE} to ${MAX_PROFILE_AGE}. SUPPRO is for adults.`;
    }
    if (asks.has("username")) {
      const usernameError = getUsernameError(normalizedUsername);
      if (usernameError) nextErrors.username = usernameError;
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const save = async () => {
    if (saving || !validate()) return;
    setSaving(true);
    const { accountId } = state;
    try {
      // Name and age first: the public profile references this row.
      const profilePatch = { id: accountId };
      if (asks.has("name")) profilePatch.name = name.trim();
      if (asks.has("age")) profilePatch.age = normalizeProfileAge(age);
      const { error: profileError } = await supabase
        .from("profiles")
        .upsert(profilePatch, { onConflict: "id" });
      if (profileError) throw profileError;

      if (asks.has("username")) {
        // The database's unique username constraint settles two members
        // claiming the same name at once; the loser gets a clear message.
        let created;
        try {
          created = await createPublicProfile(accountId, { username: normalizedUsername });
        } catch (error) {
          setErrors({
            username: getPublicProfileErrorMessage(error, "That username isn't available."),
          });
          return;
        }
        applyPublicProfile(created);

        if (photo?.base64) {
          try {
            await uploadOwnProfilePhoto(photo.base64);
          } catch {
            Alert.alert(
              "Photo not added",
              "Your profile picture couldn't be uploaded. You can add one later in Profile & Privacy."
            );
          }
        }
      }

      notifyOnboardingGateChange();
    } catch (error) {
      Alert.alert(
        "Couldn't save your profile",
        getPublicProfileErrorMessage(error, "Please check your connection and try again.")
      );
    } finally {
      setSaving(false);
    }
  };

  if (state.status === "loading") {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={onboardingV6.primaryDk} />
      </View>
    );
  }

  if (state.status === "error") {
    return (
      <OnboardingShell
        progress={0.9}
        showBack={false}
        footer={
          <OnboardingCTA label="Try again" onPress={() => setLoadAttempt((n) => n + 1)} />
        }
      >
        <QuestionHero
          centered
          title="We couldn't load your profile"
          subtitle="Check your connection and try again."
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => signOutAndClearLocalState().catch(() => {})}
          style={({ pressed }) => [styles.linkButton, pressed && styles.pressed]}
        >
          <Text style={styles.linkText}>Sign out</Text>
        </Pressable>
      </OnboardingShell>
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
      >
        <OnboardingShell
          progress={0.9}
          showBack={false}
          footer={
            <OnboardingCTA
              label={saving ? "Saving..." : "Continue"}
              onPress={save}
              disabled={saving}
            />
          }
        >
          <QuestionHero
            title={asks.has("username") && asks.size === 1 ? "Choose a username" : "Your profile"}
            subtitle="Your username is how other members find you. Your name and age stay private."
          />

          {asks.has("username") ? (
            <View style={styles.photoRow}>
              <ProfileAvatar
                username={normalizedUsername || "?"}
                imageUrl={photo?.uri ?? null}
                size={72}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={photo ? "Change profile picture" : "Add a profile picture"}
                accessibilityHint="Optional. Opens your photo library."
                onPress={choosePhoto}
                style={({ pressed }) => [styles.photoButton, pressed && styles.pressed]}
              >
                <Text style={styles.photoButtonText}>
                  {photo ? "Change photo" : "Add a photo (optional)"}
                </Text>
              </Pressable>
            </View>
          ) : null}

          {asks.has("name") ? (
            <Field label="Name" error={errors.name}>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Your first name"
                placeholderTextColor={onboardingV6.faint}
                autoComplete="name"
                textContentType="givenName"
                maxLength={MAX_NAME_LENGTH}
                style={styles.input}
                accessibilityLabel="Name"
              />
            </Field>
          ) : null}

          {asks.has("age") ? (
            <Field label="Age" error={errors.age}>
              <TextInput
                value={age}
                onChangeText={(text) => setAge(text.replace(/\D/g, "").slice(0, 3))}
                placeholder="Your age"
                placeholderTextColor={onboardingV6.faint}
                keyboardType="number-pad"
                maxLength={3}
                style={styles.input}
                accessibilityLabel="Age"
              />
            </Field>
          ) : null}

          {asks.has("username") ? (
            <Field
              label="Username"
              hint="3 to 20 lowercase letters, numbers or underscores."
              error={errors.username}
            >
              <View style={styles.usernameInputRow}>
                <Text style={styles.atSign}>@</Text>
                <TextInput
                  value={username}
                  onChangeText={(text) => setUsername(normalizeUsernameInput(text))}
                  placeholder="username"
                  placeholderTextColor={onboardingV6.faint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  textContentType="username"
                  maxLength={USERNAME_MAX_LENGTH}
                  style={[styles.input, styles.usernameInput]}
                  accessibilityLabel="Username"
                />
              </View>
            </Field>
          ) : null}
        </OnboardingShell>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  loadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: onboardingV6.paper,
  },
  photoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    marginTop: 8,
    marginBottom: 20,
  },
  photoButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: onboardingV6.border,
    backgroundColor: onboardingV6.softer,
  },
  photoButtonText: {
    fontSize: 15,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.ink,
  },
  field: {
    marginBottom: 18,
  },
  fieldLabel: {
    marginBottom: 8,
    fontSize: 14,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.ink,
  },
  fieldHint: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.muted,
  },
  fieldError: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.bodyMedium,
    color: onboardingV6.danger,
  },
  input: {
    minHeight: 52,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: onboardingV6.border,
    backgroundColor: onboardingV6.surface,
    fontSize: 16,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.ink,
  },
  usernameInputRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  atSign: {
    position: "absolute",
    left: 16,
    zIndex: 1,
    fontSize: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.muted,
  },
  usernameInput: {
    flex: 1,
    paddingLeft: 34,
  },
  linkButton: {
    alignSelf: "center",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    marginTop: 24,
  },
  linkText: {
    fontSize: 15,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.primaryDk,
  },
  pressed: {
    opacity: 0.7,
  },
});
