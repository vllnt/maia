import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Exit, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import { nodeChangesSubscribe } from "../../node-changes/effect.js";
import { MaiaClientError } from "../../request/index.js";
import type { StreamRelayEvent } from "../../stream/index.js";
import {
  createShellStreamRelay,
  shellBridgePolicy,
  type ShellChannelOpener,
  type ShellStreamInvoke,
} from "../index.js";
import { scriptedShell, type ShellCall } from "../testing/scripted-shell.js";

import { SHELL_RELAYS, subscribeThroughShell } from "./relay.js";

const SUBSCRIBE = nodeChangesSubscribe(
  "instance_one",
  "observation_1",
  `scur_${"c".repeat(48)}`,
);

const FRAMES: readonly StreamRelayEvent[] = [
  { kind: "frame", text: "first" },
  { kind: "frame", text: "second" },
  { kind: "closed", reason: "closed" },
];

/** A listener that keeps what the relay hands it. */
const listener = () => {
  const received: StreamRelayEvent[] = [];
  return {
    listen: (event: StreamRelayEvent): void => {
      received.push(event);
    },
    received,
  };
};

void test("a subscription goes to observation_subscribe under its message ID with the opened channel, and the shell's frames reach the listener in order", async () => {
  const { calls, invoke, openChannel } = scriptedShell(() => FRAMES);
  const { listen, received } = listener();
  await createShellStreamRelay(invoke, openChannel)(SUBSCRIBE, listen);
  assert.deepEqual(calls, [
    {
      command: "observation_subscribe",
      parameters: {
        frames: { channel: 1 },
        subscribe: SUBSCRIBE,
        subscriptionId: "observation_1",
      },
    },
  ]);
  // The shell adds the credential; the page never holds one.
  assert.equal("authentication" in SUBSCRIBE, false);
  assert.deepEqual(received, FRAMES);
});

void test("a subscription names a paired Node's target, and none for the local Node", async () => {
  const { calls, invoke, openChannel } = scriptedShell(() => []);
  await createShellStreamRelay(
    invoke,
    openChannel,
    "paired:node_b",
  )(SUBSCRIBE, listener().listen);
  await createShellStreamRelay(
    invoke,
    openChannel,
    "local",
  )(SUBSCRIBE, listener().listen);
  assert.deepEqual(
    calls.map(({ parameters }) => parameters.target),
    ["paired:node_b", undefined],
  );
});

void test("cancelling goes to observation_cancel under the same ID", async () => {
  const { calls, invoke, openChannel } = scriptedShell(() => []);
  const cancel = await createShellStreamRelay(invoke, openChannel)(
    SUBSCRIBE,
    listener().listen,
  );
  await cancel();
  assert.deepEqual(calls.at(-1), {
    command: "observation_cancel",
    parameters: { subscriptionId: "observation_1" },
  });
  assert.equal(calls.length, 2);
});

void test("a cancel the shell refuses is ignored, and a subscription it refuses rejects", async () => {
  const { openChannel } = scriptedShell(() => []);
  const refuses =
    (refused: Parameters<ShellStreamInvoke>[0]): ShellStreamInvoke =>
    (command) =>
      command === refused
        ? Promise.reject(new Error("refused"))
        : Promise.resolve();
  const cancel = await createShellStreamRelay(
    refuses("observation_cancel"),
    openChannel,
  )(SUBSCRIBE, listener().listen);
  await assert.doesNotReject(Promise.resolve(cancel()));
  await assert.rejects(
    createShellStreamRelay(refuses("observation_subscribe"), openChannel)(
      SUBSCRIBE,
      listener().listen,
    ),
  );
});

/**
 * A shell that opens the channel and then refuses the subscription with
 * `error`; it records every call and keeps each channel it opened.
 */
const refusingShell = (error: unknown) => {
  const calls: ShellCall[] = [];
  const channels: ((event: StreamRelayEvent) => void)[] = [];
  const openChannel: ShellChannelOpener = (onEvent) => {
    channels.push(onEvent);
    return { channel: channels.length };
  };
  const invoke: ShellStreamInvoke = (command, parameters) => {
    calls.push({ command, parameters });
    return command === "observation_subscribe"
      ? Effect.runPromise(Effect.fail(error))
      : Promise.resolve(true);
  };
  return { calls, channels, invoke, openChannel };
};

/** The error a refused subscription rejects with. */
const refused = async (
  shell: ReturnType<typeof refusingShell>,
  listen: (event: StreamRelayEvent) => void,
): Promise<MaiaClientError> => {
  const error: unknown = await createShellStreamRelay(
    shell.invoke,
    shell.openChannel,
  )(SUBSCRIBE, listen).then(
    () => "subscribed",
    (error_: unknown) => error_,
  );
  assert.ok(error instanceof MaiaClientError, String(error));
  return error;
};

void test("a subscription the shell denies rejects as an invalid request, a saturated one as saturated, each with the shell's record as the cause", async () => {
  const denied = { message: "denied", reason: "request_denied" };
  const saturated = { message: "full", reason: "saturated" };
  const errors = [
    await refused(refusingShell(denied), listener().listen),
    await refused(refusingShell(saturated), listener().listen),
  ];
  assert.deepEqual(
    errors.map(({ cause, code }) => ({ cause, code })),
    [
      { cause: denied, code: "invalid_request" },
      { cause: saturated, code: "saturated" },
    ],
  );
});

