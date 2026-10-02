import assert from "node:assert/strict";
import test from "node:test";

import { executorName, rowTitle } from "./row-title.ts";

const row = {
  executor: "codex-cli",
  projectId: "project_1",
  projectName: "maiaos",
  sessionId: "session_1",
  state: "running",
  turnRunning: true,
  updatedAt: "2026-10-02T10:00:00.000Z",
  workspaceNames: ["Studio"],
} as const;

void test("rows name the Project across Projects and the executor inside one", () => {
  assert.equal(rowTitle(row, false), "maiaos");
  assert.equal(rowTitle(row, true), "Codex");
  assert.equal(executorName("claude-code"), "Claude Code");
  assert.equal(executorName("pi"), "pi");
  assert.equal(executorName(), "Session");
});
