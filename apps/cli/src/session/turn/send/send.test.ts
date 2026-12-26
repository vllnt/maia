import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { createdAt, session, turn } from "../testing/turns.js";

const sentTurn = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn,
} as const;

const waitResult = (
  state: "completed" | "failed" | "outcome-unknown" | "running",
) => ({
  method: "turn.wait" as const,
  satisfied: state !== "running",
  turns: [
    {
      id: turn.id,
      revision: "3",
      sessionId: turn.sessionId,
      state,
      updatedAt: createdAt,
    },
  ],
});

/** The Node's refusal of a send whose Session is past the revision it carries. */
const movedOn = {
  error: {
    code: "storage_conflict",
    message: "The session revision changed before the turn was sent.",
    retryable: true,
  },
  ok: false,
} as const;

/** The Node's refusal of a send to a Session that does not run: the same code, no revision involved. */
const notRunning = {
  error: {
    code: "storage_conflict",
    message: "The session is idle, not running: start it first.",
    retryable: true,
  },
  ok: false,
} as const;

const accepted = { ok: true, value: sentTurn } as const;

type SendAnswers = {
  readonly later?: string;
  readonly sent?: Effect.Success<ReturnType<CliDependencies["sendTurn"]>>;
};

/**
 * A send whose Session reads at revision 6, then at `later` on every read
 * after the first, whose turn settles as `state`; the Node answers the send
 * with `sent`.
 */
const runSend = async (
  extra: readonly string[],
  state: "completed" | "failed" | "outcome-unknown" | "running" = "completed",
  { later = session.revision, sent = accepted }: SendAnswers = {},
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: (input) => {
        calls.push(["send", input]);
        return Effect.succeed(sent);
      },
      showSession: (sessionId) => {
        const revision = calls.length === 0 ? session.revision : later;
        calls.push(["show", sessionId]);
        return Effect.succeed({
          ok: true,
          value: { method: "session.show", session: { ...session, revision } },
        });
      },
      waitTurns: (input) => {
        calls.push(["wait", input]);
        return Effect.succeed({ ok: true, value: waitResult(state) });
      },
    }),
  );
  const code = await cli(
    [
      "session",
      "turn",
      "send",
      "--session",
      session.id,
      "--prompt-stdin",
      ...extra,
    ],
    "0.0.0",
    capture.io,
  );
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

const sendAt = (expectedRevision: string) => [
  "send",
  {
    expectedRevision,
    prompt: "Inspect the repository.",
    sessionId: session.id,
  },
];

void test("turn send without --expected-revision reads the Session's revision, then sends at it", async () => {
  const run = await runSend([]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [["show", session.id], sendAt("6")]);
});

void test("turn send --expected-revision sends that revision and reads nothing", async () => {
  const run = await runSend(["--expected-revision", "4"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [sendAt("4")]);
});

void test("turn send at a named stale revision is refused with the Node's conflict, exit 75", async () => {
  const run = await runSend(["--expected-revision", "4"], "completed", {
    later: "7",
    sent: movedOn,
  });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${movedOn.error.message}\n`);
  assert.deepEqual(run.calls, [sendAt("4")]);
});

void test("turn send whose Session moves between the read and the send names the command to run again and sends once", async () => {
  const run = await runSend([], "completed", { later: "7", sent: movedOn });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `maia: The revision changed after this command read it (6, now 7). Run 'maia session turn send --session ${session.id} --prompt-stdin' again.\n`,
  );
  assert.deepEqual(run.calls, [
    ["show", session.id],
    sendAt("6"),
    ["show", session.id],
  ]);
});

void test("turn send to a Session that does not run keeps the Node's message and sends once", async () => {
  const run = await runSend([], "completed", { sent: notRunning });
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${notRunning.error.message}\n`);
  assert.deepEqual(run.calls, [
    ["show", session.id],
    sendAt("6"),
    ["show", session.id],
  ]);
});

