import { designTokens, productThemes } from "@vllnt/ui-core";

const { radius, spacing, typography } = designTokens;
const { fontFamily, fontWeight, scale } = typography;

const kebab = (name: string): string =>
  name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

const declarations = (
  entries: Readonly<Record<string, number | string>>,
  prefix: string,
): readonly string[] =>
  Object.entries(entries).map(
    ([name, value]) => `  --${prefix}${kebab(name)}: ${String(value)};`,
  );

const block = (selector: string, lines: readonly string[]): string =>
  `${selector} {\n${lines.join("\n")}\n}`;

const { dark, light } = productThemes.maia.colors;

const shared = [
  ...declarations(spacing.scale, "space-"),
  ...declarations(radius, "radius-"),
  `  --font-sans: ${fontFamily.sans.value};`,
  `  --font-mono: ${fontFamily.mono.value};`,
  `  --font-weight-heading: ${String(fontWeight.heading.value)};`,
  `  --font-weight-label: ${String(fontWeight.label.value)};`,
  `  --font-size-display: ${scale.display.fontSize};`,
  `  --font-size-h5: ${scale.h5.fontSize};`,
  `  --font-size-h6: ${scale.h6.fontSize};`,
  `  --font-size-body: ${scale.body.fontSize};`,
  `  --font-size-body-sm: ${scale.bodySmall.fontSize};`,
  `  --font-size-label: ${scale.label.fontSize};`,
  `  --line-height-body: ${scale.body.lineHeight};`,
  `  --line-height-body-sm: ${scale.bodySmall.lineHeight};`,
];

/**
 * The `@vllnt/ui-core` tokens of the Maia theme as CSS custom properties: the
 * light colors on `:root`, the dark colors for a dark color scheme, and the
 * spacing, radius and type scales. The Maia theme equals the core default
 * and overrides none of them, so the type and radius come from the core
 * tokens. The panel's own CSS reads these and no other value.
 */
export const tokensCss: string = [
  block(":root", [
    "  color-scheme: light dark;",
    ...declarations(light, ""),
    ...shared,
  ]),
  `@media (prefers-color-scheme: dark) {\n${block(
    ":root",
    declarations(dark, ""),
  )}\n}`,
  "",
].join("\n");
