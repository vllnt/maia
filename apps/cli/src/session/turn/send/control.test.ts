import assert from "node:assert/strict";
import test from "node:test";

import type { TurnCancelResult, TurnQueuePromoteResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliIo } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { formatTurnQueue } from "../output/index.js";
import {
  cancelled,
  edited,
  promoted,
  queue,
  runningTurn,
} from "../testing/queue.js";

const runQueueCli = async (
  argv: readonly string[],
  cancelAnswer: TurnCancelResult = cancelled,
  promoteAnswer: TurnQueuePromoteResult = promoted,
) => {
  const calls: unknown[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    cancelTurn: (input) =>
      Effect.sync(() => {
        calls.push(["cancel", input]);
        return { ok: true as const, value: cancelAnswer };
      }),
    editQueuedTurn: (input) =>
      Effect.sync(() => {
        calls.push(["edit", input]);
        return { ok: true as const, value: edited };
      }),
    listTurnQueue: (sessionId) =>
      Effect.sync(() => {
        calls.push(["queue", sessionId]);
        return { ok: true as const, value: queue };
      }),
    promoteQueuedTurn: (input) =>
      Effect.sync(() => {
        calls.push(["promote", input]);
        return { ok: true as const, value: promoteAnswer };
      }),
  });
  const io: CliIo = {
    stderr: (text) => output.push(text),
    stdin: () => Effect.succeed("Run the fast tests"),
    stdout: (text) => output.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { calls, code, output: output.join("") };
};

void test("turn queue prints the running turn, then each queued turn in dispatch order, as a table", async () => {
  const text = await runQueueCli(["session", "turn", "queue", "session_1"]);
  assert.equal(text.code, 0);
  assert.deepEqual(text.calls, [["queue", "session_1"]]);
  assert.equal(
    text.output,
    "POSITION  STATE    TURN    REVISION  INPUT\n-         running  turn_1  3\n1         queued   turn_2  1         Run the tests\n2         queued   turn_3  1         Then summarize it�[2J�\n",
  );
  assert.equal(
    formatTurnQueue({
      command: "turn.queue.list",
      result: { method: "turn.queue.list", queue: [], sessionId: "session_1" },
    }),
    "no running or queued turn\n",
  );
  const json = await runQueueCli([
    "--json",
    "session",
    "turn",
    "queue",
    "session_1",
  ]);
  assert.deepEqual(JSON.parse(json.output).result.result, queue);
});

void test("turn cancel maps the turn's own revision and prints the ended turn", async () => {
  const run = await runQueueCli([
    "session",
    "turn",
    "cancel",
    "turn_2",
    "--expected-turn-revision",
    "1",
    "--command-id",
    "cancel-2",
  ]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [
    [
      "cancel",
      { commandId: "cancel-2", expectedRevision: "1", turnId: "turn_2" },
    ],
  ]);
  assert.equal(
    run.output,
    "turn:     turn_2\noutcome:  cancelled\nstate:    failed\nrevision: 3\n",
  );
});

void test("turn cancel names a turn that started first as already dispatched and still running", async () => {
  const argv = [
    "session",
    "turn",
    "cancel",
    "turn_2",
    "--expected-turn-revision",
    "1",
    "--command-id",
    "cancel-2",
  ];
  const lost: TurnCancelResult = {
    ...cancelled,
    outcome: "already_dispatched",
    turn: { ...runningTurn, id: "turn_2" },
  };
  const text = await runQueueCli(argv, lost);
  assert.equal(text.code, 0);
  assert.equal(
    text.output,
    "turn:     turn_2\noutcome:  already_dispatched\nstate:    running\nrevision: 3\n",
  );
  const json = await runQueueCli(["--json", ...argv], lost);
  assert.deepEqual(
    [
      JSON.parse(json.output).result.result.outcome,
      JSON.parse(json.output).result.result.state,
    ],
    ["already_dispatched", "running"],
  );
});

const queueGroup = (...rest: readonly string[]) => [
  "session",
  "turn",
  "queue",
  ...rest,
];
const atRevision = ["turn_2", "--expected-turn-revision", "1"] as const;

void test("turn queue list and turn queue cancel run the operations of turn queue and turn cancel", async () => {
  const list = await runQueueCli(queueGroup("list", "--session", "session_1"));
  const plain = await runQueueCli(queueGroup("session_1"));
  assert.deepEqual(list.calls, [["queue", "session_1"]]);
  assert.deepEqual([list.code, list.output], [plain.code, plain.output]);
  const json = await runQueueCli([
    "--json",
    ...queueGroup("list", "--session", "session_1"),
  ]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "turn.queue.list",
    result: queue,
  });
  const cancelArguments = [...atRevision, "--command-id", "cancel-2"];
  const cancel = await runQueueCli(queueGroup("cancel", ...cancelArguments));
  const direct = await runQueueCli([
    "session",
    "turn",
    "cancel",
    ...cancelArguments,
  ]);
  assert.deepEqual(cancel.calls, direct.calls);
  assert.deepEqual([cancel.code, cancel.output], [direct.code, direct.output]);
});

