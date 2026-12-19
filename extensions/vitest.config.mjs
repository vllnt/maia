export default {
  test: {
    coverage: {
      exclude: ["**/*.test.ts"],
      // Every TypeScript file an extension holds, tested or not, at 100% per
      // file (docs/contributing/testing.mdx).
      include: ["*/*/**/*.ts"],
      thresholds: { 100: true, perFile: true },
    },
    // The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests).
    runner: "./vitest.runner.mjs",
  },
};
