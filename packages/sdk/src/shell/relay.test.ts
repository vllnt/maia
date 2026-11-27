import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { nodeChangesSubscribe } from "../node-changes/effect.js";
import { MaiaClientError } from "../request/index.js";
import type { StreamRelayEvent } from "../stream/index.js";

import {
  createShellStreamRelay,
  type ShellChannelOpener,
  type ShellStreamInvoke,
} from "./index.js";
import { scriptedShell, type ShellCall } from "./testing/scripted-shell.js";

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

void test("a subscription that fails after its channel opened is cancelled under the same ID, and the channel's later frames reach no listener", async () => {
  const shell = refusingShell({ reason: "saturated" });
  const { listen, received } = listener();
  await refused(shell, listen);
  assert.equal(shell.channels.length, 1);
  shell.channels.forEach((send) => {
    send({ kind: "frame", text: "late" });
    send({ kind: "closed", reason: "closed" });
  });
  assert.deepEqual(received, []);
  assert.deepEqual(
    shell.calls.map(({ command, parameters }) => [
      command,
      parameters.subscriptionId,
    ]),
    [
      ["observation_subscribe", "observation_1"],
      ["observation_cancel", "observation_1"],
    ],
  );
});