void test("turn queue promote maps the turn's own revision and reports how it reached the running turn", async () => {
  const argv = queueGroup(
    "promote",
    ...atRevision,
    "--command-id",
    "promote-2",
  );
  const text = await runQueueCli(argv);
  assert.equal(text.code, 0);
  assert.deepEqual(text.calls, [
    [
      "promote",
      { commandId: "promote-2", expectedRevision: "1", turnId: "turn_2" },
    ],
  ]);
  assert.equal(
    text.output,
    "turn:     turn_2\noutcome:  promoted\nstate:    queued\nrevision: 2\npath:     interrupt-restart\nsource:   turn_1\n",
  );
  const json = await runQueueCli(["--json", ...argv]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "turn.queue.promote",
    result: {
      delivery: "new",
      outcome: "promoted",
      path: "interrupt-restart",
      receipt: promoted.receipt,
      revision: "2",
      sessionId: "session_1",
      sourceTurnId: "turn_1",
      state: "queued",
      turnId: "turn_2",
    },
  });
});

void test("turn queue promote reports a turn the running turn took as completed on the native path", async () => {
  const steered: TurnQueuePromoteResult = {
    ...promoted,
    path: "native",
    turn: { ...promoted.turn, responseText: "", state: "completed" },
  };
  const text = await runQueueCli(
    queueGroup("promote", ...atRevision),
    cancelled,
    steered,
  );
  assert.equal(text.code, 0);
  assert.equal(
    text.output,
    "turn:     turn_2\noutcome:  promoted\nstate:    completed\nrevision: 2\npath:     native\nsource:   turn_1\n",
  );
});

void test("turn queue promote names a turn that left the queue as already dispatched and exits 0", async () => {
  const argv = queueGroup("promote", ...atRevision);
  const lost: TurnQueuePromoteResult = {
    delivery: "new",
    method: "turn.queue.promote",
    outcome: "already_dispatched",
    receipt: promoted.receipt,
    turn: { ...runningTurn, id: "turn_2" },
  };
  const text = await runQueueCli(argv, cancelled, lost);
  assert.equal(text.code, 0);
  assert.equal(
    text.output,
    "turn:     turn_2\noutcome:  already_dispatched\nstate:    running\nrevision: 3\n",
  );
  const json = await runQueueCli(["--json", ...argv], cancelled, lost);
  const { result } = JSON.parse(json.output).result;
  assert.deepEqual(
    [result.outcome, result.state, "path" in result],
    ["already_dispatched", "running", false],
  );
});

void test("turn queue edit sends the stdin text at the turn's own revision", async () => {
  const argv = queueGroup(
    "edit",
    ...atRevision,
    "--prompt-stdin",
    "--command-id",
    "edit-2",
  );
  const text = await runQueueCli(argv);
  assert.equal(text.code, 0);
  assert.deepEqual(text.calls, [
    [
      "edit",
      {
        commandId: "edit-2",
        expectedRevision: "1",
        prompt: "Run the fast tests",
        turnId: "turn_2",
      },
    ],
  ]);
  assert.equal(
    text.output,
    "turn:     turn_2\nstate:    queued\nrevision: 2\n",
  );
  const json = await runQueueCli(["--json", ...argv]);
  assert.deepEqual(JSON.parse(json.output).result, {
    command: "turn.queue.edit",
    result: {
      delivery: "new",
      receipt: edited.receipt,
      revision: "2",
      sessionId: "session_1",
      state: "queued",
      turnId: "turn_2",
    },
  });
});

void test("turn queue and cancel reject bad arguments before any request", async () => {
  const invalid = [
    queueGroup("list"),
    queueGroup("list", "session_1"),
    queueGroup("promote", "turn_2"),
    queueGroup("promote", "--expected-turn-revision", "1"),
    queueGroup("edit", ...atRevision),
    queueGroup("edit", "turn_2", "--prompt-stdin"),
    queueGroup("edit", "--expected-turn-revision", "1", "--prompt-stdin"),
    queueGroup("cancel", "turn_2"),
    ["session", "turn", "cancel", "turn_2"],
    ["session", "turn", "cancel", "--expected-turn-revision", "1"],
    ["session", "turn", "cancel", "turn_2", "--expected-turn-revision", "x"],
    ["session", "turn", "queue"],
    ["session", "turn", "queue", "session_1", "session_2"],
  ];
  const results = await Promise.all(invalid.map((argv) => runQueueCli(argv)));
  assert.deepEqual(
    results.map((result) => [result.code, result.calls.length]),
    invalid.map(() => [64, 0]),
  );
});
