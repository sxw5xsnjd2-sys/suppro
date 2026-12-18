import React from "react";
import { View, Pressable, StyleSheet } from "react-native";
import { Text } from "@/components/common/ui/AppText";
import { LinearGradient } from "expo-linear-gradient";
import { Tabs, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  FloatingTabBarInsetContext,
  getFloatingTabBarBottomGap,
  getFloatingTabBarHeight,
} from "@/components/common/layout/floatingTabBar";
import { useSubscriptionAccess } from "@/features/subscriptions/useSubscriptionAccess";
import { appTheme, typography } from "@/theme";
import { VISIBLE_TAB_ROUTES } from "@src/lib/routeCompatibility";
import {
  markTapDestinationFocused,
  markTapTiming,
  startTapTiming,
} from "@src/lib/tapTiming";
import HomeIcon from "@/assets/icons/tab/home.svg";
import SupplementsIcon from "@/assets/icons/tab/supplements.svg";
import AccountIcon from "@/assets/icons/profile/account.svg";

// The tab bar keeps its height at every text size, like the system's own:
// labels grow a little, and pressing and holding a tab shows it enlarged.
const LARGEST_TAB_LABEL_SCALE = 1.3;

function TabIcon({ routeName, color }) {
  const iconProps = {
    width: appTheme.tabBar.iconSize,
    height: appTheme.tabBar.iconSize,
    color,
    fill: color,
    stroke: color,
    strokeWidth: 0.55,
  };

  if (routeName === "index") return <HomeIcon {...iconProps} />;
  if (routeName === "search") {
    return (
      <Ionicons
        name="search-outline"
        size={appTheme.tabBar.iconSize}
        color={color}
      />
    );
  }
  if (routeName === "rankings") return <SupplementsIcon {...iconProps} />;
  return <AccountIcon {...iconProps} />;
}

