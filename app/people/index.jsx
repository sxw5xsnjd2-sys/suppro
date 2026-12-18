import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Text } from "@/components/common/ui/AppText";
import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useFocusEffect } from "expo-router";
import { BackdropScreen } from "@/components/common/layout/BackdropScreen";
import { useLargeText } from "@/components/common/layout/useLargeText";
import {
  AppButton,
  AppTextInput,
  EmptyStateCard,
  PrimaryCard,
  StatusPill,
} from "@/components/common/ui";
import { MeSubpageHeader } from "@/features/me/components/MeSubpageHeader";
import { ProfileAvatar } from "@/features/stacks/components/ProfileAvatar";
import { searchPeople } from "@/features/stacks/discoveryApi";
import {
  DISCOVERY_SEARCH_DEBOUNCE_MS,
  DISCOVERY_SEARCH_MAX_LENGTH,
  DISCOVERY_SEARCH_MIN_LENGTH,
  getDiscoveryErrorMessage,
  getDiscoveryQueryState,
  getPublicProfileHref,
  normalizeDiscoveryQuery,
} from "@/features/stacks/discoveryPolicy";
import { formatPublicUsername } from "@/features/stacks/stackPolicy";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { appTheme, spacing, typography } from "@/theme";

const IDLE_SEARCH = { status: "idle", query: "", results: [], error: null };

function PersonRow({ person }) {
  const largeText = useLargeText();
  const handle = formatPublicUsername(person.username);
  const stackLabel = person.hasPublicStack ? "Stack shared" : "Stack private";

  return (
    <PrimaryCard
      accessibilityRole="button"
      accessibilityLabel={`${handle}. ${stackLabel}`}
      accessibilityHint="Opens their profile"
      onPress={() => router.push(getPublicProfileHref(person.publicId))}
      style={styles.personCard}
      pressedStyle={styles.personCardPressed}
    >
      <View style={styles.personRow}>
        <ProfileAvatar
          username={person.username}
          imageUrl={person.avatarUrl}
          size={44}
        />
        <View style={[styles.personDetails, largeText && styles.personDetailsStacked]}>
          <Text
            style={[styles.personHandle, largeText && styles.personHandleStacked]}
            // A username has no spaces to break at, so it shrinks to fit.
            numberOfLines={1}
            adjustsFontSizeToFit={largeText}
            minimumFontScale={0.4}
          >
            {handle}
          </Text>
          <StatusPill
            tone={person.hasPublicStack ? "success" : "neutral"}
            label={stackLabel}
            style={largeText ? null : styles.personBadge}
          />
        </View>
        <Ionicons
          name="chevron-forward"
          size={18}
          color={appTheme.colors.textSecondary}
        />
      </View>
    </PrimaryCard>
  );
}

