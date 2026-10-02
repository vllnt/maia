import assert from "node:assert/strict";
import test from "node:test";

import type { NodeChange } from "@maiaos/client-core/presentation";
import { type Cause, Effect, Exit, Queue, Stream } from "effect";

import {
  type ObservationRelayEvent,
  observationSubscribe,
  relayToQueue,
} from "./observation.ts";

const frame = (patch: Record<string, unknown>) => ({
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
    correlationId: "observation_one",
    operationId: "observe.events",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    sequence: "1",
    streamId: "stream_one",
    terminal: false,
    ...patch,
  }),
});

const sessionEventFields = {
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
const sessionEvent = frame(sessionEventFields);

const relay = (events: readonly ObservationRelayEvent[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* Queue.make<NodeChange, Cause.Done | Error>();
      events.forEach((event) => {
        relayToQueue(queue as never, "observation_one", event);
      });
      return yield* Effect.exit(Stream.runCollect(Stream.fromQueue(queue)));
    }),
  );

void test("the subscription carries no credential for the native relay to replace", () => {
  const subscribe = observationSubscribe("observation_one", "instance_one");
  assert.equal("authentication" in subscribe, false);
  assert.deepEqual(subscribe.parameters.scopes, [
    { instanceId: "instance_one", kind: "node" },
  ]);
});

void test("relays committed Session changes and ends on a terminal frame", async () => {
  const exit = await relay([
    sessionEvent,
    frame({ data: {}, kind: "heartbeat" }),
    frame({
      data: {
        headEventCursor: "9",
        oldestAvailableEventCursor: "1",
        reason: "cursor_expired",
        recovery: "resubscribe-without-cursor",
      },
      kind: "gap",
      terminal: true,
    }),
  ]);
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value, [
    {
      aggregateTypes: ["session"],
      changed: [{ id: "session_one", revision: "5", type: "session" }],
      kind: "records",
    },
  ]);
});

void test("a closed relay or a foreign frame fails the subscription", async () => {
  const closed = await relay([{ kind: "closed", reason: "transport_failed" }]);
  const foreign = await relay([
    frame({ ...sessionEventFields, correlationId: "observation_other" }),
  ]);
  assert.ok(Exit.isFailure(closed));
  assert.ok(Exit.isFailure(foreign));
});
