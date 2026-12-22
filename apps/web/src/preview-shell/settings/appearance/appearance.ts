/**
 * The choices of the Appearance section. The theme lives in the theme
 * provider (`dark`, `light` or `system`); this browser stores the density.
 */

export const THEMES = ["dark", "light", "system"] as const;

export type ThemeChoice = (typeof THEMES)[number];

export const DENSITIES = ["comfortable", "compact"] as const;

export type Density = (typeof DENSITIES)[number];

export const DEFAULT_THEME: ThemeChoice = "dark";
export const DEFAULT_DENSITY: Density = "comfortable";

export type Choice<TId extends string> = {
  readonly detail: string;
  readonly id: TId;
  readonly label: string;
};

export const THEME_CHOICES: readonly Choice<ThemeChoice>[] = [
  { detail: "Dark surfaces, the default.", id: "dark", label: "Dark" },
  { detail: "Light surfaces.", id: "light", label: "Light" },
  {
    detail: "Follows the setting of this device.",
    id: "system",
    label: "System",
  },
];

/** The theme a stored or reported value names; the default for anything else. */
export const themeOf = (value?: string): ThemeChoice =>
  THEMES.find((theme) => theme === value) ?? DEFAULT_THEME;

/** The density a stored value names; the default for anything else. */
export const densityOf = (value?: string): Density =>
  DENSITIES.find((density) => density === value) ?? DEFAULT_DENSITY;
