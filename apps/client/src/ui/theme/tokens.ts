import { tamaguiThemes, tamaguiTokens } from "@vllnt/ui-core";

type ThemeMode = "dark" | "light";

/**
 * Maia's role names, each taking its value from the shared VLLNT `maia_<mode>`
 * theme. This function owns the mapping; components keep the role names.
 */
const sharedColors = (mode: ThemeMode) => {
  const theme = tamaguiThemes[`maia_${mode}`];
  return {
    accentForeground: theme.accentForeground,
    background: theme.background,
    border: theme.borderColor,
    card: theme.card,
    cardForeground: theme.cardForeground,
    destructive: theme.destructive,
    destructiveForeground: theme.destructiveForeground,
    diffAdded: theme.diffAdded,
    diffRemoved: theme.diffRemoved,
    errorForeground: theme.destructive,
    focusRing: theme.ring,
    foreground: theme.color,
    // The shared `accent` is the hover-level tint; Maia's `accent` is the stronger selected state.
    hover: theme.accent,
    input: theme.input,
    muted: theme.muted,
    mutedForeground: theme.mutedForeground,
    primary: theme.primary,
    primaryForeground: theme.primaryForeground,
    secondary: theme.secondary,
    secondaryForeground: theme.secondaryForeground,
    statusNegativeForeground: theme.destructive,
    statusPositiveForeground: theme.success,
    statusWarningForeground: theme.warning,
    surfaceRaised: theme.card,
  } as const;
};

/** Generic roles proposed to vllnt/ui; they keep their current values until upstream ships them. */
const pendingUpstream = {
  dark: {
    accent: "#383838",
    controlQuiet: "transparent",
    disabled: "#202020",
    disabledForeground: "#979797",
    overlayScrim: "rgba(0, 0, 0, 0.72)",
    pressed: "#383838",
    shadow: "#00000066",
    sidebar: "#000000",
    statusNegative: "#40212B",
    statusPositive: "#153A2B",
    statusWarning: "#3E3019",
    surfaceInset: "#171717",
  },
  light: {
    accent: "#E6E6E6",
    controlQuiet: "transparent",
    disabled: "#EEEEEE",
    disabledForeground: "#767676",
    overlayScrim: "rgba(0, 0, 0, 0.32)",
    pressed: "#DBDBDB",
    shadow: "#0000001A",
    sidebar: "#F7F7F7",
    statusNegative: "#F8E6E8",
    // Lighter than the old tint so upstream `success` text keeps 4.5:1 on it.
    statusPositive: "#E9F3EC",
    statusWarning: "#FBF0D8",
    surfaceInset: "#F0F0F0",
  },
} as const;

/** Maia-specific roles (the terminal surface and its diff text) that stay in Maia. */
const maia = {
  dark: {
    diffAddedForeground: "#77D9A7",
    diffRemovedForeground: "#FF9EAA",
    terminalAccent: "#6EE7B7",
    terminalBackground: "#0E1012",
    terminalForeground: "#E5E7EB",
    terminalMuted: "#8B949E",
    terminalSelection: "rgba(255, 255, 255, 0.06)",
    terminalSeparator: "rgba(255, 255, 255, 0.08)",
    terminalWarning: "#F5DCA8",
  },
  light: {
    diffAddedForeground: "#23734D",
    diffRemovedForeground: "#B43F4A",
    terminalAccent: "#6EE7B7",
    terminalBackground: "#111315",
    terminalForeground: "#E5E7EB",
    terminalMuted: "#8B949E",
    terminalSelection: "rgba(255, 255, 255, 0.06)",
    terminalSeparator: "rgba(255, 255, 255, 0.08)",
    terminalWarning: "#F5DCA8",
  },
} as const;

const colorsFor = (mode: ThemeMode) => ({
  ...sharedColors(mode),
  ...pendingUpstream[mode],
  ...maia[mode],
});

/**
 * Semantic roles. `background` is the canvas, `card`/`surfaceRaised` the
 * content surface, `foreground` the primary content, `mutedForeground` the
 * secondary content, `border` the subtle boundary, `primary` the action,
 * `accent` the selected state and `status*` the positive, attention and
 * negative signals. The default material is opaque.
 */
export const lightColors = colorsFor("light");

export type ColorTokens = Readonly<Record<keyof typeof lightColors, string>>;

export const darkColors: ColorTokens = colorsFor("dark");

const shared = tamaguiTokens.space;

/** The fixed spacing scale: 2 (`space0`, Maia's), 4, 8, 12, 16, 24, 32, 48 and 64. */
export const space = {
  space0: 2,
  space1: shared["1"],
  space2: shared["2"],
  space3: shared["3"],
  space4: shared["4"],
  space6: shared["6"],
  space8: shared["8"],
  space12: shared["12"],
  space16: shared["16"],
} as const;