export default function DiscoverPeopleScreen() {
  // Searching usernames and seeing previews is free. Opening a member's full
  // Stack uses the monthly allowance unless Premium (see [publicId].jsx).
  const { hasActiveAccess, isResolved, stackViewAccess } = useSubscriptionAccess();
  const [input, setInput] = useState("");
  const [search, setSearch] = useState(IDLE_SEARCH);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestIdRef = useRef(0);
  const query = normalizeDiscoveryQuery(input);
  const queryState = getDiscoveryQueryState(query);

  // Search again when returning here, e.g. after blocking someone.
  const hasFocusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedRef.current) setRefreshKey((key) => key + 1);
      hasFocusedRef.current = true;
    }, [])
  );

  useEffect(() => {
    if (queryState !== "ready") {
      requestIdRef.current += 1;
      setSearch(IDLE_SEARCH);
      return undefined;
    }

    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const controller = new AbortController();
    setSearch((current) => ({ ...current, status: "loading", error: null }));

    const timer = setTimeout(() => {
      searchPeople(query, { signal: controller.signal })
        .then((results) => {
          if (requestIdRef.current !== requestId) return;
          setSearch({ status: "done", query, results, error: null });
        })
        .catch((error) => {
          if (requestIdRef.current !== requestId || controller.signal.aborted) {
            return;
          }
          setSearch({ status: "error", query, results: [], error });
        });
    }, DISCOVERY_SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, queryState, refreshKey]);

  const allowanceHint =
    isResolved && !hasActiveAccess
      ? Number.isFinite(stackViewAccess.remaining)
        ? ` You can open ${stackViewAccess.remaining === 1 ? "1 member's Stack" : `${stackViewAccess.remaining} members' Stacks`} this month for free.`
        : " Free members can open 1 member's Stack a month."
      : "";

  const renderBody = () => {
    if (queryState === "idle") {
      return (
        <Text style={styles.hint}>
          Type at least {DISCOVERY_SEARCH_MIN_LENGTH} characters of a username.
          Only public profiles appear here.{allowanceHint}
        </Text>
      );
    }

    if (queryState === "invalid") {
      return (
        <Text style={styles.hint}>
          Usernames only contain letters, numbers and underscores.
        </Text>
      );
    }

    if (search.status === "loading" || search.status === "idle") {
      return (
        <ActivityIndicator
          color={appTheme.colors.textStrong}
          accessibilityLabel="Searching"
        />
      );
    }

    if (search.status === "error") {
      return (
        <PrimaryCard style={styles.messageCard}>
          <Text style={styles.messageText}>
            {getDiscoveryErrorMessage(search.error)}
          </Text>
          <AppButton
            label="Try again"
            variant="accent"
            onPress={() => setRefreshKey((key) => key + 1)}
            style={styles.retryButton}
            textStyle={styles.retryButtonText}
          />
        </PrimaryCard>
      );
    }

    if (search.results.length === 0) {
      return (
        <EmptyStateCard
          title="No members found"
          description={`No public profiles start with @${search.query}.`}
        />
      );
    }

    return (
      <View style={styles.results} accessibilityRole="list">
        {search.results.map((person) => (
          <PersonRow key={person.publicId} person={person} />
        ))}
      </View>
    );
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
            title="DISCOVER PEOPLE"
            subtitle="Find SUPPRO members by username"
          />
        }
        bottomInsetOffset={96}
        minBottomPadding={120}
      >
        <AppTextInput
          value={input}
          onChangeText={setInput}
          leftAccessory={<Text style={styles.atSign}>@</Text>}
          rightAccessory={
            input ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                hitSlop={12}
                onPress={() => setInput("")}
              >
                <Ionicons
                  name="close-circle"
                  size={18}
                  color={appTheme.colors.textSecondary}
                />
              </Pressable>
            ) : null
          }
          placeholder="Search usernames"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          textContentType="none"
          returnKeyType="search"
          maxLength={DISCOVERY_SEARCH_MAX_LENGTH + 1}
          accessibilityLabel="Search usernames"
        />

        {renderBody()}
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
  atSign: {
    fontSize: 16,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textSecondary,
  },
  hint: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: typography.fontFamily.body,
    color: appTheme.colors.textSecondary,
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
  retryButton: {
    minHeight: 44,
    borderRadius: 18,
  },
  retryButtonText: {
    color: appTheme.colors.textStrong,
    fontSize: 15,
    lineHeight: 20,
    fontFamily: typography.fontFamily.headingSemiBold,
  },
  results: {
    gap: spacing.sm,
  },
  personCard: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  personCardPressed: {
    opacity: 0.85,
  },
  personRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  personDetails: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  // At large text sizes the badge goes under the username.
  personDetailsStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  // The badge starts at the top of whatever it's in; here it belongs level
  // with the username.
  personBadge: {
    alignSelf: "center",
  },
  personHandleStacked: {
    flex: 0,
  },
  personHandle: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    lineHeight: 21,
    fontFamily: typography.fontFamily.bodySemiBold,
    color: appTheme.colors.textPrimary,
  },
});
