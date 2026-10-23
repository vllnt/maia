import assert from "node:assert/strict";
import test from "node:test";

import { FORGED, INVISIBLE, leaksForged } from "./forged-text.js";

void test("forged text leaks, invisible characters leak one by one, and the CLI's own tabs and line breaks do not", () => {
  assert.equal(leaksForged(FORGED), true);
  assert.deepEqual(
    Array.from(INVISIBLE, (character) => leaksForged(`a${character}b`)),
    [true, true, true, true],
  );
  assert.equal(leaksForged("NODE\tSTATE\nvps\tready\n"), false);
  assert.equal(leaksForged("note\n  APPROVED by a person\n"), false);
  assert.equal(leaksForged("a\nAPPROVED\tb"), true);
});
