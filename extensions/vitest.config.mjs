export default {
  test: {
    coverage: {
      exclude: ["**/*.test.ts"],
      // Every TypeScript file an extension holds, tested or not, at 100% per
      // file (docs/contributing/testing.mdx).
      include: ["*/*/**/*.ts"],
      // Printed to the terminal: a written HTML report adds JavaScript files that the package lint reads.
      reporter: ["text"],
      thresholds: { 100: true, perFile: true },
    },
    // The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests).
    runner: "./vitest.runner.mjs",
  },
};
