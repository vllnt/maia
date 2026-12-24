import assert from "node:assert/strict";
import test from "node:test";

import type {
  TurnCancelResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnQueuePromoteResult,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliIo } from "../../index.js";
import { makeCliNodeOperations } from "../../local-node/index.js";
import { makeTestCli, runWithCliServices } from "../../testing/cli.js";
import { INVISIBLE } from "../../testing/fixtures/index.js";
import {
  absentNodeConnector,
  answeringTransport,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

import { makeTurnClient } from "./client/index.js";
import { formatTurnQueue, formatTurnShow } from "./output.js";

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

void test("turn wait never asks past its budget", async () => {
  const { node, requests } = scriptedNode([]);
  const result = await runWithCliServices(
    makeTurnClient(node).waitTurns({
      mode: "any",
      timeoutMilliseconds: 50,
      turnIds: ["turn_a", "turn_b"],
    }),
  );
  assert.deepEqual(result, { ok: true, value: running });
  assert.ok(requests.every((request) => request.waitMilliseconds <= 50));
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
    "turn:     turn_a\nstate:    outcome-unknown\nrevision: 3\nsession:  session_a\nreason:   runtime_exited\n",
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
  const show = (
    usage: typeof tokenUsage & {
      cacheWriteTokens?: number;
      contextTokens?: number;
      contextWindow?: number;
      modelCallCount?: number;
    },
  ) =>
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
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250, model calls 2\n",
  );
  assert.equal(
    show(tokenUsage),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250\n",
  );
  assert.equal(
    show({ ...tokenUsage, contextTokens: 150, contextWindow: 1000 }),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40), output 10 (reasoning 2), total 250\ncontext: 150 of 1000 tokens (15%)\n",
  );
  assert.equal(show({ ...tokenUsage, contextTokens: 150 }), show(tokenUsage));
  assert.equal(
    show({ ...tokenUsage, cacheWriteTokens: 5 }),
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\ntokens: input 240 (cached 40, cache writes 5), output 10 (reasoning 2), total 250\n",
  );
});

/** `turn show` of a completed turn that recorded `run` and no tokens. */
const showRun = (run: {
  harness?: string;
  model?: string;
  reportedCostUsd?: number;
}) =>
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
        ...run,
      },
    },
  });

void test("turn show prints what ran a completed turn and its reported cost, only what it recorded", () => {
  const fields =
    "turn:     turn_a\nstate:    completed\nrevision: 4\nsession:  session_a\n";
  assert.equal(
    showRun({
      harness: "claude-code",
      model: "claude-model",
      reportedCostUsd: 0.0125,
    }),
    `${fields}run: harness claude-code, model claude-model, reported cost $0.0125\n`,
  );
  assert.equal(
    showRun({ model: "gpt-model" }),
    `${fields}run: model gpt-model\n`,
  );
  assert.equal(showRun({}), fields);
});

const createdAt = "2026-10-23T08:00:00.000Z";

const receipt = (method: string, commandId: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId,
    createdAt,
    eventCursor: "8",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_1", type: "turn" },
    updatedAt: createdAt,
  }) as const;

const runningTurn = {
  createdAt,
  id: "turn_1",
  input: { text: "Inspect the repository.", type: "text" },
  revision: "3",
  schemaVersion: 1,
  sessionId: "session_1",
  sessionRevision: "5",
  state: "running",
  updatedAt: createdAt,
} as const;

const cancelled: TurnCancelResult = {
  delivery: "new",
  method: "turn.cancel",
  outcome: "cancelled",
  receipt: receipt("turn.cancel", "cancel-2"),
  turn: {
    ...runningTurn,
    failureReason: "turn_rejected",
    id: "turn_2",
    state: "failed",
  },
};

const queue: TurnQueueListResult = {
  activeTurn: { id: "turn_1", revision: "3", state: "running" },
  method: "turn.queue.list",
  queue: [
    {
      createdAt,
      id: "turn_2",
      inputPreview: "Run the tests",
      position: 1,
      revision: "1",
    },
    {
      createdAt,
      id: "turn_3",
      inputPreview: "Then\nsummarize\tit\u001B[2J‮",
      position: 2,
      revision: "1",
    },
  ],
  sessionId: "session_1",
};

