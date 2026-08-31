import assert from "node:assert/strict";
import test from "node:test";

import { semanticLabelProps } from "./semantic-accessibility.ts";

void test("semantic labels project to native accessibility and web ARIA", () => {
  const props = semanticLabelProps("Sessions");
  assert.equal(props.accessibilityLabel, "Sessions");
  assert.equal(props["aria-label"], "Sessions");
  assert.deepEqual(Object.keys(props).sort(), [
    "accessibilityLabel",
    "aria-label",
  ]);
});
