import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectGuardSetResult } from "@maiaos/sdk";

import { formatProjectGuardResult, isProjectGuardResult } from "./format.js";

void test("Project guard text is one line with the source, revision and limits", () => {
  const at = "2026-10-02T12:00:00.000Z";
  const result: ProjectGuardSetResult = {
    commandId: "command_guard",
    delivery: "duplicate",
    expectedRevision: "1",
    guard: {
      limits: {
        maxDepth: 3,
        maxLeasesPerSession: 16,
        maxLiveChildren: 2,
        maxMessagesPerMinute: 30,
      },
      projectId: "project_01",
      revision: "2",
      schemaVersion: "maia.session-guard/v1",
      source: "project",
      updatedAt: at,
    },
    method: "project.guard.set",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "2",
      commandId: "command_guard",
      createdAt: at,
      eventCursor: "4",
      method: "project.guard.set",
      receiptId: "receipt_02",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "project_01", type: "project_guard" },
      updatedAt: at,
    },
  };
  const output = { command: result.method, result };
  assert.equal(isProjectGuardResult(output), true);
  assert.equal(isProjectGuardResult({ command: "project.show" }), false);
  assert.equal(
    formatProjectGuardResult(output),
    "project_01\tsource=project\trevision=2\tmaxDepth=3\tmaxLiveChildren=2\tmaxMessagesPerMinute=30\tmaxLeasesPerSession=16\n",
  );
});
