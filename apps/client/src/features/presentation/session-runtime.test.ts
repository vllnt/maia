import assert from "node:assert/strict";
import test from "node:test";

import { describeSessionRuntime, formatDuration } from "./session-runtime.ts";

void test("formats durations compactly", () => {
  assert.deepEqual([850, 12_400, 184_000, 3_720_000].map(formatDuration), [
    "850ms",
    "12s",
    "3m04s",
    "1h02m",
  ]);
});

void test("describes a working Claude Code runtime from the Node projection", () => {
  assert.deepEqual(
    describeSessionRuntime("running", {
      runtime: {
        activity: {
          declinedRequests: 0,
          eventCount: 54,
          idleMilliseconds: 36,
          lastEventAt: "2026-09-30T00:00:04.000Z",
          lastEventKind: "stream:content_block_delta",
        },
        health: "working",
        process: { cpuTimeMilliseconds: 20, rssBytes: 218_103_808 },
        runtime: "claude-code",
        runtimeThreadId: "887b31e7-0000-4000-8000-000000000000",
        startedAt: "2026-09-30T00:00:00.000Z",
        turn: {
          elapsedMilliseconds: 8000,
          runtimeTurnId: "claude.turn.1",
          startedAt: "2026-09-30T00:00:02.000Z",
          turnId: "turn_one",
        },
      },
      sessionId: "session_one",
    }),
    {
      detail:
        "turn 8s · idle 36ms · 54 records · last stream:content_block_delta · 208 MiB",
      health: { label: "working", tone: "positive" },
      runtime: "Claude Code",
      state: { label: "running", tone: "positive" },
    },
  );
});

void test("never invents a runtime for a Session the Node reports as not live", () => {
  assert.deepEqual(
    describeSessionRuntime("failed", { sessionId: "session_one" }),
    {
      detail: "No live runtime",
      state: { label: "failed", tone: "danger" },
    },
  );
  assert.deepEqual(describeSessionRuntime("stopped"), {
    detail: "No live runtime",
    state: { label: "stopped", tone: "neutral" },
  });
});
