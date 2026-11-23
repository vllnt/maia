import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { tokensCss } from "./tokens.js";

const panelCss = readFileSync(new URL("panel.css", import.meta.url), "utf8");

const features = new URL("../features/", import.meta.url);

/** Each feature area's `features/<area>/<area>.css`: the files the build adds after the panel's. */
const areaCss = readdirSync(features, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => new URL(`${name}/${name}.css`, features))
  .filter((sheet) => existsSync(sheet))
  .map((sheet) => readFileSync(sheet, "utf8"));
const allCss = [panelCss, ...areaCss].join("\n");

const propertiesRead = (css: string) =>
  new Set(
    [...css.matchAll(/var\((--[\w-]+)\)/gu)].map(([, name]) => String(name)),
  );

describe("the panel's styles", () => {
  it("generate the Maia theme tokens from @vllnt/ui-core, light first and dark for a dark scheme", () => {
    expect(tokensCss).toMatch(/:root \{[^}]*--primary: #/u);
    expect(tokensCss).toContain("--space-4: 1rem;");
    expect(tokensCss).toContain("--radius-md: 0.5rem;");
    expect(tokensCss).toContain("@media (prefers-color-scheme: dark)");
  });

  it("declare no color of their own, in the panel or in a feature area", () => {
    expect(allCss).not.toMatch(
      /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/iu,
    );
  });

  it("read only custom properties that the tokens declare, in the panel or in a feature area", () => {
    expect(propertiesRead(panelCss).size).toBeGreaterThan(10);
    const undeclared = [...propertiesRead(allCss)].filter(
      (name) => !tokensCss.includes(`  ${name}:`),
    );
    expect(undeclared).toEqual([]);
  });
});
