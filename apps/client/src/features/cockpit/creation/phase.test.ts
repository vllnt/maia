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
  sent: {},
  stage,
});

void test("per-item results show nothing extra or the exact refusal", () => {
  assert.equal(
    outcomeDetail({ ...outcome("sent"), sessionId: "session_1" }),
    "",
  );
  assert.equal(
    outcomeDetail({
      ...outcome("refused"),
      error: {
        _tag: "MaiaError",
        code: "saturated",
        kind: "refused",
        operationId: "session.start",
        retryable: true,
      },
    }),
    "session.start: saturated",
  );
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
