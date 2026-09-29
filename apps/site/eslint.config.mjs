import { nextjs } from "@vllnt/eslint-config/nextjs";

import { sourceOrganization } from "../../scripts/eslint/source-organization/index.mjs";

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
];
