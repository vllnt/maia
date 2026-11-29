import assert from "node:assert/strict";
import test from "node:test";

import { launchArguments } from "./launch.js";

void test("launches the start form every maia-node release accepts, with the profile when one is named", () => {
  assert.deepEqual(launchArguments(), ["--desktop"]);
  assert.deepEqual(launchArguments("work"), ["--desktop", "--profile", "work"]);
});
