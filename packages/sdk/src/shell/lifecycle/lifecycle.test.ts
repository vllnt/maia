import assert from "node:assert/strict";
import test from "node:test";

import { type Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../../request/index.js";
import {
  readShellCapabilities,
  readShellNodeLifecycle,
  reportShellReady,
  shellBridgePolicy,
  type ShellCapabilities,
  type ShellLifecycleInvoke,
  type ShellNodeLifecycle,
  type ShellNodeLifecycleReason,
  startShellNode,
} from "../index.js";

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

/** The errors the four functions reject with over one `invoke`. */
const failures = (
  invoke: ShellLifecycleInvoke,
): Promise<readonly MaiaClientError[]> =>
  Promise.all(
    [
      readShellNodeLifecycle,
      startShellNode,
      reportShellReady,
      readShellCapabilities,
    ].map((call) => failure(call(invoke))),
  );

const brokenInvoke: ShellLifecycleInvoke = () => {
  throw new TypeError("no bridge");
};

/** The shell's answer to a command that returns nothing. */
const NOTHING: unknown = JSON.parse("null");

/** The native names every shell spells, and the owner tag of a shell that starts its Node. */
const NATIVE = {
  capabilitiesVersion: "maia.shell/capabilities/v1",
  owner: "desktop",
  readyCommand: "shell_ready",
} as const;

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
  "install_failed",
  "node_not_running",
  "not_paired",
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
  assert.equal(records.length, 24);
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

/** What a read and then a start decode for each of the shell's `answers`: two results an answer, in order. */
const decodedByBoth = (
  answers: readonly unknown[],
): Promise<readonly ShellNodeLifecycle[]> =>
  Promise.all(
    answers.flatMap((answer) => [
      decoded(answer),
      startShellNode(standIn(() => Promise.resolve(answer)).invoke),
    ]),
  );

/** Each of `records` twice: what a read and a start both decode. */
const twice = (records: readonly unknown[]): readonly unknown[] =>
  records.flatMap((record) => [record, record]);

/** The two states whose record may carry the shell's profile beside its reason. */
const STOPPED = ["failed", "unavailable"] as const;

void test("a failed or unavailable record keeps a profile of 1 to 128 characters, from a read and from a start", async () => {
  const records = STOPPED.flatMap((state) =>
    ["work", "p", "p".repeat(128)].map((profile) => ({
      profile,
      reason: "spawn_failed",
      state,
    })),
  );
  assert.equal(records.length, 6);
  assert.deepEqual(await decodedByBoth(records), twice(records));
});

void test("a usable profile is kept beside a reason that reads as unknown", async () => {
  assert.deepEqual(
    await decodedByBoth(
      STOPPED.map((state) => ({ profile: "work", reason: 7, state })),
    ),
    twice(
      STOPPED.map((state) => ({ profile: "work", reason: "unknown", state })),
    ),
  );
});

void test("a failed or unavailable record without a profile decodes with no profile key", async () => {
  const records = STOPPED.map((state) => ({
    reason: "node_not_running",
    state,
  }));
  const results = await decodedByBoth(records);
  assert.deepEqual(results, twice(records));
  assert.deepEqual(
    results.map((result) => "profile" in result),
    [false, false, false, false],
  );
});

void test("a profile that is empty, over 128 characters or no string is dropped, and the state and reason stay", async () => {
  const profiles = [
    undefined,
    "",
    "p".repeat(129),
    7,
    NOTHING,
    { name: "work" },
    ["work"],
  ];
  const results = await decodedByBoth(
    STOPPED.flatMap((state) =>
      profiles.map((profile) => ({ profile, reason: "spawn_failed", state })),
    ),
  );
  assert.equal(results.length, 28);
  assert.deepEqual(
    results,
    twice(
      STOPPED.flatMap((state) =>
        profiles.map(() => ({ reason: "spawn_failed", state })),
      ),
    ),
  );
  assert.equal(
    results.some((result) => "profile" in result),
    false,
  );
});

void test("a record whose reason and profile are both unusable reads as unknown, with no profile", async () => {
  const results = await decodedByBoth(
    STOPPED.flatMap((state) => [
      { profile: 7, reason: 7, state },
      { profile: "", state },
      { profile: "p".repeat(129), reason: "r".repeat(129), state },
    ]),
  );
  assert.deepEqual(
    results,
    twice(
      STOPPED.flatMap((state) => [
        { reason: "unknown", state },
        { reason: "unknown", state },
        { reason: "unknown", state },
      ]),
    ),
  );
  assert.equal(
    results.some((result) => "profile" in result),
    false,
  );
});

void test("the SDK invents no profile: its own invalid_response record carries none, nor does a detecting one", async () => {
  const results = await decodedByBoth([
    { profile: "work", state: "running" },
    { ...READY, instanceId: "", profile: "work" },
    { profile: "work", state: "detecting" },
  ]);
  assert.deepEqual(results, twice([INVALID, INVALID, { state: "detecting" }]));
  assert.equal(
    results.some((result) => "profile" in result),
    false,
  );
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

void test("the four functions send the shell's four commands and no other", async () => {
  const { calls, invoke } = standIn((command) =>
    Promise.resolve(command.startsWith("node_lifecycle_") ? READY : NOTHING),
  );
  await readShellNodeLifecycle(invoke);
  await startShellNode(invoke);
  await reportShellReady(invoke);
  await readShellCapabilities(invoke);
  assert.deepEqual(calls, [
    "node_lifecycle_status",
    "node_lifecycle_start",
    NATIVE.readyCommand,
    "shell_capabilities",
  ]);
});

/** The shell's whole capabilities record: a service it could check, and an installed one. */
const CAPABLE = {
  nodeService: true,
  nodeServiceInstalled: true,
  schemaVersion: NATIVE.capabilitiesVersion,
} as const;

/** What the SDK reads from anything but the whole version 1 record. */
const INCAPABLE = {
  channel: "stable",
  folderPicker: false,
  nodeService: false,
  nodeServiceInstalled: false,
  pairing: false,
  secretEntry: false,
} as const;

/** What a capabilities read decodes for each of the shell's `answers`, in order. */
const capabilitiesEach = (
  answers: readonly unknown[],
): Promise<readonly ShellCapabilities[]> =>
  Promise.all(
    answers.map((answer) =>
      readShellCapabilities(standIn(() => Promise.resolve(answer)).invoke),
    ),
  );

void test("a whole capabilities record reads as its two answers, without the shell's version", async () => {
  assert.deepEqual(
    await capabilitiesEach([
      CAPABLE,
      { ...CAPABLE, nodeServiceInstalled: false },
      { ...CAPABLE, nodeService: false, nodeServiceInstalled: false },
    ]),
    [
      {
        channel: "stable",
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: true,
        pairing: false,
        secretEntry: false,
      },
      {
        channel: "stable",
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: false,
        pairing: false,
        secretEntry: false,
      },
      INCAPABLE,
    ],
  );
});

void test("a capabilities record that lacks a field reads false, false", async () => {
  const { nodeService: _service, ...withoutService } = CAPABLE;
  const { nodeServiceInstalled: _installed, ...withoutInstalled } = CAPABLE;
  const { schemaVersion: _version, ...withoutVersion } = CAPABLE;
  assert.deepEqual(
    await capabilitiesEach([withoutService, withoutInstalled, withoutVersion]),
    [INCAPABLE, INCAPABLE, INCAPABLE],
  );
});

void test("a capabilities record with a field that is no boolean reads false, false", async () => {
  const wrong = [
    { nodeService: "true" },
    { nodeService: 1 },
    { nodeService: NOTHING },
    { nodeService: undefined },
    { nodeService: { available: true } },
    { nodeServiceInstalled: "true" },
    { nodeServiceInstalled: 1 },
    { nodeServiceInstalled: NOTHING },
    { nodeServiceInstalled: undefined },
    { nodeServiceInstalled: [true] },
  ];
  assert.deepEqual(
    await capabilitiesEach(wrong.map((field) => ({ ...CAPABLE, ...field }))),
    wrong.map(() => INCAPABLE),
  );
});

void test("a capabilities record of another schema version reads false, false", async () => {
  const versions = [
    "maia.shell/capabilities/v2",
    "maia.desktop-shell/capabilities/v1",
    "maia.shell/capabilities/v10",
    "maia.shell/capabilities/V1",
    `${NATIVE.capabilitiesVersion} `,
    "",
    1,
    NOTHING,
    [NATIVE.capabilitiesVersion],
  ];
  assert.deepEqual(
    await capabilitiesEach(
      versions.map((schemaVersion) => ({ ...CAPABLE, schemaVersion })),
    ),
    versions.map(() => INCAPABLE),
  );
});

void test("a capabilities record that says installed without a service it could check reads false, false", async () => {
  assert.deepEqual(
    await capabilitiesEach([{ ...CAPABLE, nodeService: false }]),
    [INCAPABLE],
  );
});

void test("a capabilities answer that is no record reads false, false", async () => {
  const answers = [
    undefined,
    NOTHING,
    true,
    "true",
    7,
    [CAPABLE],
    [true, true],
    JSON.stringify(CAPABLE),
    { capabilities: CAPABLE },
  ];
  assert.deepEqual(
    await capabilitiesEach(answers),
    answers.map(() => INCAPABLE),
  );
});

void test("a capabilities field the record does not list is dropped, so a newer shell may add one", async () => {
  assert.deepEqual(
    await capabilitiesEach([
      { ...CAPABLE, nodeUpdate: true, since: 7 },
      { ...CAPABLE, nodeServiceInstalled: false, nodeUpdate: true },
    ]),
    [
      {
        channel: "stable",
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: true,
        pairing: false,
        secretEntry: false,
      },
      {
        channel: "stable",
        folderPicker: false,
        nodeService: true,
        nodeServiceInstalled: false,
        pairing: false,
        secretEntry: false,
      },
    ],
  );
});

void test("a folder chooser reads true only when the record says true, and an older shell's record reads false", async () => {
  const answers = [
    { ...CAPABLE, folderPicker: true },
    { ...CAPABLE, folderPicker: false },
    CAPABLE,
  ];
  const read = await capabilitiesEach(answers);
  assert.deepEqual(
    read.map(({ folderPicker }) => folderPicker),
    [true, false, false],
  );
  assert.deepEqual(
    await capabilitiesEach([
      { ...CAPABLE, folderPicker: "true" },
      { ...CAPABLE, folderPicker: 1 },
    ]),
    [INCAPABLE, INCAPABLE],
  );
});

void test("the channel reads as the shell sends it, and an older shell's record or an unknown value reads stable without costing the other capabilities", async () => {
  const read = await capabilitiesEach([
    { ...CAPABLE, channel: "nightly" },
    { ...CAPABLE, channel: "dev" },
    { ...CAPABLE, channel: "stable" },
    CAPABLE,
  ]);
  assert.deepEqual(
    read.map(({ channel }) => channel),
    ["nightly", "dev", "stable", "stable"],
  );
  const unknown = await capabilitiesEach([
    { ...CAPABLE, channel: "Nightly" },
    { ...CAPABLE, channel: "beta" },
    { ...CAPABLE, channel: 1 },
  ]);
  assert.deepEqual(
    unknown.map(({ channel, nodeService }) => [channel, nodeService]),
    [
      ["stable", true],
      ["stable", true],
      ["stable", true],
    ],
  );
});

void test("the app's version and build commit read as the shell sends them, and an unusable one is left out without costing the record", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const [built, bare] = await capabilitiesEach([
    { ...CAPABLE, buildCommit: commit, version: "0.1.0-canary.195" },
    CAPABLE,
  ]);
  assert.deepEqual(
    [built?.version, built?.buildCommit],
    ["0.1.0-canary.195", commit],
  );
  assert.deepEqual(bare, {
    ...INCAPABLE,
    nodeService: true,
    nodeServiceInstalled: true,
  });
  const unusable = await capabilitiesEach([
    { ...CAPABLE, buildCommit: "0123456", version: "" },
    { ...CAPABLE, buildCommit: commit.toUpperCase(), version: "v".repeat(129) },
    { ...CAPABLE, buildCommit: 7, version: 1 },
  ]);
  assert.deepEqual(
    unusable.map((read) => [read.version, read.buildCommit, read.nodeService]),
    [
      [undefined, undefined, true],
      [undefined, undefined, true],
      [undefined, undefined, true],
    ],
  );
});

void test("a capabilities read goes to shell_capabilities once with no parameter, and each read asks the shell again", async () => {
  const sent: unknown[][] = [];
  const invoke: ShellLifecycleInvoke = (...sentArguments) => {
    sent.push(sentArguments);
    return Promise.resolve(
      sent.length === 1 ? { ...CAPABLE, nodeService: false } : CAPABLE,
    );
  };
  assert.deepEqual(await readShellCapabilities(invoke), INCAPABLE);
  assert.deepEqual(sent, [["shell_capabilities"]]);
  assert.deepEqual(await readShellCapabilities(invoke), {
    channel: "stable",
    folderPicker: false,
    nodeService: true,
    nodeServiceInstalled: true,
    pairing: false,
    secretEntry: false,
  });
  assert.deepEqual(sent, [["shell_capabilities"], ["shell_capabilities"]]);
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
  assert.equal(errors.length, 4);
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
  assert.equal(errors.length, 4);
});

void test("an invoke that throws before it answers is a transport failure", async () => {
  const errors = await failures(brokenInvoke);
  assert.deepEqual(
    errors.map(({ code }) => code),
    [
      "transport_failure",
      "transport_failure",
      "transport_failure",
      "transport_failure",
    ],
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

void test("a status read, a ready report and a capabilities read the host never settles fail as a transport failure once the bridge's deadline and its cancellation deadline passed, and not a millisecond before", async () => {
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
      await afterSilence(shellLifecycle.capabilities, "5999 millis"),
      await afterSilence(shellLifecycle.capabilities, "6 seconds"),
    ],
    ["pending", unanswered, "pending", unanswered, "pending", unanswered],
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

void test("a shell that pairs says so in its record, and a pairing field that is no boolean reads every capability false", async () => {
  const paired = {
    ...CAPABLE,
    nodeService: false,
    nodeServiceInstalled: false,
  };
  assert.deepEqual(
    await capabilitiesEach([
      { ...paired, pairing: true },
      { ...paired, pairing: false },
      { ...paired, pairing: "true" },
      { ...paired, pairing: 1 },
    ]),
    [{ ...INCAPABLE, pairing: true }, INCAPABLE, INCAPABLE, INCAPABLE],
  );
});

void test("a shell that takes a secret's value says so in its record, and an older shell's record reads false", async () => {
  const capable = {
    channel: "stable",
    folderPicker: false,
    nodeService: true,
    nodeServiceInstalled: true,
    pairing: false,
  };
  assert.deepEqual(
    await capabilitiesEach([
      { ...CAPABLE, secretEntry: true },
      CAPABLE,
      { ...CAPABLE, secretEntry: "true" },
    ]),
    [
      { ...capable, secretEntry: true },
      { ...capable, secretEntry: false },
      INCAPABLE,
    ],
  );
});
