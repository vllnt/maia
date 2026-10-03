import assert from "node:assert/strict";
import test from "node:test";

import { ago, executorName, rowDetail, rowTitle } from "./row-title.ts";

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

void test("rows say when they changed, in the fewest words", () => {
  const now = Date.parse("2026-10-02T12:00:00.000Z");
  assert.equal(ago("2026-10-02T11:59:30.000Z", now), "now");
  assert.equal(ago("2026-10-02T11:55:00.000Z", now), "5m ago");
  assert.equal(ago("2026-10-02T09:00:00.000Z", now), "3h ago");
  assert.equal(ago("2026-09-29T12:00:00.000Z", now), "3d ago");
  assert.equal(ago("not a time", now), "now");
  const observed = "2026-10-02T12:00:00.000Z";
  const earlier = { ...row, updatedAt: "2026-10-02T10:00:00.000Z" };
  assert.equal(rowDetail(earlier, false, observed), "Codex · 2h ago");
  assert.equal(rowDetail(earlier, true, observed), "2h ago");
  assert.equal(rowDetail(earlier, false), "Codex");
});
