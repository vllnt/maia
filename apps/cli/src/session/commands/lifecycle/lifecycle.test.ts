import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import type { CliDependencies, CliIo } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  absentNodeConnector,
  NO_REMOTE_NODES,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { finishedTurn, reached, waiting } from "../../testing/wait.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { receipt, session } from "../testing/sessions.js";

const startResult = {
  delivery: "new" as const,
  method: "session.start" as const,
  receipt: { ...receipt, aggregateRevision: "2", method: "session.start" },
  session: { ...session, revision: "2", state: "starting" as const },
};

const runStartWait = async (state: "failed" | "running" | "starting") => {
  const waited: unknown[] = [];
  const out: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    ...NO_REMOTE_NODES,
    awaitSessionRunning: (input) =>
      Effect.sync(() => {
        waited.push(input);
        return {
          ok: true as const,
          value: { ...session, revision: "3", state },
        };
      }),
    startSession: () =>
      Effect.succeed({ ok: true as const, value: startResult }),
  });
  const io: CliIo = {
    stderr: (text) => out.push(text),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(
    ["session", "start", session.id, "--expected-revision", "1", "--wait"],
    "0.0.0",
    io,
  );
  return { code, output: out.join(""), waited };
};

void test("session start --wait reports the Session once it runs, stops or the deadline passes", async () => {
  const running = await runStartWait("running");
  assert.equal(running.code, 0);
  assert.deepEqual(running.waited, [
    { deadlineMilliseconds: 120_000, sessionId: session.id },
  ]);
  assert.equal(
    running.output,
    `session:  ${session.id}\nstate:    running\nrevision: 3\n`,
  );
  const [failed, starting] = await Promise.all([
    runStartWait("failed"),
    runStartWait("starting"),
  ]);
  assert.deepEqual([failed.code, starting.code], [70, 74]);
});

/** The Node's refusal of a start whose Session is past the revision it carries. */
const movedOn = {
  error: {
    code: "storage_conflict",
    message: "The session revision changed before the start.",
    retryable: true,
  },
  ok: false,
} as const;

/** The Node's refusal of a start of a Session that runs: the same code, no revision involved. */
const notIdle = {
  error: {
    code: "storage_conflict",
    message: "The session is not idle.",
    retryable: true,
  },
  ok: false,
} as const;

const startAccepted = { ok: true, value: startResult } as const;

/**
 * A start of a Session that reads at revision 1, then at `later` on every
 * read after the first; the Node answers the start with `started`.
 */
