import assert from "node:assert/strict";
import test from "node:test";

import { type Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../request/index.js";

import {
  applyShellUpdate,
  readShellUpdateStatus,
  reportShellPageBusy,
  shellBridgePolicy,
  type ShellUpdateInvoke,
  type ShellUpdateStatus,
} from "./index.js";
import { scriptedCommands } from "./testing/scripted-shell.js";
import { shellUpdate } from "./update.js";

/** The shell's answer to a command that returns nothing. */
const NOTHING: unknown = JSON.parse("null");

/** A shell that answers every command with `answer`. */
const answering = (answer: unknown) =>
  scriptedCommands(() => Promise.resolve(answer));

/** What a status read decodes for each of the shell's `answers`, in order. */
const statusEach = (
  answers: readonly unknown[],
): Promise<readonly ShellUpdateStatus[]> =>
  Promise.all(
    answers.map((answer) => readShellUpdateStatus(answering(answer).invoke)),
  );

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

/** The errors the status read, the busy report and the apply reject with over one `invoke`. */
const failures = (
  invoke: ShellUpdateInvoke,
): Promise<readonly MaiaClientError[]> =>
  Promise.all([
    failure(readShellUpdateStatus(invoke)),
    failure(reportShellPageBusy(invoke, true)),
    failure(applyShellUpdate(invoke, "idle")),
  ]);

/** A status record with every part present. */
const WHOLE = {
  bundleVersion: "1.4.0",
  fallback: { from: "1.5.0", reason: "load_failed", to: "1.4.0" },
  nativeUpdate: { ready: true, version: "2.0.0" },
  pendingBundle: { version: "1.6.0" },
} as const;

/** A status record with no part: the shell has nothing pending. */
const BARE = {
  bundleVersion: "1.4.0",
  fallback: NOTHING,
  nativeUpdate: NOTHING,
  pendingBundle: NOTHING,
} as const;

/** The three parts a status record may leave out. */
const PARTS = ["fallback", "nativeUpdate", "pendingBundle"] as const;

void test("a whole status record decodes with every field", async () => {
  assert.deepEqual(
    await statusEach([
      WHOLE,
      { ...WHOLE, nativeUpdate: { ready: false, version: "2.0.0" } },
    ]),
    [WHOLE, { ...WHOLE, nativeUpdate: { ready: false, version: "2.0.0" } }],
  );
});

void test("a part that is absent, undefined or null decodes as null, and the other parts stay", async () => {
  const without = (part: (typeof PARTS)[number]) => {
    const { [part]: _, ...rest } = WHOLE;
    return rest;
  };
  const results = await statusEach(
    PARTS.flatMap((part) => [
      without(part),
      { ...WHOLE, [part]: undefined },
      { ...WHOLE, [part]: NOTHING },
    ]),
  );
  assert.equal(results.length, 9);
  assert.deepEqual(
    results,
    PARTS.flatMap((part) => {
      const expected = { ...WHOLE, [part]: NOTHING };
      return [expected, expected, expected];
    }),
  );
});

void test("a record with its bundle version alone decodes with three null parts", async () => {
  assert.deepEqual(await statusEach([{ bundleVersion: "1.4.0" }]), [BARE]);
  const [status] = await statusEach([{ bundleVersion: "1.4.0" }]);
  assert.deepEqual(
    PARTS.map((part) => status?.[part]),
    [NOTHING, NOTHING, NOTHING],
  );
});

void test("a string of 1 or 128 characters is kept in every field", async () => {
  const records = ["v", "v".repeat(128)].map((text) => ({
    bundleVersion: text,
    fallback: { from: text, reason: text, to: text },
    nativeUpdate: { ready: true, version: text },
    pendingBundle: { version: text },
  }));
  assert.deepEqual(await statusEach(records), records);
});

void test("a field the record does not list is dropped, at the top and inside each part, so a newer shell may add one", async () => {
  assert.deepEqual(
    await statusEach([
      {
        ...WHOLE,
        channel: "canary",
        fallback: { ...WHOLE.fallback, at: 7 },
        nativeUpdate: { ...WHOLE.nativeUpdate, notes: "x" },
        pendingBundle: { ...WHOLE.pendingBundle, sha256: "abc" },
      },
      { bundleVersion: "1.4.0", idle: true },
    ]),
    [WHOLE, BARE],
  );
});

/** A whole record with one field replaced. */
const withField = (field: Record<string, unknown>): unknown => ({
  ...WHOLE,
  ...field,
});

/** Answers that are no status record: no record at all, or one whose bundle version or one part is not whole. */
const MALFORMED: readonly unknown[] = [
  undefined,
  NOTHING,
  "1.4.0",
  7,
  true,
  [WHOLE],
  {},
  JSON.stringify(WHOLE),
  { status: WHOLE },
  withField({ bundleVersion: undefined }),
  withField({ bundleVersion: "" }),
  withField({ bundleVersion: "v".repeat(129) }),
  withField({ bundleVersion: 7 }),
  withField({ bundleVersion: NOTHING }),
  withField({ pendingBundle: {} }),
  withField({ pendingBundle: { version: "" } }),
  withField({ pendingBundle: { version: "v".repeat(129) } }),
  withField({ pendingBundle: { version: 7 } }),
  withField({ pendingBundle: "1.6.0" }),
  withField({ pendingBundle: 7 }),
  withField({ pendingBundle: false }),
  withField({ nativeUpdate: { version: "2.0.0" } }),
  withField({ nativeUpdate: { ready: true } }),
  withField({ nativeUpdate: { ready: "true", version: "2.0.0" } }),
  withField({ nativeUpdate: { ready: 1, version: "2.0.0" } }),
  withField({ nativeUpdate: { ready: true, version: "" } }),
  withField({ nativeUpdate: "2.0.0" }),
  withField({ fallback: { from: "1.5.0", reason: "load_failed" } }),
  withField({ fallback: { from: "1.5.0", to: "1.4.0" } }),
  withField({ fallback: { reason: "load_failed", to: "1.4.0" } }),
  withField({ fallback: { from: "", reason: "load_failed", to: "1.4.0" } }),
  withField({ fallback: { from: "1.5.0", reason: "", to: "1.4.0" } }),
  withField({ fallback: { from: "1.5.0", reason: "load_failed", to: 7 } }),
  withField({ fallback: "load_failed" }),
];

void test("an answer that is no status record rejects as an invalid response, never as a status with a part missing", async () => {
  const errors = await Promise.all(
    MALFORMED.map((answer) =>
      failure(readShellUpdateStatus(answering(answer).invoke)),
    ),
  );
  assert.equal(errors.length, 34);
  assert.deepEqual(
    errors.map(({ code, message }) => ({ code, message })),
    MALFORMED.map(() => ({
      code: "invalid_response",
      message: "The shell answered the update status with no status record.",
    })),
  );
  assert.deepEqual(
    errors.map(({ cause }) => cause),
    MALFORMED,
  );
});

void test("a status read goes to shell_update_status once with no parameter, and each read asks the shell again", async () => {
  const answers: unknown[] = [WHOLE, BARE];
  const { invoke, sent } = scriptedCommands(() =>
    Promise.resolve(answers.shift()),
  );
  assert.deepEqual(await readShellUpdateStatus(invoke), WHOLE);
  assert.deepEqual(sent, [["shell_update_status"]]);
  assert.deepEqual(await readShellUpdateStatus(invoke), BARE);
  assert.deepEqual(sent, [["shell_update_status"], ["shell_update_status"]]);
});

void test("a busy report goes to page_busy_set once with the exact flag, true and false, and resolves with nothing", async () => {
  const { invoke, sent } = answering(NOTHING);
  assert.deepEqual(await Promise.all([reportShellPageBusy(invoke, true)]), [
    undefined,
  ]);
  assert.deepEqual(sent, [["page_busy_set", { busy: true }]]);
  assert.deepEqual(await Promise.all([reportShellPageBusy(invoke, false)]), [
    undefined,
  ]);
  assert.deepEqual(sent, [
    ["page_busy_set", { busy: true }],
    ["page_busy_set", { busy: false }],
  ]);
});

void test("a busy report is never held back: the same flag twice reaches the shell twice", async () => {
  const { invoke, sent } = answering(NOTHING);
  await reportShellPageBusy(invoke, true);
  await reportShellPageBusy(invoke, true);
  await Promise.all([
    reportShellPageBusy(invoke, false),
    reportShellPageBusy(invoke, false),
  ]);
  assert.deepEqual(sent, [
    ["page_busy_set", { busy: true }],
    ["page_busy_set", { busy: true }],
    ["page_busy_set", { busy: false }],
    ["page_busy_set", { busy: false }],
  ]);
});

void test("the busy report rejects any answer but null as an invalid response", async () => {
  const answers = [undefined, true, false, "ok", 0, {}, { busy: true }];
  const errors = await Promise.all(
    answers.map((answer) =>
      failure(reportShellPageBusy(answering(answer).invoke, true)),
    ),
  );
  assert.deepEqual(
    errors.map(({ code, message }) => ({ code, message })),
    answers.map(() => ({
      code: "invalid_response",
      message: "The shell answered the busy report with a value.",
    })),
  );
});

void test("an apply goes to shell_update_apply once with its when, and answers the shell's outcome", async () => {
  const outcomes = ["restarting", "waiting_for_idle", "busy", "nothing_ready"];
  const answers = outcomes.map((outcome) => ({ outcome }));
  const { invoke, sent } = scriptedCommands(() =>
    Promise.resolve(answers.shift()),
  );
  assert.deepEqual(
    [
      await applyShellUpdate(invoke, "now"),
      await applyShellUpdate(invoke, "idle"),
      await applyShellUpdate(invoke, "now"),
      await applyShellUpdate(invoke, "idle"),
    ],
    outcomes,
  );
  assert.deepEqual(sent, [
    ["shell_update_apply", { when: "now" }],
    ["shell_update_apply", { when: "idle" }],
    ["shell_update_apply", { when: "now" }],
    ["shell_update_apply", { when: "idle" }],
  ]);
});

void test("an apply answered with no known outcome rejects as an invalid response", async () => {
  const answers = [
    undefined,
    NOTHING,
    "restarting",
    {},
    { outcome: "updated" },
    { outcome: 1 },
  ];
  const errors = await Promise.all(
    answers.map((answer) =>
      failure(applyShellUpdate(answering(answer).invoke, "now")),
    ),
  );
  assert.deepEqual(
    errors.map(({ code, message }) => ({ code, message })),
    answers.map(() => ({
      code: "invalid_response",
      message: "The shell answered the update apply with no outcome.",
    })),
  );
});

void test("a shell without the command rejects as an invalid request the caller can tell from a transport failure, with the host's text as the cause", async () => {
  const hostTexts = [
    "Command shell_update_status not allowed by ACL",
    "Command page_busy_set not found",
    "",
  ];
  const errors = await Promise.all(
    hostTexts.map((text) =>
      failures(scriptedCommands(() => refusal(text)).invoke),
    ),
  );
  assert.deepEqual(
    errors.flat().map(({ cause, code, message }) => ({ cause, code, message })),
    hostTexts.flatMap((text) => {
      const expected = {
        cause: text,
        code: "invalid_request",
        message: "The shell does not offer the update command.",
      };
      return [expected, expected, expected];
    }),
  );
  assert.equal(errors.flat().length, 9);
});

void test("a call the shell denied rejects as an invalid request, with the shell's record as the cause", async () => {
  const denied = { message: "denied", reason: "request_denied" };
  const errors = await failures(scriptedCommands(() => refusal(denied)).invoke);
  assert.deepEqual(
    errors.map(({ cause, code, message }) => ({ cause, code, message })),
    [1, 2, 3].map(() => ({
      cause: denied,
      code: "invalid_request",
      message: "The shell request was denied before dispatch.",
    })),
  );
});

void test("a rejection that is a record with no declared reason, or an error, is a transport failure that never quotes the shell", async () => {
  const rejections = [
    { message: "The record could not be written at /private/path." },
    new Error("Command shell_update_status not found"),
    { reason: "Command page_busy_set not found" },
    ["Command page_busy_set not found"],
    7,
    NOTHING,
    undefined,
  ];
  const errors = await Promise.all(
    rejections.map((rejection) =>
      failures(scriptedCommands(() => refusal(rejection)).invoke),
    ),
  );
  assert.deepEqual(
    errors.flat().map(({ code, message }) => ({ code, message })),
    errors.flat().map(() => ({
      code: "transport_failure",
      message: "The shell request transport failed.",
    })),
  );
  assert.equal(errors.flat().length, 21);
});

const brokenInvoke: ShellUpdateInvoke = () => {
  throw new TypeError("no bridge");
};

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
const silent: ShellUpdateInvoke = () => Effect.runPromise(Effect.never);

/**
 * How an update call stands over a host that never settles, on a clock the
 * test moves: its failure's code and message once `elapsed` passed, or
 * `pending` while it still runs.
 */
const afterSilence = (
  call: (invoke: ShellUpdateInvoke) => Effect.Effect<unknown, MaiaClientError>,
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

void test("a status read and a busy report the host never settles fail as a transport failure once the bridge's deadline and its cancellation deadline passed, and not a millisecond before", async () => {
  assert.equal(shellBridgePolicy.deadlineMs, 5000);
  assert.equal(shellBridgePolicy.cancellationDeadline, "1 second");
  const unanswered = {
    code: "transport_failure",
    message: "The shell did not answer the update command.",
  };
  const busy = (invoke: ShellUpdateInvoke) =>
    shellUpdate.pageBusy(invoke, true);
  const apply = (invoke: ShellUpdateInvoke) => shellUpdate.apply(invoke, "now");
  assert.deepEqual(
    [
      await afterSilence(shellUpdate.status, "5999 millis"),
      await afterSilence(shellUpdate.status, "6 seconds"),
      await afterSilence(busy, "5999 millis"),
      await afterSilence(busy, "6 seconds"),
      await afterSilence(apply, "5999 millis"),
      await afterSilence(apply, "6 seconds"),
    ],
    ["pending", unanswered, "pending", unanswered, "pending", unanswered],
  );
});
