import { useWindowDimensions } from "react-native";

// From the largest ordinary text size upwards (and all five
// accessibility sizes), rows that sit side by side stack instead, so nothing
// is squeezed or cut off.
export const LARGE_TEXT_SCALE = 1.35;

export function useLargeText() {
  const { fontScale = 1 } = useWindowDimensions();
  return fontScale > LARGE_TEXT_SCALE;
}
