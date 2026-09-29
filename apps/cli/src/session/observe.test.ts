import assert from "node:assert/strict";
import test from "node:test";

import type { SessionObserveResult } from "@maiaos/sdk";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

import { formatDuration, formatSessionObservation } from "./observe-output.js";

const observed: SessionObserveResult = {
  items: [
    {
      runtime: {
        activity: {
          declinedRequests: 1,
          eventCount: 42,
          idleMilliseconds: 245_000,
          lastEventAt: "2026-09-29T20:41:03.000Z",
          lastEventKind: "item/started:commandExecution",
        },
        health: "stalled",
        process: { cpuTimeMilliseconds: 1500, rssBytes: 209_715_200 },
        runtime: "codex-cli",
        runtimeThreadId: "thread_01",
        startedAt: "2026-09-29T20:40:00.000Z",
        turn: {
          elapsedMilliseconds: 260_000,
          runtimeTurnId: "codex.turn.1",
          startedAt: "2026-09-29T20:40:48.000Z",
          turnId: "turn_01",
        },
      },
      sessionId: "session_live",
    },
    { sessionId: "session_parked" },
  ],
  method: "session.observe",
  observedAt: "2026-09-29T20:45:08.000Z",
  stallAfterSeconds: 180,
};

const run = async (argv: readonly string[]) => {
  const calls: unknown[] = [];
  const stdout: string[] = [];
  const dependencies = {
    observeSessions: (input: unknown) => {
      calls.push(input);
      return Promise.resolve({ ok: true as const, value: observed });
    },
  } as unknown as CliDependencies;
  const io: CliIo = {
    stderr: (text) => stdout.push(text),
    stdout: (text) => stdout.push(text),
  };
  const code = await makeCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: stdout.join("") };
};

void test("session observe sends every live Session or the named ids", async () => {
  const all = await run(["session", "observe"]);
  const named = await run([
    "--json",
    "session",
    "observe",
    "session_live",
    "session_parked",
    "--stall-after",
    "60",
  ]);
  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [{}]);
  assert.deepEqual(named.calls, [
    { sessionIds: ["session_live", "session_parked"], stallAfterSeconds: 60 },
  ]);
  assert.deepEqual(JSON.parse(named.output), {
    ok: true,
    result: { command: "session.observe", result: observed },
  });
});

void test("session observe rejects a stall window outside its bounds before any request", async () => {
  const invalid = ["9", "86401", "1.5", "abc", "0"];
  const results = await Promise.all(
    invalid.map((value) => run(["session", "observe", "--stall-after", value])),
  );
  assert.deepEqual(
    results.map((result) => [result.code === 0, result.calls.length]),
    invalid.map(() => [false, 0]),
  );
});

void test("session observe prints one scannable line per Session", () => {
  assert.equal(
    formatSessionObservation(observed),
    [
      "observed 2026-09-29T20:45:08.000Z\tstall-after=180s",
      "session_live\tcodex-cli\tstalled\tturn=turn_01\telapsed=4m20s\tidle=4m05s\tevents=42\tlast=item/started:commandExecution\tdeclined=1\tcpu=1s\trss=200MiB\tprocs=n/a",
      "session_parked\tnot-live",
      "",
    ].join("\n"),
  );
  assert.equal(
    formatSessionObservation({ ...observed, items: [] }).split("\n")[1],
    "No live sessions.",
  );
  assert.deepEqual([850, 12_400, 184_000, 3_720_000].map(formatDuration), [
    "850ms",
    "12s",
    "3m04s",
    "1h02m",
  ]);
});
