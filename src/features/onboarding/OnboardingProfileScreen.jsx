import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { StatusBar } from "expo-status-bar";
import {
  showProfilePhotoPickError,
  uploadAndShowOwnProfilePhoto,
} from "@/features/stacks/ownProfilePhoto";
import {
  pickProfilePhoto,
  preloadProfilePhotoPicker,
} from "@/features/stacks/profilePhotoPicker";
import {
  createPublicProfile,
  fetchOwnPublicStackState,
} from "@/features/stacks/publicProfileApi";
import { applyPublicProfile } from "@/features/stacks/publicStack";
import {
  getPublicProfileErrorMessage,
  normalizeUsernameInput,
} from "@/features/stacks/stackPolicy";
import {
  USERNAME_STATUS,
  useUsernameAvailability,
} from "@/features/stacks/useUsernameAvailability";
import { typography } from "@/theme";
import {
  getUserDisplayName,
  signOutAndClearLocalState,
} from "@src/lib/account";
import {
  clearOnboardingProfileDraft,
  getMissingProfileFields,
  loadOnboardingProfileDraft,
  loadOwnProfileRequirements,
  normalizeProfileAge,
  notifyOnboardingGateChange,
  saveOnboardingProfileDraft,
} from "@src/lib/onboarding";
import { supabase } from "@src/lib/supabase";
import {
  AgeStep,
  NameStep,
  PhotoStep,
  TextAction,
  UsernameStep,
} from "./profile/ProfileStepViews";
import {
  getFirstUnansweredStep,
  getProfileStepProgress,
  getProfileSteps,
  getResumeStep,
  isProfileStepAnswered,
  PROFILE_STEPS,
} from "./profile/profileSteps";
import {
  OnboardingCTA,
  OnboardingShell,
  QuestionHero,
  onboardingV6,
} from "./v6Primitives";

const STEP_TITLES = {
  [PROFILE_STEPS.NAME]: "What's your name?",
  [PROFILE_STEPS.AGE]: "How old are you?",
  [PROFILE_STEPS.USERNAME]: "Choose a username",
  [PROFILE_STEPS.PHOTO]: "Add a profile photo",
};
const SLIDE_DISTANCE = 32;
const LEAVE_MS = 110;
const ENTER_MS = 240;
const USERNAME_REFUSED_CODES = new Set(["23505", "23514"]);

// The database's unique username constraint settles two members claiming the
// same name at once. If an earlier attempt did get through but its reply was
// lost, the account already has its username and that one is used.
async function claimUsername(accountId, username) {
  try {
    return await createPublicProfile(accountId, { username });
  } catch (error) {
    if (error?.code !== "23505") throw error;
    const own = await fetchOwnPublicStackState(accountId).then(
      (state) => state.profile,
      () => null,
    );
    if (own?.username) return own;
    throw error;
  }
}

function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const shown = Keyboard.addListener(
      ios ? "keyboardWillShow" : "keyboardDidShow",
      () => setVisible(true),
    );
    const hidden = Keyboard.addListener(
      ios ? "keyboardWillHide" : "keyboardDidHide",
      () => setVisible(false),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return visible;
}