void test("a subscription refused with no declared reason rejects as a transport failure", async () => {
  const error = await refused(
    refusingShell(new Error("The relay could not start.")),
    listener().listen,
  );
  assert.equal(error.code, "transport_failure");
  assert.equal(error.message, "The shell request transport failed.");
});

/** The commands a refused subscription left at the shell, after its channel sent late frames to `received`. */
const afterRefusal = async (error: unknown) => {
  const shell = refusingShell(error);
  const { listen, received } = listener();
  await refused(shell, listen);
  assert.equal(shell.channels.length, 1);
  shell.channels.forEach((send) => {
    send({ kind: "frame", text: "late" });
    send({ kind: "closed", reason: "closed" });
  });
  return {
    commands: shell.calls.map(({ command, parameters }) => [
      command,
      parameters.subscriptionId,
    ]),
    received,
  };
};

void test("a subscription the shell refuses with a declared reason sends no cancel, so a refused duplicate never ends the subscription that holds its ID, and its channel's later frames reach no listener", async () => {
  const { commands, received } = await afterRefusal({
    message: "The observation identifier is already in use.",
    reason: "request_denied",
  });
  assert.deepEqual(commands, [["observation_subscribe", "observation_1"]]);
  assert.deepEqual(received, []);
});

void test("a subscription that fails with no declared reason is cancelled once under the same ID, and its channel's later frames reach no listener", async () => {
  const { commands, received } = await afterRefusal(
    new Error("The relay could not start."),
  );
  assert.deepEqual(commands, [
    ["observation_subscribe", "observation_1"],
    ["observation_cancel", "observation_1"],
  ]);
  assert.deepEqual(received, []);
});

void test("a channel opener that throws rejects as a transport failure with the thrown error as the cause, and no command reaches the shell", async () => {
  const shell = refusingShell(new Error("unused"));
  const thrown = new TypeError("no channel");
  const error = await refused(
    {
      ...shell,
      openChannel: () => {
        throw thrown;
      },
    },
    listener().listen,
  );
  assert.equal(error.code, "transport_failure");
  assert.equal(error.cause, thrown);
  assert.deepEqual(shell.calls, []);
});

/** Lets the promises a fiber waits on settle. */
const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

const oneChannel: ShellChannelOpener = () => ({ channel: 1 });

/** A shell whose cancel never settles; its subscribe answers with `subscribed`. */
const hangingCancel = (subscribed: () => Promise<unknown>) => {
  const commands: string[] = [];
  const invoke: ShellStreamInvoke = (command) => {
    commands.push(command);
    return command === "observation_cancel"
      ? Effect.runPromise(Effect.never)
      : subscribed();
  };
  const bridge = { ...SHELL_RELAYS.changes, invoke, openChannel: oneChannel };
  return { bridge, commands };
};

/**
 * How `effect` stands on a clock the test moves: whether it ended before
 * 1 second, and its exit at 1 second, none while it still runs.
 */
const atTheCancellationDeadline = <TValue>(
  effect: Effect.Effect<TValue, MaiaClientError>,
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.exit(effect));
    yield* settle;
    yield* TestClock.adjust("999 millis");
    yield* settle;
    const early = fiber.pollUnsafe() !== undefined;
    yield* TestClock.adjust("1 millis");
    yield* settle;
    const done = fiber.pollUnsafe();
    yield* Fiber.interrupt(fiber);
    return {
      early,
      exit: done !== undefined && Exit.isSuccess(done) ? done.value : undefined,
    };
  });

void test("a cancel that never settles holds neither the rejection of a failed subscription nor a later cancel past the cancellation deadline", async () => {
  assert.equal(shellBridgePolicy.cancellationDeadline, "1 second");
  const failing = hangingCancel(() =>
    Effect.runPromise(Effect.fail(new Error("The relay could not start."))),
  );
  const admitted = hangingCancel(() => Promise.resolve());
  const [rejection, cancellation] = await Effect.runPromise(
    Effect.gen(function* () {
      const subscription = subscribeThroughShell(
        failing.bridge,
        SUBSCRIBE,
        listener().listen,
      );
      const cancel = yield* subscribeThroughShell(
        admitted.bridge,
        SUBSCRIBE,
        listener().listen,
      );
      return [
        yield* atTheCancellationDeadline(subscription),
        yield* atTheCancellationDeadline(cancel),
      ] as const;
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(rejection.early, false);
  assert.ok(rejection.exit !== undefined && Exit.isFailure(rejection.exit));
  assert.equal(
    Option.getOrUndefined(Exit.findErrorOption(rejection.exit))?.code,
    "transport_failure",
  );
  assert.deepEqual(failing.commands, [
    "observation_subscribe",
    "observation_cancel",
  ]);
  assert.equal(cancellation.early, false);
  assert.ok(
    cancellation.exit !== undefined && Exit.isSuccess(cancellation.exit),
  );
  assert.deepEqual(admitted.commands, [
    "observation_subscribe",
    "observation_cancel",
  ]);
});
