import assert from "node:assert/strict";
import test from "node:test";

import type { PortLeaseListResult } from "@maiaos/sdk";

import { formatPortLeaseResult, isPortLeaseResult } from "./format.js";

void test("port text names the leased range when no lease is active", () => {
  const result: PortLeaseListResult = {
    items: [],
    method: "port.lease.list",
    range: { end: 41_999, start: 41_000 },
  };
  const output = { command: result.method, result };
  assert.equal(isPortLeaseResult(output), true);
  assert.equal(isPortLeaseResult({ command: "port.list" }), false);
  assert.equal(
    formatPortLeaseResult(output),
    "No active port leases in 41000-41999.\n",
  );
});
