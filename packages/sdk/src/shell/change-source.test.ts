import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError } from "../request/index.js";
import type { StreamRelayEvent } from "../stream/index.js";

import { createShellNodeChangeSource } from "./change-source.js";
import { createShellTransport, type ShellInvoke } from "./index.js";
import {
  fieldOf,
  numberedIds,
  scriptedShell,
  type ShellCall,
} from "./testing/scripted-shell.js";

const CURSOR = `scur_${"c".repeat(48)}`;

/** The six keys of a subscribe message the shell admits; it refuses a seventh. */
const ADMITTED_KEYS = [
  "kind",
  "messageId",
  "operationId",
  "parameters",
  "protocolVersion",
  "schemaVersion",
];

const frame = (body: Record<string, unknown>): StreamRelayEvent => ({
  kind: "frame",
  text: JSON.stringify({
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    streamId: "stream_one",
    terminal: false,
    ...body,
  }),
});

const sessionChanged = (correlationId: string) =>
  frame({
    checkpoint: {
      coverage: "complete",
      cursor: CURSOR,
      eventCursor: "9",
      instanceId: "instance_one",
      policyRevision: "1",
      principalId: "principal_one",
      scopeDigest: `sha256:${"a".repeat(64)}`,
    },
    correlationId,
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
    operationId: "observe.events",
    sequence: "1",
  });

const attached = (correlationId: string) =>
  frame({
    correlationId,
    data: { epoch: "epoch_one", mode: "replay", sessionId: "session_one" },
    kind: "attached",
    operationId: "session.attach",
  });

const sessionRecords = (correlationId: string) =>
  frame({
    correlationId,
    data: {
      records: [
        {
          epoch: "epoch_one",
          recordedAt: "2026-11-26T10:00:00.000Z",
          schemaVersion: "maia.session-stream/v1",
          sequence: 8,
          sessionId: "session_one",
          turnId: "turn_one",
          type: "turn.started",
        },
      ],
    },
    kind: "records",
    operationId: "session.attach",
  });

const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

const stalled = Effect.andThen(
  Effect.forEach(Array.from({ length: 20 }), () => settle, { discard: true }),
  Effect.fail(
    new MaiaClientError("transport_failure", "The stream stopped early."),
  ),
);

/** The first `count` items under a test clock that moves 500 ms per step. */
const first = <TItem>(
  stream: Stream.Stream<TItem, MaiaClientError>,
  count: number,
): Promise<readonly TItem[]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(stream, count)),
      );
      yield* Effect.forEach(
        Array.from({ length: 12 }),
        () => Effect.andThen(settle, TestClock.adjust("500 millis")),
        { discard: true },
      );
      return yield* Effect.raceFirst(Fiber.join(fiber), stalled);
    }).pipe(Effect.provide(TestClock.layer())),
  );