void test("turn send refuses --command-id without --expected-revision before any request", async () => {
  const run = await runSend(["--command-id", "send-1"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(
    run.stderr,
    /'--command-id' needs '--expected-revision' with the revision of the first attempt/u,
  );
});

void test("turn send passes the same command ID and revision on a retry", async () => {
  const retryArguments = ["--expected-revision", "6", "--command-id", "send-1"];
  const first = await runSend(retryArguments);
  const retry = await runSend(retryArguments);
  assert.equal(first.code, 0);
  assert.deepEqual(retry.calls, first.calls);
  assert.deepEqual(first.calls[0], [
    "send",
    {
      commandId: "send-1",
      expectedRevision: "6",
      prompt: "Inspect the repository.",
      sessionId: session.id,
    },
  ]);
});

void test("turn send queues by default and with --queue, and sends delivery now only with --now", async () => {
  const queued = await runSend(["--expected-revision", "6", "--queue"]);
  const omitted = await runSend(["--expected-revision", "6"]);
  assert.deepEqual(queued.calls, [sendAt("6")]);
  assert.deepEqual(queued.calls, omitted.calls);
  assert.equal(queued.stdout, omitted.stdout);
  const now = await runSend(
    ["--expected-revision", "6", "--now", "--json"],
    "completed",
    {
      sent: {
        ok: true,
        value: {
          ...sentTurn,
          path: "interrupt-restart",
          sourceTurnId: "turn_00",
        },
      },
    },
  );
  assert.equal(now.code, 0);
  assert.deepEqual(now.calls, [
    [
      "send",
      {
        delivery: "now",
        expectedRevision: "6",
        prompt: "Inspect the repository.",
        sessionId: session.id,
      },
    ],
  ]);
  const { result } = JSON.parse(now.stdout).result;
  assert.deepEqual(
    [result.path, result.sourceTurnId, result.turnId, result.state],
    ["interrupt-restart", "turn_00", turn.id, "queued"],
  );
});

void test("turn send --now prints the path and the turn it reached, and none on an idle Session", async () => {
  const steered = await runSend(
    ["--expected-revision", "6", "--now"],
    "completed",
    {
      sent: {
        ok: true,
        value: { ...sentTurn, path: "native", sourceTurnId: "turn_00" },
      },
    },
  );
  assert.equal(
    steered.stdout,
    "turn:     turn_01\nstate:    queued\nrevision: 1\npath:     native\nsource:   turn_00\n",
  );
  const idle = await runSend(["--expected-revision", "6", "--now"]);
  assert.equal(
    idle.stdout,
    "turn:     turn_01\nstate:    queued\nrevision: 1\n",
  );
});

void test("turn send refuses --now with --queue before any request", async () => {
  const run = await runSend(["--now", "--queue"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(run.stderr, /'--now' and '--queue' cannot be used together/u);
});

void test("turn send --wait waits for its turn and exits by the outcome", async () => {
  const done = await runSend(["--expected-revision", "6", "--wait", "--json"]);
  assert.equal(done.code, 0);
  assert.deepEqual(done.calls[1], [
    "wait",
    {
      mode: "all",
      timeoutMilliseconds: 24 * 60 * 60 * 1000,
      turnIds: [turn.id],
    },
  ]);
  assert.deepEqual(
    JSON.parse(done.stdout).result.result.wait,
    waitResult("completed"),
  );
  const failed = await runSend(
    ["--expected-revision", "6", "--wait"],
    "failed",
  );
  assert.equal(failed.code, 70);
  assert.match(failed.stdout, /^turn: {5}turn_01\nstate: {4}failed\n/u);
  const unsettled = await runSend(
    ["--expected-revision", "6", "--wait"],
    "running",
  );
  assert.equal(unsettled.code, 74);
});

void test("turn send --wait exits 76 when a stopped Session leaves the outcome unknown", async () => {
  const run = await runSend(
    ["--expected-revision", "6", "--wait"],
    "outcome-unknown",
  );
  assert.equal(run.code, 76);
});

void test("turn send --wait names the accepted turn when the wait itself fails", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: () => Effect.succeed({ ok: true, value: sentTurn }),
      waitTurns: () =>
        Effect.succeed({
          error: {
            code: "node_unavailable",
            message: "The Node stopped answering.",
            retryable: true,
          },
          ok: false,
        }),
    }),
  );
  const code = await cli(
    [
      "session",
      "turn",
      "send",
      "--session",
      session.id,
      "--prompt-stdin",
      "--expected-revision",
      "6",
      "--wait",
    ],
    "0.0.0",
    capture.io,
  );
  assert.equal(code, 69);
  assert.match(
    capture.stderr.join(""),
    /Turn turn_01 was accepted, but waiting for it failed: The Node stopped answering\. Follow it with 'maia session turn wait turn_01'\./u,
  );
});
