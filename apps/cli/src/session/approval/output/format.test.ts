import assert from "node:assert/strict";
import test from "node:test";

import { formatApprovalResult, isApprovalResult } from "./format.js";

const answered = {
  approvalId: "approval_02",
  createdAt: "2026-10-03T12:00:00.000Z",
  executor: "claude-code",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: false,
  kind: "question",
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  requestDigest: `sha256:${"e".repeat(64)}`,
  resolution: {
    actorId: "actor_local_user",
    answer: "SQLite",
    resolvedAt: "2026-10-03T12:01:00.000Z",
  },
  revision: "2",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_02",
  status: "answered",
  summary: "Database\nWhich one?",
  turnId: "turn_02",
  workspaceId: "workspace_02",
} as const;

void test("approval text shows the question, its options and who answered", () => {
  assert.equal(isApprovalResult({ command: "approval.show" }), true);
  assert.equal(isApprovalResult({ command: "port.lease.list" }), false);
  assert.equal(
    formatApprovalResult({
      command: "approval.show",
      result: { approval: answered, method: "approval.show" },
    }),
    "approval_02\tquestion\tanswered\tsession=session_02\tturn=turn_02\texpires=2026-10-03T12:10:00.000Z\n    Database\n    Which one?\n  --option option_1\tPostgres\n  --option option_2\tSQLite\n  by actor_local_user at 2026-10-03T12:01:00.000Z\n",
  );
  assert.equal(
    formatApprovalResult({
      command: "approval.list",
      result: { items: [], method: "approval.list" },
    }),
    "No worker waits on a person.\n",
  );
});
