import assert from "node:assert/strict";
import test from "node:test";

import type { StreamRelayEvent } from "@maiaos/sdk";
import type { invoke } from "@tauri-apps/api/core";
import { Effect, Exit, Stream } from "effect";

import { makeDesktopNodeChanges } from "./observation.ts";

type Subscribe = {
  readonly authentication?: unknown;
  readonly messageId: string;
  readonly parameters: { readonly scopes: unknown };
};

const frame = (correlationId: string, patch: Record<string, unknown>) => ({
  kind: "frame" as const,
  text: JSON.stringify({
    checkpoint: {
      coverage: "complete",
      cursor: `scur_${"c".repeat(48)}`,
      eventCursor: "9",
      instanceId: "instance_one",
      policyRevision: "1",
      principalId: "principal_one",
      scopeDigest: `sha256:${"a".repeat(64)}`,
    },
    correlationId,
    operationId: "observe.events",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    sequence: "1",
    streamId: "stream_one",
    terminal: false,
    ...patch,
  }),
});

const sessionEvent = {
  data: {
    records: [
      {
        aggregateId: "session_one",
        aggregateRevision: "5",
        aggregateType: "session",
        eventCursor: "9",
        eventType: "turn.completed",
        recordedAt: "2026-09-30T00:00:00.000Z",
        schemaVersion: "maia.node-observation/v1",
      },
    ],
  },
  kind: "event",
};

/**
 * A native bridge that answers each subscription with `frames`, sent to the
 * channel after it subscribes, and records what the renderer asked for.
 */
const fakeBridge = (
  frames: (messageId: string) => readonly StreamRelayEvent[],
) => {
  const calls: { readonly args: unknown; readonly command: string }[] = [];
  const bridge = ((command: string, arguments_?: Record<string, unknown>) => {
    calls.push({ args: arguments_, command });
    if (command === "observation_subscribe") {
      const subscribe = arguments_?.subscribe as Subscribe;
      const send = arguments_?.frames as (event: StreamRelayEvent) => void;
      queueMicrotask(() => {
        frames(subscribe.messageId).forEach(send);
      });
    }
    return Promise.resolve();
  }) as typeof invoke;
  return { bridge, calls };
};

const openChannel = (onEvent: (event: StreamRelayEvent) => void) => onEvent;

void test("relays committed Session changes and cancels the native subscription", async () => {
  const { bridge, calls } = fakeBridge((messageId) => [
    frame(messageId, sessionEvent),
    frame(messageId, { data: {}, kind: "heartbeat" }),
  ]);
  const changes = await Effect.runPromise(
    Stream.runCollect(
      Stream.take(
        makeDesktopNodeChanges(bridge, openChannel).watch("instance_one"),
        1,
      ),
    ),
  );
  assert.deepEqual(changes, [
    {
      aggregateTypes: ["session"],
      changed: [{ id: "session_one", revision: "5", type: "session" }],
      kind: "records",
    },
  ]);
  const subscribed = calls.find(
    (call) => call.command === "observation_subscribe",
  )?.args as { subscribe: Subscribe; subscriptionId: string };
  // The native relay adds the credential; the renderer never holds one.
  assert.equal("authentication" in subscribed.subscribe, false);
  assert.match(subscribed.subscriptionId, /^observation_[0-9a-f]{32}$/u);
  assert.equal(subscribed.subscribe.messageId, subscribed.subscriptionId);
  assert.deepEqual(subscribed.subscribe.parameters.scopes, [
    { instanceId: "instance_one", kind: "node" },
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    calls.filter((call) => call.command === "observation_cancel"),
    [
      {
        args: { subscriptionId: subscribed.subscriptionId },
        command: "observation_cancel",
      },
    ],
  );
});

void test("a foreign or unreadable frame fails the watch as invalid", async () => {
  const { bridge } = fakeBridge(() => [
    frame("observation_other", sessionEvent),
  ]);
  const exit = await Effect.runPromise(
    Effect.exit(
      Stream.runCollect(
        makeDesktopNodeChanges(bridge, openChannel).watch("instance_one"),
      ),
    ),
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(
    Exit.findErrorOption(exit).pipe((error) =>
      error._tag === "Some" ? error.value.reason : undefined,
    ),
    "invalid",
  );
});

void test("a relay that cannot subscribe fails the watch as offline", async () => {
  const bridge = (() =>
    Promise.reject(new Error("no relay"))) as unknown as typeof invoke;
  const exit = await Effect.runPromise(
    Effect.exit(
      Stream.runCollect(
        makeDesktopNodeChanges(bridge, openChannel).watch("instance_one"),
      ),
    ),
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(
    Exit.findErrorOption(exit).pipe((error) =>
      error._tag === "Some" ? error.value.reason : undefined,
    ),
    "offline",
  );
});

void test("a subscription the bridge refuses with a declared reason still fails the watch as offline", async () => {
  const bridge = (() =>
    Effect.runPromise(
      Effect.fail({ reason: "request_denied" }),
    )) as unknown as typeof invoke;
  const exit = await Effect.runPromise(
    Effect.exit(
      Stream.runCollect(
        makeDesktopNodeChanges(bridge, openChannel).watch("instance_one"),
      ),
    ),
  );
  assert.ok(Exit.isFailure(exit));
  assert.equal(
    Exit.findErrorOption(exit).pipe((error) =>
      error._tag === "Some" ? error.value.reason : undefined,
    ),
    "offline",
  );
});

void test("a closed relay resubscribes instead of failing the watch", async () => {
  let subscriptions = 0;
  const { bridge } = fakeBridge((messageId) => {
    subscriptions += 1;
    return subscriptions === 1
      ? [{ kind: "closed", reason: "transport_failed" }]
      : [frame(messageId, sessionEvent)];
  });
  const changes = await Effect.runPromise(
    Stream.runCollect(
      Stream.take(
        makeDesktopNodeChanges(bridge, openChannel).watch("instance_one"),
        1,
      ),
    ),
  );
  assert.equal(subscriptions, 2);
  assert.equal(changes.length, 1);
});
