import assert from "node:assert/strict";
import test from "node:test";

import type { SessionEventsListResult } from "@maiaos/sdk";

import { FORGED, leaksForged } from "../../testing/fixtures/index.js";

import { formatFailure, formatSessionEvents } from "./failure.js";

const event = {
  commandId: "command_01",
  recordedAt: "2026-10-03T10:00:00.000Z",
  schemaVersion: 4,
  sessionId: "session_01",
} as const;

void test("prints a failure's reason and keeps control characters off the terminal", () => {
  assert.equal(formatFailure(), "");
  assert.equal(
    formatFailure({
      code: "connection_failed",
      message: "Codex could not reach\u001B[2J the provider.",
    }),
    "failed: connection_failed: Codex could not reach�[2J the provider.\n",
  );
  assert.equal(
    formatFailure(
      {
        code: "authentication_failed",
        message: "Codex did not confirm it stopped the turn.",
      },
      "outcome-unknown",
    ),
    "outcome-unknown: authentication_failed: Codex did not confirm it stopped the turn.\n",
  );
});

void test("a failure message cannot start a line or leave a bidirectional or tag character", () => {
  const failure = { code: "connection_failed", message: FORGED };
  assert.equal(leaksForged(formatFailure(failure)), false);
  assert.equal(
    formatFailure(failure).split("\n").length,
    2,
    "one line and its terminator",
  );
});

const items: SessionEventsListResult["items"] = [
  {
    ...event,
    eventType: "session.stopped",
    globalCursor: "4",
    payload: {},
    sessionCursor: "2",
  },
  {
    ...event,
    eventType: "session.runtime.failed",
    globalCursor: "5",
    payload: {
      failure: {
        code: "executor_unavailable",
        message: "Codex is not authorized on this node.",
      },
      reason: "activation_failed",
    },
    sessionCursor: "3",
  },
  {
    ...event,
    eventType: "turn.compacted",
    globalCursor: "6",
    payload: {
      tokensAfter: 63_000,
      tokensBefore: 274_000,
      trigger: "auto",
      turnId: "turn_01",
    },
    sessionCursor: "4",
  },
  {
    ...event,
    eventType: "turn.compacted",
    globalCursor: "7",
    payload: { trigger: "manual", turnId: "turn_02" },
    sessionCursor: "5",
  },
];

void test("adds the reason and detail to failure and compaction events only", () => {
  assert.equal(
    formatSessionEvents(items),
    [
      "CURSOR  EVENT                   GLOBAL  REASON             DETAIL",
      "2       session.stopped         4",
      "3       session.runtime.failed  5       activation_failed  executor_unavailable: Codex is not authorized on this node.",
      "4       turn.compacted          6       auto               274000 -> 63000 tokens",
      "5       turn.compacted          7       manual",
      "",
    ].join("\n"),
  );
});
