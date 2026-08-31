import { nodejs } from "@vllnt/eslint-config/nodejs";
import { turbo } from "@vllnt/eslint-config/turbo";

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
];
