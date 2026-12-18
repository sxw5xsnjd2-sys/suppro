import React, { useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { Image } from "expo-image";
import { getProfilePhotoCacheKey } from "@/features/stacks/profilePhotoPolicy";
import { formatPublicUsername, getProfileInitials } from "@/features/stacks/stackPolicy";
import { appTheme, typography } from "@/theme";

// Circular profile picture with the username initials underneath, which show
// while the photo loads and whenever there is no photo or it fails to load.
// Photos are short-lived signed URLs and are only cached in memory.
export function ProfileAvatar({ username, imageUrl, size = 64, busy = false, style }) {
  const initials = getProfileInitials(username);
  const [failedUrl, setFailedUrl] = useState(null);
  const showPhoto = Boolean(imageUrl) && failedUrl !== imageUrl;
  const handle = formatPublicUsername(username);
  const circle = { width: size, height: size, borderRadius: size / 2 };

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        showPhoto
          ? `Profile picture${handle ? ` of ${handle}` : ""}`
          : `Profile initials ${initials}`
      }
      accessibilityState={busy ? { busy: true } : undefined}
      style={[styles.avatar, circle, style]}
    >
      <Text
        allowFontScaling={false}
        style={[
          styles.initials,
          { fontSize: Math.round(size * 0.36), lineHeight: Math.round(size * 0.44) },
        ]}
      >
        {initials}
      </Text>
      {showPhoto ? (
        <Image
          source={{ uri: imageUrl, cacheKey: getProfilePhotoCacheKey(imageUrl) }}
          style={[StyleSheet.absoluteFill, circle]}
          contentFit="cover"
          cachePolicy="memory"
          transition={120}
          recyclingKey={getProfilePhotoCacheKey(imageUrl)}
          onError={() => setFailedUrl(imageUrl)}
          accessible={false}
        />
      ) : null}
      {busy ? (
        <View style={[StyleSheet.absoluteFill, styles.busyOverlay, circle]}>
          <ActivityIndicator color={appTheme.colors.textStrong} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    backgroundColor: appTheme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: appTheme.colors.borderSubtle,
  },
  initials: {
    fontFamily: typography.fontFamily.headingSemiBold,
    color: appTheme.colors.textStrong,
    letterSpacing: -0.4,
  },
  busyOverlay: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: appTheme.modal.scrim,
  },
});
