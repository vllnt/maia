import assert from "node:assert/strict";
import test from "node:test";

import { nodeChangesSubscribe } from "../node-changes/effect.js";
import type { StreamRelayEvent } from "../stream/index.js";

import { createShellStreamRelay, type ShellStreamInvoke } from "./index.js";
import { scriptedShell } from "./testing/scripted-shell.js";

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
