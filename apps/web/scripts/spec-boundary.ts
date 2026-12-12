/**
 * The UI spec adapter (`src/spec/`) is the one place that imports
 * json-render and Zod. Every other file renders a spec through the
 * adapter's entry, so the Zod the adapter generates never becomes a second
 * schema system beside Effect Schema.
 */

import type { Linter } from "eslint";

const MESSAGE =
  "json-render and Zod stay inside the UI spec adapter: import readSpec, SpecView or textOf from src/spec instead.";

/** The flat-config block that refuses json-render and Zod outside `src/spec/`. */
export const specBoundary: Linter.Config = {
  files: ["**/*.{cjs,js,jsx,mjs,ts,tsx}"],
  ignores: ["src/spec/**"],
  rules: {
    ["no-restricted-imports"]: [
      "error",
      {
        patterns: [
          { group: ["zod", "zod/*", "@json-render/*"], message: MESSAGE },
        ],
      },
    ],
  },
};
