import assert from "node:assert/strict";
import test from "node:test";

import { advanceTerminalOutputCursor } from "./terminal-session-output.ts";

void test("poll cursor advancement requires successful bounded renderer admission", () => {
  const next = { chunk: "9", event: "12" };
  assert.equal(advanceTerminalOutputCursor(next, false), undefined);
  assert.equal(advanceTerminalOutputCursor(next, true), next);
});
