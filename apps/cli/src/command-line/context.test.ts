import assert from "node:assert/strict";
import test from "node:test";

import { LOCAL_NODE } from "./context.js";

void test("the local Node keeps the name that --node and every Node label use", () => {
  assert.equal(LOCAL_NODE, "local");
});
