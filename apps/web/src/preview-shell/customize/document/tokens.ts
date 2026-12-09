import {
  type ClientConfig,
  DEFAULT_HUES,
  type Hue,
  STATUS_KEYS,
  type StatusKey,
} from "./schema";

/**
 * A document's theme as CSS variables, from fixed tables. This is the one
 * place a theme meets CSS: the document holds names, the tables hold every
 * value, so no string a person or a model wrote ever reaches a style sheet.
 */

/**
 * Each hue as `L C H` on the light canvas and on the dark one. Every value
 * reads at 4.5:1 or better on its canvas (white, black); the test checks it.
 */
export const HUE_VALUES: Readonly<
  Record<Hue, { readonly dark: string; readonly light: string }>
> = {
  amber: { dark: "0.795 0.162 86.05", light: "0.554 0.135 66.44" },
  blue: { dark: "0.623 0.188 259.81", light: "0.546 0.215 262.88" },
  green: { dark: "0.723 0.219 149.58", light: "0.527 0.137 150.07" },
  grey: { dark: "0.715 0 0", light: "0.51 0 0" },
  orange: { dark: "0.705 0.187 47.6", light: "0.553 0.17 38.4" },
  pink: { dark: "0.718 0.202 349.76", light: "0.525 0.2 3.96" },
  red: { dark: "0.637 0.208 25.33", light: "0.577 0.215 27.33" },
  teal: { dark: "0.704 0.14 182.5", light: "0.511 0.096 186.39" },
  violet: { dark: "0.702 0.183 293.54", light: "0.541 0.247 293.01" },
};

/** The shell's variable for each status colour. */
const STATUS_VARIABLES: Readonly<Record<StatusKey, string>> = {
  done: "--status-done",
  failed: "--status-failed",
  needsYou: "--status-needs-you",
  running: "--status-ring",
  unread: "--status-unread",
};

type Variables = Readonly<Record<string, string>>;

/** Compact rows: the rail's and the Session list's row heights, a notch down. */
const COMPACT: Variables = {
  ["--shell-rail-project-h"]: "1.75rem",
  ["--shell-rail-session-h"]: "1.375rem",
  ["--shell-row-h"]: "1.75rem",
  ["--shell-thread-row-h"]: "2.875rem",
};

const RADIUS: Readonly<Record<ClientConfig["theme"]["radius"], Variables>> = {
  round: {
    ["--radius"]: "0.75rem",
    ["--radius-control"]: "0.5rem",
    ["--radius-surface"]: "0.75rem",
  },
  soft: {},
  square: {
    ["--radius"]: "0",
    ["--radius-control"]: "0",
    ["--radius-surface"]: "0",
  },
};

const SANS: Variables = {
  ["--shell-font-sans"]:
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
};

/** The variables a theme sets: the same in both modes, and the status colours per mode. */
export const variablesOf = ({
  theme,
}: ClientConfig): {
  readonly dark: Variables;
  readonly light: Variables;
  readonly shared: Variables;
} => {
  const changed = STATUS_KEYS.flatMap((status) => {
    const hue = theme.status[status];
    return hue === undefined || hue === DEFAULT_HUES[status]
      ? []
      : [[STATUS_VARIABLES[status], HUE_VALUES[hue]] as const];
  });
  return {
    dark: Object.fromEntries(changed.map(([name, { dark }]) => [name, dark])),
    light: Object.fromEntries(
      changed.map(([name, { light }]) => [name, light]),
    ),
    shared: {
      ...(theme.density === "compact" ? COMPACT : {}),
      ...RADIUS[theme.radius],
      ...(theme.font === "sans" ? SANS : {}),
    },
  };
};

const ruleOf = (selector: string, variables: Variables): string => {
  const lines = Object.entries(variables).map(
    ([name, value]) => `${name}:${value};`,
  );
  return lines.length === 0 ? "" : `${selector}{${lines.join("")}}`;
};

/**
 * The style sheet a document's theme needs, empty for the default. The
 * selectors outrank the app's own `:root` and `.dark` rules, so the sheet
 * wins wherever it loads.
 */
export const cssOf = (config: ClientConfig): string => {
  const { dark, light, shared } = variablesOf(config);
  return [
    ruleOf(":root:root", { ...shared, ...light }),
    ruleOf(":root:root.dark", dark),
  ].join("");
};
