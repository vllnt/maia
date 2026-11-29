import { react } from "@vllnt/eslint-config/react";

import { effectBoundaries } from "../../scripts/eslint/effect-boundaries/index.mjs";
import { projectServiceOnly } from "../../scripts/eslint/project-service/index.mjs";
import { sourceOrganization } from "../../scripts/eslint/source-organization/index.mjs";
import { testQuality } from "../../scripts/eslint/test-quality/index.mjs";

export default [
  {
    ignores: [
      ".expo/**",
      "dist/**",
      "eslint.config.mjs",
      "expo-env.d.ts",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
    ],
  },
  ...react,
  sourceOrganization,
  effectBoundaries,
  testQuality,
  projectServiceOnly,
  {
    rules: {
      // This syntax-only rule mistakes Effect.forEach's callback for Array's thisArg.
      "unicorn/no-array-method-this-argument": "off",
    },
  },
];
