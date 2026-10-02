import assert from "node:assert/strict";
import test from "node:test";

import { checkTestQuality } from "./audit.mjs";

void test("the repository matches its shrink-only test-quality ledger", () => {
  const { findings, summary } = checkTestQuality();
  assert.deepEqual(findings, []);
  assert.match(summary[0] ?? "", /^Test-quality baseline: \d+ entries/u);
});
