import { nextjs } from "@vllnt/eslint-config/nextjs";

import { effectBoundaries } from "../../scripts/eslint/effect-boundaries/index.mjs";
import { sourceOrganization } from "../../scripts/eslint/source-organization/index.mjs";
import { testQuality } from "../../scripts/eslint/test-quality/index.mjs";

export default [
  {
    ignores: [
      ".next/**",
      "dist/**",
      "eslint.config.mjs",
      "next-env.d.ts",
      "node_modules/**",
      "playwright-report/**",
      "postcss.config.mjs",
      "test-results/**",
    ],
  },
  ...nextjs,
  sourceOrganization,
  effectBoundaries,
  testQuality,
];
