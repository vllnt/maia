import assert from "node:assert/strict";
import test from "node:test";

import type { Session } from "@maiaos/sdk";

import {
  attentionLabel,
  deriveAttention,
  MAX_ATTENTION_ITEMS,
  type SessionRuntime,
} from "./attention.js";

const session = (
  id: string,
  state: Session["state"],
  updatedAt = "2026-10-02T10:00:00.000Z",
): Session => ({
  createdAt: "2026-10-02T09:00:00.000Z",
  id,
  projectId: "project_one",
  revision: "2",
  schemaVersion: 4,
  state,
  updatedAt,
  workspaceId: "workspace_one",
  workspaceRevision: "1",
});

const stalled: SessionRuntime = {
  activity: { declinedRequests: 0, eventCount: 1, idleMilliseconds: 500_000 },
  health: "stalled",
  runtime: "claude-code",
  runtimeThreadId: "thread_one",
  startedAt: "2026-10-02T09:00:00.000Z",
};

void test("orders Node-reported reasons by urgency, then newest, and drops settled Sessions", () => {
  const items = deriveAttention(
    [
      session("session_idle", "idle"),
      session("session_failed_old", "failed", "2026-10-02T08:00:00.000Z"),
      session("session_failed_new", "failed"),
      session("session_running", "running"),
      session("session_approval", "waiting-approval"),
      session("session_interrupted", "interrupted"),
      session("session_recovering", "recovering"),
    ],
    new Map([["session_running", stalled]]),
  );
  assert.deepEqual(
    items.map((item) => [item.sessionId, attentionLabel(item.reason)]),
    [
      ["session_approval", "Needs approval"],
      ["session_failed_new", "Failed"],
      ["session_failed_old", "Failed"],
      ["session_running", "Stalled"],
      ["session_interrupted", "Interrupted"],
      ["session_recovering", "Recovering"],
    ],
  );
});

void test("the list stays bounded", () => {
  const many = Array.from({ length: MAX_ATTENTION_ITEMS + 10 }, (_, index) =>
    session(`session_${String(index)}`, "failed"),
  );
  assert.equal(deriveAttention(many, new Map()).length, MAX_ATTENTION_ITEMS);
});
