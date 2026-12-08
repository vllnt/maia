import { react } from "@vllnt/eslint-config/react";

import { effectBoundaries } from "../../scripts/eslint/effect-boundaries/index.mjs";
import { projectServiceOnly } from "../../scripts/eslint/project-service/index.mjs";
import { sourceOrganization } from "../../scripts/eslint/source-organization/index.mjs";
import { testQuality } from "../../scripts/eslint/test-quality/index.mjs";

export default [
  {
    ignores: [
      ".artifacts/**",
      "dist/**",
      "eslint.config.mjs",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "vitest.config.mjs",
      "vitest.runner.mjs",
    ],
  },
  ...react,
  sourceOrganization,
  effectBoundaries,
  testQuality,
  projectServiceOnly,
];
