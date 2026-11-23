import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { tokensCss } from "./tokens.js";

const panelCss = readFileSync(new URL("panel.css", import.meta.url), "utf8");

describe("the panel's styles", () => {
  it("generate the Maia theme tokens from @vllnt/ui-core, light first and dark for a dark scheme", () => {
    expect(tokensCss).toMatch(/:root \{[^}]*--primary: #/u);
    expect(tokensCss).toContain("--space-4: 1rem;");
    expect(tokensCss).toContain("--radius-md: 0.5rem;");
    expect(tokensCss).toContain("@media (prefers-color-scheme: dark)");
  });

  it("declare no color of their own", () => {
    expect(panelCss).not.toMatch(
      /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/iu,
    );
  });

  it("read only custom properties that the tokens declare", () => {
    const used = new Set(
      [...panelCss.matchAll(/var\((--[\w-]+)\)/gu)].map(([, name]) => name),
    );
    expect(used.size).toBeGreaterThan(10);
    const undeclared = [...used].filter(
      (name) => !tokensCss.includes(`  ${String(name)}:`),
    );
    expect(undeclared).toEqual([]);
  });
});