/** The real turn client over the SDK and a Node that answers every request with `result`. */
const clientAnswering = (result: unknown) => {
  const requests: unknown[] = [];
  const node = makeCliNodeOperations({
    connector: scriptedConnector(
      scriptedConnection(answeringTransport(result, requests)),
    ),
    discoveryOptions: {},
  });
  return { client: makeTurnClient(node), requests };
};

void test("turn cancel and queue call their own Node operations", async () => {
  const cancel = clientAnswering(cancelled);
  const cancelResult = await runWithCliServices(
    cancel.client.cancelTurn({
      commandId: "cancel-2",
      expectedRevision: "1",
      turnId: "turn_2",
    }),
  );
  const list = clientAnswering(queue);
  const listResult = await runWithCliServices(
    list.client.listTurnQueue("session_1"),
  );
  assert.deepEqual(cancel.requests, [
    {
      method: "turn.cancel",
      parameters: {
        commandId: "cancel-2",
        expectedRevision: "1",
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(cancelResult, { ok: true, value: cancelled });
  assert.deepEqual(list.requests, [
    { method: "turn.queue.list", parameters: { sessionId: "session_1" } },
  ]);
  assert.deepEqual(listResult, { ok: true, value: queue });
});

const promoted: TurnQueuePromoteResult = {
  delivery: "new",
  method: "turn.queue.promote",
  outcome: "promoted",
  path: "interrupt-restart",
  receipt: receipt("turn.queue.promote", "promote-2"),
  sourceTurnId: "turn_1",
  turn: { ...runningTurn, id: "turn_2", revision: "2", state: "queued" },
};

const edited: TurnQueueEditResult = {
  delivery: "new",
  method: "turn.queue.edit",
  receipt: receipt("turn.queue.edit", "edit-2"),
  turn: {
    ...runningTurn,
    id: "turn_2",
    input: { text: "Run the fast tests", type: "text" },
    revision: "2",
    state: "queued",
  },
};

void test("turn queue promote and edit call their own Node operations", async () => {
  const promote = clientAnswering(promoted);
  const promoteResult = await runWithCliServices(
    promote.client.promoteQueuedTurn({
      commandId: "promote-2",
      expectedRevision: "1",
      turnId: "turn_2",
    }),
  );
  const edit = clientAnswering(edited);
  const editResult = await runWithCliServices(
    edit.client.editQueuedTurn({
      commandId: "edit-2",
      expectedRevision: "1",
      prompt: "Run the fast tests",
      turnId: "turn_2",
    }),
  );
  assert.deepEqual(promote.requests, [
    {
      method: "turn.queue.promote",
      parameters: {
        commandId: "promote-2",
        expectedRevision: "1",
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(promoteResult, { ok: true, value: promoted });
  assert.deepEqual(edit.requests, [
    {
      method: "turn.queue.edit",
      parameters: {
        commandId: "edit-2",
        expectedRevision: "1",
        input: { text: "Run the fast tests", type: "text" },
        turnId: "turn_2",
      },
    },
  ]);
  assert.deepEqual(editResult, { ok: true, value: edited });
});

void test("turn send carries delivery now to the Node and no delivery when it queues", async () => {
  const sent = {
    delivery: "new",
    method: "turn.send",
    receipt: receipt("turn.send", "send-2"),
    turn: { ...runningTurn, id: "turn_2", state: "queued" },
  } as const;
  const input = {
    commandId: "send-2",
    expectedRevision: "5",
    prompt: "Run the tests",
    sessionId: "session_1",
  };
  const parameters = {
    commandId: "send-2",
    expectedRevision: "5",
    input: { text: "Run the tests", type: "text" },
    sessionId: "session_1",
  };
  const now = clientAnswering(sent);
  await runWithCliServices(now.client.sendTurn({ ...input, delivery: "now" }));
  const queued = clientAnswering(sent);
  await runWithCliServices(queued.client.sendTurn(input));
  assert.deepEqual(now.requests, [
    { method: "turn.send", parameters: { ...parameters, delivery: "now" } },
  ]);
  assert.deepEqual(queued.requests, [{ method: "turn.send", parameters }]);
});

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
    "turn:     turn_a\nstate:    queued\nrevision: 1\nsession:  session_a\ninput:\na����b\tc\nd\n",
  );
});
