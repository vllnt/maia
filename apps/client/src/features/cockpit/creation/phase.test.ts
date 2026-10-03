import assert from "node:assert/strict";
import test from "node:test";

import type { CreationOutcome } from "@maiaos/client-core/cockpit";

import {
  outcomeDetail,
  previewTarget,
  shownTask,
  stageTone,
  unfinished,
} from "./phase.ts";

const outcome = (stage: CreationOutcome["stage"]): CreationOutcome => ({
  index: 0,
  receipts: {},
  sent: {},
  stage,
});

const receipt = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: "2026-10-03T12:00:00.000Z",
  eventCursor: "1",
  method: "session.create",
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: "session_1", type: "session" },
  updatedAt: "2026-10-03T12:00:00.000Z",
});

void test("a result line names the refusal, the unconfirmed command and the last receipt", () => {
  assert.equal(outcomeDetail(outcome("pending")), "");
  assert.equal(
    outcomeDetail({
      ...outcome("created"),
      receipts: { create: receipt("command_1") },
    }),
    "receipt receipt_command_1",
  );
  assert.equal(
    outcomeDetail({
      ...outcome("sent"),
      receipts: {
        create: receipt("command_1"),
        send: receipt("command_3"),
        start: receipt("command_2"),
      },
    }),
    "3 receipts, last receipt_command_3",
  );
  assert.equal(
    outcomeDetail({
      ...outcome("unknown"),
      error: {
        _tag: "MaiaError",
        code: "outcome_unknown",
        commandId: "command_3",
        kind: "outcome_unknown",
        operationId: "turn.send",
        retryable: true,
      },
      receipts: { create: receipt("command_1"), start: receipt("command_2") },
    }),
    "turn.send: outcome_unknown · unconfirmed, command command_3; Retry reuses it · 2 receipts, last receipt_command_2",
  );
  assert.equal(
    outcomeDetail({
      ...outcome("refused"),
      error: {
        _tag: "MaiaError",
        code: "saturated",
        commandId: "command_1",
        kind: "refused",
        operationId: "session.create",
        retryable: true,
      },
    }),
    "session.create: saturated",
  );
});

void test("a stage has a tone and unsettled items allow a retry", () => {
  assert.equal(stageTone("unknown"), "warning");
  assert.equal(unfinished([outcome("sent"), outcome("unknown")]), true);
  assert.equal(unfinished([outcome("sent")]), false);
});

void test("a preview names its target and never hides task text silently", () => {
  assert.equal(shownTask("Fix login"), "Fix login");
  assert.match(
    shownTask("x".repeat(3000)),
    /… \(3000 bytes, truncated in this view; the full text is sent\)$/u,
  );
  assert.equal(shownTask(), "(no first message)");
  const lines = previewTarget(
    {
      digest: "0",
      dispatch: "sessions",
      executor: "codex-cli",
      expiresAt: 0,
      items: [],
      previewId: "preview_1",
      projectId: "project_1",
      refusals: [],
      warnings: [],
      workspaceId: "workspace_1",
      workspaceName: "main",
    },
    "Backend",
    () => "10:05:00",
  );
  assert.deepEqual(lines, [
    "Project: Backend",
    "Checkout: main",
    "Agent: Codex",
    "Account: Auto",
    "Worktree: none",
    "Confirm by 10:05:00.",
  ]);
});