const sourceOver = (shell: ReturnType<typeof scriptedShell>) => {
  const newId = numberedIds();
  return createShellNodeChangeSource(
    shell.invoke,
    shell.openChannel,
    (prefix) => Effect.sync(() => newId(prefix)),
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The subscribe message a call handed to the shell. */
const subscribeOf = (call?: ShellCall): Record<string, unknown> => {
  const subscribe = call?.parameters.subscribe;
  assert.ok(isRecord(subscribe));
  return subscribe;
};

void test("Node changes subscribe under an observation ID, yield the Node's change and cancel the subscription when the watch ends", async () => {
  const shell = scriptedShell((messageId) => [sessionChanged(messageId)]);
  const changes = await first(
    sourceOver(shell).watchNodeChanges("instance_one"),
    1,
  );
  assert.deepEqual(changes, [
    {
      aggregateTypes: ["session"],
      changed: [{ id: "session_one", revision: "5", type: "session" }],
      kind: "records",
    },
  ]);
  const [subscribed, cancelled] = shell.calls;
  assert.equal(subscribed?.command, "observation_subscribe");
  assert.equal(subscribed?.parameters.subscriptionId, "observation_1");
  const subscribe = subscribeOf(subscribed);
  assert.deepEqual(Object.keys(subscribe).toSorted(), ADMITTED_KEYS);
  assert.equal(subscribe.messageId, "observation_1");
  assert.equal(subscribe.operationId, "observe.events");
  assert.deepEqual(fieldOf(subscribe.parameters, "scopes"), [
    { instanceId: "instance_one", kind: "node" },
  ]);
  assert.deepEqual(cancelled, {
    command: "observation_cancel",
    parameters: { subscriptionId: "observation_1" },
  });
  assert.equal(shell.calls.length, 2);
});

void test("one Session's items attach under an attach ID with the caller's cursor, yield its records and detach when the watch ends", async () => {
  const shell = scriptedShell((messageId) => [
    attached(messageId),
    sessionRecords(messageId),
  ]);
  const after = { epoch: "epoch_one", sequence: 7 };
  const items = await first(
    Stream.filter(
      sourceOver(shell).watchSession("session_one", after),
      (item) => item.kind === "records",
    ),
    1,
  );
  assert.deepEqual(
    items.flatMap((item) =>
      item.kind === "records"
        ? item.records.map(({ sequence }) => sequence)
        : [],
    ),
    [8],
  );
  const [attach, detach] = shell.calls;
  assert.equal(attach?.command, "session_attach");
  assert.equal(attach?.parameters.attachId, "attach_1");
  assert.deepEqual(attach?.parameters.frames, { channel: 1 });
  const subscribe = subscribeOf(attach);
  assert.deepEqual(Object.keys(subscribe).toSorted(), ADMITTED_KEYS);
  assert.equal(subscribe.messageId, "attach_1");
  assert.equal(subscribe.operationId, "session.attach");
  assert.deepEqual(subscribe.parameters, { after, sessionId: "session_one" });
  assert.deepEqual(detach, {
    command: "session_detach",
    parameters: { attachId: "attach_1" },
  });
  assert.equal(shell.calls.length, 2);
});

void test("a remote Node gets requests alone: its transport sends no observation subscribe, and a change subscription names no target", async () => {
  const requests: string[] = [];
  const invoke: ShellInvoke = (command) => {
    requests.push(command);
    return Effect.runPromise(Effect.fail({ reason: "node_unreachable" }));
  };
  const remote = createShellTransport(invoke, {
    newId: (prefix) => `${prefix}_1`,
    target: "remote:build",
  });
  await assert.rejects(
    remote.request({
      kind: "request",
      messageId: "request_shell",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
    MaiaClientError,
  );
  assert.deepEqual(requests, ["node_request"]);
  const shell = scriptedShell((messageId) => [sessionChanged(messageId)]);
  await first(sourceOver(shell).watchNodeChanges("instance_one"), 1);
  assert.deepEqual(Object.keys(shell.calls[0]?.parameters ?? {}).toSorted(), [
    "frames",
    "subscribe",
    "subscriptionId",
  ]);
});

/** A shell that refuses every subscription with `reason` and answers any other command. */
const refusingEvery = (reason: string): ReturnType<typeof scriptedShell> => {
  const shell = scriptedShell(() => []);
  return {
    ...shell,
    invoke: (command, parameters) =>
      command === "observation_subscribe" || command === "session_attach"
        ? Effect.runPromise(Effect.fail({ reason }))
        : shell.invoke(command, parameters),
  };
};

/** The code a stream that takes one item fails with. */
const failureCode = (
  stream: Stream.Stream<unknown, MaiaClientError>,
): Promise<string> =>
  first(stream, 1).then(
    () => "an item",
    (error: unknown) =>
      error instanceof MaiaClientError ? error.code : String(error),
  );

void test("a subscription the shell refuses fails its stream with the shell's reason as the code: denied Node changes as an invalid request, a saturated Session as saturated", async () => {
  assert.equal(
    await failureCode(
      sourceOver(refusingEvery("request_denied")).watchNodeChanges(
        "instance_one",
      ),
    ),
    "invalid_request",
  );
  assert.equal(
    await failureCode(
      sourceOver(refusingEvery("saturated")).watchSession("session_one"),
    ),
    "saturated",
  );
});

void test("a relay the shell closes is subscribed again under a fresh ID, after the last cursor", async () => {
  const shell = scriptedShell((messageId, subscription) =>
    subscription === 1
      ? [
          sessionChanged(messageId),
          { kind: "closed", reason: "transport_failed" },
        ]
      : [sessionChanged(messageId)],
  );
  const changes = await first(
    sourceOver(shell).watchNodeChanges("instance_one"),
    2,
  );
  assert.equal(changes.length, 2);
  const subscribes = shell.calls.filter(
    ({ command }) => command === "observation_subscribe",
  );
  assert.deepEqual(
    subscribes.map(({ parameters }) => parameters.subscriptionId),
    ["observation_1", "observation_2"],
  );
  assert.deepEqual(
    subscribes.map((call) =>
      fieldOf(subscribeOf(call).parameters, "afterCursor"),
    ),
    [undefined, CURSOR],
  );
});
