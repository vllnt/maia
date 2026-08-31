import { nextjs } from "@vllnt/eslint-config/nextjs";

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
];
