import type { StreamRelayEvent } from "@maiaos/sdk";
import { type Duration, Effect } from "effect";
import { TestClock } from "effect/testing";

import type { ShellBridge } from "../shell";

type Call = {
  readonly command: string;
  readonly parameters: Record<string, unknown>;
};

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

const CHECKPOINT = {
  coverage: "complete",
  cursor: `scur_${"c".repeat(48)}`,
  eventCursor: "9",
  instanceId: "instance_one",
  policyRevision: "1",
  principalId: "principal_one",
  scopeDigest: `sha256:${"a".repeat(64)}`,
};

const SESSION_RECORD = {
  aggregateId: "session_one",
  aggregateRevision: "5",
  aggregateType: "session",
  eventCursor: "9",
  eventType: "turn.completed",
  recordedAt: "2026-09-30T00:00:00.000Z",
  schemaVersion: "maia.node-observation/v1",
};

/** The Node's change of one Session, as the shell sends it on a subscription's channel. */
const sessionChanged = (correlationId: string): StreamRelayEvent => ({
  kind: "frame",
  text: JSON.stringify({
    checkpoint: CHECKPOINT,
    correlationId,
    data: { records: [SESSION_RECORD] },
    kind: "event",
    operationId: "observe.events",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    sequence: "1",
    streamId: "stream_one",
    terminal: false,
  }),
});

/**
 * A shell a test drives: it records each call, sends one change on the
 * channel a change subscription opened, and refuses every Node request
 * with the shell's typed `reason`.
 */
export const fakeShell = (reason = "request_denied") => {
  const calls: Call[] = [];
  const channels: ((event: StreamRelayEvent) => void)[] = [];
  const bridge: ShellBridge = {
    command: (command, parameters = {}) => {
      calls.push({ command, parameters });
      if (command === "observation_subscribe") {
        const messageId = String(fieldOf(parameters.subscribe, "messageId"));
        channels.at(-1)?.(sessionChanged(messageId));
      }
      return Promise.resolve();
    },
    openChannel: (onEvent) => {
      channels.push(onEvent);
      return { channel: channels.length };
    },
    projection: "desktop",
    request: (command, parameters) => {
      calls.push({ command, parameters });
      return Promise.reject(Object.assign(new Error("refused"), { reason }));
    },
  };
  return { bridge, calls };
};

export const idle = TestClock.withLive(Effect.sleep("10 millis"));

export const pass = (duration: Duration.Input) =>
  idle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(idle));

/** Waits, up to two seconds, until the shell has seen `count` calls, so the clock moves after the page subscribed. */
export const callsReach = (calls: readonly Call[], count: number) =>
  Effect.andThen(
    idle,
    Effect.sync(() => calls.length),
  ).pipe(Effect.repeat({ times: 200, until: (seen) => seen >= count }));

/** A shell that records each call and never answers a Node request, as when a page cache restore lost the answer. */
export const silentShell = () => {
  const calls: Call[] = [];
  const bridge: ShellBridge = {
    command: (command, parameters = {}) => {
      calls.push({ command, parameters });
      return Promise.resolve();
    },
    openChannel: () => ({ channel: 1 }),
    projection: "desktop",
    request: (command, parameters) => {
      calls.push({ command, parameters });
      return Effect.runPromise(Effect.never);
    },
  };
  return { bridge, calls };
};
