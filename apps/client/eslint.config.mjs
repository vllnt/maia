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
  {
    rules: {
      // This syntax-only rule mistakes Effect.forEach's callback for Array's thisArg.
      "unicorn/no-array-method-this-argument": "off",
    },
  },
];
