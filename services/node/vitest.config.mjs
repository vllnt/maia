import { WeightedShardSequencer } from "./scripts/shards/test-shard-sequencer.mjs";

export default {
  test: {
    // The flaky test quarantine (docs/contributing/testing.mdx#flaky-tests).
    runner: "./vitest.runner.mjs",
    sequence: { sequencer: WeightedShardSequencer },
    // Ten times the p99 test (1.55 s of 9,360 on 5 December 2026), the
    // hang-guard rule; 5 s timed out 7 tests of 90 ms to 1.5 s on loaded CI
    // runners in 3 days (docs/contributing/testing.mdx).
    testTimeout: 15_000,
  },
};
