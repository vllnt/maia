import assert from "node:assert/strict";
import test from "node:test";

import type { Session } from "@maiaos/sdk";

import {
  attentionLabel,
  deriveAttention,
  MAX_ATTENTION_ITEMS,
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

void test("orders the Node's attention values by urgency, then newest; the rest are absent", () => {
  const items = deriveAttention(
    [
      session("session_idle", "idle"),
      session("session_failed_old", "failed", "2026-10-02T08:00:00.000Z"),
      session("session_failed_new", "failed"),
      session("session_running", "running"),
      session("session_approval", "waiting-approval"),
      session("session_question", "running"),
      session("session_review", "running"),
      session("session_turn", "running"),
    ],
    new Map([
      ["session_approval", "approval_pending"],
      ["session_failed_new", "failed"],
      ["session_failed_old", "failed"],
      ["session_question", "question"],
      ["session_review", "settled_unreviewed"],
      ["session_running", "stalled"],
      ["session_turn", "turn_failed"],
    ]),
  );
  assert.deepEqual(
    items.map((item) => [item.sessionId, attentionLabel(item.reason)]),
    [
      ["session_approval", "Needs approval"],
      ["session_question", "Question"],
      ["session_failed_new", "Failed"],
      ["session_failed_old", "Failed"],
      ["session_turn", "Turn failed"],
      ["session_running", "Stalled"],
      ["session_review", "Review"],
    ],
  );
});

void test("the list stays bounded", () => {
  const many = Array.from({ length: MAX_ATTENTION_ITEMS + 10 }, (_, index) =>
    session(`session_${String(index)}`, "failed"),
  );
  assert.equal(
    deriveAttention(
      many,
      new Map(many.map((item) => [item.id, "failed" as const])),
    ).length,
    MAX_ATTENTION_ITEMS,
  );
});
