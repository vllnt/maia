import assert from "node:assert/strict";
import test from "node:test";

import { formatSessionResult } from "./human.js";

const page = {
  headSessionCursor: "5",
  items: [],
  method: "session.events.list",
  sessionId: "session_01",
} as const;

void test("leads the human session events with where pruned history now starts", () => {
  assert.equal(
    formatSessionResult({
      command: "session.events.list",
      result: { ...page, oldestRetainedCursor: "3" },
    }),
    "earlier history pruned; oldest retained cursor 3\nNo events.\n",
  );
  assert.equal(
    formatSessionResult({ command: "session.events.list", result: page }),
    "No events.\n",
  );
});
