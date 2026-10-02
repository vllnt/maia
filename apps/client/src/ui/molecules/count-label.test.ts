import assert from "node:assert/strict";
import test from "node:test";

import { formatCount, sectionLink } from "./count-label.ts";

void test("group counts read as people write them and the All link names its group", () => {
  assert.equal(formatCount(1284), "1,284");
  assert.equal(formatCount(0), "0");
  assert.deepEqual(sectionLink("Needs attention", 12), {
    label: "Show all 12 in Needs attention",
    text: "All 12 ›",
  });
});
