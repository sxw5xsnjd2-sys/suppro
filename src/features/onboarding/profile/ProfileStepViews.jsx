import React from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Text, TextInput } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";
import {
  getUsernameError,
  normalizeUsernameInput,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from "@/features/stacks/stackPolicy";
import { USERNAME_STATUS } from "@/features/stacks/useUsernameAvailability";
import { appTheme, typography } from "@/theme";
import { onboardingV6 } from "../v6Primitives";
import { AgeWheel } from "./AgeWheel";
import { MAX_NAME_LENGTH } from "./profileSteps";

const PHOTO_SIZE = 184;
// Headings are already large, so they grow only a little with the member's
// text size; everything else grows enough to fit above the keyboard.
const MAX_TITLE_SCALE = 1.15;
const MAX_INPUT_SCALE = 1.6;

// Every step shares this frame, so the heading never moves between steps.
function Heading({ title, subtitle }) {
  return (
    <View style={styles.heading}>
      <Text
        accessibilityRole="header"
        maxFontSizeMultiplier={MAX_TITLE_SCALE}
        style={styles.title}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text maxFontSizeMultiplier={MAX_INPUT_SCALE} style={styles.subtitle}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

function ScrollingStep({ children }) {
  return (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {children}
    </ScrollView>
  );
}

export function NameStep({ title, name, onChangeName, onSubmit, inputRef }) {
  return (
    <ScrollingStep>
      <Heading title={title} />
      <View style={styles.inputField}>
        <TextInput
          ref={inputRef}
          value={name}
          onChangeText={onChangeName}
          placeholder="Your first name"
          placeholderTextColor={onboardingV6.faint}
          autoComplete="name"
          textContentType="givenName"
          autoCapitalize="words"
          maxLength={MAX_NAME_LENGTH}
          maxFontSizeMultiplier={MAX_INPUT_SCALE}
          selectionColor={onboardingV6.primaryDk}
          style={styles.input}
          accessibilityLabel="Name"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={onSubmit}
        />
      </View>
    </ScrollingStep>
  );
}

// Not a scroll view: the wheel is the only thing here that scrolls.
export function AgeStep({ title, age, onChangeAge, wheelRef }) {
  const { height, fontScale = 1 } = useWindowDimensions();
  const visibleRows = height >= 640 && fontScale <= 1.5 ? 5 : 3;

  return (
    <View style={styles.fill}>
      <Heading title={title} />
      <View style={styles.centred}>
        <AgeWheel
          value={age}
          onChange={onChangeAge}
          visibleRows={visibleRows}
          controlRef={wheelRef}
        />
      </View>
      <Text maxFontSizeMultiplier={MAX_INPUT_SCALE} style={styles.quietNote}>
        SUPPRO is for adults aged 18 and over.
      </Text>
    </View>
  );
}

// The line under the username: what to do next, never a telling-off while
// the member is still typing.
export function getUsernameMessage(username, status) {
  if (!username) return { text: "Letters, numbers and underscores." };
  if (username.length < USERNAME_MIN_LENGTH) {
    return { text: `Keep going, at least ${USERNAME_MIN_LENGTH} characters.` };
  }
  const ruleError = getUsernameError(username);
  if (ruleError) return { text: ruleError, tone: "error" };
  if (status === USERNAME_STATUS.UNAVAILABLE) {
    return { text: `@${username} isn't available. Try another.`, tone: "error" };
  }
  if (status === USERNAME_STATUS.AVAILABLE) {
    return { text: `@${username} is available.` };
  }
  return { text: "" };
}

export function UsernameStep({
  title,
  username,
  status,
  onChangeUsername,
  onSubmit,
  inputRef,
}) {
  const message = getUsernameMessage(username, status);

  return (
    <ScrollingStep>
      <Heading title={title} />
      <View style={styles.inputField}>
        <Text
          accessible={false}
          maxFontSizeMultiplier={MAX_INPUT_SCALE}
          style={styles.atSign}
        >
          @
        </Text>
        <TextInput
          ref={inputRef}
          value={username}
          onChangeText={(text) => onChangeUsername(normalizeUsernameInput(text))}
          placeholder="username"
          placeholderTextColor={onboardingV6.faint}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          textContentType="username"
          maxLength={USERNAME_MAX_LENGTH}
          maxFontSizeMultiplier={MAX_INPUT_SCALE}
          selectionColor={onboardingV6.primaryDk}
          style={styles.input}
          accessibilityLabel="Username"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={onSubmit}
        />
        {/* Always the same width, so the text never shifts. */}
        <View style={styles.statusIcon} accessible={false}>
          {status === USERNAME_STATUS.CHECKING ? (
            <ActivityIndicator size="small" color={onboardingV6.faint} />
          ) : null}
          {status === USERNAME_STATUS.AVAILABLE ? (
            <Ionicons
              name="checkmark-circle"
              size={24}
              color={appTheme.colors.success}
            />
          ) : null}
        </View>
      </View>
      <Text
        accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={MAX_INPUT_SCALE}
        style={[
          styles.inputMessage,
          message.tone === "error" && styles.inputMessageError,
        ]}
      >
        {message.text}
      </Text>
    </ScrollingStep>
  );
}

export function PhotoStep({
  title,
  photo,
  preparing,
  disabled,
  onChoose,
  onRemove,
}) {
  const locked = preparing || disabled;

  return (
    <ScrollingStep>
      <Heading title={title} subtitle="Help others recognise you on SUPPRO." />
      <View style={styles.centred}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            photo ? "Change profile photo" : "Choose a profile photo"
          }
          accessibilityHint="Optional. Opens your photo library."
          accessibilityState={{ busy: preparing, disabled: locked }}
          disabled={locked}
          onPress={onChoose}
          style={({ pressed }) => [
            styles.photoCircle,
            pressed && styles.photoPressed,
          ]}
        >
          {photo ? (
            <Image
              source={{ uri: photo.uri }}
              style={[styles.photoPreview, preparing && styles.photoDimmed]}
              contentFit="cover"
              cachePolicy="memory"
              transition={180}
              accessible={false}
            />
          ) : preparing ? null : (
            <Ionicons name="camera" size={52} color={onboardingV6.primaryDk} />
          )}
          {preparing ? (
            <ActivityIndicator color={onboardingV6.primaryDk} />
          ) : null}
        </Pressable>
        {/* Keeps its height, so the circle doesn't move when they appear. */}
        <View style={styles.photoActions}>
          {photo ? (
            <>
              <TextAction label="Change" onPress={onChoose} disabled={locked} />
              <TextAction
                label="Remove"
                onPress={onRemove}
                disabled={locked}
                muted
              />
            </>
          ) : null}
        </View>
      </View>
    </ScrollingStep>
  );
}

export function TextAction({ label, onPress, disabled = false, muted = false }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.textAction,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <Text
        maxFontSizeMultiplier={MAX_INPUT_SCALE}
        style={[styles.textActionLabel, muted && styles.textActionMuted]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingBottom: 16,
  },
  heading: {
    paddingTop: 22,
    paddingHorizontal: onboardingV6.sidePadding,
    alignItems: "center",
  },
  title: {
    fontSize: 32,
    lineHeight: 39,
    letterSpacing: -0.6,
    fontFamily: typography.fontFamily.heading,
    color: onboardingV6.ink,
    textAlign: "center",
  },
  subtitle: {
    marginTop: 10,
    maxWidth: 320,
    fontSize: 16,
    lineHeight: 23,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.muted,
    textAlign: "center",
  },
  centred: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
  },
  quietNote: {
    paddingHorizontal: onboardingV6.sidePadding,
    paddingBottom: 12,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: typography.fontFamily.body,
    color: onboardingV6.muted,
    textAlign: "center",
  },
  inputField: {
    marginTop: 32,
    marginHorizontal: onboardingV6.sidePadding,
    minHeight: 68,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 20,
    backgroundColor: onboardingV6.softer,
  },
  atSign: {
    marginRight: 3,
    fontSize: 22,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.muted,
  },
  input: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    paddingVertical: 0,
    fontSize: 22,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.ink,
  },
  statusIcon: {
    width: 26,
    marginLeft: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  inputMessage: {
    minHeight: 20,
    marginTop: 12,
    marginHorizontal: onboardingV6.sidePadding + 20,
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.bodyMedium,
    color: onboardingV6.muted,
  },
  inputMessageError: {
    color: onboardingV6.danger,
  },
  photoCircle: {
    width: PHOTO_SIZE,
    height: PHOTO_SIZE,
    borderRadius: PHOTO_SIZE / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: onboardingV6.accentA,
  },
  photoPreview: {
    ...StyleSheet.absoluteFillObject,
  },
  photoDimmed: {
    opacity: 0.4,
  },
  photoPressed: {
    opacity: 0.85,
    transform: [{ scale: 0.98 }],
  },
  photoActions: {
    minHeight: 44,
    marginTop: 14,
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  textAction: {
    minHeight: 44,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  textActionLabel: {
    fontSize: 16,
    lineHeight: 22,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: onboardingV6.primaryDk,
  },
  textActionMuted: {
    color: onboardingV6.muted,
  },
  pressed: {
    opacity: 0.6,
  },
});
