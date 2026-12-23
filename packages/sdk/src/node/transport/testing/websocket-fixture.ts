import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
} from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import { INSTANCE_ID } from "../../../testing/node-status.js";
import type {
  NodeApiObservationOptions,
  SessionAttachOptions,
} from "../options.js";

type FakeSocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
};

type FakeSocketListener = (event: FakeSocketEvent) => void;

type FakeSocketClose = { code?: number; reason?: string };

/**
 * A WebSocket the test drives. It resolves `listening` once the SDK has
 * installed all four listeners, `firstSent` on its first frame and
 * `firstClosed` when the SDK first closes it, so a test waits on the event,
 * not on event-loop turns.
 */
export class FakeWebSocket {
  private readonly listeners = new Map<string, Set<FakeSocketListener>>();
  readonly closed: FakeSocketClose[] = [];
  readonly firstClosed = Deferred.makeUnsafe<FakeSocketClose>();
  readonly firstSent = Deferred.makeUnsafe<string>();
  readonly listening = Deferred.makeUnsafe<true>();
  readyState = 0;
  readonly sent: string[] = [];

  addEventListener(type: string, listener: FakeSocketListener): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
    if (this.listenersReady())
      Deferred.doneUnsafe(this.listening, Effect.succeed(true));
  }

  close(code?: number, reason?: string): void {
    const close = {
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    };
    this.closed.push(close);
    this.readyState = 3;
    Deferred.doneUnsafe(this.firstClosed, Effect.succeed(close));
  }

  emitClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  emitMessage(data: unknown): void {
    this.emit("message", { data });
  }

  listenersReady(): boolean {
    return ["close", "error", "message", "open"].every(
      (type) => (this.listeners.get(type)?.size ?? 0) > 0,
    );
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  removeEventListener(type: string, listener: FakeSocketListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
    Deferred.doneUnsafe(this.firstSent, Effect.succeed(data));
  }

  private emit(type: string, event: FakeSocketEvent): void {
    this.listeners.get(type)?.forEach((listener) => {
      listener(event);
    });
  }
}

/** Waits for the fake socket's event. */
export const awaitSocket = <TValue>(
  event: Deferred.Deferred<TValue>,
): Promise<TValue> => Effect.runPromise(Deferred.await(event));

const LOOPBACK_AT = {
  origin: "http://127.0.0.1:12345",
  url: "ws://127.0.0.1:12345/api/v1/observations",
};

export const observationOptions = (
  socket: FakeWebSocket,
  signal?: AbortSignal,
  at = LOOPBACK_AT,
): NodeApiObservationOptions => ({
  credential: randomBytes(32).toString("base64url"),
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin: at.origin,
    transport: "http-websocket" as const,
  },
  ...(signal === undefined ? {} : { signal }),
  subscribe: {
    kind: "subscribe" as const,
    messageId: "observation_sdk_01",
    operationId: "observe.events" as const,
    parameters: {
      maxBatchRecords: 8,
      scopes: [{ instanceId: INSTANCE_ID, kind: "node" as const }],
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
  },
  webSocketFactory: (url: string, protocols: readonly string[]) => {
    assert.equal(url, at.url);
    assert.deepEqual(protocols, [NODE_API_WEBSOCKET_PROTOCOL]);
    return socket;
  },
});

export const observationResetFrame = (): NodeApiObservationFrame => ({
  correlationId: "observation_sdk_01",
  data: {
    current: {
      instanceId: INSTANCE_ID,
      policyRevision: "0",
      principalId: "principal_local",
      scopeDigest: `sha256:${"a".repeat(64)}`,
    },
    reason: "cursor_invalid",
    recovery: "reauthenticate-and-resnapshot",
  },
  kind: "reset",
  operationId: "observe.events",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  sequence: "0",
  streamId: "stream_sdk_01",
  terminal: true,
});

export const attachOptions = (socket: FakeWebSocket): SessionAttachOptions => {
  const { subscribe: _subscribe, ...options } = observationOptions(socket);
  return {
    ...options,
    request: {
      kind: "subscribe",
      messageId: "attach_sdk_01",
      operationId: "session.attach",
      parameters: {
        after: { epoch: INSTANCE_ID, sequence: 4 },
        sessionId: "session_sdk",
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
    },
  };
};

export const attachFrame = (
  body: Pick<SessionAttachFrame, "data" | "kind" | "terminal">,
): SessionAttachFrame =>
  sessionAttachFrameSchema.parse({
    correlationId: "attach_sdk_01",
    ...body,
    operationId: "session.attach",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_sdk_attach",
  });
