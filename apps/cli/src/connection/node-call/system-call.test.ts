import assert from "node:assert/strict";
import test from "node:test";

import { fixture, toCreate } from "../testing/system.js";

void test("setup reports a stale confirmation and bad input", async () => {
  const stale = fixture({ ["connection.system.preview"]: toCreate });
  assert.notEqual(
    await stale.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.match(stale.errors.join(""), /Stale\./u);
  const bad = fixture({});
  assert.equal(await bad.run(["setup", "--max-sessions", "65"]), 64);
  assert.equal(bad.requests.length, 0);
});
