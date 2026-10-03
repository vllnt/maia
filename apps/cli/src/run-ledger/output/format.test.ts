import assert from "node:assert/strict";
import test from "node:test";

import type { RunLedgerListResult } from "@maiaos/sdk";

import { formatRunLedgerResult, isRunLedgerResult } from "./format.js";

void test("Run ledger text lists each Run with its non-zero Task counts and the next cursor", () => {
  const result: RunLedgerListResult = {
    items: [
      {
        createdAt: "2026-10-02T12:00:00.000Z",
        id: "run_01",
        schemaVersion: "maia.run-ledger/v1",
        state: "blocked",
        taskCounts: {
          active: 0,
          blocked: 2,
          ready: 0,
          stopped: 1,
          succeeded: 3,
        },
        workspaceId: "workspace_01",
      },
    ],
    method: "run.ledger.list",
    nextCursor: "7",
  };
  const output = { command: result.method, result };
  assert.equal(isRunLedgerResult(output), true);
  assert.equal(isRunLedgerResult({ command: "run.list" }), false);
  assert.equal(
    formatRunLedgerResult(output),
    "RUN     STATE    TASKS\nrun_01  blocked  blocked=2 stopped=1 succeeded=3\nnext: --after 7\n",
  );
});
