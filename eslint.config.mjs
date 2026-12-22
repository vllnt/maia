import { nodejs } from "@vllnt/eslint-config/nodejs";
import { turbo } from "@vllnt/eslint-config/turbo";

import { effectBoundaries } from "./scripts/eslint/effect-boundaries/index.mjs";
import { projectServiceOnly } from "./scripts/eslint/project-service/index.mjs";
import { sourceOrganization } from "./scripts/eslint/source-organization/index.mjs";
import { testQuality } from "./scripts/eslint/test-quality/index.mjs";

export default [
  {
    ignores: [
      "**/.artifacts/**",
      "**/.cache/**",
      "**/.expo/**",
      "**/.test-dist/**",
      "**/dist/**",
      "**/node_modules/**",
    ],
  },
  ...nodejs,
  ...turbo,
  sourceOrganization,
  effectBoundaries,
  testQuality,
  projectServiceOnly,
  {
    files: ["services/node/src/storage/migrations/v009-v019/v013-v016/v014.ts"],
    rules: {
      // Keep shared historical DDL readable without splitting SQL definitions.
      "max-lines-per-function": "off",
    },
  },
  {
    rules: {
      // This syntax-only rule mistakes Effect.forEach's callback for Array's thisArg.
      "unicorn/no-array-method-this-argument": "off",
    },
  },
];
