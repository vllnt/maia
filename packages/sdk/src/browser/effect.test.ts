import assert from "node:assert/strict";
import test from "node:test";

import { reach } from "../testing/import-walk.js";

void test("the browser Effect entry, Effect client included, reaches no Node built-in", () => {
  assert.deepEqual(reach(new URL("effect.js", import.meta.url)), []);
});
