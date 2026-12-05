import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectGuardConfirmResult } from "@maiaos/sdk";

import { formatProjectGuardResult, isProjectGuardResult } from "./format.js";

void test("a confirmed Project guard is one line with its limits, receipt and delivery", () => {
  const at = "2026-10-02T12:00:00.000Z";
  const result: ProjectGuardConfirmResult = {
    commandId: "command_guard",
    delivery: "duplicate",
    expectedRevision: "1",
    guard: {
      approvalGrants: { coordinator: "answer" },
      browserNetwork: "private",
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
    inputDigest: `sha256:${"c".repeat(64)}`,
    method: "project.guard.confirm",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "2",
      commandId: "command_guard",
      createdAt: at,
      eventCursor: "4",
      method: "project.guard.confirm",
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
    "project_01\tsource=project\trevision=2\tmaxDepth=3\tmaxLiveChildren=2\tmaxMessagesPerMinute=30\tmaxLeasesPerSession=16\tapprovalCoordinator=answer\tbrowserNetwork=private\treceipt_02\tduplicate\n",
  );
});
