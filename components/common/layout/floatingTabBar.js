import { createContext, useContext } from "react";
import { appTheme } from "@/theme";

// The tab bar floats over the bottom of the tab screens. Screens inside the
// tabs read its height here to pad their scrolling content and to keep
// floating buttons (AI chat) above it; anywhere else it is 0.
export const FloatingTabBarInsetContext = createContext(0);

export function useFloatingTabBarInset() {
  return useContext(FloatingTabBarInsetContext);
}

// Space between the pill and the bottom of the screen.
export function getFloatingTabBarBottomGap(bottomInset) {
  return Math.max(
    bottomInset - appTheme.tabBar.pillInsetOverlap,
    appTheme.tabBar.pillMinBottomGap,
  );
}

// The area the bar covers: top gap + pill + bottom gap (88 with a 34pt home
// indicator).
export function getFloatingTabBarHeight(bottomInset) {
  return (
    appTheme.tabBar.pillTopGap +
    appTheme.tabBar.pillHeight +
    getFloatingTabBarBottomGap(bottomInset)
  );
}
