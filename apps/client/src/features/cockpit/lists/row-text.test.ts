import assert from "node:assert/strict";
import test from "node:test";

import {
  codeLabel,
  onNode,
  overviewLabel,
  overviewStatus,
  rowDetail,
  stateGlyph,
  stateLabel,
  stateTone,
} from "./row-text.ts";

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
  assert.equal(
    rowDetail({
      node: "vps",
      projectId: "project_1",
      projectName: "Backend",
      sessionId: "session_1",
      state: "idle",
      turnRunning: false,
      updatedAt: "2026-10-02T10:00:00.000Z",
      workspaceNames: [],
    }),
    "vps · session_1",
  );
  assert.equal(onNode(), "");
  assert.equal(onNode("vps"), ", on vps");
  assert.equal(stateTone("failed"), "danger");
  assert.equal(stateTone("waiting-approval"), "warning");
  assert.equal(stateTone("idle"), "neutral");
  assert.deepEqual(
    (["waiting-approval", "running", "idle", "stopped"] as const).map(
      (state) => [stateLabel(state), stateGlyph(state)],
    ),
    [
      ["Needs approval", "circleAlert"],
      ["Running", "activity"],
      ["Idle", "clock"],
      ["Stopped", "circleStop"],
    ],
  );
});

void test("overview rows speak in the triage lists' words and label every code", () => {
  const row = {
    projectId: "project_1",
    projectName: "Backend",
    sessionId: "session_1",
    state: "running",
    turnRunning: true,
    updatedAt: "2026-10-02T10:00:00.000Z",
    workspaceNames: [],
  } as const;
  assert.equal(overviewLabel(row, false), "running: Backend, session_1");
  assert.deepEqual(overviewStatus(row), { label: "Running", tone: "positive" });
  const stalled = { ...row, reason: "stalled" } as const;
  assert.equal(
    overviewLabel(stalled, true),
    "Stalled: Backend, session_1, selected",
  );
  assert.deepEqual(overviewStatus(stalled), {
    label: "Stalled",
    tone: "warning",
  });
  assert.equal(codeLabel("outcome-unknown"), "Outcome unknown");
});
