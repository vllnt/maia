import { createFont, createTamagui, createTokens } from "@tamagui/core";
import { Platform } from "react-native";

import { darkColors, lightColors, space } from "./tokens";

export { type ColorTokens, darkColors, lightColors, space } from "./tokens";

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
