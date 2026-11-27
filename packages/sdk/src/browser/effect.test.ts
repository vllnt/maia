import assert from "node:assert/strict";
import test from "node:test";

import { reach } from "../testing/import-walk.js";

void test("the browser Effect entry, Effect client included, reaches no Node built-in", () => {
  assert.deepEqual(reach(new URL("effect.js", import.meta.url)), []);
});

void test("the import walk finds the built-ins of the Node entry, so an empty answer means something", () => {
  assert.ok(
    reach(new URL("../node/effect.js", import.meta.url)).some((edge) =>
      edge.endsWith("node:fs"),
    ),
  );
});
