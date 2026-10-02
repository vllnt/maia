import assert from "node:assert/strict";
import test from "node:test";

import { rowDetail, stateTone } from "./row-text.ts";

void test("rows name the exact Session and color-code only alongside text", () => {
  assert.equal(
    rowDetail({
      executor: "codex-cli",
      health: "working",
      projectId: "project_1",
      projectName: "Backend",
      sessionId: "session_1",
      state: "running",
      turnRunning: true,
      updatedAt: "2026-10-02T10:00:00.000Z",
      workspaceNames: ["Company A"],
    }),
    "session_1 · Company A · codex-cli · working",
  );
  assert.equal(stateTone("failed"), "danger");
  assert.equal(stateTone("waiting-approval"), "warning");
  assert.equal(stateTone("idle"), "neutral");
});
