import assert from "node:assert/strict";
import test from "node:test";

import { advanceRealtimeStatus } from "./realtime-status-history.ts";

void test("a stopped connected session can start a replacement generation", () => {
  const initial = advanceRealtimeStatus(
    { generation: 1, status: "connected" },
    2,
    "disconnected",
  );
  const connecting = advanceRealtimeStatus(initial.snapshot, 2, "connecting");
  const closed = advanceRealtimeStatus(connecting.snapshot, 2, "disconnected");

  assert.equal(initial.closesAttempt, false);
  assert.deepEqual(initial.snapshot, {
    generation: 2,
    status: "disconnected",
  });
  assert.equal(connecting.closesAttempt, false);
  assert.equal(closed.closesAttempt, true);
});

void test("a terminal status closes an attempt in the same generation", () => {
  assert.equal(
    advanceRealtimeStatus({ generation: 4, status: "connecting" }, 4, "error")
      .closesAttempt,
    true,
  );
  assert.equal(
    advanceRealtimeStatus(
      { generation: 4, status: "connected" },
      4,
      "disconnected",
    ).closesAttempt,
    true,
  );
});
