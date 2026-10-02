import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Stream } from "effect";

import {
  MaiaClientError,
  type NodeChange,
  type NodeChangesRelayEvent,
  type NodeChangesSubscribe,
  watchNodeChanges,
} from "../index.js";

const frame = (patch: Record<string, unknown>): NodeChangesRelayEvent => ({
  kind: "frame",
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

const sessionEvent = frame({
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
});

/** A relay that replays `events` once subscribed and records what it saw. */
const relay = (events: readonly NodeChangesRelayEvent[]) => {
  const seen: { cancelled: number; subscribe?: NodeChangesSubscribe } = {
    cancelled: 0,
  };
  return {
    seen,
    transport: (
      subscribe: NodeChangesSubscribe,
      onEvent: (event: NodeChangesRelayEvent) => void,
    ) => {
      seen.subscribe = subscribe;
      queueMicrotask(() => {
        events.forEach(onEvent);
      });
      return Promise.resolve(() => {
        seen.cancelled += 1;
      });
    },
  };
};

const collect = async (
  events: readonly NodeChangesRelayEvent[],
): Promise<{
  readonly changes: readonly NodeChange[];
  readonly error?: unknown;
  readonly seen: ReturnType<typeof relay>["seen"];
}> => {
  const { seen, transport } = relay(events);
  try {
    const changes = await Effect.runPromise(
      Stream.runCollect(
        Stream.fromAsyncIterable(
          watchNodeChanges(transport, {
            instanceId: "instance_one",
            messageId: "observation_one",
          }),
          (error) => error,
        ),
      ),
    );
    return { changes, seen };
  } catch (error) {
    return { changes: [], error, seen };
  }
};

void test("subscribes to one Node instance without a credential and turns commits into changes", async () => {
  const { changes, error, seen } = await collect([
    frame({ data: { aggregates: [] }, kind: "snapshot", sequence: "0" }),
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
  assert.equal(error, undefined);
  assert.deepEqual(seen.subscribe, {
    kind: "subscribe",
    messageId: "observation_one",
    operationId: "observe.events",
    parameters: {
      maxBatchRecords: seen.subscribe?.parameters.maxBatchRecords,
      scopes: [{ instanceId: "instance_one", kind: "node" }],
    },
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
  });
  assert.deepEqual(changes, [
    { kind: "resync" },
    {
      aggregateTypes: ["session"],
      changed: [{ id: "session_one", revision: "5", type: "session" }],
      kind: "records",
    },
  ]);
  assert.equal(seen.cancelled, 1);
});

void test("fails on a closed relay, a foreign correlation or a malformed frame", async () => {
  const failures = await Promise.all([
    collect([{ kind: "closed", reason: "lost" }]),
    collect([
      frame({
        correlationId: "observation_other",
        data: {},
        kind: "heartbeat",
      }),
    ]),
    collect([{ kind: "frame", text: "{not json" }]),
    collect([{ kind: "frame", text: "x".repeat(2 * 1024 * 1024) }]),
  ]);
  assert.deepEqual(
    failures.map(({ error }) =>
      error instanceof MaiaClientError ? error.code : error,
    ),
    [
      "transport_failure",
      "invalid_response",
      "invalid_response",
      "invalid_response",
    ],
  );
  assert.deepEqual(
    failures.map(({ seen }) => seen.cancelled),
    [1, 1, 1, 1],
  );
});
