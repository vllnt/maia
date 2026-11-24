import { configDefaults } from "vitest/config";

import { quarantined } from "../../scripts/lib/test-quarantine.mjs";

export default {
  test: {
    exclude: [...configDefaults.exclude, ...quarantined(import.meta.dirname)],
    // The UI package imports `next/link` without the `.js` Node's ESM loader
    // needs, so Vite resolves it, as Next's own bundler does.
    server: { deps: { inline: [/@vllnt\/ui/u] } },
  },
};
