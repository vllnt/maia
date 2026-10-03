import assert from "node:assert/strict";
import test from "node:test";

import {
  codeLabel,
  onNode,
  overviewLabel,
  overviewStatus,
  rowGlyph,
  stateLabel,
  stateTone,
} from "./row-text.ts";

void test("states read as words and color-code only alongside text", () => {
  assert.equal(onNode(), "");
  assert.equal(onNode("vps"), ", on vps");
  assert.equal(stateTone("failed"), "danger");
  assert.equal(stateTone("waiting-approval"), "warning");
  assert.equal(stateTone("idle"), "neutral");
  assert.deepEqual(
    (["waiting-approval", "running", "idle", "stopped"] as const).map(
      stateLabel,
    ),
    ["Needs approval", "Running", "Idle", "Stopped"],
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
  assert.equal(overviewLabel(row, false), "Running: Backend, session_1");
  assert.deepEqual(overviewStatus(row), { label: "Running", tone: "positive" });
  assert.deepEqual(
    overviewStatus({ ...row, health: "idle", turnRunning: false }),
    {
      label: "Idle",
      tone: "neutral",
    },
  );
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
  assert.deepEqual(
    [
      rowGlyph(row),
      rowGlyph(stalled),
      rowGlyph({ state: "failed" }),
      rowGlyph({ state: "idle" }),
      rowGlyph({ state: "stopped" }),
    ],
    ["activity", "circleAlert", "circleAlert", "clock", "circleCheck"],
  );
});
