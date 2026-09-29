import assert from "node:assert/strict";
import test from "node:test";

import type {
  LocalNodeClient,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/sdk";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import type { CliNodeOperations } from "../local-node/client.js";

import { makeTurnClient } from "./client.js";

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

const scriptedNode = (results: readonly TurnWaitResult[]) => {
  const requests: TurnWaitParameters[] = [];
  const remaining = [...results];
  const client = {
    waitTurns: (parameters: TurnWaitParameters) => {
      requests.push(parameters);
      return Promise.resolve(remaining.shift() ?? running);
    },
  } as unknown as LocalNodeClient;
  const node = {
    runValidatedNodeOperation: async (
      input: unknown,
      schema: {
        readonly safeParse: (value: unknown) => {
          readonly data?: unknown;
          readonly success: boolean;
        };
      },
      operation: (
        nodeClient: LocalNodeClient,
        parameters: unknown,
        options: object,
      ) => Promise<unknown>,
    ) => {
      const parsed = schema.safeParse(input);
      assert.equal(parsed.success, true);
      return { ok: true, value: await operation(client, parsed.data, {}) };
    },
  } as unknown as CliNodeOperations;
  return { node, requests };
};

void test("turn wait repeats bounded Node waits until the turns settle", async () => {
  const { node, requests } = scriptedNode([running, running, settled]);
  const result = await makeTurnClient(node).waitTurns({
    mode: "all",
    timeoutMilliseconds: 60_000,
    turnIds: ["turn_a"],
  });
  assert.deepEqual(result, { ok: true, value: settled });
  assert.deepEqual(
    requests.map((request) => request.waitMilliseconds),
    [4000, 4000, 4000],
  );
});

void test("turn wait stops at its budget and never asks past it", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await makeTurnClient(node).waitTurns({
    mode: "any",
    timeoutMilliseconds: 9000,
    turnIds: ["turn_a", "turn_b"],
  });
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
  const dependencies = {
    waitTurns: (input: unknown) => {
      calls.push(input);
      return Promise.resolve({ ok: true as const, value });
    },
  } as unknown as CliDependencies;
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdout: (text) => output.push(text),
  };
  const code = await makeCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("turn wait maps flags, prints settled turns and exits 74 when unsatisfied", async () => {
  const done = await runCli(["turn", "wait", "turn_a"], settled);
  const timedOut = await runCli(
    ["turn", "wait", "turn_a", "turn_b", "--any", "--timeout", "30"],
    running,
  );
  assert.equal(done.code, 0);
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
});

void test("turn wait rejects bad ids and timeouts before any request", async () => {
  const invalid = [
    ["turn", "wait"],
    ["turn", "wait", "turn_a", "--timeout", "0"],
    ["turn", "wait", "turn_a", "--timeout", "86401"],
    ["turn", "wait", "turn_a", "--timeout", "1.5"],
    [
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
