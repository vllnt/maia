import assert from "node:assert/strict";
import test from "node:test";

import { isPlanted, sentinelPlanted, sentinelRuns } from "./index.js";

void test(sentinelRuns, () => {
  assert.match(import.meta.url, /\/test\/index\.test\.js$/u);
});

void test(sentinelPlanted, { skip: !isPlanted() }, () => {
  assert.equal(isPlanted(), false);
});
