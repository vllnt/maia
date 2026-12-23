import { nextjs } from "@vllnt/eslint-config/nextjs";

import { effectBoundaries } from "../../scripts/eslint/effect-boundaries/index.mjs";
import { projectServiceOnly } from "../../scripts/eslint/project-service/index.mjs";
import { sourceOrganization } from "../../scripts/eslint/source-organization/index.mjs";
import { testQuality } from "../../scripts/eslint/test-quality/index.mjs";

import { productCopy } from "./scripts/product-copy/product-copy.ts";
import { specBoundary } from "./scripts/product-copy/spec-boundary.ts";

export default [
  {
    ignores: [
      ".artifacts/**",
      ".next/**",
      ".next-dev/**",
      "eslint.config.mjs",
      "next-env.d.ts",
      "node_modules/**",
      "out/**",
      "playwright-report/**",
      "test-results/**",
      "vitest.config.mjs",
      "vitest.runner.mjs",
    ],
  },
  ...nextjs,
  sourceOrganization,
  effectBoundaries,
  testQuality,
  projectServiceOnly,
  ...productCopy,
  specBoundary,
];
