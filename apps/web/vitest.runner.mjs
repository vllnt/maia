import { TestRunner } from "vitest";

import { withQuarantine } from "../../scripts/lib/testing/test-quarantine.mjs";

/** Vitest's runner with the flaky test quarantine (docs/contributing/testing.mdx#flaky-tests). */
export default withQuarantine(TestRunner);
