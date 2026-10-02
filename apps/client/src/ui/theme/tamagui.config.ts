import { createFont, createTamagui, createTokens } from "@tamagui/core";
import { Platform } from "react-native";

/**
 * Primitive values from the Maia Pencil design (`maia-canvas.pen` variables).
 * Themes below map them to semantic roles, which components consume.
 */
const palette = {
  attention50: "#FBF0D8",
  attention300: "#F0C36B",
  attention700: "#9A610F",
  attention900: "#3E3019",
  black: "#000000",
  negative50: "#F8E6E8",
  negative300: "#FF9EAA",
  negative700: "#B43F4A",
  negative900: "#40212B",
  neutral50: "#F7F7F7",
  neutral100: "#F0F0F0",
  neutral150: "#EEEEEE",
  neutral200: "#E6E6E6",
  neutral250: "#DBDBDB",
  neutral300: "#C6C6C6",
  neutral400: "#979797",
  neutral500: "#767676",
  neutral600: "#5C5C5C",
  neutral800: "#383838",
  neutral850: "#292929",
  neutral900: "#202020",
  neutral950: "#171717",
  positive50: "#E5F1E9",
  positive300: "#77D9A7",
  positive700: "#23734D",
  positive900: "#153A2B",
  terminal800: "#111315",
  terminal900: "#0E1012",
  terminalAccent: "#6EE7B7",
  terminalForeground: "#E5E7EB",
  terminalMuted: "#8B949E",
  terminalWarning: "#F5DCA8",
  white: "#FFFFFF",
} as const;

/**
 * Semantic roles. Design-system names: `background` is
 * color-surface-canvas, `card`/`surfaceRaised` color-surface-content,
 * `foreground` color-content-primary, `mutedForeground` color-content-muted,
 * `border` color-border-subtle, `primary` color-action-primary, `accent` the
 * selected state, and `status*` the positive, attention and negative signals.
 * The default material is opaque.
 */
export const lightColors = {
  accent: palette.neutral200,
  accentForeground: palette.neutral950,
  background: palette.neutral50,
  border: "#0000001F",
  card: palette.white,
  cardForeground: palette.neutral950,
  controlQuiet: "transparent",
  destructive: palette.negative700,
  destructiveForeground: palette.white,
  diffAdded: palette.positive50,
  diffAddedForeground: palette.positive700,
  diffRemoved: palette.negative50,
  diffRemovedForeground: palette.negative700,
  disabled: palette.neutral150,
  disabledForeground: palette.neutral500,
  errorForeground: palette.negative700,
  focusRing: palette.neutral950,
  foreground: palette.neutral950,
  hover: palette.neutral100,
  /** Opaque, so a field's boundary keeps 3:1 against every surface. */
  input: palette.neutral500,
  muted: palette.neutral200,
  mutedForeground: palette.neutral600,
  overlayScrim: "rgba(0, 0, 0, 0.32)",
  pressed: palette.neutral250,
  primary: palette.black,
  primaryForeground: palette.white,
  secondary: palette.white,
  secondaryForeground: palette.neutral950,
  shadow: "#0000001A",
  sidebar: palette.neutral50,
  statusNegative: palette.negative50,
  statusNegativeForeground: palette.negative700,
  statusPositive: palette.positive50,
  statusPositiveForeground: palette.positive700,
  statusWarning: palette.attention50,
  statusWarningForeground: palette.attention700,
  surfaceInset: palette.neutral100,
  surfaceRaised: palette.white,
  terminalAccent: palette.terminalAccent,
  terminalBackground: palette.terminal800,
  terminalForeground: palette.terminalForeground,
  terminalMuted: palette.terminalMuted,
  terminalSelection: "rgba(255, 255, 255, 0.06)",
  terminalSeparator: "rgba(255, 255, 255, 0.08)",
  terminalWarning: palette.terminalWarning,
} as const;

export type ColorTokens = Readonly<Record<keyof typeof lightColors, string>>;

/** True-black canvas with neutral gray surfaces; foregrounds invert. */
export const darkColors: ColorTokens = {
  accent: palette.neutral800,
  accentForeground: palette.white,
  background: palette.black,
  border: "#FFFFFF33",
  card: palette.neutral950,
  cardForeground: palette.white,
  controlQuiet: "transparent",
  destructive: palette.negative300,
  destructiveForeground: palette.black,
  diffAdded: palette.positive900,
  diffAddedForeground: palette.positive300,
  diffRemoved: palette.negative900,
  diffRemovedForeground: palette.negative300,
  disabled: palette.neutral900,
  disabledForeground: palette.neutral400,
  errorForeground: palette.negative300,
  focusRing: palette.white,
  foreground: palette.white,
  hover: palette.neutral850,
  input: palette.neutral500,
  muted: palette.neutral800,
  mutedForeground: palette.neutral300,
  overlayScrim: "rgba(0, 0, 0, 0.72)",
  pressed: palette.neutral800,
  primary: palette.white,
  primaryForeground: palette.black,
  secondary: palette.neutral950,
  secondaryForeground: palette.white,
  shadow: "#00000066",
  sidebar: palette.black,
  statusNegative: palette.negative900,
  statusNegativeForeground: palette.negative300,
  statusPositive: palette.positive900,
  statusPositiveForeground: palette.positive300,
  statusWarning: palette.attention900,
  statusWarningForeground: palette.attention300,
  surfaceInset: palette.neutral950,
  surfaceRaised: palette.neutral950,
  terminalAccent: palette.terminalAccent,
  terminalBackground: palette.terminal900,
  terminalForeground: palette.terminalForeground,
  terminalMuted: palette.terminalMuted,
  terminalSelection: "rgba(255, 255, 255, 0.06)",
  terminalSeparator: "rgba(255, 255, 255, 0.08)",
  terminalWarning: palette.terminalWarning,
};

