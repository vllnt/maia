import assert from "node:assert/strict";
import test from "node:test";

import { SDK_FEATURE_BINDINGS_ARE_VALID } from "./feature-bindings.js";

void test("every protocol registry SDK binding names an operation of its client", () => {
  assert.equal(SDK_FEATURE_BINDINGS_ARE_VALID, true);
});
