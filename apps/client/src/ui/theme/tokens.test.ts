import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { type ColorTokens, darkColors, lightColors, space } from "./tokens.ts";

// The config imports React Native, so test the RN-free token module it consumes.
const themes: Readonly<Record<"dark" | "light", ColorTokens>> = {
  dark: darkColors,
  light: lightColors,
};

const luminance = (hex: string) => {
  const match = /^#([\dA-F]{2})([\dA-F]{2})([\dA-F]{2})$/iu.exec(hex);
  assert.ok(match, `${hex} is an opaque hex color`);
  const [red, green, blue] = match.slice(1).map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
};

const contrast = (foreground: string, background: string) => {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
};

void test("every role resolves to a color in both themes", () => {
  assert.deepEqual(
    Object.keys(darkColors).toSorted(),
    Object.keys(lightColors).toSorted(),
  );
  const unresolved = Object.entries(themes).flatMap(([themeName, theme]) =>
    Object.entries(theme).flatMap(([role, value]) =>
      typeof value === "string" && value.trim() !== ""
        ? []
        : [`${themeName} ${role}`],
    ),
  );
  assert.deepEqual(unresolved, []);
});

void test("the spacing scale is the shared scale plus Maia's 2 px step", () => {
  assert.deepEqual(Object.values(space), [2, 4, 8, 12, 16, 24, 32, 48, 64]);
});

// Each semantic text role paired with the surface that renders it.
const textPairs = [
  ["foreground", "background"],
  ["foreground", "surfaceRaised"],
  ["foreground", "surfaceInset"],
  ["foreground", "sidebar"],
  ["cardForeground", "card"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "background"],
  ["primaryForeground", "primary"],
  ["secondaryForeground", "secondary"],
  ["accentForeground", "accent"],
  ["destructiveForeground", "destructive"],
  ["errorForeground", "background"],
  ["diffAddedForeground", "diffAdded"],
  ["diffRemovedForeground", "diffRemoved"],
  ["statusPositiveForeground", "statusPositive"],
  ["statusWarningForeground", "statusWarning"],
  ["statusNegativeForeground", "statusNegative"],
  ["statusPositiveForeground", "card"],
  ["statusWarningForeground", "card"],
  ["statusNegativeForeground", "card"],
  ["foreground", "hover"],
  ["foreground", "pressed"],
  ["foreground", "card"],
  ["mutedForeground", "card"],
  ["terminalForeground", "terminalBackground"],
] as const;

void test("semantic text roles meet WCAG AA contrast in both themes", () => {
  const failures = Object.entries(themes).flatMap(([themeName, theme]) =>
    textPairs.flatMap(([foreground, background]) => {
      const ratio = contrast(theme[foreground], theme[background]);
      return ratio >= 4.5
        ? []
        : [`${themeName} ${foreground}/${background} ${ratio.toFixed(2)}:1`];
    }),
  );
  assert.deepEqual(failures, []);
});

// Non-text boundaries a person must see to find a control (WCAG 1.4.11).
const boundaryPairs = [
  ["input", "card"],
  ["input", "background"],
  ["focusRing", "card"],
  ["focusRing", "background"],
] as const;

void test("field boundaries and the focus ring keep 3:1 contrast in both themes", () => {
  const failures = Object.entries(themes).flatMap(([themeName, theme]) =>
    boundaryPairs.flatMap(([boundary, surface]) => {
      const ratio = contrast(theme[boundary], theme[surface]);
      return ratio >= 3
        ? []
        : [`${themeName} ${boundary}/${surface} ${ratio.toFixed(2)}:1`];
    }),
  );
  assert.deepEqual(failures, []);
});

// global.css paints the page before the Tamagui provider mounts, so its
// variables must equal the theme roles they mirror.
const cssRoles = [
  ["--background", "background"],
  ["--foreground", "foreground"],
  ["--ring", "focusRing"],
] as const;

const readCssVariables = (css: string, block: RegExp) => {
  const body = block.exec(css)?.[1];
  assert.ok(body !== undefined, `global.css declares ${String(block)}`);
  return new Map(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/gu)].map(([, name, value]) => [
      name ?? "",
      (value ?? "").trim().toLowerCase(),
    ]),
  );
};

void test("hover, selected and pressed states step away from the canvas in order", () => {
  const failures = Object.entries(themes).flatMap(([themeName, theme]) => {
    const hover = contrast(theme.hover, theme.background);
    const selected = contrast(theme.accent, theme.background);
    const pressed = contrast(theme.pressed, theme.background);
    return hover < selected && selected <= pressed
      ? []
      : [
          `${themeName} hover ${hover.toFixed(2)} selected ${selected.toFixed(2)} pressed ${pressed.toFixed(2)}`,
        ];
  });
  assert.deepEqual(failures, []);
});

void test("global.css mirrors the theme canvas, content and focus roles", async () => {
  const css = await readFile(
    new URL("../../styles/global.css", import.meta.url),
    "utf8",
  );
  const variables = {
    dark: readCssVariables(
      css,
      /@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/u,
    ),
    light: readCssVariables(css, /^:root \{([^}]*)\}/mu),
  };
  const drift = Object.entries(themes).flatMap(([themeName, theme]) =>
    cssRoles.flatMap(([variable, role]) => {
      const actual =
        variables[themeName as keyof typeof variables].get(variable);
      return actual === theme[role].toLowerCase()
        ? []
        : [`${themeName} ${variable} ${actual ?? "missing"} != ${theme[role]}`];
    }),
  );
  assert.deepEqual(drift, []);
});