const runStart = async (
  extra: readonly string[],
  started: Effect.Success<
    ReturnType<CliDependencies["startSession"]>
  > = startAccepted,
  later: string = session.revision,
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const code = await makeTestCli(
    makeDependencies({
      awaitSessionRunning: () =>
        Effect.succeed({
          ok: true,
          value: { ...session, revision: "2", state: "running" },
        }),
      showSession: (sessionId) => {
        const revision = calls.length === 0 ? session.revision : later;
        calls.push(["show", sessionId]);
        return Effect.succeed({
          ok: true,
          value: { method: "session.show", session: { ...session, revision } },
        });
      },
      startSession: (input) => {
        calls.push(["start", input]);
        return Effect.succeed(started);
      },
    }),
  )(["session", "start", session.id, ...extra], "0.0.0", capture.io);
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

const startAt = (expectedRevision: string) => [
  "start",
  { expectedRevision, sessionId: session.id },
];

void test("session start without --expected-revision reads the Session's revision, then starts at it", async () => {
  const run = await runStart([]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [["show", session.id], startAt("1")]);
});

void test("session start --expected-revision sends that revision and reads nothing", async () => {
  const run = await runStart(["--expected-revision", "7"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [startAt("7")]);
});

void test("session start at a named stale revision is refused with the Node's conflict, exit 75", async () => {
  const run = await runStart(["--expected-revision", "0"], movedOn);
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${movedOn.error.message}\n`);
  assert.deepEqual(run.calls, [startAt("0")]);
});

void test("session start whose Session moves between the read and the start names the command to run again and starts once", async () => {
  const run = await runStart([], movedOn, "2");
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(
    run.stderr,
    `maia: The revision changed after this command read it (1, now 2). Run 'maia session start ${session.id}' again.\n`,
  );
  assert.deepEqual(run.calls, [
    ["show", session.id],
    startAt("1"),
    ["show", session.id],
  ]);
});

void test("session start of a Session that is not idle keeps the Node's message and starts once", async () => {
  const run = await runStart([], notIdle);
  assert.equal(run.code, 75);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `maia: ${notIdle.error.message}\n`);
  assert.deepEqual(run.calls, [
    ["show", session.id],
    startAt("1"),
    ["show", session.id],
  ]);
});

void test("session start at a named revision of a Session that is not idle reads nothing", async () => {
  const run = await runStart(["--expected-revision", "1"], notIdle, "2");
  assert.equal(run.code, 75);
  assert.equal(run.stderr, `maia: ${notIdle.error.message}\n`);
  assert.deepEqual(run.calls, [startAt("1")]);
});

void test("session start refuses --command-id without --expected-revision before any request", async () => {
  const run = await runStart(["--command-id", "start-1"]);
  assert.equal(run.code, 64);
  assert.deepEqual(run.calls, []);
  assert.match(
    run.stderr,
    /'--command-id' needs '--expected-revision' with the revision of the first attempt/u,
  );
});

const runWaitCli = async (argv: readonly string[], value = reached) => {
  const calls: unknown[] = [];
  const output: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    waitSession: (waitInput) =>
      Effect.sync(() => {
        calls.push(waitInput);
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

void test("session wait maps flags, prints the Session and exits 74 when the timeout ends first", async () => {
  const done = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
  ]);
  assert.equal(done.code, 0);
  assert.deepEqual(done.calls, [
    {
      sessionId: "session_a",
      states: ["idle"],
      timeoutMilliseconds: 600_000,
    },
  ]);
  assert.match(done.output, /state:\s+idle/u);
  const timedOut = await runWaitCli(
    ["session", "wait", "session_a", "--until", "idle", "--timeout", "30s"],
    waiting,
  );
  assert.equal(timedOut.code, 74);
  assert.deepEqual(timedOut.calls, [
    {
      sessionId: "session_a",
      states: ["idle"],
      timeoutMilliseconds: 30_000,
    },
  ]);
  const json = await runWaitCli(
    ["--json", "session", "wait", "session_a", "--until", "idle"],
    waiting,
  );
  assert.equal(json.code, 74);
  assert.deepEqual(JSON.parse(json.output), {
    ok: true,
    result: { command: "session.wait", result: waiting },
  });
});

void test("session wait takes one or more states, repeated or comma-separated", async () => {
  const repeated = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
    "--until",
    "failed",
  ]);
  const listed = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until=idle,failed",
  ]);
  const expected = [
    {
      sessionId: "session_a",
      states: ["idle", "failed"],
      timeoutMilliseconds: 600_000,
    },
  ];
  assert.deepEqual(repeated.calls, expected);
  assert.deepEqual(listed.calls, expected);
});

void test("session wait rejects a missing state and a bad timeout before any request", async () => {
  const noState = await runWaitCli(["session", "wait", "session_a"]);
  const badTimeout = await runWaitCli([
    "session",
    "wait",
    "session_a",
    "--until",
    "idle",
    "--timeout",
    "0",
  ]);
  assert.equal(noState.code, 64);
  assert.equal(badTimeout.code, 64);
  assert.deepEqual([...noState.calls, ...badTimeout.calls], []);
});

void test("session wait --activity sends the activities, and a finished turn prints as done", async () => {
  const waited = await runWaitCli(
    ["session", "wait", "session_a", "--activity", "idle,waiting_approval"],
    finishedTurn,
  );
  assert.equal(waited.code, 0);
  assert.deepEqual(waited.calls, [
    {
      activities: ["idle", "waiting_approval"],
      sessionId: "session_a",
      timeoutMilliseconds: 600_000,
    },
  ]);
  assert.match(waited.output, /activity:\s+done/u);
  assert.match(waited.output, /latest-turn:\s+completed/u);
  const json = await runWaitCli(
    ["--json", "session", "wait", "session_a", "--activity", "idle"],
    finishedTurn,
  );
  assert.deepEqual(JSON.parse(json.output), {
    ok: true,
    result: { command: "session.wait", result: finishedTurn },
  });
});