/** The fixed spacing scale: 2 (`space0`), 4, 8, 12, 16, 24, 32, 48 and 64. */
export const space = {
  space0: 2,
  space1: 4,
  space2: 8,
  space3: 12,
  space4: 16,
  space6: 24,
  space8: 32,
  space12: 48,
  space16: 64,
} as const;

/**
 * Control 16, panel (the design's card) 24, window 28 and pill shapes;
 * `label` is the status pill. `panel` avoids the `card` color role, which a
 * `$card` lookup would resolve first.
 */
export const radius = {
  control: 16,
  label: 10,
  none: 0,
  panel: 24,
  pill: 999,
  window: 28,
} as const;

const sansFamily =
  Platform.select({
    android: "sans-serif",
    default:
      "Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    ios: "System",
  }) ?? "sans-serif";
const monoFamily =
  Platform.select({
    android: "monospace",
    default:
      "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    ios: "Menlo",
  }) ?? "monospace";

/**
 * Type roles: meta 12, control 14, body 16, subhead 20, heading 24, title 32
 * and metric 48. `caption`, `bodySmall`, `bodyLarge` and `h4`-`h6` are the
 * older names some surfaces still use.
 */
export const type = {
  body: 16,
  bodyLarge: 18,
  bodySmall: 14,
  caption: 12,
  control: 14,
  h4: 24,
  h5: 20,
  h6: 18,
  heading: 24,
  meta: 12,
  metric: 48,
  mono: monoFamily,
  sans: sansFamily,
  subhead: 20,
  title: 32,
} as const;

export const motion = {
  base: 200,
  fast: 100,
  slow: 300,
} as const;

/**
 * Depth: a contact shadow plus one of three blurs. `d1` lifts a row or
 * control, `d2` a popover, `d3` the command dock and dialogs.
 */
export const elevation = {
  d1: "0px 1px 3px #0000000D, 0px 3px 10px #0000001A",
  d2: "0px 1px 3px #0000000D, 0px 10px 26px -4px #00000024",
  d3: "0px 1px 3px #0000000D, 0px 16px 40px #00000029",
} as const;

/** Glyph sizes: 16 compact, 20 standard and 24 large (the design's emphasis). */
export const icon = {
  compact: 16,
  default: 20,
  large: 24,
  strokeWidth: 2,
} as const;

export const desktopMinWidth = 900;

export const controlSize = {
  compact: 32,
  default: 44,
  dock: 64,
  prominent: 48,
  row: 48,
} as const;

const tokens = createTokens({
  color: palette,
  radius,
  size: {
    commandDock: controlSize.dock,
    controlCompact: controlSize.compact,
    controlDefault: controlSize.default,
    controlProminent: controlSize.prominent,
    paneDropEdge: 56,
    row: controlSize.row,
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

const sizes = {
  body: type.body,
  bodyLarge: type.bodyLarge,
  bodySmall: type.bodySmall,
  caption: type.caption,
  control: type.control,
  h4: type.h4,
  h5: type.h5,
  h6: type.h6,
  heading: type.heading,
  meta: type.meta,
  metric: type.metric,
  subhead: type.subhead,
  title: type.title,
} as const;

/** Line heights follow the 1.2 (display), 1.4 (UI) and 1.5 (body) ratios. */
const bodyFont = createFont({
  family: sansFamily,
  letterSpacing: {
    body: 0,
    bodyLarge: 0,
    bodySmall: 0,
    caption: 0,
    control: 0,
    h4: -0.3,
    h5: -0.2,
    h6: -0.1,
    heading: -0.3,
    meta: 0,
    metric: -0.5,
    subhead: -0.2,
    title: -0.4,
  },
  lineHeight: {
    body: 24,
    bodyLarge: 26,
    bodySmall: 20,
    caption: 17,
    control: 20,
    h4: 29,
    h5: 24,
    h6: 22,
    heading: 29,
    meta: 17,
    metric: 58,
    subhead: 24,
    title: 38,
  },
  size: sizes,
  weight: {
    body: "400",
    bodyLarge: "400",
    bodySmall: "400",
    caption: "500",
    control: "500",
    h4: "600",
    h5: "600",
    h6: "600",
    heading: "600",
    meta: "400",
    metric: "600",
    subhead: "600",
    title: "600",
  },
});

const monoFont = createFont({
  family: monoFamily,
  letterSpacing: { body: 0, meta: 0 },
  lineHeight: { body: 20, meta: 17 },
  size: { body: type.bodySmall, meta: type.meta },
  weight: { body: "400", meta: "400" },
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
