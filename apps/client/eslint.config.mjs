import { react } from "@vllnt/eslint-config/react";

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
];
