import { configDefaults } from "vitest/config";

import { quarantined } from "../../scripts/lib/test-quarantine.mjs";

export default {
  test: {
    exclude: [...configDefaults.exclude, ...quarantined(import.meta.dirname)],
  },
};
