import assert from "node:assert/strict";
import test from "node:test";

import type { TurnWaitParameters, TurnWaitResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliIo } from "../../index.js";
import { makeCliNodeOperations } from "../../local-node/index.js";
import { makeTestCli, runWithCliServices } from "../../testing/cli.js";
import { INVISIBLE } from "../../testing/fixtures/index.js";
import {
  absentNodeConnector,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

import { makeTurnClient } from "./client.js";
import { formatTurnShow } from "./output.js";

const running: TurnWaitResult = {
  method: "turn.wait",
  satisfied: false,
  turns: [
    {
      id: "turn_a",
      revision: "2",
      sessionId: "session_a",
      state: "running",
      updatedAt: "2026-09-30T08:00:00.000Z",
    },
  ],
};

const settled: TurnWaitResult = {
  method: "turn.wait",
  satisfied: true,
  turns: [
    {
      failureReason: "runtime_exited",
      id: "turn_a",
      revision: "3",
      sessionId: "session_a",
      state: "outcome-unknown",
      updatedAt: "2026-09-30T08:00:05.000Z",
    },
  ],
};

/** The production Node operations over the real SDK client and a scripted Node. */
const scriptedNode = (results: readonly TurnWaitResult[]) => {
  const requests: TurnWaitParameters[] = [];
  const remaining = [...results];
  const transport = scriptedTransport((payload) => {
    const request = payload as { readonly parameters: TurnWaitParameters };
    requests.push(request.parameters);
    return { ok: true, result: remaining.shift() ?? running };
  });
  const node = makeCliNodeOperations({
    connector: scriptedConnector(scriptedConnection(transport)),
    discoveryOptions: {},
  });
  return { node, requests };
};

void test("turn wait repeats bounded Node waits until the turns settle", async () => {
  const { node, requests } = scriptedNode([running, running, settled]);
  const result = await runWithCliServices(
    makeTurnClient(node).waitTurns({
      mode: "all",
      timeoutMilliseconds: 60_000,
      turnIds: ["turn_a"],
    }),
  );
  assert.deepEqual(result, { ok: true, value: settled });
  assert.deepEqual(
    requests.map((request) => request.waitMilliseconds),
    [4000, 4000, 4000],
  );
});

void test("turn wait stops at its budget and never asks past it", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeTurnClient(node).waitTurns({
      mode: "any",
      timeoutMilliseconds: 9000,
      turnIds: ["turn_a", "turn_b"],
    }),
  );
  assert.deepEqual(result, { ok: true, value: running });
  assert.deepEqual(
    requests.map((request) => [request.mode, request.waitMilliseconds]),
    [
      ["any", 4000],
      ["any", 4000],
      ["any", 1000],
    ],
  );
});

const runCli = async (argv: readonly string[], value: TurnWaitResult) => {
  const calls: unknown[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    waitTurns: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return { ok: true as const, value };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("turn wait maps flags, prints settled turns and exits non-zero unless every turn completed", async () => {
  const done = await runCli(["session", "turn", "wait", "turn_a"], settled);
  const timedOut = await runCli(
    [
      "session",
      "turn",
      "wait",
      "turn_a",
      "turn_b",
      "--any",
      "--timeout",
      "30s",
    ],
    running,
  );
  assert.equal(done.code, 76);
  assert.deepEqual(done.calls, [
    { mode: "all", timeoutMilliseconds: 600_000, turnIds: ["turn_a"] },
  ]);
  assert.equal(
    done.output,
    "turn_a\toutcome-unknown\t3\tsession_a\truntime_exited\n",
  );
  assert.equal(timedOut.code, 74);
  assert.deepEqual(timedOut.calls, [
    { mode: "any", timeoutMilliseconds: 30_000, turnIds: ["turn_a", "turn_b"] },
  ]);
  const [turn] = settled.turns;
  const withState = (state: "completed" | "failed"): TurnWaitResult => ({
    ...settled,
    turns: [{ ...turn, state } as TurnWaitResult["turns"][number]],
  });
  const failed = await runCli(
    ["session", "turn", "wait", "turn_a"],
    withState("failed"),
  );
  assert.equal(failed.code, 70);
  const minutes = await runCli(
    ["session", "turn", "wait", "turn_a", "--timeout", "10m"],
    withState("completed"),
  );
  assert.deepEqual(minutes.calls, [
    { mode: "all", timeoutMilliseconds: 600_000, turnIds: ["turn_a"] },
  ]);
  assert.equal(minutes.code, 0);
});

void test("turn wait rejects bad ids and timeouts before any request", async () => {
  const invalid = [
    ["session", "turn", "wait"],
    ["session", "turn", "wait", "turn_a", "--timeout", "0s"],
    ["session", "turn", "wait", "turn_a", "--timeout", "86401s"],
    ["session", "turn", "wait", "turn_a", "--timeout", "1.5"],
    [
      "session",
      "turn",
      "wait",
      ...Array.from({ length: 17 }, (_, index) => `turn_${String(index)}`),
    ],
  ];
  const results = await Promise.all(
    invalid.map((argv) => runCli(argv, settled)),
  );
  assert.deepEqual(
    results.map((result) => [result.code, result.calls.length]),
    invalid.map(() => [64, 0]),
  );
});

void test("turn show prints a turn's tokens with its model calls, when counted", () => {
  const tokenUsage = {
    cachedInputTokens: 40,
    inputTokens: 240,
    outputTokens: 10,
    reasoningOutputTokens: 2,
    totalTokens: 250,
  };
  const show = (usage: typeof tokenUsage & { modelCallCount?: number }) =>
    formatTurnShow({
      command: "turn.show",
      result: {
        contentIncluded: false,
        method: "turn.show",
        turn: {
          id: "turn_a",
          inputBytes: 4,
          responseBytes: 4,
          revision: "4",
          sessionId: "session_a",
          sessionRevision: "7",
          state: "completed",
          tokenUsage: usage,
        },
      },
    });
  assert.equal(
    show({ ...tokenUsage, modelCallCount: 2 }),
    "turn_a\tcompleted\t4\tsession_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250, model calls 2\n",
  );
  assert.equal(
    show(tokenUsage),
    "turn_a\tcompleted\t4\tsession_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250\n",
  );
});

void test("turn show keeps the lines of its text and replaces invisible controls", () => {
  const at = "2026-09-30T08:00:00.000Z";
  assert.equal(
    formatTurnShow({
      command: "turn.show",
      result: {
        contentIncluded: true,
        method: "turn.show",
        turn: {
          createdAt: at,
          id: "turn_a",
          input: { text: `a${INVISIBLE}b\tc\nd`, type: "text" },
          revision: "1",
          schemaVersion: 1,
          sessionId: "session_a",
          sessionRevision: "4",
          state: "queued",
          updatedAt: at,
        },
      },
    }),
    "turn_a\tqueued\t1\tsession_a\ninput:\na����b\tc\nd\n",
  );
});
