import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const appRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The utilities Tailwind makes from the app's content, the CSS `next dev` and
 * `next build` put in front of `app/theme.css`. With no input file the CLI
 * reads the three `@tailwind` layers and writes the CSS to stdout.
 */
const generatedCss = (): string =>
  execFileSync(
    "node_modules/.bin/tailwindcss",
    ["--config", "config/tailwind.config.ts"],
    { cwd: appRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );

describe("the Tailwind content", () => {
  it("makes no rule that ends the sheet early", () => {
    // A test's escaped regex once read as a class and became
    // `@container\(min-width:900px\)\undefined {`, an at-rule that never
    // closes: the browser dropped every rule after it, the whole theme.
    expect(generatedCss()).not.toMatch(/undefined\s*\{/u);
  }, 60_000);
});