function TabItem({
  route,
  label,
  focused,
  navigation,
  requireSubscriptionAccess,
}) {
  const tintColor = focused
    ? appTheme.tabBar.activeLabelColor
    : appTheme.tabBar.inactiveLabelColor;

  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={label}
      accessibilityShowsLargeContentViewer
      accessibilityLargeContentTitle={label}
      onPress={() => {
        if (!focused) startTapTiming(`tab:${route.name}`);
        const event = navigation.emit({
          type: "tabPress",
          target: route.key,
          canPreventDefault: true,
        });

        if (!focused && !event.defaultPrevented) {
          if (
            route.name === "search" &&
            !requireSubscriptionAccess("supplement_search")
          ) {
            return;
          }

          markTapTiming("navigation requested");
          navigation.navigate(route.name);
        }
      }}
      onLongPress={() =>
        navigation.emit({
          type: "tabLongPress",
          target: route.key,
        })
      }
      style={({ pressed }) => [
        styles.tabItem,
        pressed && styles.tabItemPressed,
      ]}
    >
      <View style={[styles.tabItemInner, focused && styles.tabItemInnerActive]}>
        <TabIcon routeName={route.name} color={tintColor} />
        <Text
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={LARGEST_TAB_LABEL_SCALE}
          numberOfLines={1}
          style={[
            styles.tabLabel,
            focused ? styles.tabLabelActive : styles.tabLabelInactive,
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function CustomTabBar({ state, descriptors, navigation, insets }) {
  const { requireSubscriptionAccess } = useSubscriptionAccess();
  const visibleRoutes = VISIBLE_TAB_ROUTES.map((name) =>
    state.routes.find((route) => route.name === name),
  ).filter(Boolean);
  const currentRouteName = state.routes[state.index]?.name;
  const midpoint = Math.ceil(visibleRoutes.length / 2);
  const leftRoutes = visibleRoutes.slice(0, midpoint);
  const rightRoutes = visibleRoutes.slice(midpoint);

  const renderTab = (route) => {
    const options = descriptors[route.key]?.options ?? {};
    const label =
      typeof options.title === "string" && options.title.length > 0
        ? options.title
        : route.name;

    return (
      <TabItem
        key={route.key}
        route={route}
        label={label}
        focused={currentRouteName === route.name}
        navigation={navigation}
        requireSubscriptionAccess={requireSubscriptionAccess}
      />
    );
  };

  // A floating pill over the bottom of the screen: content scrolls behind it
  // (tab screens pad for it through FloatingTabBarInsetContext), with a soft
  // fade so it stays readable.
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.tabBar,
        { height: getFloatingTabBarHeight(insets.bottom) },
      ]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={appTheme.tabBar.fadeColors}
        style={StyleSheet.absoluteFill}
      />
      <View
        style={[
          styles.pill,
          { marginBottom: getFloatingTabBarBottomGap(insets.bottom) },
        ]}
      >
        <View style={styles.tabGroup}>{leftRoutes.map(renderTab)}</View>
        <View style={styles.centerSlot} />
        <View style={styles.tabGroup}>{rightRoutes.map(renderTab)}</View>
      </View>

      {/* Full width with no side padding, so the button centres exactly over
          the pill's centre slot (a percentage left resolves against the
          parent's width minus its padding). */}
      <View pointerEvents="box-none" style={styles.scanButtonRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Scan product"
          accessibilityShowsLargeContentViewer
          accessibilityLargeContentTitle="Scan product"
          onPress={() => {
            if (!requireSubscriptionAccess("scanner")) {
              return;
            }

            router.push("/scanner");
          }}
          style={({ pressed }) => [
            styles.scanButton,
            pressed && styles.scanButtonPressed,
          ]}
        >
          <LinearGradient
            colors={appTheme.tabBar.scanButtonGradient}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={styles.scanButtonInner}
          >
            <View style={styles.scanButtonContent}>
              <Ionicons
                name="barcode-outline"
                size={40}
                color={appTheme.tabBar.plusColor}
              />
            </View>
          </LinearGradient>
        </Pressable>
      </View>
    </View>
  );
}

export default function TabsLayout() {
  const insets = useSafeAreaInsets();

  return (
    <FloatingTabBarInsetContext.Provider
      value={getFloatingTabBarHeight(insets.bottom)}
    >
      <View style={styles.root}>
        <Tabs
          tabBar={(props) => <CustomTabBar {...props} />}
          screenListeners={({ route }) => ({
            focus: () => markTapDestinationFocused(route.name),
          })}
          screenOptions={{
            headerShown: false,
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: "Home",
            }}
          />

          <Tabs.Screen
            name="search"
            options={{
              title: "Search",
            }}
          />

          <Tabs.Screen
            name="rankings"
            options={{
              title: "Rankings",
            }}
          />

          <Tabs.Screen
            name="supplements"
            options={{
              href: null,
            }}
          />

          <Tabs.Screen
            name="health"
            options={{
              href: null,
            }}
          />

          <Tabs.Screen name="stats" options={{ href: null }} />
          <Tabs.Screen name="ai" options={{ href: null }} />

          <Tabs.Screen
            name="profile"
            options={{
              title: "Profile",
            }}
          />
        </Tabs>
      </View>
    </FloatingTabBarInsetContext.Provider>
  );
}

const SCAN_BUTTON_SIZE = appTheme.tabBar.scanButtonSize;

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  tabBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-end",
  },
  pill: {
    marginHorizontal: appTheme.tabBar.pillSideMargin,
    flexDirection: "row",
    alignItems: "stretch",
    height: appTheme.tabBar.pillHeight,
    padding: appTheme.tabBar.pillPadding,
    borderRadius: appTheme.tabBar.pillHeight / 2,
    backgroundColor: appTheme.tabBar.pillBackground,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: appTheme.tabBar.pillBorderColor,
    shadowColor: "#1F2E52",
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  tabGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "stretch",
  },
  centerSlot: {
    width: SCAN_BUTTON_SIZE + 12,
  },
  tabItem: {
    flex: 1,
    alignItems: "stretch",
    justifyContent: "center",
  },
  tabItemInner: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: appTheme.tabBar.itemGap,
    paddingHorizontal: appTheme.tabBar.itemHorizontalPadding,
    borderRadius:
      (appTheme.tabBar.pillHeight - appTheme.tabBar.pillPadding * 2) / 2,
  },
  tabItemInnerActive: {
    backgroundColor: appTheme.tabBar.activeItemBackground,
  },
  tabItemPressed: {
    opacity: 0.76,
  },
  tabLabel: {
    fontSize: appTheme.tabBar.labelSize,
    textAlign: "center",
    width: "100%",
    flexShrink: 1,
  },
  tabLabelActive: {
    fontFamily: typography.fontFamily.bodyBold,
    color: appTheme.tabBar.activeLabelColor,
    lineHeight: 12,
  },
  tabLabelInactive: {
    fontFamily: typography.fontFamily.bodyMedium,
    color: appTheme.tabBar.inactiveLabelColor,
    lineHeight: 12,
  },
  // Raised above the pill's centre, with a white ring that cuts it out of the
  // pill and a deeper shadow than the tabs.
  scanButtonRow: {
    position: "absolute",
    left: 0,
    right: 0,
    top: appTheme.tabBar.pillTopGap - appTheme.tabBar.scanButtonLift,
    alignItems: "center",
    zIndex: 20,
  },
  scanButton: {
    borderRadius: SCAN_BUTTON_SIZE / 2,
    backgroundColor: appTheme.tabBar.pillBackground,
    padding: appTheme.tabBar.scanButtonRingWidth,
    shadowColor: appTheme.tabBar.scanButtonShadowColor,
    shadowOpacity: 0.3,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  scanButtonPressed: {
    opacity: 0.88,
    transform: [{ scale: 0.96 }],
  },
  scanButtonInner: {
    width: SCAN_BUTTON_SIZE - appTheme.tabBar.scanButtonRingWidth * 2,
    height: SCAN_BUTTON_SIZE - appTheme.tabBar.scanButtonRingWidth * 2,
    borderRadius: SCAN_BUTTON_SIZE / 2,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: appTheme.tabBar.scanButtonBorderColor,
  },
  scanButtonContent: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
});
