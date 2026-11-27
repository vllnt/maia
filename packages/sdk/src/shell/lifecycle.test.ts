import assert from "node:assert/strict";
import test from "node:test";

import { type Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../request/index.js";

import {
  readShellNodeLifecycle,
  reportShellReady,
  shellBridgePolicy,
  type ShellLifecycleInvoke,
  type ShellNodeLifecycle,
  type ShellNodeLifecycleReason,
  startShellNode,
} from "./index.js";
import { shellLifecycle } from "./lifecycle.js";

/** A stand-in for the host's `invoke`: records each command and answers it with `answer`. */
const standIn = (answer: (command: string) => Promise<unknown>) => {
  const calls: string[] = [];
  const invoke: ShellLifecycleInvoke = (command) => {
    calls.push(command);
    return answer(command);
  };
  return { calls, invoke };
};

/** What a read decodes when the shell answers `answer`. */
const decoded = (answer: unknown): Promise<ShellNodeLifecycle> =>
  readShellNodeLifecycle(standIn(() => Promise.resolve(answer)).invoke);

/** What a read decodes for each of the shell's `answers`, in order. */
const decodedEach = (
  answers: readonly unknown[],
): Promise<readonly ShellNodeLifecycle[]> =>
  Promise.all(answers.map((answer) => decoded(answer)));

/** The shell's rejection, as the webview hands it over. */
const refusal = (error: unknown): Promise<never> =>
  Effect.runPromise(Effect.fail(error));

/** The error a call rejected with. */
const failure = async (call: Promise<unknown>): Promise<MaiaClientError> => {
  const error: unknown = await call.then(
    () => "resolved",
    (error_: unknown) => error_,
  );
  assert.ok(error instanceof MaiaClientError, String(error));
  return error;
};

/** The errors the three functions reject with over one `invoke`. */
const failures = (
  invoke: ShellLifecycleInvoke,
): Promise<readonly MaiaClientError[]> =>
  Promise.all(
    [readShellNodeLifecycle, startShellNode, reportShellReady].map((call) =>
      failure(call(invoke)),
    ),
  );

const brokenInvoke: ShellLifecycleInvoke = () => {
  throw new TypeError("no bridge");
};

/** The shell's answer to a command that returns nothing. */
const NOTHING: unknown = JSON.parse("null");

/** The first host's two native names, as its native side spells them. */
const NATIVE = { owner: "desktop", readyCommand: "desktop_ready" } as const;

const READY = {
  instanceId: "instance_1",
  owner: "external",
  pid: 4242,
  profile: "default",
  state: "ready",
} as const;

const INVALID = { reason: "invalid_response", state: "unavailable" } as const;

const KNOWN_REASONS: readonly ShellNodeLifecycleReason[] = [
  "executable_invalid",
  "exited_after_ready",
  "exited_before_ready",
  "identity_mismatch",
  "node_not_running",
  "platform_unsupported",
  "profile_invalid",
  "readiness_invalid",
  "readiness_timeout",
  "spawn_failed",
];

void test("a detecting and a starting record decode, the starting one with its profile", async () => {
  assert.deepEqual(await decoded({ state: "detecting" }), {
    state: "detecting",
  });
  assert.deepEqual(await decoded({ profile: "default", state: "starting" }), {
    profile: "default",
    state: "starting",
  });
});

void test("a ready record decodes with its instance, owner, process and profile", async () => {
  assert.deepEqual(await decoded(READY), READY);
  assert.deepEqual(await decoded({ ...READY, pid: 0 }), { ...READY, pid: 0 });
  assert.deepEqual(await decoded({ ...READY, pid: 4_294_967_295 }), {
    ...READY,
    pid: 4_294_967_295,
  });
});

void test("a Node the host started reads as owned by the shell", async () => {
  assert.deepEqual(await decoded({ ...READY, owner: NATIVE.owner }), {
    ...READY,
    owner: "shell",
  });
});

void test("each known reason of an unavailable or failed record is kept", async () => {
  const records = KNOWN_REASONS.flatMap((reason) => [
    { reason, state: "unavailable" },
    { reason, state: "failed" },
  ]);
  assert.equal(records.length, 20);
  assert.deepEqual(await decodedEach(records), records);
});

void test("a reason this entry does not list is kept when it has 1 to 128 characters", async () => {
  const records = [
    { reason: "disk_full", state: "failed" },
    { reason: "r", state: "unavailable" },
    { reason: "r".repeat(128), state: "unavailable" },
  ];
  assert.deepEqual(await decodedEach(records), records);
});

void test("a reason that is absent, empty, over 128 characters or no string reads as unknown", async () => {
  const reasons = [undefined, "", "r".repeat(129), 7, NOTHING, ["x"]];
  assert.deepEqual(
    await decodedEach(reasons.map((reason) => ({ reason, state: "failed" }))),
    reasons.map(() => ({ reason: "unknown", state: "failed" })),
  );
  assert.deepEqual(await decoded({ state: "unavailable" }), {
    reason: "unknown",
    state: "unavailable",
  });
});

void test("a ready record without an instance is unavailable, never ready", async () => {
  const { instanceId: _, ...withoutInstance } = READY;
  assert.deepEqual(
    await decodedEach([
      withoutInstance,
      { ...READY, instanceId: "" },
      { ...READY, instanceId: 7 },
    ]),
    [INVALID, INVALID, INVALID],
  );
});

void test("a ready record with a wrong or missing owner, process or profile is unavailable", async () => {
  const wrong = [
    { owner: "shell" },
    { owner: "someone" },
    { owner: undefined },
    { pid: -1 },
    { pid: 1.5 },
    { pid: 4_294_967_296 },
    { pid: "4242" },
    { pid: undefined },
    { profile: "" },
    { profile: undefined },
  ];
  assert.deepEqual(
    await decodedEach(wrong.map((field) => ({ ...READY, ...field }))),
    wrong.map(() => INVALID),
  );
});

void test("a string over 128 characters makes a ready or starting record unavailable", async () => {
  const long = "x".repeat(129);
  assert.deepEqual(
    await decodedEach([
      { ...READY, instanceId: long },
      { ...READY, profile: long },
      { profile: long, state: "starting" },
      { state: "starting" },
    ]),
    [INVALID, INVALID, INVALID, INVALID],
  );
});

void test("an answer that is no record, or a record of an unlisted state, is unavailable", async () => {
  const answers = [
    undefined,
    NOTHING,
    "ready",
    7,
    [READY],
    {},
    { state: "running" },
    { ...READY, state: "Ready" },
  ];
  assert.deepEqual(
    await decodedEach(answers),
    answers.map(() => INVALID),
  );
});

void test("a field the record does not list is dropped, so a newer shell may add one", async () => {
  assert.deepEqual(
    await decodedEach([
      { ...READY, startedAt: 7 },
      { since: 7, state: "detecting" },
      { instanceId: "instance_1", state: "detecting" },
    ]),
    [READY, { state: "detecting" }, { state: "detecting" }],
  );
});

void test("a read goes to node_lifecycle_status and a start to node_lifecycle_start, each once and with no parameter", async () => {
  const sent: unknown[][] = [];
  const invoke: ShellLifecycleInvoke = (...sentArguments) => {
    sent.push(sentArguments);
    return Promise.resolve({ profile: "default", state: "starting" });
  };
  const starting = { profile: "default", state: "starting" };
  assert.deepEqual(await readShellNodeLifecycle(invoke), starting);
  assert.deepEqual(await startShellNode(invoke), starting);
  assert.deepEqual(sent, [["node_lifecycle_status"], ["node_lifecycle_start"]]);
});

void test("the three functions send the three boot commands and no other", async () => {
  const { calls, invoke } = standIn((command) =>
    Promise.resolve(command.startsWith("node_lifecycle_") ? READY : NOTHING),
  );
  await readShellNodeLifecycle(invoke);
  await startShellNode(invoke);
  await reportShellReady(invoke);
  assert.deepEqual(calls, [
    "node_lifecycle_status",
    "node_lifecycle_start",
    NATIVE.readyCommand,
  ]);
});

void test("a call the shell denied rejects as an invalid request, with the shell's record as the cause", async () => {
  const denied = { message: "denied", reason: "request_denied" };
  const errors = await failures(standIn(() => refusal(denied)).invoke);
  assert.deepEqual(
    errors.map(({ cause, code, message }) => ({ cause, code, message })),
    errors.map(() => ({
      cause: denied,
      code: "invalid_request",
      message: "The shell request was denied before dispatch.",
    })),
  );
  assert.equal(errors.length, 3);
});

void test("a rejection with no declared reason is a transport failure that never quotes the shell", async () => {
  const errors = await failures(
    standIn(() =>
      refusal({ message: "The record could not be written at /private/path." }),
    ).invoke,
  );
  assert.deepEqual(
    errors.map(({ code, message }) => ({ code, message })),
    errors.map(() => ({
      code: "transport_failure",
      message: "The shell request transport failed.",
    })),
  );
  assert.equal(errors.length, 3);
});

void test("an invoke that throws before it answers is a transport failure", async () => {
  const errors = await failures(brokenInvoke);
  assert.deepEqual(
    errors.map(({ code }) => code),
    ["transport_failure", "transport_failure", "transport_failure"],
  );
});

/** Lets the promises a fiber waits on settle. */
const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** A host whose `invoke` never settles. */
const silent: ShellLifecycleInvoke = () => Effect.runPromise(Effect.never);

/**
 * How a boot call stands over a host that never settles, on a clock the
 * test moves: its failure's code and message once `elapsed` passed, or
 * `pending` while it still runs.
 */
const afterSilence = (
  call: (
    invoke: ShellLifecycleInvoke,
  ) => Effect.Effect<unknown, MaiaClientError>,
  elapsed: Duration.Input,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.flip(call(silent)));
      yield* settle;
      yield* TestClock.adjust(elapsed);
      yield* settle;
      const done = fiber.pollUnsafe();
      yield* Fiber.interrupt(fiber);
      return done !== undefined && Exit.isSuccess(done)
        ? { code: done.value.code, message: done.value.message }
        : "pending";
    }).pipe(Effect.provide(TestClock.layer())),
  );

