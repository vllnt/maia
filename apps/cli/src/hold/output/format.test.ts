import assert from "node:assert/strict";
import test from "node:test";

import type { HoldListResult } from "@maiaos/sdk";

import { formatHoldResult, isHoldResult } from "./format.js";

const at = "2026-10-01T00:00:00.000Z";
const holdId = `hold_${"a".repeat(32)}`;

void test("hold text names exact targets and blanks control bytes in the reason", () => {
  const result: HoldListResult = {
    items: [
      {
        createdAt: at,
        id: holdId,
        reason: "Credential\u0007leak",
        revision: "1",
        running: "stop",
        schemaVersion: "maia.hold/v1",
        state: "active",
        targets: [{ id: "project_01", kind: "project" }],
        updatedAt: at,
      },
    ],
    method: "hold.list",
  };
  const output = { command: result.method, result };
  assert.equal(isHoldResult(output), true);
  assert.equal(isHoldResult({ command: "port.lease.list" }), false);
  assert.equal(
    formatHoldResult(output),
    `HOLD${" ".repeat(35)}STATE   RUNNING  TARGETS             REASON\n${holdId}  active  stop     project:project_01  Credential�leak\n`,
  );
});

void test("a hold list the Node continues ends with the next page", () => {
  const result: HoldListResult = {
    items: [],
    method: "hold.list",
    nextCursor: "20",
  };
  assert.match(
    formatHoldResult({ command: result.method, result }),
    /\nnext: --after 20\n$/u,
  );
});
