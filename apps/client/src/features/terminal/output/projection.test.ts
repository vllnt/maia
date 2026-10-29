import assert from "node:assert/strict";
import test from "node:test";

import type {
  LiveTerminalControllerAcquireResult,
  TerminalEvent,
} from "../client/index.ts";

import {
  acquiredTerminalRevision,
  cursorStateAfterTerminalEventGap,
  findTerminalEventGap,
  hasTerminalReadGap,
  terminalGapRecoveryGuidance,
} from "./projection.ts";

void test("controller acquire advances the next mutation fence from its receipt", () => {
  const acquired = {
    outcome: "acknowledged",
    receipt: { terminalRevision: "42" },
  } as LiveTerminalControllerAcquireResult;
  assert.equal(acquiredTerminalRevision(acquired), "42");
  assert.equal(
    acquiredTerminalRevision({ outcome: "outcome_unknown" } as never),
    undefined,
  );
});

void test("an event gap never becomes an output chunk cursor", () => {
  const event = {
    headCursor: "90",
    oldestAvailableCursor: "75",
    type: "gap",
  } as TerminalEvent;
  const gap = findTerminalEventGap([event]);
  assert.ok(gap !== undefined);
  assert.deepEqual(
    cursorStateAfterTerminalEventGap({
      chunkCursor: "12",
      event: gap,
      eventCursor: "34",
    }),
    {
      chunkCursor: "12",
      eventCursor: "34",
      recovery: "resync-unavailable",
    },
  );
  assert.match(terminalGapRecoveryGuidance, /resync is not active/u);
  assert.match(terminalGapRecoveryGuidance, /maia terminal read/u);
});

void test("a read gap is output loss that needs a resync", () => {
  assert.equal(
    hasTerminalReadGap({
      gap: { oldestAvailableCursor: "7", reason: "cursor_expired" },
    }),
    true,
  );
  assert.equal(hasTerminalReadGap({}), false);
});
