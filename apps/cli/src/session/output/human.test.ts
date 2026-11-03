import assert from "node:assert/strict";
import test from "node:test";

import { formatSessionResult, formatSessionShow } from "./human.js";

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

void test("shows a Session's labels and last change in the human session show", () => {
  const session = {
    id: "session_01",
    revision: "3",
    state: "idle",
    updatedAt: "2026-08-10T08:00:00.000Z",
    workspaceId: "workspace_01",
  } as const;
  const text = formatSessionShow({
    session: { ...session, labels: { lane: "e1", owner: "ci-bot" } },
  } as never);
  assert.match(text, /labels: +lane=e1,owner=ci-bot\n/u);
  assert.match(text, /updated: +2026-08-10T08:00:00\.000Z\n/u);
  assert.doesNotMatch(formatSessionShow({ session } as never), /labels/u);
});
