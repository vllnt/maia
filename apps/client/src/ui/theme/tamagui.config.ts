import { createFont, createTamagui, createTokens } from "@tamagui/core";
import { Platform } from "react-native";

const palette = {
  black: "#000000",
  emerald300: "#6EE7B7",
  gray50: "#FAFAFA",
  gray100: "#F5F5F5",
  gray200: "#E5E5E5",
  gray300: "#D4D4D4",
  gray400: "#A3A3A3",
  gray500: "#737373",
  gray600: "#525252",
  gray700: "#404040",
  gray800: "#262626",
  gray900: "#171717",
  green100: "#EAF7EE",
  green300: "#B9E8C8",
  green700: "#175C2D",
  green900: "#193522",
  red100: "#FEF0EF",
  red300: "#F5C0BC",
  red700: "#B42318",
  red800: "#8F1D16",
  red900: "#43201E",
  stone50: "#FAFAF9",
  terminal800: "#111315",
  terminal900: "#0E1012",
  terminalForeground: "#E5E7EB",
  terminalMuted: "#8B949E",
  warning100: "#FFF7E6",
  warning300: "#F5DCA8",
  warning700: "#704600",
  warning900: "#463619",
  white: "#FFFFFF",
} as const;

export const lightColors = {
  accent: palette.gray100,
  accentForeground: palette.gray800,
  background: palette.white,
  border: palette.gray300,
  card: palette.white,
  cardForeground: palette.gray900,
  controlQuiet: "transparent",
  destructive: palette.red700,
  destructiveForeground: palette.white,
  diffAdded: palette.green100,
  diffAddedForeground: palette.green700,
  diffRemoved: palette.red100,
  diffRemovedForeground: palette.red800,
  errorForeground: palette.red700,
  focusRing: palette.gray900,
  foreground: palette.gray900,
  input: palette.gray400,
  muted: palette.gray100,
  mutedForeground: palette.gray600,
  overlayScrim: "rgba(0, 0, 0, 0.56)",
  primary: palette.gray800,
  primaryForeground: palette.gray50,
  secondary: palette.gray100,
  secondaryForeground: palette.gray800,
  shadow: "rgba(0, 0, 0, 0.1)",
  sidebar: "#F7F7F6",
  statusPositive: palette.green100,
  statusPositiveForeground: palette.green700,
  statusWarning: palette.warning100,
  statusWarningForeground: palette.warning700,
  surfaceInset: palette.stone50,
  surfaceRaised: palette.white,
  terminalAccent: palette.emerald300,
  terminalBackground: palette.terminal800,
  terminalForeground: palette.terminalForeground,
  terminalMuted: palette.terminalMuted,
  terminalSelection: "rgba(255, 255, 255, 0.06)",
  terminalSeparator: "rgba(255, 255, 255, 0.08)",
  terminalWarning: palette.warning300,
} as const;

export type ColorTokens = Readonly<Record<keyof typeof lightColors, string>>;

export const darkColors: ColorTokens = {
  accent: "#333333",
  accentForeground: palette.gray50,
  background: "#121212",
  border: palette.gray600,
  card: "#242424",
  cardForeground: palette.gray50,
  controlQuiet: "transparent",
  destructive: "#7F1D1D",
  destructiveForeground: palette.gray50,
  diffAdded: palette.green900,
  diffAddedForeground: palette.green300,
  diffRemoved: palette.red900,
  diffRemovedForeground: palette.red300,
  errorForeground: palette.red300,
  focusRing: palette.gray200,
  foreground: palette.gray50,
  input: palette.gray500,
  muted: "#333333",
  mutedForeground: "#C4C4C4",
  overlayScrim: "rgba(0, 0, 0, 0.72)",
  primary: palette.gray50,
  primaryForeground: palette.gray800,
  secondary: "#333333",
  secondaryForeground: palette.gray50,
  shadow: "rgba(0, 0, 0, 0.1)",
  sidebar: "#181818",
  statusPositive: palette.green900,
  statusPositiveForeground: palette.green300,
  statusWarning: palette.warning900,
  statusWarningForeground: palette.warning300,
  surfaceInset: "#161616",
  surfaceRaised: "#242424",
  terminalAccent: palette.emerald300,
  terminalBackground: palette.terminal900,
  terminalForeground: palette.terminalForeground,
  terminalMuted: palette.terminalMuted,
  terminalSelection: "rgba(255, 255, 255, 0.06)",
  terminalSeparator: "rgba(255, 255, 255, 0.08)",
  terminalWarning: palette.warning300,
};

export const space = {
  space1: 4,
  space2: 8,
  space3: 12,
  space4: 16,
  space6: 24,
  space8: 32,
  space12: 48,
  space16: 64,
} as const;

export const radius = {
  full: 9999,
  lg: 8,
  md: 6,
  none: 0,
  sm: 4,
} as const;

const sansFamily =
  Platform.select({
    android: "sans-serif",
    default:
      "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    ios: "System",
  }) ?? "sans-serif";
const monoFamily =
  Platform.select({
    android: "monospace",
    default: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    ios: "Menlo",
  }) ?? "monospace";

export const type = {
  body: 16,
  bodyLarge: 18,
  bodySmall: 14,
  caption: 12,
  h4: 24,
  h5: 20,
  h6: 18,
  mono: monoFamily,
  sans: sansFamily,
} as const;

export const motion = {
  base: 200,
  fast: 100,
  slow: 300,
} as const;

export const elevation = {
  overlay: "0 24px 72px rgba(0, 0, 0, 0.28)",
} as const;

export const icon = {
  compact: 14,
  default: 16,
  large: 20,
  strokeWidth: 2,
} as const;

export const desktopMinWidth = 900;

export const controlSize = {
  compact: 32,
  default: 44,
} as const;

const tokens = createTokens({
  color: palette,
  radius,
  size: {
    controlCompact: controlSize.compact,
    controlDefault: controlSize.default,
    paneDropEdge: 56,
    sidebarLeftDefault: 248,
    sidebarRightDefault: 280,
  },
  space,
  zIndex: {
    base: 0,
    launcher: 100,
    panePreview: 20,
  },
});

const bodyFont = createFont({
  family: sansFamily,
  letterSpacing: {
    body: 0,
    bodyLarge: 0,
    bodySmall: 0,
    caption: 0,
    h4: -0.3,
    h5: -0.2,
    h6: -0.1,
  },
  lineHeight: {
    body: 22,
    bodyLarge: 26,
    bodySmall: 20,
    caption: 16,
    h4: 32,
    h5: 28,
    h6: 26,
  },
  size: {
    body: type.body,
    bodyLarge: type.bodyLarge,
    bodySmall: type.bodySmall,
    caption: type.caption,
    h4: type.h4,
    h5: type.h5,
    h6: type.h6,
  },
  weight: {
    body: "400",
    bodyLarge: "400",
    bodySmall: "400",
    caption: "500",
    h4: "700",
    h5: "700",
    h6: "700",
  },
});

const monoFont = createFont({
  family: monoFamily,
  letterSpacing: { body: 0 },
  lineHeight: { body: 20 },
  size: { body: type.bodySmall },
  weight: { body: "400" },
});

export const maiaTamaguiConfig = createTamagui({
  fonts: {
    body: bodyFont,
    mono: monoFont,
  },
  media: {
    desktop: { minWidth: desktopMinWidth },
    mobile: { maxWidth: desktopMinWidth - 1 },
  },
  settings: {
    defaultFont: "body",
  },
  themes: {
    dark: darkColors,
    light: lightColors,
  },
  tokens,
});

export type MaiaTamaguiConfig = typeof maiaTamaguiConfig;
