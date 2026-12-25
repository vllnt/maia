import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";

import type * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { Deferred, Effect } from "effect";
import { expect } from "vitest";

import { quietObservationCommits } from "../../../testing/observation-commits.js";
import { makeNodeRuntimeError } from "../../errors/index.js";
import type { NodeApiServerInput } from "../http-routes/index.js";
import { localNodeErrorResponse } from "../request/index.js";
import { NodeApiServer } from "../server.js";

import {
  cursorSigningKey,
  instanceId,
  openWebSocket,
  token,
} from "./observation-socket.js";

// Shared by the Node API server tests: a fixture server input, the loopback
// HTTP peers that probe its connection admission, and request builders.

export const observationCapacity = 8;

// The listener drops the 15th socket; sockets 11 to 14 still get an answer.
export const socketCapacity = 14;

export const response = (correlationId: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId,
    kind: "response",
    messageId: `response_${randomUUID().replaceAll("-", "")}`,
    payload: {
      ok: true,
      result: { items: [], method: "project.list" },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

const emptyJournal = (): NodeApiServerInput["database"] => ({
  listObservationRecords: () => Effect.succeed([]),
  observationCommits: quietObservationCommits,
  readEventJournalSnapshot: (identities) =>
    Effect.succeed({
      aggregates: identities.map((identity) => ({
        ...identity,
        revision: "0",
      })),
      eventCursor: "0",
      oldestAvailableEventCursor: "1",
    }),
});

const executeFixtureRequest: NodeApiServerInput["executeRequest"] = (
  request,
  provided,
) =>
  Effect.succeed(
    provided === token
      ? { response: response(request.messageId), stop: false }
      : {
          rejected: "authentication_failed",
          response: localNodeErrorResponse(
            makeNodeRuntimeError(
              "authentication_failed",
              "Local authentication failed.",
            ),
            request.messageId,
          ),
          stop: false,
        },
  );

export const input = (): NodeApiServerInput => ({
  cursorSigningKey,
  database: emptyJournal(),
  executeRequest: executeFixtureRequest,
  instanceId,
  localCredential: token,
  requestForce: Effect.void,
  requestStop: Effect.void,
});

export const requestEnvelope = (messageId: string) => ({
  kind: "request" as const,
  messageId,
  payload: {
    method: "project.list" as const,
    parameters: { afterCursor: "0", limit: 1 },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

export const post = (
  origin: string,
  options: {
    readonly body?: string;
    readonly credential?: string;
    readonly extraHeaders?: readonly (readonly [string, string])[];
    readonly signal?: AbortSignal;
  } = {},
) => {
  const headers = new Headers([
    ["authorization", `Bearer ${options.credential ?? token}`],
    ["content-type", "application/json"],
  ]);
  (options.extraHeaders ?? []).forEach(([name, value]) => {
    headers.set(name, value);
  });
  return fetch(`${origin}/api/v1/operations`, {
    body: options.body ?? JSON.stringify(requestEnvelope("request_http_01")),
    headers,
    method: "POST",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
};

export const withServer = <TValue, TError = never>(
  use: (origin: string) => Effect.Effect<TValue, TError>,
  serverInput = input(),
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const service = yield* NodeApiServer;
      const server = yield* service.acquire(serverInput);
      return yield* use(server.origin);
    }),
  ).pipe(Effect.provide(NodeApiServer.layer));

type HeaderPeerSignals = {
  readonly closed: Deferred.Deferred<true>;
  readonly connected: Deferred.Deferred<true, Error>;
  readonly dataReceived: Deferred.Deferred<true>;
  readonly ended: Deferred.Deferred<true>;
  readonly received: { text: string };
};

const watchHeaderPeer = (peer: Socket, signals: HeaderPeerSignals): void => {
  const { closed, connected, dataReceived, ended, received } = signals;
  peer.once("end", () => {
    Deferred.doneUnsafe(ended, Effect.succeed(true));
  });
  peer.once("connect", () => {
    Deferred.doneUnsafe(connected, Effect.succeed(true));
  });
  peer.once("error", (error) => {
    Deferred.doneUnsafe(connected, Effect.fail(error));
  });
  peer.once("close", () => {
    Deferred.doneUnsafe(closed, Effect.succeed(true));
  });
  peer.on("data", (data: Buffer) => {
    const next = received.text + data.toString("utf8");
    if (next.length > 8192) {
      peer.destroy();
      return;
    }
    received.text = next;
    Deferred.doneUnsafe(dataReceived, Effect.succeed(true));
  });
};

const connectHeaderPeer = (
  origin: string,
  allowHalfOpen: boolean,
  signals: HeaderPeerSignals,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const url = new URL(origin);
      const peer = createConnection({
        allowHalfOpen,
        host: url.hostname,
        port: Number(url.port),
      });
      watchHeaderPeer(peer, signals);
      return peer;
    }),
    (peer) =>
      Effect.sync(() => {
        peer.destroy();
      }),
  );

export const acquireHeaderPeer = (origin: string, allowHalfOpen = false) =>
  Effect.gen(function* () {
    const signals: HeaderPeerSignals = {
      closed: yield* Deferred.make<true>(),
      connected: yield* Deferred.make<true, Error>(),
      dataReceived: yield* Deferred.make<true>(),
      ended: yield* Deferred.make<true>(),
      received: { text: "" },
    };
    const socket = yield* connectHeaderPeer(origin, allowHalfOpen, signals);
    yield* Deferred.await(signals.connected);
    return {
      closed: signals.closed,
      dataReceived: signals.dataReceived,
      ended: signals.ended,
      received: Effect.sync(() => signals.received.text),
      socket,
    };
  });

export const expectLifecycleResponse = (origin: string) =>
  Effect.gen(function* () {
    const result = yield* Effect.promise((signal) =>
      post(origin, { body: shutdownBody, signal }),
    );
    expect(result.status).toBe(200);
    expect(yield* Effect.promise(() => result.json())).toMatchObject({
      payload: { ok: true, result: { method: "node.shutdown" } },
    });
  });

export const pipelineRequest = (
  origin: string,
  messageId: string,
  method: "node.shutdown" | "project.list",
) => {
  const envelope = requestEnvelope(messageId);
  const body = JSON.stringify(
    method === "node.shutdown"
      ? { ...envelope, payload: { method, parameters: {} } }
      : envelope,
  );
  return `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`;
};

export const acquireObservationPeer = (origin: string, autoPong = true) =>
  Effect.acquireRelease(
    Effect.promise(() => openWebSocket(origin, autoPong)),
    (socket) =>
      Effect.sync(() => {
        socket.terminate();
      }),
  );

export const shutdownBody = JSON.stringify({
  ...requestEnvelope("request_reserved_shutdown"),
  payload: { method: "node.shutdown", parameters: {} },
});

export const shutdownResponse = (correlationId: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId,
    kind: "response",
    messageId: "response_reserved_shutdown",
    payload: { ok: true, result: { accepted: true, method: "node.shutdown" } },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

export const receiveControl = (
  socket: NodeWS.WebSocket,
  event: "ping" | "pong",
  payload?: Buffer,
) =>
  Effect.callback<Buffer, Error>((resume) => {
    const onData = (data: Buffer): void => {
      resume(Effect.succeed(data));
    };
    const onClose = (): void => {
      resume(Effect.fail(new Error("Peer closed before the control frame.")));
    };
    socket.once(event, onData);
    socket.once("close", onClose);
    if (payload !== undefined) socket.ping(payload);
    return Effect.sync(() => {
      socket.off(event, onData);
      socket.off("close", onClose);
    });
  });

export const writePipelineBytes = (
  peer: Effect.Success<ReturnType<typeof acquireHeaderPeer>>,
  bytes: string | Uint8Array,
) =>
  Effect.callback<true, Error>((resume) => {
    peer.socket.write(bytes, (error) => {
      resume(
        error instanceof Error ? Effect.fail(error) : Effect.succeed(true),
      );
    });
  });
