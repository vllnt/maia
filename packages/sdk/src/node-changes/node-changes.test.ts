import assert from "node:assert/strict";
import test from "node:test";

import {
  type NodeChangesSubscribe,
  type StreamRelayEvent,
  watchNodeChanges,
} from "../index.js";

const frame = (patch: Record<string, unknown>): StreamRelayEvent => ({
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

/** A relay that answers every subscription with `events` and records what it saw. */
const relay = (events: readonly StreamRelayEvent[]) => {
  const seen: { cancelled: number; subscribed: NodeChangesSubscribe[] } = {
    cancelled: 0,
    subscribed: [],
  };
  return {
    seen,
    transport: (
      subscribe: NodeChangesSubscribe,
      onEvent: (event: StreamRelayEvent) => void,
    ) => {
      seen.subscribed.push(subscribe);
      events.forEach((event) => {
        onEvent(
          event.kind === "frame"
            ? {
                kind: "frame",
                text: event.text.replace(
                  "observation_one",
                  subscribe.messageId,
                ),
              }
            : event,
        );
      });
      return Promise.resolve(() => {
        seen.cancelled += 1;
      });
    },
  };
};

/** The first `count` changes; leaving the loop cancels the subscription. */
const takeChanges = async (
  { seen, transport }: ReturnType<typeof relay>,
  count: number,
) => {
  let next = 0;
  const changes: unknown[] = [];
  const iterator = watchNodeChanges(transport, {
    instanceId: "instance_one",
    newId: () => {
      next += 1;
      return `observation_${String(next)}`;
    },
  })[Symbol.asyncIterator]();
  const take = async (): Promise<void> => {
    if (changes.length >= count) return;
    const result = await iterator.next();
    if (result.done === true) return;
    changes.push(result.value);
    await take();
  };
  await take();
  await iterator.return?.();
  return { changes, seen };
};

const firstChanges = (events: readonly StreamRelayEvent[], count: number) =>
  takeChanges(relay(events), count);

void test("subscribes to one Node instance without a credential and turns commits and snapshots into changes", async () => {
  const { changes, seen } = await firstChanges(
    [
      frame({ data: { aggregates: [] }, kind: "snapshot", sequence: "0" }),
      sessionEvent,
      frame({ data: {}, kind: "heartbeat" }),
    ],
    2,
  );
  assert.deepEqual(seen.subscribed, [
    {
      kind: "subscribe",
      messageId: "observation_1",
      operationId: "observe.events",
      parameters: {
        maxBatchRecords: seen.subscribed[0]?.parameters.maxBatchRecords,
        scopes: [{ instanceId: "instance_one", kind: "node" }],
      },
      protocolVersion: "maia.protocol/v1alpha1",
      schemaVersion: "maia.node-api/v1",
    },
  ]);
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

void test("a gap yields a resync and the next subscription starts without a cursor", async () => {
  const { changes, seen } = await firstChanges(
    [
      sessionEvent,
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
    ],
    3,
  );
  assert.deepEqual(
    changes.map((change) => (change as { readonly kind: string }).kind),
    ["records", "resync", "records"],
  );
  assert.deepEqual(
    seen.subscribed.map((subscribe) => subscribe.parameters.afterCursor),
    [undefined, undefined],
  );
});

void test("a foreign or malformed frame fails the iteration", async () => {
  const failures = await Promise.all(
    [
      frame({
        correlationId: "observation_other",
        data: {},
        kind: "heartbeat",
      }),
      { kind: "frame" as const, text: "{not json" },
      { kind: "frame" as const, text: "x".repeat(2 * 1024 * 1024) },
    ].map((event) =>
      firstChanges([event], 1).then(
        () => "succeeded",
        (error: unknown) => (error as { readonly code?: string }).code,
      ),
    ),
  );
  assert.deepEqual(failures, [
    "invalid_response",
    "invalid_response",
    "invalid_response",
  ]);
});

const reset = (reason: string) => ({
  kind: "frame" as const,
  text: JSON.stringify({
    correlationId: "observation_one",
    data: {
      current: {
        instanceId: "instance_one",
        policyRevision: "2",
        principalId: "principal_one",
        scopeDigest: `sha256:${"a".repeat(64)}`,
      },
      reason,
      recovery: "reauthenticate-and-resnapshot",
    },
    kind: "reset",
    operationId: "observe.events",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    sequence: "2",
    streamId: "stream_one",
    terminal: true,
  }),
});

void test("a revoked policy ends the watch with the Node's reason instead of resubscribing", async () => {
  const outcome = await firstChanges([reset("policy_revoked")], 1).then(
    () => "succeeded",
    (error: unknown) =>
      (error as { readonly remoteError?: { readonly code: string } })
        .remoteError?.code,
  );
  assert.equal(outcome, "policy_revoked");
});

void test("a restarted Node ends the watch with epoch_changed and never resubscribes to the old instance", async () => {
  const observed = relay([
    reset("epoch_changed"),
    { kind: "closed", reason: "cursor_reset_required" },
  ]);
  const outcome = await takeChanges(observed, 10).then(
    () => "succeeded",
    (error_: unknown) => {
      const { code, remoteError } = error_ as {
        readonly code: string;
        readonly remoteError?: {
          readonly code: string;
          readonly retryable: boolean;
        };
      };
      return [code, remoteError?.code, remoteError?.retryable];
    },
  );
  assert.deepEqual(outcome, ["remote_error", "epoch_changed", false]);
  assert.deepEqual(
    observed.seen.subscribed.map((subscribe) => subscribe.parameters.scopes),
    [[{ instanceId: "instance_one", kind: "node" }]],
  );
});

void test("a cursor, policy or scope reset yields a resync and the next subscription starts without a cursor", async () => {
  const outcomes = await Promise.all(
    ["cursor_invalid", "policy_changed", "scope_changed"].map(
      async (reason) => {
        const { changes, seen } = await firstChanges(
          [sessionEvent, reset(reason)],
          3,
        );
        return {
          changes: changes.map(
            (change) => (change as { readonly kind: string }).kind,
          ),
          cursors: seen.subscribed.map(
            (subscribe) => subscribe.parameters.afterCursor,
          ),
        };
      },
    ),
  );
  assert.deepEqual(
    outcomes,
    Array.from({ length: 3 }, () => ({
      changes: ["records", "resync", "records"],
      cursors: [undefined, undefined],
    })),
  );
});
