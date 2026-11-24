import { configDefaults } from "vitest/config";

import { quarantined } from "../../scripts/lib/test-quarantine.mjs";

import { WeightedShardSequencer } from "./scripts/test-shard-sequencer.mjs";

export default {
  test: {
    exclude: [...configDefaults.exclude, ...quarantined(import.meta.dirname)],
    sequence: { sequencer: WeightedShardSequencer },
  },
};
