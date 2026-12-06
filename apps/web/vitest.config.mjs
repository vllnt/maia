export default {
  test: {
    // The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests).
    runner: "./vitest.runner.mjs",
    // The UI package imports `next/link` without the `.js` Node's ESM loader
    // needs, so Vite resolves it, as Next's own bundler does.
    server: { deps: { inline: [/@vllnt\/ui/u] } },
  },
};