// The profile step after signing in, one question per screen: age, username
// and an optional photo (and name first, for the few accounts without one).
// Only what the account is missing is asked for.
//
// Nothing is saved to the account until the last screen. Answers can be
// changed freely until then (a saved username is locked for 30 days), each
// value is written once, and the onboarding gate keeps asking until the
// account really is complete. Meanwhile the answers are kept on this device,
// per account, so closing the app returns to the same screen.
export default function OnboardingProfileScreen() {
  const [state, setState] = useState({
    status: "loading",
    accountId: null,
    steps: [],
  });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [step, setStep] = useState(null);
  const [name, setName] = useState("");
  const [age, setAge] = useState(null);
  const [username, setUsername] = useState("");
  const [photo, setPhoto] = useState(null);
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [reduceMotion, setReduceMotion] = useState(false);

  const opacity = useRef(new Animated.Value(1)).current;
  const slide = useRef(new Animated.Value(0)).current;
  const inputRef = useRef(null);
  const wheelRef = useRef(null);
  // Refs, not state: two quick taps must not both get through.
  const changingStep = useRef(false);
  const busy = useRef(false);
  // What this visit has already written, so a retry never writes it again.
  const savedProfile = useRef(null);
  const claimed = useRef(false);
  const latestUsername = useRef("");
  const finished = useRef(false);
  const keyboardVisible = useKeyboardVisible();

  const { accountId, steps, status } = state;
  const availability = useUsernameAvailability(username, {
    enabled: step === PROFILE_STEPS.USERNAME,
  });

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((enabled) => active && setReduceMotion(enabled))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, status: "loading" }));
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user ?? null;
        if (!user?.id) throw new Error("signed_out");
        const [requirements, draft] = await Promise.all([
          loadOwnProfileRequirements(user.id),
          loadOnboardingProfileDraft(user.id).catch(() => null),
        ]);
        if (!active) return;
        const nextSteps = getProfileSteps(getMissingProfileFields(requirements));
        const answers = {
          name:
            typeof draft?.name === "string"
              ? draft.name
              : getUserDisplayName({
                  user,
                  profileName: requirements.profile?.name,
                }),
          age: normalizeProfileAge(draft?.age),
          username: normalizeUsernameInput(draft?.username),
        };
        setName(answers.name);
        setAge(answers.age);
        setUsername(answers.username);
        setStep(getResumeStep(nextSteps, answers, draft?.step));
        setState({ status: "ready", accountId: user.id, steps: nextSteps });
        // Completed elsewhere in the meantime: let the gate move on.
        if (nextSteps.length === 0) notifyOnboardingGateChange();
      } catch {
        if (active) setState({ status: "error", accountId: null, steps: [] });
      }
    })();
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  // Kept on this device as the member goes, so closing the app loses nothing.
  useEffect(() => {
    if (status !== "ready" || !step || finished.current) return;
    saveOnboardingProfileDraft(accountId, { step, name, age, username }).catch(
      () => {},
    );
  }, [accountId, age, name, status, step, username]);

  const offersPhoto = steps.includes(PROFILE_STEPS.PHOTO);
  useEffect(() => {
    if (offersPhoto) preloadProfilePhotoPicker();
  }, [offersPhoto]);

  // The first screen's keyboard; later ones open after their transition.
  useEffect(() => {
    if (status === "ready") inputRef.current?.focus?.();
  }, [status]);

  useEffect(() => {
    latestUsername.current = username;
  }, [username]);

  const usernameStatus = availability.status;
  useEffect(() => {
    if (step !== PROFILE_STEPS.USERNAME) return;
    if (usernameStatus === USERNAME_STATUS.AVAILABLE) {
      AccessibilityInfo.announceForAccessibility("Username available");
    } else if (usernameStatus === USERNAME_STATUS.UNAVAILABLE) {
      AccessibilityInfo.announceForAccessibility("Username not available");
    }
  }, [step, usernameStatus]);

  const goTo = useCallback(
    (nextStep, direction) => {
      if (changingStep.current) return;
      changingStep.current = true;
      setSaveError("");
      const distance = reduceMotion ? 0 : SLIDE_DISTANCE * direction;
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 0,
          duration: LEAVE_MS,
          useNativeDriver: true,
        }),
        Animated.timing(slide, {
          toValue: -distance / 2,
          duration: LEAVE_MS,
          useNativeDriver: true,
        }),
      ]).start(() => {
        setStep(nextStep);
        AccessibilityInfo.announceForAccessibility(STEP_TITLES[nextStep]);
        slide.setValue(distance);
        Animated.parallel([
          Animated.timing(opacity, {
            toValue: 1,
            duration: ENTER_MS,
            useNativeDriver: true,
          }),
          Animated.timing(slide, {
            toValue: 0,
            duration: ENTER_MS,
            useNativeDriver: true,
          }),
        ]).start(() => {
          changingStep.current = false;
          inputRef.current?.focus?.();
        });
      });
    },
    [opacity, reduceMotion, slide],
  );

  const stepIndex = steps.indexOf(step);
  const canGoBack = stepIndex > 0;
  const goBack = useCallback(() => {
    if (busy.current || stepIndex <= 0) return;
    Keyboard.dismiss();
    goTo(steps[stepIndex - 1], -1);
  }, [goTo, stepIndex, steps]);

  // app/onboarding.jsx blocks Android's back button during onboarding; here
  // it goes back one question first.
  useEffect(() => {
    if (!canGoBack) return undefined;
    const subscription = BackHandler.addEventListener?.(
      "hardwareBackPress",
      () => {
        goBack();
        return true;
      },
    );
    return () => subscription?.remove?.();
  }, [canGoBack, goBack]);

  const finish = async (chosenPhoto) => {
    const answers = { name, age, username };
    const unanswered = getFirstUnansweredStep(steps, answers);
    if (unanswered) {
      goTo(unanswered, -1);
      return;
    }

    setSaving(true);
    setSaveError("");
    try {
      // Name and age first: the public profile references this row.
      const profilePatch = {};
      if (steps.includes(PROFILE_STEPS.NAME)) profilePatch.name = name.trim();
      if (steps.includes(PROFILE_STEPS.AGE)) {
        profilePatch.age = normalizeProfileAge(age);
      }
      const signature = JSON.stringify(profilePatch);
      if (signature !== "{}" && savedProfile.current !== signature) {
        const { error } = await supabase
          .from("profiles")
          .upsert({ id: accountId, ...profilePatch }, { onConflict: "id" });
        if (error) throw error;
        savedProfile.current = signature;
      }

      if (steps.includes(PROFILE_STEPS.USERNAME) && !claimed.current) {
        let created;
        try {
          created = await claimUsername(accountId, username);
        } catch (error) {
          if (!USERNAME_REFUSED_CODES.has(error?.code)) throw error;
          // Taken since it was checked, or not allowed: back to choose another.
          availability.markUnavailable(username);
          goTo(PROFILE_STEPS.USERNAME, -1);
          return;
        }
        claimed.current = true;
        applyPublicProfile(created);

        // Uploaded in the background: the next step doesn't wait for it,
        // and the photo appears once it's stored.
        if (chosenPhoto?.base64) {
          uploadAndShowOwnProfilePhoto(accountId, chosenPhoto.base64).catch(
            () => {
              Alert.alert(
                "Photo not added",
                "Your profile picture couldn't be uploaded. You can add one later in Profile & Privacy.",
              );
            },
          );
        }
      }

      finished.current = true;
      await clearOnboardingProfileDraft(accountId).catch(() => {});
      notifyOnboardingGateChange();
    } catch (error) {
      setSaveError(
        getPublicProfileErrorMessage(
          error,
          "We couldn't save your profile. Check your connection and try again.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  // One action at a time, whichever button was tapped.
  const runOnce = async (action) => {
    if (busy.current || changingStep.current) return;
    busy.current = true;
    try {
      await action();
    } finally {
      busy.current = false;
    }
  };

  const continueFromStep = () =>
    runOnce(async () => {
      if (step === PROFILE_STEPS.AGE && wheelRef.current?.settle()) return;
      if (!isProfileStepAnswered(step, { name, age, username })) return;
      if (step === PROFILE_STEPS.USERNAME) {
        // Waits for a check that's still on its way. Without an answer
        // (offline, or no check on the server) the claim decides instead.
        const answer = await availability.check(username);
        if (answer === USERNAME_STATUS.UNAVAILABLE) return;
        // Edited while waiting: that answer was for another name.
        if (latestUsername.current !== username) return;
      }
      const next = steps[stepIndex + 1];
      if (!next) {
        await finish(photo);
        return;
      }
      if (next === PROFILE_STEPS.AGE || next === PROFILE_STEPS.PHOTO) {
        Keyboard.dismiss();
      }
      goTo(next, 1);
    });

  const skipPhoto = () => runOnce(() => finish(null));

  const choosePhoto = () =>
    runOnce(async () => {
      setPreparingPhoto(true);
      try {
        const picked = await pickProfilePhoto();
        if (picked) setPhoto(picked);
      } catch (error) {
        showProfilePhotoPickError(error);
      } finally {
        setPreparingPhoto(false);
      }
    });

  const removePhoto = () => {
    if (!busy.current) setPhoto(null);
  };

  const contentStyle = useMemo(
    () => [
      styles.flex,
      { opacity, transform: [{ translateX: slide }] },
    ],
    [opacity, slide],
  );

  if (status === "error") {
    return (
      <OnboardingShell
        progress={getProfileStepProgress(PROFILE_STEPS.AGE)}
        showBack={false}
        footer={
          <OnboardingCTA
            label="Try again"
            onPress={() => setLoadAttempt((n) => n + 1)}
          />
        }
      >
        <QuestionHero
          centered
          title="We couldn't load your profile"
          subtitle="Check your connection and try again."
        />
        <View style={styles.signOut}>
          <TextAction
            label="Sign out"
            onPress={() => signOutAndClearLocalState().catch(() => {})}
          />
        </View>
      </OnboardingShell>
    );
  }

  if (status === "loading" || !step) {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={onboardingV6.primaryDk} />
      </View>
    );
  }

  const title = STEP_TITLES[step];
  const onPhotoStep = step === PROFILE_STEPS.PHOTO;
  const needsPhotoChoice = onPhotoStep && !photo;
  const canContinue =
    isProfileStepAnswered(step, { name, age, username }) &&
    !(
      step === PROFILE_STEPS.USERNAME &&
      usernameStatus === USERNAME_STATUS.UNAVAILABLE
    );

  return (
    <>
      <StatusBar style="dark" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.flex}
      >
        <OnboardingShell
          progress={getProfileStepProgress(step)}
          animateProgress={!reduceMotion}
          showBack={canGoBack}
          onBack={goBack}
          scrollable={false}
          footerBottomSpace={keyboardVisible ? 14 : undefined}
          footer={
            <>
              {saveError ? (
                <Text accessibilityLiveRegion="polite" style={styles.error}>
                  {saveError}
                </Text>
              ) : null}
              {/* Above the main button, which so stays where it was on the
                  screens before: a quick tap there can't skip the photo. */}
              {onPhotoStep ? (
                <View style={styles.skip}>
                  {needsPhotoChoice ? (
                    <TextAction
                      label="Skip for now"
                      onPress={skipPhoto}
                      disabled={saving || preparingPhoto}
                    />
                  ) : null}
                </View>
              ) : null}
              <OnboardingCTA
                label={
                  saving ? "Saving..." : needsPhotoChoice ? "Add photo" : "Continue"
                }
                onPress={needsPhotoChoice ? choosePhoto : continueFromStep}
                disabled={saving || preparingPhoto || !canContinue}
              />
            </>
          }
        >
          <Animated.View style={contentStyle}>
            {step === PROFILE_STEPS.NAME ? (
              <NameStep
                title={title}
                name={name}
                onChangeName={setName}
                onSubmit={continueFromStep}
                inputRef={inputRef}
              />
            ) : null}
            {step === PROFILE_STEPS.AGE ? (
              <AgeStep
                title={title}
                age={age}
                onChangeAge={setAge}
                wheelRef={wheelRef}
              />
            ) : null}
            {step === PROFILE_STEPS.USERNAME ? (
              <UsernameStep
                title={title}
                username={username}
                status={usernameStatus}
                onChangeUsername={setUsername}
                onSubmit={continueFromStep}
                inputRef={inputRef}
              />
            ) : null}
            {onPhotoStep ? (
              <PhotoStep
                title={title}
                photo={photo}
                preparing={preparingPhoto}
                disabled={saving}
                onChoose={choosePhoto}
                onRemove={removePhoto}
              />
            ) : null}
          </Animated.View>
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
  error: {
    marginBottom: 12,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.danger,
    textAlign: "center",
  },
  // Keeps its height once a photo is chosen, so the photo doesn't move.
  skip: {
    minHeight: 44,
    alignItems: "center",
    marginBottom: 8,
  },
  signOut: {
    marginTop: 24,
    alignItems: "center",
  },
});
