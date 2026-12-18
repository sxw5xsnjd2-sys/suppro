import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { Animated, Platform, Pressable, StyleSheet, View } from "react-native";
import * as Haptics from "expo-haptics";
import { typography } from "@/theme";
import { MAX_PROFILE_AGE, MIN_PROFILE_AGE } from "@src/lib/onboarding";
import { onboardingV6 } from "../v6Primitives";

export const AGE_ROW_HEIGHT = 64;
// Lets a drag that ends without a fling still settle on the nearest row.
const DRAG_SETTLE_DELAY_MS = 80;
// Between "fast" (0.99) and "normal" (0.998): a flick covers about a decade.
const WHEEL_DECELERATION = 0.994;

// The first row is blank, so the wheel opens with nothing chosen and an age
// is only ever one the member scrolled or tapped to.
const ROWS = [
  null,
  ...Array.from(
    { length: MAX_PROFILE_AGE - MIN_PROFILE_AGE + 1 },
    (_, index) => MIN_PROFILE_AGE + index,
  ),
];

function clampIndex(index) {
  return Math.min(ROWS.length - 1, Math.max(0, index));
}

function indexOfAge(age) {
  return Math.max(0, ROWS.indexOf(age));
}

function indexAt(offsetY) {
  return clampIndex(Math.round(offsetY / AGE_ROW_HEIGHT));
}

// Driven by the scroll position alone, so rows never re-render while the
// wheel turns.
const AgeRow = memo(function AgeRow({ index, value, scrollY, onPress }) {
  const centre = index * AGE_ROW_HEIGHT;
  const inputRange = [-2, -1, 0, 1, 2].map(
    (distance) => centre + distance * AGE_ROW_HEIGHT,
  );
  const opacity = scrollY.interpolate({
    inputRange,
    outputRange: [0.14, 0.34, 1, 0.34, 0.14],
    extrapolate: "clamp",
  });
  const scale = scrollY.interpolate({
    inputRange,
    outputRange: [0.5, 0.64, 1, 0.64, 0.5],
    extrapolate: "clamp",
  });

  return (
    <Pressable onPress={() => onPress(index)} style={styles.row}>
      {value === null ? (
        <Animated.View style={[styles.blank, { opacity }]} />
      ) : (
        <Animated.Text
          allowFontScaling={false}
          style={[styles.number, { opacity, transform: [{ scale }] }]}
        >
          {value}
        </Animated.Text>
      )}
    </Pressable>
  );
});

// value: the chosen age, or null. controlRef.current.settle() stops a wheel
// that is still turning and returns true, so a tap on Continue can never save
// a number that was only passing by.
export function AgeWheel({ value, onChange, visibleRows = 5, controlRef }) {
  const scrollRef = useRef(null);
  const settleTimer = useRef(null);
  const isMoving = useRef(false);
  const centredIndex = useRef(indexOfAge(value));
  const initialOffset = useRef(centredIndex.current * AGE_ROW_HEIGHT).current;
  const scrollY = useRef(new Animated.Value(initialOffset)).current;
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: true,
        listener: (event) => {
          const index = indexAt(event.nativeEvent.contentOffset.y);
          if (index === centredIndex.current) return;
          centredIndex.current = index;
          if (isMoving.current) Haptics.selectionAsync().catch(() => {});
        },
      }),
    [scrollY],
  );

  const scrollToIndex = useCallback((index, animated = true) => {
    scrollRef.current?.scrollTo?.({ y: index * AGE_ROW_HEIGHT, animated });
  }, []);

  const choose = useCallback((index) => {
    centredIndex.current = index;
    onChangeRef.current(ROWS[index]);
  }, []);

  // contentOffset isn't applied everywhere on first layout.
  useEffect(() => {
    if (initialOffset > 0) scrollToIndex(initialOffset / AGE_ROW_HEIGHT, false);
  }, [initialOffset, scrollToIndex]);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const settleAt = useCallback(
    (offsetY) => {
      clearTimeout(settleTimer.current);
      isMoving.current = false;
      const index = indexAt(offsetY);
      choose(index);
      if (Math.abs(offsetY - index * AGE_ROW_HEIGHT) > 1) scrollToIndex(index);
    },
    [choose, scrollToIndex],
  );

  useEffect(() => {
    if (!controlRef) return undefined;
    controlRef.current = {
      settle() {
        if (!isMoving.current) return false;
        settleAt(centredIndex.current * AGE_ROW_HEIGHT);
        scrollToIndex(centredIndex.current);
        return true;
      },
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, scrollToIndex, settleAt]);

  const pressRow = useCallback(
    (index) => {
      if (isMoving.current) return;
      scrollToIndex(index);
      choose(index);
      Haptics.selectionAsync().catch(() => {});
    },
    [choose, scrollToIndex],
  );

  const stepBy = (delta) => {
    const index = clampIndex(indexOfAge(value) + delta);
    scrollToIndex(index, false);
    choose(index);
  };

  const padding = ((visibleRows - 1) / 2) * AGE_ROW_HEIGHT;

  return (
    <View
      style={[styles.wheel, { height: visibleRows * AGE_ROW_HEIGHT }]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Age"
      accessibilityHint="Swipe up or down to choose your age."
      accessibilityValue={{ text: value === null ? "Not chosen" : `${value}` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment") stepBy(1);
        if (event.nativeEvent.actionName === "decrement") stepBy(-1);
      }}
    >
      <View style={[styles.selection, { top: padding }]} pointerEvents="none" />
      <Animated.ScrollView
        ref={scrollRef}
        style={styles.scroll}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled={Platform.OS === "android"}
        snapToInterval={AGE_ROW_HEIGHT}
        decelerationRate={WHEEL_DECELERATION}
        overScrollMode="never"
        contentOffset={{ x: 0, y: initialOffset }}
        contentContainerStyle={{ paddingVertical: padding }}
        scrollEventThrottle={16}
        onScroll={onScroll}
        onScrollBeginDrag={() => {
          clearTimeout(settleTimer.current);
          isMoving.current = true;
        }}
        onScrollEndDrag={(event) => {
          const offsetY = event.nativeEvent.contentOffset.y;
          settleTimer.current = setTimeout(
            () => settleAt(offsetY),
            DRAG_SETTLE_DELAY_MS,
          );
        }}
        onMomentumScrollBegin={() => clearTimeout(settleTimer.current)}
        onMomentumScrollEnd={(event) => {
          // Also reported after a programmatic scroll, which has already
          // chosen its row.
          if (isMoving.current) settleAt(event.nativeEvent.contentOffset.y);
        }}
      >
        {ROWS.map((age, index) => (
          <AgeRow
            key={age ?? "none"}
            index={index}
            value={age}
            scrollY={scrollY}
            onPress={pressRow}
          />
        ))}
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wheel: {
    alignSelf: "stretch",
  },
  scroll: {
    flex: 1,
  },
  selection: {
    position: "absolute",
    alignSelf: "center",
    width: 152,
    height: AGE_ROW_HEIGHT,
    borderRadius: 20,
    backgroundColor: onboardingV6.softer,
  },
  row: {
    height: AGE_ROW_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  blank: {
    width: 28,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#BDB0D6",
  },
  number: {
    minWidth: 120,
    fontSize: 46,
    lineHeight: 56,
    letterSpacing: -1,
    fontFamily: typography.fontFamily.heading,
    color: onboardingV6.ink,
    textAlign: "center",
  },
});