void test("a status read and a ready report the host never settles fail as a transport failure once the bridge's deadline and its cancellation deadline passed, and not a millisecond before", async () => {
  assert.equal(shellBridgePolicy.deadlineMs, 5000);
  assert.equal(shellBridgePolicy.cancellationDeadline, "1 second");
  const unanswered = {
    code: "transport_failure",
    message: "The shell did not answer the boot command.",
  };
  assert.deepEqual(
    [
      await afterSilence(shellLifecycle.read, "5999 millis"),
      await afterSilence(shellLifecycle.read, "6 seconds"),
      await afterSilence(shellLifecycle.ready, "5999 millis"),
      await afterSilence(shellLifecycle.ready, "6 seconds"),
    ],
    ["pending", unanswered, "pending", unanswered],
  );
});

void test("a start the host has not settled is never failed by the page: the shell waits for its Node under a bound of its own", async () => {
  assert.equal(
    await afterSilence(shellLifecycle.start, "10 minutes"),
    "pending",
  );
});

void test("the ready report resolves on the shell's null answer", async () => {
  const { calls, invoke } = standIn(() => Promise.resolve(NOTHING));
  await reportShellReady(invoke);
  assert.equal(calls.length, 1);
});

void test("the ready report rejects any answer but null as an invalid response", async () => {
  const answers = [undefined, true, "ok", 0, {}, READY];
  const errors = await Promise.all(
    answers.map((answer) =>
      failure(reportShellReady(standIn(() => Promise.resolve(answer)).invoke)),
    ),
  );
  assert.deepEqual(
    errors.map(({ code, message }) => ({ code, message })),
    answers.map(() => ({
      code: "invalid_response",
      message: "The shell answered the ready report with a value.",
    })),
  );
});
