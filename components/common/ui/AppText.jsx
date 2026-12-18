import React, { forwardRef } from "react";
import {
  StyleSheet,
  Text as NativeText,
  TextInput as NativeTextInput,
} from "react-native";

// Dynamic Type, the way Apple's own text styles do it: everything grows with
// the member's text size, and text that is already large grows by less. At the
// very largest setting iOS multiplies sizes by 3.12, which would put a
// 24-point heading at 75 points and break its words in half. Here text grows
// until it reaches this many points: body text can reach 2.25 to 3 times its
// size, headings 1.35 to 2 times. Nothing changes at ordinary text sizes.
export const LARGEST_TEXT_POINTS = 36;
const LEAST_GROWTH = 1.35;

export function getMaxTextScale(fontSize) {
  return Math.max(LEAST_GROWTH, LARGEST_TEXT_POINTS / fontSize);
}

export const Text = forwardRef(function AppText(props, ref) {
  // Text inside other text takes its parent's size unless it sets its own.
  const fontSize = StyleSheet.flatten(props.style)?.fontSize;
  return (
    <NativeText
      {...props}
      ref={ref}
      maxFontSizeMultiplier={
        props.maxFontSizeMultiplier ??
        (fontSize ? getMaxTextScale(fontSize) : undefined)
      }
    />
  );
});

// One-line fields can't wrap, so what is typed grows to twice its size: any
// more and most names or email addresses would run out of the box.
export const TextInput = forwardRef(function AppTextField(props, ref) {
  return <NativeTextInput ref={ref} maxFontSizeMultiplier={2} {...props} />;
});
