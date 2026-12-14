import { spacing } from "./spacing";

const primaryAccentGradient = ["#E5E1F9", "#F6E2E1"];

export const appTheme = {
  screen: {
    // Pearl blush: the middle of the page gradient, for anything that needs
    // a single colour (scrims, header fades).
    background: "#F7F1F5",
    sidePadding: spacing.md,
    contentTopSpacing: 12,
  },
  header: {
    gradient: [
      "rgba(247,241,245,0.12)",
      "rgba(247,241,245,0.04)",
      "rgba(247,241,245,0)",
    ],
    topInsetOffset: 10,
    bottomPadding: 18,
    iconButtonSize: 42,
    dayItemWidth: 44,
    progressPillHeight: 30,
  },
  tabBar: {
    // Floating pill over the tab screens: top gap + pill + max(bottom inset -
    // overlap, min gap) = 88 with a 34pt home indicator. See
    // components/common/layout/floatingTabBar.js.
    pillHeight: 56,
    pillPadding: 5,
    pillTopGap: 10,
    pillSideMargin: 16,
    pillInsetOverlap: 12,
    pillMinBottomGap: 12,
    pillBackground: "#FFFFFF",
    pillBorderColor: "rgba(31,46,82,0.08)",
    // Behind the floating pill, over the content scrolling beneath it.
    // Behind the floating tab bar: the bottom of the page gradient.
    fadeColors: ["rgba(250,236,236,0)", "rgba(250,236,236,0.9)"],
    activeItemBackground: "#F1EEFA", // colors.accentSoft
    itemHorizontalPadding: 4,
    itemGap: 3,
    iconSize: 18,
    labelSize: 11,
    activeLabelColor: "#000000",
    inactiveLabelColor: "#607A8C",
    scanButtonSize: 72,
    scanButtonRingWidth: 4,
    // How far the scan button rises above the pill's top edge.
    scanButtonLift: 30,
    scanButtonShadowColor: "#4B3FA8",
    scanButtonIconSize: 16,
    scanButtonIconThickness: 2.5,
    scanButtonGradient: primaryAccentGradient,
    scanButtonBorderColor: "rgba(0,34,20,0.08)",
    // Backward-compatible aliases still used by existing gradients elsewhere.
    fabSize: 60,
    fabOffset: 21,
    fabGradient: primaryAccentGradient,
    fabBorderColor: "rgba(0,34,20,0.08)",
    plusSize: 16,
    plusThickness: 2.5,
    plusColor: "#202124",
  },
  // Every page: lavender (top left) through pearl to peach blush (bottom
  // right), with a violet-to-rose glow behind the header that fades out on
  // its own.
  backdrop: {
    pageColors: ["#ECE5FC", "#F7F1F7", "#FCEBE4"],
    pageLocations: [0, 0.5, 1],
    auraColors: [
      "rgba(98,74,232,0.34)",
      "rgba(150,102,236,0.24)",
      "rgba(232,116,158,0.14)",
      "rgba(244,170,124,0)",
    ],
    auraLocations: [0, 0.35, 0.7, 1],
  },
  card: {
    radius: 20,
    padding: 14,
    paddingSpacious: spacing.md,
    pressedOpacity: 0.95,
  },
  modal: {
    scrim: "rgba(247,241,245,0.72)",
    sidePadding: spacing.md,
    maxWidth: 560,
    cardMaxHeight: "92%",
    headerTopInsetOffset: -50,
  },
  input: {
    height: 44,
    radius: 22,
    background: "#EFEBF4",
    text: "#3E3A47",
    placeholder: "#8B8595",
    icon: "#8B8595",
  },
  questionnaire: {
    optionMinHeight: 58,
    fieldMinHeight: 52,
    progressHeight: 10,
    footerButtonHeight: 54,
  },
  onboarding: {
    sidePadding: 24,
    topBarHeight: 44,
    ctaHeight: 56,
    ctaRadius: 999,
    cardRadius: 20,
    inputHeight: 56,
    inputRadius: 16,
    chipHeight: 46,
    chipRadius: 999,
    dotSize: 6,
    dotActiveWidth: 18,
    darkBackground: "#17151B",
    darkMutedText: "#B7B2BE",
    darkSubtleText: "rgba(255,255,255,0.55)",
    darkDivider: "rgba(255,255,255,0.12)",
    footerShadow: {
      shadowColor: "#141414",
      shadowOffset: { width: 0, height: -8 },
      shadowOpacity: 0.04,
      shadowRadius: 20,
      elevation: 8,
    },
  },
  colors: {
    surface: "#FFFFFF",
    surfaceMuted: "#F3F0F6",
    surfaceOverlay: "rgba(255,255,255,0.42)",
    surfaceOverlayStrong: "rgba(255,255,255,0.28)",
    surfaceAccent: "#FFFFFF",
    iconSurface: "#F4F1F7",
    iconSurfaceMuted: "#ECE7F3",
    textPrimary: "#17151B",
    textHeading: "#1B1B1B",
    textStrong: "#202124",
    textBody: "#55505E",
    textInput: "#3E3A47",
    textSecondary: "#7E788A",
    textTertiary: "#7E788A",
    textMuted: "#A39DAE",
    dayLabel: "#2F3135",
    borderSubtle: "rgba(20,20,20,0.08)",
    // The violet accent shared by the tab bar, AI summary and highlights.
    accentInk: "#4B3FA8",
    accentSoft: "#F1EEFA",
    borderAccent: "rgba(75,63,168,0.14)",
    borderAccentSoft: "rgba(75,63,168,0.08)",
    borderPill: "rgba(0,0,0,0.12)",
    borderInactive: "#DADADA",
    success: "#22A970",
    successStrong: "#0F3A27",
    successComplete: "#1ECE86",
    danger: "#C95757",
    evidenceStrong: "#1F9D6B",
    evidenceModerate: "#E8A33D",
    evidenceLow: "#D9534F",
    evidenceUnknown: "#C8C8C8",
    evidenceMuted: "#A9A9A9",
    evidenceBadge: "#E3C47E",
    evidenceBadgeText: "#4A3510",
  },
  // Medal finishes for benefit evidence (BenefitIconBadge): a diagonal metal
  // gradient, a bright rim, an ink for the icon and a shadow in the metal's
  // own colour.
  metals: {
    gold: {
      gradient: ["#FBEFC8", "#E8C977", "#C99A3E", "#F0D898"],
      rim: "rgba(255,248,226,0.95)",
      ink: "#5C4210",
      shadow: "#B88A2E",
      solid: "#D9B45E",
    },
    silver: {
      gradient: ["#FFFFFF", "#DDE2EA", "#AEB7C6", "#E9EDF3"],
      rim: "rgba(255,255,255,0.95)",
      ink: "#3F4757",
      shadow: "#7D8899",
      solid: "#B9C1CE",
    },
    bronze: {
      gradient: ["#F8DCC6", "#DDA27A", "#A8653C", "#E8B996"],
      rim: "rgba(255,236,222,0.9)",
      ink: "#4E2A13",
      shadow: "#9A5A33",
      solid: "#B87850",
    },
    locations: [0, 0.38, 0.72, 1],
  },
  // Soft trend tones for stats: an ink for text and marks, a wash behind it.
  tones: {
    positive: { ink: "#2F8159", soft: "#E4F2EA" },
    caution: { ink: "#B0546F", soft: "#FAE6EC" },
    neutral: { ink: "#7E788A", soft: "#F3F0F6" },
  },
  // Progress rings and other highlight strokes: violet ink into rose.
  ring: {
    colors: ["#4B3FA8", "#9A5CC4", "#D77A9A"],
    track: "rgba(75,63,168,0.1)",
  },
  gradients: {
    accent: primaryAccentGradient,
    evidenceBadge: ["#E4C77F", "#F1DFAE", "#FAF0D4", "#EBD292", "#D9B86A"],
  },
  metrics: {
    duration: {
      hue: "#E5E1F9",
      accent: "#5C3FA8",
      muted: "#F4EFFA",
    },
    score: {
      hue: "#F6E2E1",
      accent: "#A65A4F",
      muted: "#F4EFFA",
    },
    energy: {
      hue: "#F8F1E7",
      accent: "#B85A28",
      muted: "#F4EFFA",
    },
    pressure: {
      hue: "#E5E1F9",
      accent: "#3F2E5C",
      muted: "#F4EFFA",
    },
    severity: {
      hue: "#F6E2E1",
      accent: "#7A3B23",
      muted: "#F4EFFA",
    },
    numeric: {
      hue: "#F0EFEE",
      accent: "#202124",
      muted: "#F4EFFA",
    },
  },
};
