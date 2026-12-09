import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { createConnection } from "node:net";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  ROUTINE_TRIGGER_HEADERS,
  type RoutineTriggerCall,
  routineTriggerPath,
} from "@maiaos/protocol";
import { createNodeApiClient } from "@maiaos/sdk/node";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Logger,
  Metric,
  Queue,
  Ref,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { executeTriggerCall } from "../../routine/index.js";
import { quietObservationCommits } from "../../testing/observation-commits.js";
import {
  makeTriggerFixture,
  signingSecret,
} from "../../testing/routine-trigger.js";
import { signBody } from "../../webhooks/index.js";
import { makeNodeRuntimeError } from "../errors/index.js";

import { localNodeErrorResponse } from "./request/index.js";
import {
  NODE_API_MAX_CONNECTIONS,
  NodeApiServer,
  type NodeApiServerInput,
} from "./server.js";
import {
  decodeEarlyResponse,
  earlyClientFrame,
  earlyServerFrames,
} from "./testing/early-wire.js";
import {
  cursorForgedWithBearer,
  cursorSigningKey,
  nextClose,
  nextFrame,
  openWebSocket,
  subscribe,
  type SubscribeOptions,
  subscriptionText,
  token,
} from "./testing/observation-socket.js";
import {
  acquireHeaderPeer,
  acquireObservationPeer,
  expectLifecycleResponse,
  input,
  observationCapacity,
  pipelineRequest,
  post,
  receiveControl,
  requestEnvelope,
  response,
  shutdownBody,
  shutdownResponse,
  socketCapacity,
  withServer,
  writePipelineBytes,
} from "./testing/server-fixture.js";
import { spoofSocketPeer } from "./testing/socket-peer.js";

const nonControlCapacity = 9;
const sendMalformedUpgrade = (origin: string): Promise<void> => {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const socket = createConnection(Number(url.port), url.hostname);
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve();
    };
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.write(
        `GET /api/v1/observations HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: invalid\r\nSec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}\r\n\r\n`,
      );
    });
    socket.once("data", finish);
    socket.once("close", finish);
  });
};

const sendMalformedUpgrades = async (
  origin: string,
  remaining: number,
): Promise<void> => {
  if (remaining <= 0) return;
  await sendMalformedUpgrade(origin);
  await sendMalformedUpgrades(origin, remaining - 1);
};

const runWithServer = <TValue>(
  use: (origin: string) => Effect.Effect<TValue>,
): Promise<TValue> => Effect.runPromise(withServer(use));

const sendPartialBody = (
  origin: string,
  accepted: Deferred.Deferred<true, Error>,
) =>
  Effect.callback<string, Error>((resume) => {
    const request = httpRequest(`${origin}/api/v1/operations`, {
      headers: [
        "host",
        new URL(origin).host,
        "authorization",
        `Bearer ${token}`,
        "content-length",
        "100",
        "content-type",
        "application/json",
        "expect",
        "100-continue",
      ],
      method: "POST",
    });
    request.once("continue", () => {
      Deferred.doneUnsafe(accepted, Effect.succeed(true));
    });
    request.once("error", (error) => {
      Deferred.doneUnsafe(accepted, Effect.fail(error));
      resume(Effect.fail(error));
    });
    request.once("response", (result) => {
      Deferred.doneUnsafe(
        accepted,
        Effect.fail(new Error("Final response arrived before 100 Continue.")),
      );
      let body = "";
      result.setEncoding("utf8");
      result.on("data", (chunk: string) => {
        body += chunk;
      });
      result.once("end", () => {
        resume(Effect.succeed(body));
      });
    });
    request.flushHeaders();
    return Effect.sync(() => {
      request.destroy();
    });
  });

const pipelineTail = (
  origin: string,
  kind: "body" | "expect" | "headers" | "invalid_upgrade" | "upgrade",
) => {
  if (kind === "headers")
    return "POST /api/v1/operations HTTP/1.1\r\nX-Partial: ";
  const request = pipelineRequest(
    origin,
    "request_pipeline_tail",
    "node.shutdown",
  );
  if (kind === "body") return request.slice(0, -2);
  if (kind === "expect")
    return request.replace("\r\n\r\n", "\r\nExpect: 100-continue\r\n\r\n");
  const key =
    kind === "invalid_upgrade"
      ? "invalid"
      : Buffer.alloc(16, 5).toString("base64");
  return `GET /api/v1/observations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}\r\n\r\n`;
};

const exchangePipeline = (
  origin: string,
  count: number,
  method: "node.shutdown" | "project.list",
) =>
  Effect.callback<string, Error>((resume) => {
    const url = new URL(origin);
    const socket = createConnection(Number(url.port), url.hostname);
    let received = "";
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
      if (received.length > 65_536) {
        resume(Effect.fail(new Error("Pipeline response exceeded its bound.")));
      }
    });
    socket.once("error", (error) => {
      resume(Effect.fail(error));
    });
    socket.once("end", () => {
      resume(Effect.succeed(received));
    });
    socket.write(
      Array.from({ length: count }, (_, index) =>
        pipelineRequest(origin, `pipeline_${String(index)}`, method),
      ).join(""),
    );
    return Effect.sync(() => {
      socket.destroy();
    });
  });

const collectTerminalFrames = (
  socket: NodeWS.WebSocket,
  options: SubscribeOptions = {},
  additional: readonly (Buffer | string)[] = [],
) =>
  Effect.callback<readonly NodeApiObservationFrame[], Error>((resume) => {
    const frames: NodeApiObservationFrame[] = [];
    const onError = (error: Error): void => {
      resume(Effect.fail(error));
    };
    const onMessage = (data: NodeWS.RawData): void => {
      try {
        const frame = nodeApiObservationFrameSchema.parse(
          JSON.parse(data.toString()),
        );
        frames.push(frame);
        if (frame.terminal) resume(Effect.succeed(frames));
        else if (frames.length >= 8)
          onError(new Error("Missing terminal frame."));
      } catch (error) {
        onError(error instanceof Error ? error : new Error("Invalid frame."));
      }
    };
    socket.on("message", onMessage);
    socket.once("error", onError);
    subscribe(socket, options);
    additional.forEach((data) => {
      socket.send(data);
    });
    return Effect.sync(() => {
      socket.off("message", onMessage);
      socket.off("error", onError);
    });
  });

const observeUntilTerminal = (origin: string, options: SubscribeOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* Effect.acquireRelease(
        Effect.promise(() => openWebSocket(origin)),
        (value) =>
          Effect.sync(() => {
            value.terminate();
          }),
      );
      return yield* collectTerminalFrames(socket, options);
    }),
  );

const failingJournalInput = (): NodeApiServerInput => ({
  ...input(),
  database: {
    ...input().database,
    listObservationRecords: () =>
      Effect.fail(
        makeNodeRuntimeError("storage_failed", "Fixture end of journal."),
      ),
  },
});

const requireSnapshot = (frames: readonly NodeApiObservationFrame[]) => {
  const snapshot = frames[0];
  if (snapshot?.kind !== "snapshot") throw new Error("Expected a snapshot.");
  return snapshot;
};

const rewriteCursor = (
  cursor: string,
  changes: Record<string, string>,
  resign = true,
) => {
  const [payload, signature] = Buffer.from(cursor.slice(5), "base64url")
    .toString("utf8")
    .split(".");
  if (payload === undefined || signature === undefined)
    throw new Error("Invalid fixture cursor.");
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  const rewritten = Buffer.from(
    JSON.stringify({ ...claims, ...changes }),
  ).toString("base64url");
  const nextSignature = resign
    ? createHmac("sha256", cursorSigningKey)
        .update(rewritten)
        .digest("base64url")
    : signature;
  return `scur_${Buffer.from(`${rewritten}.${nextSignature}`).toString("base64url")}`;
};

const event = (
  eventCursor: string,
  aggregateId: string,
  aggregateType: string,
) => ({
  aggregateId,
  aggregateRevision: "1",
  aggregateType,
  eventCursor,
  eventType: `${aggregateType}.updated`,
  recordedAt: "2026-09-04T00:00:00.000Z",
  schemaVersion: "maia.node-observation/v1" as const,
});

const interruptObservationPeer = (
  socket: NodeWS.WebSocket,
  failure: "disconnect" | "invalid_utf8" | "oversized",
) =>
  Effect.promise(() => {
    const closed = nextClose(socket);
    if (failure === "disconnect") socket.close();
    else if (failure === "oversized") {
      socket.send(Buffer.alloc(MAX_NODE_API_OBSERVATION_FRAME_BYTES + 1));
    } else {
      socket.send(Buffer.from([255]), { binary: false });
    }
    return closed;
  });

const rejectedObservationUpgrade = (origin: string) =>
  Effect.scoped(
    Effect.acquireRelease(
      Effect.tryPromise({
        catch: (error) =>
          error instanceof Error ? error : new Error("Upgrade failed."),
        try: () => openWebSocket(origin),
      }),
      (socket) =>
        Effect.sync(() => {
          socket.terminate();
        }),
    ).pipe(
      Effect.match({
        onFailure: (error) => error.message,
        onSuccess: () => "accepted",
      }),
    ),
  );

// Override the public close boundary: receive the server's close without a reply.
// The owning scope still force-closes the peer on cleanup.
const acquireUnacknowledgedPeer = (origin: string) =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<true, Error>();
    const closeRequested = yield* Deferred.make<{
      readonly code?: number;
      readonly reason: string;
    }>();
    const closed = yield* Deferred.make<true>();
    const frames: NodeApiObservationFrame[] = [];
    let dataFrameCount = 0;
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => {
        class UnacknowledgedPeer extends NodeWS.WebSocket {
          override close(code?: number, reason?: Buffer | string): void {
            Deferred.doneUnsafe(
              closeRequested,
              Effect.succeed({ code, reason: reason?.toString() ?? "" }),
            );
          }
        }
        const peer = new UnacknowledgedPeer(
          `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
          NODE_API_WEBSOCKET_PROTOCOL,
        );
        peer.once("open", () => {
          Deferred.doneUnsafe(opened, Effect.succeed(true));
        });
        peer.on("error", (error) => {
          Deferred.doneUnsafe(opened, Effect.fail(error));
        });
        peer.once("close", () => {
          Deferred.doneUnsafe(closed, Effect.succeed(true));
        });
        peer.on("message", (data: NodeWS.RawData) => {
          dataFrameCount += 1;
          if (frames.length >= 4) {
            peer.terminate();
            return;
          }
          try {
            frames.push(
              nodeApiObservationFrameSchema.parse(JSON.parse(data.toString())),
            );
          } catch {
            peer.terminate();
          }
        });
        return peer;
      }),
      (peer) =>
        Effect.sync(() => {
          peer.terminate();
        }),
    );
    yield* Deferred.await(opened);
    return {
      closed,
      closeRequested,
      dataFrameCount: Effect.sync(() => dataFrameCount),
      frames: Effect.sync(() => [...frames]),
      socket,
    };
  });

const expectCloseAdmission = (payloadBytes: number) =>
  Effect.gen(function* () {
    const snapshots = yield* Metric.snapshot;
    const admission = snapshots.find(
      ({ id }) => id === "maia_node_observation_close_admission_total",
    );
    if (admission?.type !== "Frequency")
      throw new Error("Missing close admission metric.");
    expect(admission.state.occurrences.get("admitted")).toBe(1);
    expect(admission.state.occurrences.get("saturated")).toBe(0);
    expect(admission.state.occurrences.get("transport_failed")).toBe(0);
    const bytes = snapshots.find(
      ({ id }) => id === "maia_node_observation_close_payload_bytes",
    );
    if (bytes?.type !== "Histogram")
      throw new Error("Missing close byte metric.");
    expect(bytes.state.count).toBe(1);
    expect(bytes.state.max).toBe(payloadBytes);
  });

const closeInUpgradeHead = (origin: string) =>
  Effect.callback<Buffer, Error>((resume) => {
    const url = new URL(origin);
    const socket = createConnection(Number(url.port), url.hostname);
    let received = Buffer.alloc(0);
    socket.on("data", (data: Buffer) => {
      if (received.byteLength + data.byteLength > 8192) {
        resume(
          Effect.fail(
            new Error("Upgrade response exceeded the fixture limit."),
          ),
        );
        return;
      }
      received = Buffer.concat([received, data]);
    });
    socket.once("error", (error) => {
      resume(Effect.fail(error));
    });
    socket.once("end", () => {
      resume(Effect.succeed(received));
    });
    socket.write(
      Buffer.concat([
        Buffer.from(
          `GET /api/v1/observations HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 5).toString("base64")}\r\nSec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}\r\n\r\n`,
        ),
        // Masked close code 1000, sent with the HTTP upgrade rather than afterward.
        Buffer.from([136, 130, 1, 2, 3, 4, 3 ^ 1, 232 ^ 2]),
      ]),
    );
    return Effect.sync(() => {
      socket.destroy();
    });
  });

const sendEarlyObservation = (
  origin: string,
  frames: readonly Buffer[],
  options: {
    readonly extensionOffer?: string;
    readonly pongReceived: Deferred.Deferred<true>;
  },
) =>
  Effect.callback<
    {
      readonly bytes: Buffer;
      readonly termination: "end" | "reset";
    },
    Error
  >((resume) => {
    const url = new URL(origin);
    const socket = createConnection(Number(url.port), url.hostname);
    let received = Buffer.alloc(0);
    socket.on("data", (data: Buffer) => {
      try {
        if (received.byteLength + data.byteLength > 8192)
          throw new Error("Early upgrade response exceeds the fixture cap.");
        received = Buffer.concat([received, data]);
        const boundary = received.indexOf("\r\n\r\n");
        if (boundary < 0) return;
        const parsed = earlyServerFrames(received, boundary + 4);
        if (parsed?.some(({ opcode }) => opcode === 10))
          Deferred.doneUnsafe(options.pongReceived, Effect.succeed(true));
        const close = parsed?.at(-1);
        if (close?.opcode === 8 && !socket.writableEnded)
          socket.end(earlyClientFrame(close.payload, 8));
      } catch (error) {
        resume(
          Effect.fail(
            error instanceof Error
              ? error
              : new Error("Invalid early response."),
          ),
        );
      }
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      resume(
        error.code === "ECONNRESET"
          ? Effect.succeed({ bytes: received, termination: "reset" as const })
          : Effect.fail(error),
      );
    });
    socket.once("end", () => {
      resume(Effect.succeed({ bytes: received, termination: "end" }));
    });
    socket.write(
      Buffer.concat([
        Buffer.from(
          `GET /api/v1/observations HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 5).toString("base64")}\r\nSec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}\r\n${options.extensionOffer === undefined ? "" : `Sec-WebSocket-Extensions: ${options.extensionOffer}\r\n`}\r\n`,
        ),
        ...frames,
      ]),
    );
    return Effect.sync(() => {
      socket.destroy();
    });
  });

const earlyObservationInput = (mode: string) => {
  const original = Buffer.from(
    subscriptionText({
      maxBatchRecords: 1,
      messageId: "early_original",
      scopes: isolationScope("session_early"),
    }),
  );
  if (mode === "invalid_first")
    return [earlyClientFrame(Buffer.from("{")), earlyClientFrame(original)];
  if (mode === "wrong_bearer")
    return [
      earlyClientFrame(
        Buffer.from(subscriptionText({ credential: "x".repeat(43) })),
      ),
      earlyClientFrame(original),
    ];
  if (mode === "binary_first")
    return [earlyClientFrame(original, 2), earlyClientFrame(original)];
  if (mode === "ping")
    return [
      earlyClientFrame(Buffer.from("early-ping"), 9),
      earlyClientFrame(original),
    ];
  if (mode === "replacement")
    return [
      earlyClientFrame(original),
      earlyClientFrame(
        Buffer.from(
          subscriptionText({
            messageId: "early_replacement",
            scopes: isolationScope("session_other"),
          }),
        ),
      ),
    ];
  return [earlyClientFrame(original)];
};

describe("Node API co-written upgrade observation input", () => {
  it.each([
    "valid",
    "ping",
    "replacement",
    "invalid_first",
    "binary_first",
    "wrong_bearer",
  ] as const)(
    "handles %s input without replacing the first subscription",
    (mode) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reads = yield* Ref.make(0);
          const pages = yield* Ref.make(0);
          const pongReceived = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const response = yield* sendEarlyObservation(
                  origin,
                  earlyObservationInput(mode),
                  { pongReceived },
                );
                expect(response.termination).toBe("end");
                const result = decodeEarlyResponse(response.bytes);
                const accepted =
                  mode === "valid" || mode === "ping" || mode === "replacement";
                expect(result.pongs).toEqual(
                  mode === "ping" ? ["early-ping"] : [],
                );
                expect(yield* Ref.get(reads)).toBe(accepted ? 1 : 0);
                expect(yield* Ref.get(pages)).toBe(accepted ? 1 : 0);
                if (accepted) {
                  expect(result.data).toHaveLength(2);
                  const snapshot = requireSnapshot(result.data);
                  expect(snapshot).toMatchObject({
                    correlationId: "early_original",
                    data: {
                      aggregates: [
                        {
                          aggregateId: "session_early",
                          aggregateType: "session",
                          revision: "0",
                        },
                      ],
                    },
                    sequence: "0",
                  });
                  expect(result.data[1]).toMatchObject({
                    correlationId: snapshot.correlationId,
                    kind: "error",
                    sequence: "1",
                    streamId: snapshot.streamId,
                    terminal: true,
                  });
                  expect(result.reason).toBe("storage_failed");
                } else {
                  expect(result.data).toEqual([]);
                  expect(result.reason).toBe(
                    mode === "wrong_bearer"
                      ? "authentication_failed"
                      : "frame_invalid",
                  );
                }
                expect(result.code).toBe(
                  mode === "wrong_bearer"
                    ? NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed
                    : NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
                );
                const replacement = yield* acquireObservationPeer(origin);
                yield* verifyObservationInputBarrier(replacement, []);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("3 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Early observation fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                listObservationRecords: ({ limit }) =>
                  Ref.update(pages, (value) => value + 1).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        expect(limit).toBe(1);
                      }),
                    ),
                    Effect.andThen(
                      mode === "ping"
                        ? Deferred.await(pongReceived)
                        : Effect.void,
                    ),
                    Effect.andThen(
                      Effect.fail(
                        makeNodeRuntimeError(
                          "storage_failed",
                          "Fixture end of early stream.",
                        ),
                      ),
                    ),
                  ),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: (identities) =>
                  Ref.update(reads, (value) => value + 1).pipe(
                    Effect.andThen(
                      input().database.readEventJournalSnapshot(identities),
                    ),
                  ),
              },
              executeRequest: () =>
                Effect.die(new Error("Unexpected early operation.")),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
    5000,
  );
});

describe("Node API initial HTTP header deadline", () => {
  it.each(["idle", "partial", "drip"] as const)(
    "expires %s headers five seconds after acceptance without dispatch",
    (mode) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const dispatched = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const peer = yield* acquireHeaderPeer(origin);
                if (mode !== "idle")
                  yield* Effect.sync(() => {
                    peer.socket.write(
                      `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nX-Slow: `,
                    );
                  });
                yield* TestClock.adjust("4 seconds");
                if (mode === "drip")
                  yield* Effect.sync(() => {
                    peer.socket.write("x");
                  });
                yield* TestClock.adjust("999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                expect(yield* Ref.get(dispatched)).toBe(0);
                yield* TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                expect(yield* peer.received).toBe("");
                expect(yield* Ref.get(dispatched)).toBe(0);
                const result = yield* Effect.promise(() => post(origin));
                expect(result.status).toBe(200);
                yield* Effect.promise(() => result.arrayBuffer());
              }).pipe(Effect.scoped),
            {
              ...input(),
              executeRequest: (request, credential) =>
                Ref.update(dispatched, (count) => count + 1).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );

  it.each(["complete", "expire"] as const)(
    "keeps a separate body deadline after late headers: %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const dispatched = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const peer = yield* acquireHeaderPeer(origin);
                const body = JSON.stringify(
                  requestEnvelope("request_late_headers"),
                );
                yield* TestClock.adjust("4999 millis");
                yield* Effect.sync(() => {
                  peer.socket.write(
                    `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nExpect: 100-continue\r\n\r\n`,
                  );
                });
                yield* Deferred.await(peer.dataReceived);
                expect(yield* peer.received).toContain("100 Continue");
                yield* TestClock.adjust("4999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                expect(yield* Ref.get(dispatched)).toBe(0);
                yield* finish === "complete"
                  ? Effect.sync(() => {
                      peer.socket.write(body);
                    })
                  : TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                expect(yield* peer.received).toContain(
                  finish === "complete" ? "200 OK" : "deadline_exceeded",
                );
                expect(yield* Ref.get(dispatched)).toBe(
                  finish === "complete" ? 1 : 0,
                );
              }).pipe(Effect.scoped),
            {
              ...input(),
              executeRequest: (request, credential) =>
                Ref.update(dispatched, (count) => count + 1).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );

  it("bounds slow-header connections at the socket cap and releases them before admitting lifecycle control", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const dispatched = yield* Ref.make(0);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const peers = yield* Effect.forEach(
                Array.from({ length: socketCapacity }),
                () => acquireHeaderPeer(origin),
              );
              yield* TestClock.adjust("4999 millis");
              expect(yield* Ref.get(dispatched)).toBe(0);
              expect(
                yield* Effect.all(
                  peers.map((peer) => Deferred.isDone(peer.closed)),
                ),
              ).toEqual(peers.map(() => false));
              const denied = yield* acquireHeaderPeer(origin);
              yield* Deferred.await(denied.closed);
              yield* TestClock.adjust("1 millis");
              yield* Effect.all(
                peers.map((peer) => Deferred.await(peer.closed)),
              );
              const result = yield* Effect.promise(() =>
                post(origin, { body: shutdownBody }),
              );
              expect(result.status).toBe(200);
              yield* Effect.promise(() => result.arrayBuffer());
              expect(yield* Ref.get(dispatched)).toBe(1);
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Ref.update(dispatched, (count) => count + 1).pipe(
                Effect.as({
                  response: shutdownResponse(request.messageId),
                  stop: false,
                }),
              ),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    ));
});

describe("Node API failed executor socket ownership", () => {
  it.each(["handler", "finalizer", "interruption"] as const)(
    "closes the socket after %s failure without a peer FIN or fabricated reply",
    (mode) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const defect = new Error("Injected request cleanup fixture defect.");
          const exits = yield* Effect.acquireRelease(
            Queue.make<{
              readonly exit: Exit.Exit<unknown, unknown>;
              readonly messageId: string;
            }>({ capacity: 1, strategy: "dropping" }),
            Queue.shutdown,
          );
          const calls = yield* Ref.make(0);
          const reads = yield* Ref.make(0);
          const stops = yield* Ref.make(0);
          const forces = yield* Ref.make(0);
          const baseline = input();
          const forbiddenRead = Ref.update(reads, (count) => count + 1).pipe(
            Effect.andThen(
              Effect.die(new Error("Unexpected defect fixture journal read.")),
            ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const attempts = NODE_API_MAX_CONNECTIONS * 2;
                const peers = yield* Effect.forEach(
                  Array.from(
                    { length: attempts },
                    (_, index) => `request_defect_${String(index)}`,
                  ),
                  (messageId) =>
                    Effect.gen(function* () {
                      const peer = yield* acquireHeaderPeer(origin, true);
                      const body = JSON.stringify(requestEnvelope(messageId));
                      yield* writePipelineBytes(
                        peer,
                        `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`,
                      );
                      const result = yield* Queue.take(exits);
                      expect(result.messageId).toBe(messageId);
                      expect(Exit.isFailure(result.exit)).toBe(true);
                      if (Exit.isFailure(result.exit)) {
                        if (mode === "interruption")
                          expect(
                            Cause.hasInterruptsOnly(result.exit.cause),
                          ).toBe(true);
                        else
                          expect(Cause.squash(result.exit.cause)).toBe(defect);
                      }
                      yield* TestClock.withLive(
                        Deferred.await(peer.ended).pipe(
                          Effect.timeout("1 second"),
                        ),
                      );
                      expect(yield* peer.received).toBe("");
                      expect(peer.socket.writableEnded).toBe(false);
                      return peer;
                    }),
                );
                expect(yield* Ref.get(calls)).toBe(attempts);
                expect(yield* Ref.get(reads)).toBe(0);
                expect(yield* Ref.get(stops)).toBe(0);
                expect(yield* Ref.get(forces)).toBe(0);
                const client = createNodeApiClient({
                  credential: token,
                  endpoint: {
                    observationPath: NODE_API_OBSERVATION_PATH,
                    operationPath: NODE_API_OPERATION_PATH,
                    origin,
                    transport: "http-websocket",
                  },
                  fetch,
                });
                const failure = yield* Effect.tryPromise({
                  catch: (cause) => cause,
                  try: (signal) =>
                    client.listProjects(
                      { afterCursor: "0", limit: 1 },
                      { messageId: "request_defect_sdk", signal },
                    ),
                }).pipe(Effect.flip);
                expect(failure).toMatchObject({ code: "outcome_unknown" });
                expect((yield* Queue.take(exits)).messageId).toBe(
                  "request_defect_sdk",
                );
                expect(yield* Ref.get(calls)).toBe(attempts + 1);
                const healthy = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                );
                expect(healthy.status).toBe(200);
                const value: unknown = yield* Effect.promise(() =>
                  healthy.json(),
                );
                expect(value).toMatchObject({
                  correlationId: "request_http_01",
                  payload: { ok: true },
                });
                expect(yield* Ref.get(calls)).toBe(attempts + 1);
                expect(peers.every((peer) => !peer.socket.writableEnded)).toBe(
                  true,
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Executor defect fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...baseline,
              database: {
                listObservationRecords: () => forbiddenRead,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () => forbiddenRead,
              },
              executeRequest: (request, credential) => {
                if (request.messageId === "request_http_01")
                  return baseline.executeRequest(request, credential);
                const failure =
                  mode === "interruption"
                    ? Effect.interrupt
                    : Effect.die(defect);
                const failed =
                  mode === "finalizer"
                    ? baseline
                        .executeRequest(request, credential)
                        .pipe(Effect.ensuring(failure))
                    : failure;
                return Ref.update(calls, (count) => count + 1).pipe(
                  Effect.andThen(failed),
                  Effect.onExit((exit) =>
                    Queue.offer(exits, { exit, messageId: request.messageId }),
                  ),
                );
              },
              requestForce: Ref.update(forces, (count) => count + 1),
              requestStop: Ref.update(stops, (count) => count + 1),
            },
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
    10_000,
  );
});

/** The words a handler fault carries; the warning must never repeat them. */
const FAULT_WORDS = "fault fixture words that stay out of the log";

/** The executor's answer to `project.list` in each fault case. */
const faultOf = {
  defect: () => Effect.die(new Error(FAULT_WORDS)),
  envelope: (messageId: string) =>
    Effect.succeed({
      response: localNodeErrorResponse(
        makeNodeRuntimeError("internal_error", FAULT_WORDS),
        messageId,
      ),
      stop: false,
    }),
  failure: () =>
    Effect.fail(makeNodeRuntimeError("transport_failed", FAULT_WORDS)),
  interval: () =>
    Effect.fail(
      makeNodeRuntimeError("routine_interval_too_short", FAULT_WORDS),
    ),
  refusal: () =>
    Effect.fail(makeNodeRuntimeError("resource_not_found", FAULT_WORDS)),
} as const;

describe("Node API server-fault warning (#218)", () => {
  it.each([
    { code: "transport_failed", fault: "failure", status: 500 },
    { code: "internal_error", fault: "envelope", status: 500 },
    { code: "defect", fault: "defect", status: "no answer" },
    { code: undefined, fault: "refusal", status: 404 },
    { code: undefined, fault: "interval", status: 422 },
  ] as const)(
    "a handler $fault: answer $status, one warning with code $code, no payload",
    ({ code, fault, status }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const lines: unknown[][] = [];
          const logger = Logger.make(({ logLevel, message }) => {
            if (logLevel === "Warn") lines.push([message].flat());
          });
          const answered = yield* withServer(
            (origin) =>
              Effect.tryPromise({
                catch: (cause) => cause,
                try: () => post(origin),
              }).pipe(
                Effect.map((reply): "no answer" | number => reply.status),
                // A handler that dies closes the socket without an answer.
                Effect.orElseSucceed(() => "no answer" as const),
              ),
            {
              ...input(),
              executeRequest: (request) => faultOf[fault](request.messageId),
            },
          ).pipe(Effect.provide(Logger.layer([logger])));
          expect(answered).toBe(status);
          const warnings = lines.filter(
            ([name]) => name === "maia.node.operation_internal_error",
          );
          if (code === undefined) {
            expect(warnings).toEqual([]);
            return;
          }
          expect(warnings).toHaveLength(1);
          const fields = warnings[0]?.[1];
          expect(fields).toBeInstanceOf(Map);
          const entries = Object.fromEntries(fields as Map<string, unknown>);
          expect(Object.keys(entries).toSorted()).toEqual([
            "code",
            "correlationId",
            "durationMs",
            "operation",
          ]);
          expect(entries).toMatchObject({
            code,
            correlationId: "request_http_01",
            operation: "project.list",
          });
          expect(typeof entries.durationMs).toBe("number");
          const logged = JSON.stringify(
            lines,
            (_key: string, value: unknown): unknown =>
              value instanceof Map ? Object.fromEntries(value) : value,
          );
          expect(logged).not.toContain(FAULT_WORDS);
          expect(logged).not.toContain(token);
          expect(logged).not.toContain("afterCursor");
        }),
      ),
    10_000,
  );
});

describe("Node API native Expect handling", () => {
  it.each([
    {
      authenticated: true,
      expectation: "unsupported",
      finish: "withhold",
      status: 417,
    },
    {
      authenticated: false,
      expectation: "unsupported",
      finish: "withhold",
      status: 417,
    },
    {
      authenticated: false,
      expectation: "100-continue",
      finish: "withhold",
      status: 401,
    },
    {
      authenticated: true,
      expectation: "100-continue",
      finish: "complete",
      status: 200,
    },
    {
      authenticated: true,
      expectation: "100-continue",
      finish: "deadline",
      status: 504,
    },
  ] as const)(
    "handles $expectation with authenticated=$authenticated and $finish as $status",
    ({ authenticated, expectation, finish, status }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const calls = yield* Ref.make(0);
          const reads = yield* Ref.make(0);
          const forbiddenRead = Ref.update(reads, (count) => count + 1).pipe(
            Effect.andThen(
              Effect.die(
                new Error("Expect fixture must not read observations."),
              ),
            ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const body = JSON.stringify(
                  requestEnvelope("request_expect_01"),
                );
                const credential = authenticated ? token : "wrong-bearer";
                const attempts =
                  finish === "withhold" ? NODE_API_MAX_CONNECTIONS * 2 : 1;
                const peers = yield* Effect.forEach(
                  Array.from({ length: attempts }),
                  () =>
                    Effect.gen(function* () {
                      const peer = yield* acquireHeaderPeer(origin, true);
                      yield* writePipelineBytes(
                        peer,
                        `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${credential}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nExpect: ${expectation}\r\n\r\n`,
                      );
                      if (expectation === "unsupported") {
                        yield* Deferred.await(peer.dataReceived);
                        expect(yield* peer.received).toMatch(
                          /^HTTP\/1\.1 417 Expectation Failed\r\n/u,
                        );
                        yield* TestClock.adjust("4999 millis");
                        expect(yield* Deferred.isDone(peer.ended)).toBe(false);
                        expect(yield* Ref.get(calls)).toBe(0);
                        // No request event completed Maia's acceptance guard on this native path.
                        yield* TestClock.adjust("1 millis");
                      } else if (finish !== "withhold") {
                        yield* Deferred.await(peer.dataReceived);
                        expect(yield* peer.received).toBe(
                          "HTTP/1.1 100 Continue\r\n\r\n",
                        );
                        expect(yield* Ref.get(calls)).toBe(0);
                        if (finish === "complete")
                          yield* writePipelineBytes(peer, body);
                        else {
                          yield* TestClock.adjust("4999 millis");
                          expect(yield* Deferred.isDone(peer.ended)).toBe(
                            false,
                          );
                          expect(yield* Ref.get(calls)).toBe(0);
                          yield* TestClock.adjust("1 millis");
                        }
                      }
                      yield* Deferred.await(peer.ended);
                      const wire = yield* peer.received;
                      const reason =
                        new Map([
                          [200, "OK"],
                          [401, "Unauthorized"],
                          [417, "Expectation Failed"],
                          [504, "Gateway Timeout"],
                        ]).get(status) ?? "Unexpected status";
                      expect(wire.match(/HTTP\/1\.1 [^\r]+\r\n/gu)).toEqual([
                        ...(expectation === "100-continue"
                          ? ["HTTP/1.1 100 Continue\r\n"]
                          : []),
                        `HTTP/1.1 ${String(status)} ${reason}\r\n`,
                      ]);
                      expect(wire).toMatch(/\r\nConnection: close\r\n/iu);
                      expect(wire).not.toContain(token);
                      expect(wire).not.toContain("wrong-bearer");
                      if (status === 417) {
                        // Native expectation rejection has no Maia operation envelope.
                        expect(wire).not.toContain("correlationId");
                        expect(wire).not.toContain("payload");
                      } else {
                        const value = JSON.parse(
                          wire.slice(wire.lastIndexOf("\r\n\r\n") + 4),
                        ) as unknown;
                        if (status === 200)
                          expect(value).toMatchObject({
                            correlationId: "request_expect_01",
                            payload: { ok: true },
                          });
                        else {
                          expect(value).toMatchObject({
                            payload: {
                              error: {
                                code:
                                  status === 401
                                    ? "authentication_failed"
                                    : "deadline_exceeded",
                              },
                              ok: false,
                            },
                          });
                          expect(value).not.toHaveProperty("correlationId");
                        }
                      }
                      expect(peer.socket.writableEnded).toBe(false);
                      return peer;
                    }),
                );
                expect(yield* Ref.get(calls)).toBe(status === 200 ? 1 : 0);
                expect(yield* Ref.get(reads)).toBe(0);
                if (status === 417) {
                  const metrics = yield* Metric.snapshot;
                  expect(
                    metrics.find(
                      ({ id }) => id === "maia_node_http_initial_headers_total",
                    )?.state,
                  ).toMatchObject({
                    occurrences: new Map([
                      ["deadline_exceeded", attempts],
                      ["headers", 0],
                      ["interrupted", 0],
                      ["peer_closed", 0],
                    ]),
                  });
                  expect(
                    metrics.find(
                      ({ id }) =>
                        id === "maia_node_http_initial_headers_duration_ms",
                    )?.state,
                  ).toMatchObject({
                    count: attempts,
                    sum: attempts * 5000,
                  });
                  expect(
                    metrics.find(
                      ({ id }) => id === "maia_node_http_write_outcomes_total",
                    ),
                  ).toBeUndefined();
                }
                const result = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                );
                expect(result.status).toBe(200);
                yield* Effect.promise(() => result.arrayBuffer());
                expect(yield* Ref.get(calls)).toBe(status === 200 ? 2 : 1);
                expect(peers.every((peer) => !peer.socket.writableEnded)).toBe(
                  true,
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("4 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(new Error("Expect fixture timed out.")),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                listObservationRecords: () => forbiddenRead,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () => forbiddenRead,
              },
              executeRequest: (request, credential) =>
                Ref.update(calls, (count) => count + 1).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );
});

describe("Node API native handshake rejection lifetime", () => {
  it.each([
    {
      header: "Sec-WebSocket-Key",
      reason: "Missing or invalid Sec-WebSocket-Key header",
      value: "invalid",
    },
    {
      header: "Sec-WebSocket-Version",
      reason: "Missing or invalid Sec-WebSocket-Version header",
      value: "12",
    },
    {
      header: "Sec-WebSocket-Protocol",
      reason: "Invalid Sec-WebSocket-Protocol header",
      value: `${NODE_API_WEBSOCKET_PROTOCOL}, ${NODE_API_WEBSOCKET_PROTOCOL}`,
    },
    {
      header: "Upgrade",
      reason: "Invalid Upgrade header",
      value: "not-websocket",
    },
  ])(
    "releases native $header rejection without a peer FIN",
    ({ header, reason, value }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const snapshots = yield* Ref.make(0);
          const pages = yield* Ref.make(0);
          const calls = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const subscribers = yield* acquireFragmentationPeers(origin);
                const peers = yield* Effect.forEach(
                  Array.from({ length: NODE_API_MAX_CONNECTIONS * 2 }),
                  () =>
                    Effect.gen(function* () {
                      const peer = yield* acquireHeaderPeer(origin, true);
                      const headers = new Map([
                        ["Connection", "Upgrade"],
                        ["Host", new URL(origin).host],
                        [
                          "Sec-WebSocket-Key",
                          Buffer.alloc(16, 5).toString("base64"),
                        ],
                        ["Sec-WebSocket-Protocol", NODE_API_WEBSOCKET_PROTOCOL],
                        ["Sec-WebSocket-Version", "13"],
                        ["Upgrade", "websocket"],
                      ]);
                      headers.set(header, value);
                      yield* Effect.sync(() => {
                        peer.socket.write(
                          `GET /api/v1/observations HTTP/1.1\r\n${[...headers].map(([key, entry]) => `${key}: ${entry}`).join("\r\n")}\r\n\r\n`,
                        );
                      });
                      yield* Deferred.await(peer.ended);
                      const version =
                        header === "Sec-WebSocket-Version"
                          ? "Sec-WebSocket-Version: 13, 8\r\n"
                          : "";
                      expect(yield* peer.received).toBe(
                        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: text/html\r\nContent-Length: ${String(Buffer.byteLength(reason))}\r\n${version}\r\n${reason}`,
                      );
                      expect(peer.socket.writableEnded).toBe(false);
                      return peer;
                    }),
                );
                expect(yield* Ref.get(snapshots)).toBe(observationCapacity - 1);
                expect(yield* Ref.get(pages)).toBe(observationCapacity - 1);
                expect(yield* Ref.get(calls)).toBe(0);
                const replacement = yield* acquireObservationPeer(origin);
                const snapshot = yield* Effect.promise(() => {
                  const next = nextFrame(replacement);
                  subscribe(replacement);
                  return next;
                });
                requireSnapshot([snapshot]);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                const result = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                );
                expect(result.status).toBe(200);
                expect(
                  yield* Effect.promise(() => result.json()),
                ).toMatchObject({
                  payload: { ok: true, result: { method: "project.list" } },
                });
                expect(yield* Ref.get(calls)).toBe(1);
                expect(yield* Ref.get(snapshots)).toBe(observationCapacity);
                expect(yield* Ref.get(pages)).toBe(observationCapacity);
                expect(peers.every((peer) => !peer.socket.writableEnded)).toBe(
                  true,
                );
                expect(
                  subscribers.every(
                    (peer) => peer.readyState === NodeWS.WebSocket.OPEN,
                  ),
                ).toBe(true);
                expect(replacement.readyState).toBe(NodeWS.WebSocket.OPEN);
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("4 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error(
                          "Native handshake rejection fixture timed out.",
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                listObservationRecords: (parameters) =>
                  Ref.update(pages, (count) => count + 1).pipe(
                    Effect.andThen(
                      input().database.listObservationRecords(parameters),
                    ),
                  ),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: (identities) =>
                  Ref.update(snapshots, (count) => count + 1).pipe(
                    Effect.andThen(
                      input().database.readEventJournalSnapshot(identities),
                    ),
                  ),
              },
              executeRequest: (request, credential) =>
                Ref.update(calls, (count) => count + 1).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
    6000,
  );
});

describe("Node API rejected-upgrade lifetime", () => {
  it.each([
    {
      mode: "invalid",
      observations: 0,
      ordinary: false,
      path: "/invalid-observation-path",
      reason: "Invalid Node API observation upgrade.",
    },
    {
      mode: "observation",
      observations: observationCapacity,
      ordinary: false,
      path: "/api/v1/observations",
      reason: "The Node API observation limit was reached.",
    },
    {
      mode: "non_control",
      observations: observationCapacity,
      ordinary: true,
      path: "/api/v1/observations",
      reason: "The Node API non-control limit was reached.",
    },
  ])(
    "releases rejected $mode upgrade slots without a peer FIN",
    ({ observations, ordinary, path, reason }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const subscribers = yield* Effect.forEach(
                  Array.from({ length: observations }),
                  () =>
                    Effect.gen(function* () {
                      const peer = yield* acquireObservationPeer(origin);
                      const snapshot = yield* Effect.promise(() => {
                        const next = nextFrame(peer);
                        subscribe(peer);
                        return next;
                      });
                      expect(snapshot.kind).toBe("snapshot");
                      return peer;
                    }),
                );
                const pending = ordinary
                  ? yield* guardedPost(origin).pipe(Effect.forkChild)
                  : undefined;
                if (pending !== undefined) yield* Deferred.await(started);
                yield* Effect.addFinalizer(() =>
                  Deferred.succeed(release, true),
                );
                const peers = yield* Effect.forEach(
                  Array.from({ length: NODE_API_MAX_CONNECTIONS * 2 }),
                  () =>
                    Effect.gen(function* () {
                      const peer = yield* acquireHeaderPeer(origin, true);
                      yield* Effect.sync(() => {
                        peer.socket.write(
                          `GET ${path} HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 5).toString("base64")}\r\nSec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}\r\n\r\n`,
                        );
                      });
                      yield* Deferred.await(peer.ended);
                      expect(yield* peer.received).toBe(
                        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(reason))}\r\n\r\n${reason}`,
                      );
                      expect(peer.socket.writableEnded).toBe(false);
                      return peer;
                    }),
                );
                // No deadline advance or peer FIN is necessary for admission reuse.
                yield* expectLifecycleResponse(origin);
                const rejected = (yield* Metric.snapshot).find(
                  ({ id }) =>
                    id === "maia_node_upgrade_rejection_outcomes_total",
                );
                if (rejected?.type !== "Frequency")
                  throw new Error("Missing upgrade rejection outcomes.");
                expect(rejected.state.occurrences.get("completed")).toBe(
                  peers.length,
                );
                expect(
                  rejected.state.occurrences.get("deadline_exceeded"),
                ).toBe(0);
                yield* TestClock.adjust("6 seconds");
                expect(peers.every((peer) => !peer.socket.writableEnded)).toBe(
                  true,
                );
                expect(
                  subscribers.every(
                    (peer) => peer.readyState === NodeWS.WebSocket.OPEN,
                  ),
                ).toBe(true);
                yield* expectLifecycleResponse(origin);
                yield* Deferred.succeed(release, true);
                if (pending !== undefined) {
                  const result = yield* Fiber.join(pending);
                  expect(result.status).toBe(200);
                  yield* Effect.promise(() => result.arrayBuffer());
                }
              }).pipe(Effect.scoped),
            {
              ...input(),
              executeRequest: (request) =>
                request.payload.method === "node.shutdown"
                  ? Effect.succeed({
                      response: shutdownResponse(request.messageId),
                      stop: false,
                    })
                  : Deferred.succeed(started, true).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.as({
                        response: response(request.messageId),
                        stop: false,
                      }),
                    ),
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );
});

const pipelineRejectionCount = Effect.gen(function* () {
  const snapshots = yield* Metric.snapshot;
  const count = snapshots.find(
    ({ id }) => id === "maia_node_http_pipeline_rejections_total",
  );
  if (count?.type !== "Counter")
    throw new Error("Missing pipeline rejection metric.");
  return count.state.count;
});

describe("Node API pipelined response ordering", () => {
  it("stops consuming later network writes after the first pipeline rejection", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const calls = yield* Ref.make<string[]>([]);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const peer = yield* acquireHeaderPeer(origin);
              yield* writePipelineBytes(
                peer,
                pipelineRequest(
                  origin,
                  "request_pipeline_first",
                  "project.list",
                ) +
                  pipelineRequest(
                    origin,
                    "request_rejected_0",
                    "node.shutdown",
                  ),
              );
              yield* Deferred.await(started);
              expect(yield* pipelineRejectionCount).toBe(1);
              yield* Effect.forEach([1, 2, 3], (index) =>
                Effect.gen(function* () {
                  yield* writePipelineBytes(
                    peer,
                    pipelineRequest(
                      origin,
                      `request_rejected_${String(index)}`,
                      "node.shutdown",
                    ),
                  );
                  yield* expectLifecycleResponse(origin);
                }),
              );
              yield* TestClock.adjust("6 seconds");
              expect(yield* peer.received).toBe("");
              expect(yield* pipelineRejectionCount).toBe(1);
              expect(yield* Ref.get(calls)).toEqual([
                "request_pipeline_first",
                ...Array.from({ length: 3 }, () => "request_reserved_shutdown"),
              ]);
              yield* Deferred.succeed(release, true);
              yield* Deferred.await(peer.closed);
              expect((yield* peer.received).match(/HTTP\/1\.1/gu)).toHaveLength(
                1,
              );
              expect(yield* peer.received).toContain(
                '"correlationId":"request_pipeline_first"',
              );
              expect(yield* pipelineRejectionCount).toBe(1);
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Ref.update(calls, (ids) => [...ids, request.messageId]).pipe(
                Effect.andThen(
                  request.messageId === "request_pipeline_first"
                    ? Deferred.succeed(started, true).pipe(
                        Effect.andThen(Deferred.await(release)),
                      )
                    : Effect.void,
                ),
                Effect.as({
                  response:
                    request.payload.method === "node.shutdown"
                      ? shutdownResponse(request.messageId)
                      : response(request.messageId),
                  stop: false,
                }),
              ),
          },
        );
      }).pipe(
        Effect.provide(TestClock.layer()),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ));
  it.each(["body", "expect", "headers", "invalid_upgrade", "upgrade"] as const)(
    "keeps a trailing %s from taking over the first response or dispatching",
    (kind) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          const calls = yield* Ref.make<string[]>([]);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const peer = yield* acquireHeaderPeer(origin);
                yield* Effect.sync(() => {
                  peer.socket.write(
                    pipelineRequest(
                      origin,
                      "request_pipeline_first",
                      "project.list",
                    ) + pipelineTail(origin, kind),
                  );
                });
                yield* Deferred.await(started);
                yield* TestClock.adjust("6 seconds");
                expect(yield* peer.received).toBe("");
                expect(yield* Ref.get(calls)).toEqual([
                  "request_pipeline_first",
                ]);
                // A separate connection still reaches lifecycle control while the first waits.
                yield* expectLifecycleResponse(origin);
                expect(yield* peer.received).toBe("");
                yield* Deferred.succeed(release, true);
                yield* Deferred.await(peer.closed);
                const output = yield* peer.received;
                expect(output.match(/HTTP\/1\.1/gu)).toHaveLength(1);
                expect(output).toContain(
                  '"correlationId":"request_pipeline_first"',
                );
                expect(output).not.toContain("request_pipeline_tail");
                expect(yield* Ref.get(calls)).toEqual([
                  "request_pipeline_first",
                  "request_reserved_shutdown",
                ]);
                const observation = yield* acquireObservationPeer(origin);
                expect(
                  yield* receiveControl(
                    observation,
                    "pong",
                    Buffer.from("pipeline-recovery"),
                  ),
                ).toEqual(Buffer.from("pipeline-recovery"));
              }).pipe(Effect.scoped),
            {
              ...input(),
              executeRequest: (request) =>
                Ref.update(calls, (ids) => [...ids, request.messageId]).pipe(
                  Effect.andThen(
                    request.messageId === "request_pipeline_first"
                      ? Deferred.succeed(started, true).pipe(
                          Effect.andThen(Deferred.await(release)),
                        )
                      : Effect.void,
                  ),
                  Effect.as({
                    response:
                      request.payload.method === "node.shutdown"
                        ? shutdownResponse(request.messageId)
                        : response(request.messageId),
                    stop: false,
                  }),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );

  it.each(["body", "upgrade"] as const)(
    "keeps a rejected %s tail under the existing seven-second shutdown grace",
    (kind) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const interrupted = yield* Ref.make(0);
          const forced = yield* Ref.make(0);
          const server = yield* controlledServer({
            ...input(),
            executeRequest: () =>
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() =>
                  Ref.update(interrupted, (count) => count + 1),
                ),
              ),
            requestForce: Ref.update(forced, (count) => count + 1),
          });
          const peer = yield* acquireHeaderPeer(server.origin);
          yield* Effect.sync(() => {
            peer.socket.write(
              pipelineRequest(
                server.origin,
                "request_pipeline_drain",
                "project.list",
              ) + pipelineTail(server.origin, kind),
            );
          });
          yield* Deferred.await(started);
          const close = yield* server.close.pipe(Effect.forkChild);
          yield* server.closing;
          yield* TestClock.adjust("6999 millis");
          expect(yield* Ref.get(forced)).toBe(0);
          expect(yield* Ref.get(interrupted)).toBe(0);
          expect(yield* peer.received).toBe("");
          yield* TestClock.adjust("1 millis");
          yield* Fiber.join(close);
          yield* Deferred.await(peer.closed);
          expect(yield* Ref.get(forced)).toBe(1);
          expect(yield* Ref.get(interrupted)).toBe(1);
          expect(yield* peer.received).toBe("");
        }).pipe(
          Effect.scoped,
          Effect.provide(NodeApiServer.layer),
          Effect.provide(TestClock.layer()),
        ),
      ),
  );
  it("does not execute a queued shutdown behind a stalled first response", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const stopped = yield* Deferred.make<true>();
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const peer = yield* acquireHeaderPeer(origin);
              yield* Effect.sync(() => {
                peer.socket.write(
                  pipelineRequest(
                    origin,
                    "request_pipeline_first",
                    "project.list",
                  ) +
                    pipelineRequest(
                      origin,
                      "request_pipeline_shutdown",
                      "node.shutdown",
                    ),
                );
              });
              yield* Deferred.await(started);
              yield* TestClock.adjust("6 seconds");
              expect(yield* peer.received).toBe("");
              expect(yield* Deferred.isDone(stopped)).toBe(false);
              yield* Deferred.succeed(release, true);
              yield* Deferred.await(peer.closed);
              const output = yield* peer.received;
              expect(output.match(/HTTP\/1\.1 200 OK/gu)).toHaveLength(1);
              expect(output).toContain(
                '"correlationId":"request_pipeline_first"',
              );
              expect(output).not.toContain("request_pipeline_shutdown");
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              request.payload.method === "node.shutdown"
                ? Effect.succeed({
                    response: shutdownResponse(request.messageId),
                    stop: true,
                  })
                : Deferred.succeed(started, true).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.as({
                      response: response(request.messageId),
                      stop: false,
                    }),
                  ),
            requestStop: Deferred.succeed(stopped, true),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    ));
});

describe.each(["snapshot", "events"] as const)(
  "Node API unexpected %s read failure cleanup",
  (stage) => {
    it.each(["defect", "finalizer", "interruption"] as const)(
      "isolates %s without fabricating terminal recovery evidence",
      (mode) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const defect = new Error("Injected observation read defect.");
            const exits = yield* Effect.acquireRelease(
              Queue.make<Exit.Exit<unknown, unknown>>({
                capacity: 1,
                strategy: "dropping",
              }),
              Queue.shutdown,
            );
            const snapshots = yield* Ref.make(0);
            const pages = yield* Ref.make(0);
            const calls = yield* Ref.make(0);
            const baseline = input();
            const failure =
              mode === "interruption" ? Effect.interrupt : Effect.die(defect);
            const failRead = <TValue, TError>(
              read: Effect.Effect<TValue, TError>,
            ) => {
              const failed: Effect.Effect<TValue, TError> =
                mode === "finalizer"
                  ? read.pipe(Effect.ensuring(failure))
                  : failure;
              return failed.pipe(
                Effect.onExit((exit) => Queue.offer(exits, exit)),
              );
            };
            yield* withServer(
              (origin) =>
                Effect.gen(function* () {
                  const healthy = yield* acquireFragmentationPeers(origin);
                  const attempts = NODE_API_MAX_CONNECTIONS * 2;
                  yield* Effect.forEach(
                    Array.from({ length: attempts }),
                    (_, index) =>
                      Effect.gen(function* () {
                        const peer = yield* acquireUnacknowledgedPeer(origin);
                        const messageId = `observation_read_failure_${String(index)}`;
                        const closed = yield* Effect.promise(() => {
                          const next = nextClose(peer.socket);
                          subscribe(peer.socket, {
                            maxBatchRecords: 1,
                            messageId,
                            scopes: [
                              {
                                aggregateId: "session_read_failure",
                                aggregateType: "session",
                                kind: "aggregate",
                              },
                            ],
                          });
                          return next;
                        });
                        expect(closed).toEqual({ code: 1006, reason: "" });
                        const exit = yield* Queue.take(exits);
                        expect(Exit.isFailure(exit)).toBe(true);
                        if (Exit.isFailure(exit)) {
                          if (mode === "interruption")
                            expect(Cause.hasInterruptsOnly(exit.cause)).toBe(
                              true,
                            );
                          else expect(Cause.squash(exit.cause)).toBe(defect);
                        }
                        expect(
                          yield* Deferred.isDone(peer.closeRequested),
                        ).toBe(false);
                        expect(yield* peer.dataFrameCount).toBe(
                          stage === "snapshot" ? 0 : 1,
                        );
                        const frames = yield* peer.frames;
                        expect(frames.map((frame) => frame.kind)).toEqual(
                          stage === "snapshot" ? [] : ["snapshot"],
                        );
                        if (stage === "events")
                          expect(frames[0]).toMatchObject({
                            correlationId: messageId,
                            sequence: "0",
                            terminal: false,
                          });
                      }),
                  );
                  expect(yield* Ref.get(snapshots)).toBe(
                    observationCapacity - 1 + attempts,
                  );
                  expect(yield* Ref.get(pages)).toBe(
                    observationCapacity -
                      1 +
                      (stage === "events" ? attempts : 0),
                  );
                  expect(yield* Ref.get(calls)).toBe(0);
                  const replacement = yield* acquireObservationPeer(origin);
                  const snapshot = yield* Effect.promise(() => {
                    const next = nextFrame(replacement);
                    subscribe(replacement, {
                      messageId: "read_failure_replacement",
                    });
                    return next;
                  });
                  expect(snapshot).toMatchObject({
                    correlationId: "read_failure_replacement",
                    kind: "snapshot",
                    sequence: "0",
                  });
                  yield* verifyObservationInputBarrier(replacement, []);
                  expect(yield* rejectedObservationUpgrade(origin)).toContain(
                    "400",
                  );
                  yield* Effect.all(
                    healthy.map((socket) =>
                      verifyObservationInputBarrier(socket, []),
                    ),
                  );
                  const http = yield* Effect.promise((signal) =>
                    post(origin, { signal }),
                  );
                  expect(http.status).toBe(200);
                  yield* Effect.promise(() => http.arrayBuffer());
                  expect(yield* Ref.get(calls)).toBe(1);
                  expect(yield* Ref.get(snapshots)).toBe(
                    observationCapacity + attempts,
                  );
                  expect(yield* Ref.get(pages)).toBe(
                    observationCapacity + (stage === "events" ? attempts : 0),
                  );
                }).pipe(
                  Effect.scoped,
                  Effect.raceFirst(
                    TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                      Effect.andThen(
                        Effect.fail(
                          new Error(
                            "Observation read failure fixture timed out.",
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              {
                ...baseline,
                database: {
                  listObservationRecords: (request) =>
                    Ref.update(pages, (count) => count + 1).pipe(
                      Effect.andThen(
                        request.limit === 1
                          ? failRead(
                              baseline.database.listObservationRecords(request),
                            )
                          : Effect.never,
                      ),
                    ),
                  observationCommits: quietObservationCommits,
                  readEventJournalSnapshot: (identities) =>
                    Ref.update(snapshots, (count) => count + 1).pipe(
                      Effect.andThen(
                        stage === "snapshot" && identities.length > 0
                          ? failRead(
                              baseline.database.readEventJournalSnapshot(
                                identities,
                              ),
                            )
                          : baseline.database.readEventJournalSnapshot(
                              identities,
                            ),
                      ),
                    ),
                },
                executeRequest: (request, credential) =>
                  Ref.update(calls, (count) => count + 1).pipe(
                    Effect.andThen(
                      baseline.executeRequest(request, credential),
                    ),
                  ),
              },
            );
          }).pipe(
            Effect.scoped,
            Effect.provide(TestClock.layer()),
            Effect.provideService(Metric.MetricRegistry, new Map()),
          ),
        ),
      10_000,
    );
  },
);

describe("Node API unacknowledged observation closes", () => {
  it.each([
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
      failure: "authentication",
      kinds: [],
      options: { credential: "x".repeat(43) },
      reason: "authentication_failed",
    },
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
      failure: "reset",
      kinds: ["reset"],
      options: { scopes: [{ instanceId: "instance_previous", kind: "node" }] },
      reason: "epoch_changed",
    },
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
      failure: "snapshot",
      kinds: ["error"],
      options: {},
      reason: "storage_failed",
    },
    {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
      failure: "events",
      kinds: ["snapshot", "error"],
      options: {},
      reason: "storage_failed",
    },
  ] as const)(
    "expires an unacknowledged $failure close at one second and reuses admission",
    ({ code, failure, kinds, options, reason }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const calls = yield* Ref.make(0);
          const readFailure = Ref.update(calls, (count) => count + 1).pipe(
            Effect.andThen(
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "Fixture storage read failed.",
                ),
              ),
            ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const peer = yield* acquireUnacknowledgedPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* Effect.sync(() => {
                  subscribe(peer.socket, options);
                });
                const close = yield* Deferred.await(peer.closeRequested);
                expect(close).toEqual({ code, reason });
                yield* expectCloseAdmission(2 + Buffer.byteLength(reason));
                const received = yield* peer.frames;
                expect(received.map((frame) => frame.kind)).toEqual(kinds);
                if (failure !== "authentication")
                  expect(received.at(-1)).toMatchObject({
                    correlationId: "observation_request_01",
                    terminal: true,
                  });
                yield* TestClock.adjust("999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                yield* acquireObservationPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                expect(yield* Ref.get(calls)).toBe(
                  failure === "snapshot" || failure === "events" ? 1 : 0,
                );
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: () => readFailure,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot:
                  failure === "snapshot"
                    ? () => readFailure
                    : input().database.readEventJournalSnapshot,
              },
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );

  it.each(["snapshot", "events"] as const)(
    "cleans up a native protocol-error close during blocked %s without waiting for an acknowledgement",
    (stage) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const blocked = Deferred.succeed(started, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const peer = yield* acquireUnacknowledgedPeer(origin);
                yield* Effect.sync(() => {
                  subscribe(peer.socket);
                });
                yield* Deferred.await(started);
                yield* Effect.sync(() => {
                  peer.socket.send(Buffer.from([255]), { binary: false });
                });
                yield* Deferred.await(interrupted);
                yield* Deferred.await(peer.closed);
                yield* expectCloseAdmission(2);
                yield* acquireObservationPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: () => blocked,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot:
                  stage === "snapshot"
                    ? () => blocked
                    : input().database.readEventJournalSnapshot,
              },
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );

  it("retains the seven-second shutdown grace after the peer receives close but withholds its reply", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const interrupted = yield* Ref.make(false);
        const forced = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          database: {
            ...input().database,
            listObservationRecords: () =>
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Ref.set(interrupted, true)),
              ),
          },
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const peer = yield* acquireUnacknowledgedPeer(server.origin);
        yield* Effect.sync(() => {
          subscribe(peer.socket);
        });
        yield* Deferred.await(started);
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        expect(yield* Deferred.await(peer.closeRequested)).toEqual({
          code: NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
          reason: "server_shutdown",
        });
        yield* TestClock.adjust("6999 millis");
        expect(yield* Deferred.isDone(peer.closed)).toBe(false);
        expect(yield* Ref.get(interrupted)).toBe(false);
        expect(yield* Ref.get(forced)).toBe(0);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(close);
        yield* Deferred.await(peer.closed);
        expect(yield* Ref.get(interrupted)).toBe(true);
        expect(yield* Ref.get(forced)).toBe(1);
        yield* expectCloseAdmission(2 + Buffer.byteLength("server_shutdown"));
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ));
});

describe("Node API native close admission", () => {
  it("accounts a peer close already present in the HTTP upgrade head", () =>
    Effect.runPromise(
      withServer((origin) =>
        Effect.gen(function* () {
          const bytes = yield* closeInUpgradeHead(origin);
          const boundary = bytes.indexOf("\r\n\r\n");
          expect(boundary).toBeGreaterThan(0);
          expect(bytes.subarray(0, boundary).toString()).toContain(
            "101 Switching Protocols",
          );
          expect(bytes.subarray(boundary + 4)).toEqual(
            Buffer.from([136, 2, 3, 232]),
          );
          yield* expectCloseAdmission(2);
        }),
      ).pipe(Effect.provideService(Metric.MetricRegistry, new Map())),
    ));
  it.each([
    { code: undefined, payloadBytes: 0, reason: undefined },
    { code: 1000, payloadBytes: 125, reason: "é".repeat(61) + "a" },
    {
      code: 1000,
      payloadBytes: 125,
      reason: Buffer.from("é".repeat(61) + "a"),
    },
  ])(
    "accounts an automatic peer-close reply %# and reuses admission",
    ({ code, payloadBytes, reason }) =>
      Effect.runPromise(
        withServer((origin) =>
          Effect.gen(function* () {
            yield* Effect.forEach(
              Array.from({ length: observationCapacity - 1 }),
              () => acquireObservationPeer(origin),
            );
            const socket = yield* acquireObservationPeer(origin);
            const closed = yield* Effect.promise(() => nextClose(socket)).pipe(
              Effect.forkChild,
            );
            yield* Effect.sync(() => {
              socket.close(code, reason);
            });
            const result = yield* Fiber.join(closed);
            expect(result.code).toBe(code ?? 1005);
            expect(result.reason).toBe(reason?.toString() ?? "");
            yield* expectCloseAdmission(payloadBytes);
            yield* acquireObservationPeer(origin);
            expect(yield* rejectedObservationUpgrade(origin)).toContain("400");
          }).pipe(Effect.scoped),
        ).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );

  it.each(["authentication", "invalid_utf8"] as const)(
    "accounts the %s close path",
    (failure) =>
      Effect.runPromise(
        withServer((origin) =>
          Effect.gen(function* () {
            const socket = yield* acquireObservationPeer(origin);
            const closed = yield* Effect.promise(() => nextClose(socket)).pipe(
              Effect.forkChild,
            );
            yield* Effect.sync(() => {
              if (failure === "authentication")
                subscribe(socket, { credential: "x".repeat(43) });
              else socket.send(Buffer.from([255]), { binary: false });
            });
            expect((yield* Fiber.join(closed)).code).toBe(
              failure === "authentication"
                ? NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed
                : 1007,
            );
            yield* expectCloseAdmission(
              failure === "authentication"
                ? 2 + Buffer.byteLength("authentication_failed")
                : 2,
            );
          }).pipe(Effect.scoped),
        ).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );
});

describe("Node API bounded control-frame integration", () => {
  it.each(["pending", "snapshot", "events"] as const)(
    "echoes exact pong bytes during %s and recovers admission after disconnect",
    (stage) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reading = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const blocked = Deferred.succeed(reading, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const socket = yield* acquireObservationPeer(origin);
                if (stage !== "pending") {
                  yield* Effect.sync(() => {
                    subscribe(socket);
                  });
                  yield* Deferred.await(reading);
                }
                const payload = Buffer.from(
                  Array.from({ length: 125 }, (_, index) => index * 2),
                );
                expect(yield* receiveControl(socket, "pong", payload)).toEqual(
                  payload,
                );
                expect(
                  yield* receiveControl(socket, "pong", Buffer.alloc(0)),
                ).toEqual(Buffer.alloc(0));
                const snapshots = yield* Metric.snapshot;
                const admission = snapshots.find(
                  ({ id }) =>
                    id === "maia_node_observation_pong_admission_total",
                );
                if (admission?.type !== "Frequency")
                  throw new Error("Missing pong admission metric.");
                expect(admission.state.occurrences.get("accepted")).toBe(2);
                expect(admission.state.occurrences.get("overflow")).toBe(0);
                yield* interruptObservationPeer(socket, "disconnect");
                if (stage !== "pending") yield* Deferred.await(interrupted);
                yield* acquireObservationPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: () => blocked,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: (identities) =>
                  stage === "snapshot"
                    ? blocked
                    : input().database.readEventJournalSnapshot(identities),
              },
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );

  it("terminates a native ping burst without leaking its observation permit", () =>
    Effect.runPromise(
      withServer((origin) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            Array.from({ length: observationCapacity - 1 }),
            () => acquireObservationPeer(origin),
          );
          const socket = yield* acquireObservationPeer(origin);
          const closed = yield* Effect.promise(() => nextClose(socket)).pipe(
            Effect.forkChild,
          );
          const onError = (error: Error): void => {
            expect(error).toBeInstanceOf(Error);
          };
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              socket.on("error", onError);
            }),
            () =>
              Effect.sync(() => {
                socket.off("error", onError);
              }),
          );
          yield* Effect.sync(() => {
            Array.from({ length: 128 }).forEach(() => {
              socket.ping(Buffer.alloc(125));
            });
          });
          expect((yield* Fiber.join(closed)).code).toBe(1006);
          const snapshots = yield* Metric.snapshot;
          const admission = snapshots.find(
            ({ id }) => id === "maia_node_observation_pong_admission_total",
          );
          if (admission?.type !== "Frequency")
            throw new Error("Missing pong admission metric.");
          expect(admission.state.occurrences.get("overflow")).toBe(1);
          yield* acquireObservationPeer(origin);
          expect(yield* rejectedObservationUpgrade(origin)).toContain("400");
        }).pipe(Effect.scoped),
      ).pipe(
        Effect.provide(TestClock.layer()),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ));

  it.each([true, false])(
    "preserves heartbeat supervision with peer autoPong=%s",
    (autoPong) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reading = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const socket = yield* acquireObservationPeer(origin, autoPong);
                yield* Effect.sync(() => {
                  subscribe(socket);
                });
                yield* Deferred.await(reading);
                yield* Effect.forEach(
                  Array.from({
                    length: NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS,
                  }),
                  () =>
                    Effect.gen(function* () {
                      const ping = yield* receiveControl(socket, "ping").pipe(
                        Effect.forkChild,
                      );
                      yield* TestClock.adjust(
                        NODE_API_OBSERVATION_HEARTBEAT_MS,
                      );
                      expect((yield* Fiber.join(ping)).byteLength).toBe(0);
                      // A peer ping/pong round trip also orders the preceding automatic pong.
                      expect(
                        yield* receiveControl(
                          socket,
                          "pong",
                          Buffer.from("barrier"),
                        ),
                      ).toEqual(Buffer.from("barrier"));
                    }),
                );
                if (autoPong) {
                  const ping = yield* receiveControl(socket, "ping").pipe(
                    Effect.forkChild,
                  );
                  yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS);
                  expect((yield* Fiber.join(ping)).byteLength).toBe(0);
                  expect(socket.readyState).toBe(NodeWS.WebSocket.OPEN);
                  yield* interruptObservationPeer(socket, "disconnect");
                } else {
                  const frame = yield* Effect.promise(() =>
                    nextFrame(socket),
                  ).pipe(Effect.forkChild);
                  const closed = yield* Effect.promise(() =>
                    nextClose(socket),
                  ).pipe(Effect.forkChild);
                  yield* TestClock.adjust(NODE_API_OBSERVATION_HEARTBEAT_MS);
                  expect(yield* Fiber.join(frame)).toMatchObject({
                    data: { error: { code: "deadline_exceeded" } },
                    kind: "error",
                    sequence: "1",
                    terminal: true,
                  });
                  yield* Fiber.join(closed);
                }
                yield* Deferred.await(interrupted);
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                ...input().database,
                listObservationRecords: () =>
                  Deferred.succeed(reading, true).pipe(
                    Effect.andThen(Effect.never),
                    Effect.onInterrupt(() =>
                      Deferred.succeed(interrupted, true),
                    ),
                  ),
              },
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );
});

describe("Node API lifecycle admission reserve", () => {
  it.each([0, 4, 8])(
    "keeps shutdown reachable when ordinary work and %s observations fill the shared budget",
    async (observationCount) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const ordinaryCount = nonControlCapacity - observationCount;
          const started = yield* Ref.make(0);
          const full = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          const stopped = yield* Deferred.make<true>();
          const overflowCalls = yield* Ref.make(0);
          const overflowBody = JSON.stringify(
            requestEnvelope("request_overflow"),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCount }),
                  () => acquireObservationPeer(origin),
                );
                const reads = yield* Effect.forEach(
                  Array.from({ length: ordinaryCount }),
                  () =>
                    Effect.promise((signal) => post(origin, { signal })).pipe(
                      Effect.forkChild,
                    ),
                );
                yield* Deferred.await(full);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                const denied = yield* Effect.promise((signal) =>
                  post(origin, {
                    body: shutdownBody,
                    credential: "x".repeat(43),
                    signal,
                  }),
                );
                expect(denied.status).toBe(401);
                yield* Effect.promise(() => denied.arrayBuffer());
                const malformed = yield* Effect.promise((signal) =>
                  post(origin, {
                    body: JSON.stringify({
                      ...requestEnvelope("request_bad_control"),
                      payload: {
                        method: "node.shutdown",
                        parameters: { unexpected: true },
                      },
                    }),
                    signal,
                  }),
                );
                expect(malformed.status).toBe(400);
                yield* Effect.promise(() => malformed.arrayBuffer());
                expect(yield* Deferred.isDone(stopped)).toBe(false);
                yield* Effect.forEach([0, 1, 2], () =>
                  Effect.gen(function* () {
                    const saturated = yield* Effect.promise((signal) =>
                      post(origin, { body: overflowBody, signal }),
                    );
                    expect(saturated.status).toBe(429);
                    expect(
                      yield* Effect.promise(() => saturated.json()),
                    ).toMatchObject({
                      correlationId: "request_overflow",
                      payload: {
                        error: {
                          code: "saturated",
                          retryable: true,
                          saturation: "admission",
                        },
                        ok: false,
                      },
                    });
                  }),
                );
                expect(yield* Ref.get(overflowCalls)).toBe(0);
                const shutdown = yield* Effect.promise((signal) =>
                  post(origin, { body: shutdownBody, signal }),
                );
                expect(shutdown.status).toBe(200);
                yield* Effect.promise(() => shutdown.arrayBuffer());
                yield* Deferred.await(stopped);
                yield* Deferred.succeed(release, true);
                yield* Effect.all(
                  reads.map((read) =>
                    Effect.gen(function* () {
                      const result = yield* Fiber.join(read);
                      expect(result.status).toBe(200);
                      expect(result.headers.get("connection")).toBe("close");
                      yield* Effect.promise(() => result.arrayBuffer());
                    }),
                  ),
                );
                const recovered = yield* Effect.promise((signal) =>
                  post(origin, { body: overflowBody, signal }),
                );
                expect(recovered.status).toBe(200);
                yield* Effect.promise(() => recovered.arrayBuffer());
                expect(yield* Ref.get(overflowCalls)).toBe(1);
              }).pipe(
                Effect.ensuring(Deferred.succeed(release, true)),
                Effect.scoped,
              ),
            {
              ...input(),
              executeRequest: (request) => {
                if (request.payload.method === "node.shutdown")
                  return Effect.succeed({
                    response: shutdownResponse(request.messageId),
                    stop: true,
                  });
                if (request.messageId === "request_overflow")
                  return Ref.update(overflowCalls, (count) => count + 1).pipe(
                    Effect.as({
                      response: response(request.messageId),
                      stop: false,
                    }),
                  );
                return Ref.updateAndGet(started, (count) => count + 1).pipe(
                  Effect.tap((count) =>
                    count === ordinaryCount
                      ? Deferred.succeed(full, true)
                      : Effect.void,
                  ),
                  Effect.andThen(Deferred.await(release)),
                  Effect.as({
                    response: response(request.messageId),
                    stop: false,
                  }),
                );
              },
              requestStop: Deferred.succeed(stopped, true),
            },
          );
        }),
      );
    },
  );
});

describe("Node API observation admission reserve", () => {
  it.each(["pending", "subscribed"] as const)(
    "keeps authenticated shutdown reachable beside HTTP work with full %s observations",
    async (stage) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const observed = yield* Ref.make(0);
          const full = yield* Deferred.make<true>();
          const readStarted = yield* Deferred.make<true>();
          const releaseRead = yield* Deferred.make<true>();
          const stopped = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const sockets = yield* Effect.forEach(
                  Array.from({ length: observationCapacity }),
                  () => acquireObservationPeer(origin),
                );
                if (stage === "subscribed") {
                  yield* Effect.sync(() => {
                    sockets.forEach((socket) => {
                      subscribe(socket);
                    });
                  });
                  yield* Deferred.await(full);
                }
                yield* Effect.forEach([0, 1, 2], () =>
                  Effect.gen(function* () {
                    expect(yield* rejectedObservationUpgrade(origin)).toContain(
                      "400",
                    );
                  }),
                );
                const denied = yield* Effect.promise((signal) =>
                  post(origin, {
                    body: shutdownBody,
                    credential: "x".repeat(43),
                    signal,
                  }),
                );
                expect(denied.status).toBe(401);
                yield* Effect.promise(() => denied.arrayBuffer());
                expect(yield* Deferred.isDone(stopped)).toBe(false);
                const read = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                ).pipe(Effect.forkChild);
                yield* Deferred.await(readStarted);
                const shutdown = yield* Effect.promise((signal) =>
                  post(origin, { body: shutdownBody, signal }),
                );
                expect(shutdown.status).toBe(200);
                expect(
                  yield* Effect.promise(() => shutdown.json()),
                ).toMatchObject({
                  payload: {
                    ok: true,
                    result: { accepted: true, method: "node.shutdown" },
                  },
                });
                yield* Deferred.await(stopped);
                yield* Deferred.succeed(releaseRead, true);
                const result = yield* Fiber.join(read);
                expect(result.status).toBe(200);
                yield* Effect.promise(() => result.arrayBuffer());
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                ...input().database,
                readEventJournalSnapshot: () =>
                  Ref.updateAndGet(observed, (count) => count + 1).pipe(
                    Effect.tap((count) =>
                      count === observationCapacity
                        ? Deferred.succeed(full, true)
                        : Effect.void,
                    ),
                    Effect.andThen(Effect.never),
                  ),
              },
              executeRequest: (request) =>
                request.payload.method === "node.shutdown"
                  ? Effect.succeed({
                      response: shutdownResponse(request.messageId),
                      stop: true,
                    })
                  : Deferred.succeed(readStarted, true).pipe(
                      Effect.andThen(Deferred.await(releaseRead)),
                      Effect.as({
                        response: response(request.messageId),
                        stop: false,
                      }),
                    ),
              requestStop: Deferred.succeed(stopped, true),
            },
          );
        }),
      );
    },
  );

  it("reuses an observation slot after subscription authentication fails", async () => {
    await Effect.runPromise(
      withServer((origin) =>
        Effect.gen(function* () {
          const sockets = yield* Effect.forEach(
            Array.from({ length: observationCapacity }),
            () => acquireObservationPeer(origin),
          );
          expect(yield* rejectedObservationUpgrade(origin)).toContain("400");
          const first = sockets[0];
          if (first === undefined) throw new Error("Missing fixture peer.");
          const closed = yield* Effect.promise(() => {
            const result = nextClose(first);
            subscribe(first, { credential: "x".repeat(43) });
            return result;
          });
          expect(closed.code).toBe(
            NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
          );
          yield* acquireObservationPeer(origin);
          expect(yield* rejectedObservationUpgrade(origin)).toContain("400");
        }).pipe(Effect.scoped),
      ),
    );
  });
});

describe("Node API pre-subscription failure identity", () => {
  it.each(["json", "schema", "binary", "idle", "authentication"] as const)(
    "closes %s failure without a data frame and retains bounded cleanup",
    (failure) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reads = yield* Ref.make(0);
          const eventReads = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const peer = yield* acquireUnacknowledgedPeer(origin);
                if (failure === "idle") {
                  yield* TestClock.adjust("4999 millis");
                  expect(yield* Deferred.isDone(peer.closeRequested)).toBe(
                    false,
                  );
                  expect(yield* peer.frames).toEqual([]);
                  yield* TestClock.adjust("1 millis");
                } else {
                  yield* Effect.sync(() => {
                    if (failure === "authentication") {
                      subscribe(peer.socket, { credential: "x".repeat(43) });
                    } else if (failure === "binary") {
                      peer.socket.send(Buffer.from("{}"));
                    } else {
                      peer.socket.send(
                        failure === "json"
                          ? "{"
                          : JSON.stringify({
                              authentication: {
                                scheme: "maia.node.bearer/v1",
                                token,
                              },
                              kind: "subscribe",
                              messageId: "unvalidated_request",
                              operationId: "observe.events",
                              parameters: { maxBatchRecords: 8, scopes: [] },
                              protocolVersion: MAIA_PROTOCOL_VERSION,
                              schemaVersion: NODE_API_SCHEMA_VERSION,
                            }),
                      );
                    }
                  });
                }
                const reason = {
                  authentication: "authentication_failed",
                  binary: "frame_invalid",
                  idle: "deadline_exceeded",
                  json: "frame_invalid",
                  schema: "frame_invalid",
                }[failure];
                expect(yield* Deferred.await(peer.closeRequested)).toEqual({
                  code:
                    failure === "authentication"
                      ? NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed
                      : NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
                  reason,
                });
                expect(yield* peer.frames).toEqual([]);
                expect(yield* Ref.get(reads)).toBe(0);
                expect(yield* Ref.get(eventReads)).toBe(0);
                yield* expectCloseAdmission(2 + Buffer.byteLength(reason));
                yield* TestClock.adjust("999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                yield* TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                expect(yield* peer.frames).toEqual([]);
                expect(yield* Ref.get(reads)).toBe(0);
                expect(yield* Ref.get(eventReads)).toBe(0);
                // Reclaim every observation permit without fabricating a response or cursor.
                // Fresh authenticated subscriptions supply their own request IDs.
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity }),
                  (_, index) =>
                    Effect.gen(function* () {
                      const socket = yield* acquireObservationPeer(origin);
                      const snapshot = yield* Effect.promise(() => {
                        const frame = nextFrame(socket);
                        subscribe(socket, {
                          messageId: `recovered_observation_${String(index)}`,
                        });
                        return frame;
                      });
                      expect(snapshot).toMatchObject({
                        correlationId: `recovered_observation_${String(index)}`,
                        kind: "snapshot",
                        sequence: "0",
                        terminal: false,
                      });
                    }),
                );
                expect(yield* Ref.get(reads)).toBe(observationCapacity);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Pre-subscription fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                ...input().database,
                listObservationRecords: () =>
                  Ref.update(eventReads, (count) => count + 1).pipe(
                    Effect.as([]),
                  ),
                readEventJournalSnapshot: (identities) =>
                  Ref.update(reads, (count) => count + 1).pipe(
                    Effect.andThen(
                      input().database.readEventJournalSnapshot(identities),
                    ),
                  ),
              },
              executeRequest: () =>
                Effect.die(new Error("Unexpected operation dispatch.")),
            },
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
    10_000,
  );
});

const acquireChurnFrames = (socket: NodeWS.WebSocket) =>
  Effect.gen(function* () {
    const frames = yield* Effect.acquireRelease(
      Queue.make<NodeApiObservationFrame, Error>({
        capacity: 4,
        strategy: "dropping",
      }),
      Queue.shutdown,
    );
    const fail = (error: Error): void => {
      Queue.failCauseUnsafe(frames, Cause.fail(error));
    };
    const onMessage = (data: NodeWS.RawData): void => {
      try {
        const frame = nodeApiObservationFrameSchema.parse(
          JSON.parse(data.toString()),
        );
        if (!Queue.offerUnsafe(frames, frame))
          fail(new Error("Churn fixture frame queue overflowed."));
      } catch (error) {
        fail(
          error instanceof Error
            ? error
            : new Error("Invalid churn fixture frame."),
        );
      }
    };
    const onClose = (): void => {
      fail(new Error("Healthy churn peer closed."));
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        socket.on("message", onMessage);
        socket.on("error", fail);
        socket.on("close", onClose);
      }),
      () =>
        Effect.sync(() => {
          socket.off("message", onMessage);
          socket.off("error", fail);
          socket.off("close", onClose);
        }),
    );
    return frames;
  });

describe("Node API hot filtered scan responsiveness", () => {
  it.each(["close", "terminate"] as const)(
    "serves native control and HTTP traffic then stops scanning on peer %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const maxPages = 2048;
          const started = yield* Deferred.make<true>();
          const exhausted = yield* Deferred.make<never, Error>();
          const reads = yield* Ref.make(0);
          const calls = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const peer = yield* acquireObservationPeer(origin);
                const frames = yield* acquireChurnFrames(peer);
                yield* Effect.sync(() => {
                  subscribe(peer, {
                    maxBatchRecords: 64,
                    scopes: [
                      {
                        aggregateId: "wanted",
                        aggregateType: "session",
                        kind: "aggregate",
                      },
                    ],
                  });
                });
                requireSnapshot([yield* Queue.take(frames)]);
                const extra = yield* Queue.take(frames).pipe(
                  Effect.exit,
                  Effect.forkChild,
                );
                yield* Deferred.await(started);
                const before = yield* Ref.get(reads);
                const payload = Buffer.from("filtered-scan-barrier");
                expect(yield* receiveControl(peer, "pong", payload)).toEqual(
                  payload,
                );
                const result = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                );
                expect(result.status).toBe(200);
                expect(
                  yield* Effect.promise(() => result.json()),
                ).toMatchObject({
                  payload: { ok: true, result: { method: "project.list" } },
                });
                expect(yield* Ref.get(calls)).toBe(1);
                expect(yield* Ref.get(reads)).toBeGreaterThan(before);
                expect(extra.pollUnsafe()).toBeUndefined();
                yield* Effect.promise(() => {
                  const closed = nextClose(peer);
                  peer[finish]();
                  return closed;
                });
                yield* acquireFragmentationPeers(origin);
                const replacement = yield* acquireObservationPeer(origin);
                const snapshot = yield* Effect.promise(() => {
                  const next = nextFrame(replacement);
                  subscribe(replacement);
                  return next;
                });
                requireSnapshot([snapshot]);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                // A local close event can precede remote cleanup; full admission reuse cannot.
                const stoppedAt = yield* Ref.get(reads);
                expect(stoppedAt).toBeLessThanOrEqual(maxPages);
                yield* TestClock.adjust("6 seconds");
                expect(yield* Ref.get(reads)).toBe(stoppedAt);
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(Deferred.await(exhausted)),
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("4 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Hot filtered scan fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                ...input().database,
                listObservationRecords: ({ afterCursor, limit }) =>
                  limit === 64
                    ? Effect.gen(function* () {
                        const count = yield* Ref.updateAndGet(
                          reads,
                          (value) => value + 1,
                        );
                        if (count > maxPages) {
                          yield* Deferred.fail(
                            exhausted,
                            new Error(
                              "Hot filtered scan exceeded its fixture page cap.",
                            ),
                          );
                          return yield* Effect.never;
                        }
                        if (count === 1) yield* Deferred.succeed(started, true);
                        // No test sleep or page gate: the production scanner must yield itself.
                        return Array.from({ length: limit }, (_, index) =>
                          event(
                            String(BigInt(afterCursor) + BigInt(index + 1)),
                            "excluded",
                            "session",
                          ),
                        );
                      })
                    : Effect.succeed([]),
              },
              executeRequest: (request, credential) =>
                Ref.update(calls, (count) => count + 1).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
    6000,
  );
});

describe("Node API bounded observation reconnect churn", () => {
  it(
    "keeps a healthy stream and HTTP reads moving through three failed peer generations",
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const records = yield* Effect.acquireRelease(
            Queue.make<readonly ReturnType<typeof event>[]>({
              capacity: 1,
              strategy: "dropping",
            }),
            Queue.shutdown,
          );
          const requests = yield* Effect.acquireRelease(
            Queue.make<{
              readonly afterCursor: string;
              readonly limit: number;
            }>({ capacity: 1, strategy: "dropping" }),
            Queue.shutdown,
          );
          const snapshots = yield* Ref.make(0);
          const pages = yield* Ref.make(0);
          const dispatched = yield* Ref.make<readonly string[]>([]);
          const interrupted = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const healthy = yield* acquireObservationPeer(origin);
                const frames = yield* acquireChurnFrames(healthy);
                yield* Effect.sync(() => {
                  subscribe(healthy, {
                    maxBatchRecords: 1,
                    messageId: "churn_healthy",
                  });
                });
                const snapshot = requireSnapshot([yield* Queue.take(frames)]);
                expect(snapshot).toMatchObject({
                  checkpoint: { eventCursor: "0" },
                  correlationId: "churn_healthy",
                  sequence: "0",
                });
                expect(yield* Queue.take(requests)).toEqual({
                  afterCursor: "0",
                  limit: 1,
                });
                yield* Effect.forEach(
                  ["json", "authentication", "binary"] as const,
                  (failure, index) =>
                    Effect.gen(function* () {
                      const peers = yield* Effect.forEach(
                        Array.from({ length: observationCapacity - 1 }),
                        () => acquireUnacknowledgedPeer(origin),
                      );
                      expect(
                        yield* rejectedObservationUpgrade(origin),
                      ).toContain("400");
                      yield* Effect.forEach(
                        peers,
                        (peer) =>
                          Effect.sync(() => {
                            if (failure === "authentication")
                              subscribe(peer.socket, {
                                credential: "x".repeat(43),
                              });
                            else
                              peer.socket.send(
                                failure === "json" ? "{" : Buffer.from("{}"),
                              );
                          }),
                        { discard: true },
                      );
                      yield* Effect.forEach(
                        peers,
                        (peer) =>
                          Effect.gen(function* () {
                            expect(
                              yield* Deferred.await(peer.closeRequested),
                            ).toEqual({
                              code:
                                failure === "authentication"
                                  ? NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed
                                  : NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
                              reason:
                                failure === "authentication"
                                  ? "authentication_failed"
                                  : "frame_invalid",
                            });
                            expect(yield* peer.dataFrameCount).toBe(0);
                          }),
                        { discard: true },
                      );
                      // These rejected peers still own all seven slots until their close deadline.
                      yield* TestClock.adjust("999 millis");
                      yield* Effect.forEach(
                        peers,
                        (peer) =>
                          Effect.gen(function* () {
                            expect(yield* Deferred.isDone(peer.closed)).toBe(
                              false,
                            );
                          }),
                        { discard: true },
                      );
                      expect(
                        yield* rejectedObservationUpgrade(origin),
                      ).toContain("400");
                      const cursor = String(index + 1);
                      const record = event(cursor, "project_one", "project");
                      expect(yield* Queue.offer(records, [record])).toBe(true);
                      expect(yield* Queue.take(frames)).toMatchObject({
                        checkpoint: { eventCursor: cursor },
                        correlationId: snapshot.correlationId,
                        data: { records: [record] },
                        kind: "event",
                        sequence: cursor,
                        streamId: snapshot.streamId,
                        terminal: false,
                      });
                      expect(yield* Queue.take(requests)).toEqual({
                        afterCursor: cursor,
                        limit: 1,
                      });
                      const messageId = `churn_http_${cursor}`;
                      const result = yield* Effect.promise((signal) =>
                        post(origin, {
                          body: JSON.stringify(requestEnvelope(messageId)),
                          signal,
                        }),
                      );
                      expect(result.status).toBe(200);
                      expect(
                        yield* Effect.promise(() => result.json()),
                      ).toMatchObject({
                        correlationId: messageId,
                        payload: {
                          ok: true,
                          result: { method: "project.list" },
                        },
                      });
                      expect(yield* Ref.get(dispatched)).toEqual(
                        Array.from(
                          { length: index + 1 },
                          (_, prior) => `churn_http_${String(prior + 1)}`,
                        ),
                      );
                      expect(yield* Ref.get(snapshots)).toBe(1);
                      expect(yield* Ref.get(pages)).toBe(index + 2);
                      yield* TestClock.adjust("1 millis");
                      yield* Effect.forEach(
                        peers,
                        (peer) =>
                          Effect.gen(function* () {
                            yield* Deferred.await(peer.closed);
                            expect(yield* peer.dataFrameCount).toBe(0);
                          }),
                        { discard: true },
                      );
                    }).pipe(Effect.scoped),
                  { discard: true },
                );
                // A fourth full generation proves that repeated closes did not leak admission.
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                const payload = Buffer.from("churn-complete");
                expect(yield* receiveControl(healthy, "pong", payload)).toEqual(
                  payload,
                );
                yield* Effect.promise(() => {
                  const closed = nextClose(healthy);
                  healthy.close();
                  return closed;
                });
                yield* Deferred.await(interrupted);
                expect(yield* Ref.get(snapshots)).toBe(1);
                expect(yield* Ref.get(pages)).toBe(4);
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("5 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Bounded reconnect fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                listObservationRecords: (parameters) =>
                  Effect.gen(function* () {
                    yield* Ref.update(pages, (count) => count + 1);
                    expect(yield* Queue.offer(requests, parameters)).toBe(true);
                    return yield* Queue.take(records).pipe(
                      Effect.onInterrupt(() =>
                        Deferred.succeed(interrupted, true),
                      ),
                    );
                  }),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: (identities) =>
                  Ref.update(snapshots, (count) => count + 1).pipe(
                    Effect.andThen(
                      input().database.readEventJournalSnapshot(identities),
                    ),
                  ),
              },
              executeRequest: (request, credential) =>
                Ref.update(dispatched, (ids) => [
                  ...ids,
                  request.messageId,
                ]).pipe(
                  Effect.andThen(input().executeRequest(request, credential)),
                ),
            },
          );
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
      ),
    8000,
  );
});

const acquireFragmentationPeers = (origin: string) =>
  Effect.forEach(Array.from({ length: observationCapacity - 1 }), () =>
    Effect.gen(function* () {
      const socket = yield* acquireObservationPeer(origin);
      const snapshot = yield* Effect.promise(() => {
        const frame = nextFrame(socket);
        subscribe(socket);
        return frame;
      });
      requireSnapshot([snapshot]);
      return socket;
    }),
  );

const sendSubscriptionFragment = (
  socket: NodeWS.WebSocket,
  data: Buffer,
  options: { readonly binary: boolean; readonly fin: boolean },
) =>
  Effect.sync(() => {
    socket.send(data, options);
  });

const fragmentInput = (invalidUtf8: boolean) => {
  if (invalidUtf8)
    return [Buffer.from("e2", "hex"), Buffer.from("82", "hex")] as const;
  const text = subscriptionText({
    maxBatchRecords: 1,
    messageId: "fragmented_subscription",
  });
  const bytes = Buffer.alloc(MAX_NODE_API_OBSERVATION_FRAME_BYTES, " ");
  bytes.write(text);
  const middle = MAX_NODE_API_OBSERVATION_FRAME_BYTES / 2;
  return [bytes.subarray(0, middle), bytes.subarray(middle)] as const;
};

const fragmentationInput = Effect.gen(function* () {
  const snapshots = yield* Ref.make(0);
  const pages = yield* Ref.make(0);
  const interrupted = yield* Deferred.make<true>();
  const serverInput: NodeApiServerInput = {
    ...input(),
    database: {
      listObservationRecords: ({ limit }) =>
        Ref.update(pages, (count) => count + 1).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            limit === 1 ? Deferred.succeed(interrupted, true) : Effect.void,
          ),
        ),
      observationCommits: quietObservationCommits,
      readEventJournalSnapshot: (identities) =>
        Ref.update(snapshots, (count) => count + 1).pipe(
          Effect.andThen(input().database.readEventJournalSnapshot(identities)),
        ),
    },
    executeRequest: () =>
      Effect.die(new Error("Unexpected fragmented observation dispatch.")),
  };
  return { interrupted, pages, serverInput, snapshots };
});

const expectFragmentReadCounts = (
  fixture: Effect.Success<typeof fragmentationInput>,
  expected: number,
) =>
  Effect.gen(function* () {
    expect(yield* Ref.get(fixture.snapshots)).toBe(expected);
    expect(yield* Ref.get(fixture.pages)).toBe(expected);
  });

const finishFragmentFailure = (
  peer: Effect.Success<ReturnType<typeof acquireUnacknowledgedPeer>>,
  mode: "binary" | "deadline" | "oversized" | "utf8",
) =>
  Effect.gen(function* () {
    const applicationClose = mode === "binary" || mode === "deadline";
    const expected = {
      binary: {
        code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
        reason: "frame_invalid",
      },
      deadline: {
        code: NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid,
        reason: "deadline_exceeded",
      },
      oversized: { code: 1009, reason: "" },
      utf8: { code: 1007, reason: "" },
    }[mode];
    expect(yield* Deferred.await(peer.closeRequested)).toEqual(expected);
    expect(yield* peer.dataFrameCount).toBe(0);
    if (applicationClose) {
      yield* TestClock.adjust("999 millis");
      expect(yield* Deferred.isDone(peer.closed)).toBe(false);
      yield* TestClock.adjust("1 millis");
    }
    yield* Deferred.await(peer.closed);
    expect(yield* peer.dataFrameCount).toBe(0);
  });

describe("Node API disabled extension and reserved-bit boundary", () => {
  it.each([
    { bit: 64, name: "RSV1" },
    { bit: 32, name: "RSV2" },
    { bit: 16, name: "RSV3" },
  ])(
    "rejects $name without negotiating compression or consuming subscription reads",
    ({ bit }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const fixture = yield* fragmentationInput;
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const healthy = yield* acquireFragmentationPeers(origin);
                const pongReceived = yield* Deferred.make<true>();
                const payload = Buffer.from(
                  subscriptionText({
                    maxBatchRecords: 1,
                    messageId: "reserved_bit_subscription",
                  }),
                );
                expect(payload.byteLength).toBeLessThan(1024);
                const invalid = earlyClientFrame(payload);
                invalid[0] = 129 + bit;
                yield* Effect.forEach(Array.from({ length: 12 }), () =>
                  Effect.gen(function* () {
                    const response = yield* sendEarlyObservation(
                      origin,
                      [invalid],
                      {
                        extensionOffer:
                          "permessage-deflate; client_max_window_bits",
                        pongReceived,
                      },
                    );
                    const boundary = response.bytes.indexOf("\r\n\r\n");
                    expect(
                      response.bytes
                        .subarray(0, boundary)
                        .toString()
                        .toLowerCase(),
                    ).not.toContain("sec-websocket-extensions:");
                    // Native parser cleanup can reset TCP after the close frame.
                    // Neither termination mode substitutes for observed wire bytes.
                    expect(decodeEarlyResponse(response.bytes)).toEqual({
                      code: 1002,
                      data: [],
                      pongs: [],
                      reason: "",
                    });
                    yield* expectFragmentReadCounts(
                      fixture,
                      observationCapacity - 1,
                    );
                  }),
                );
                const replacement = yield* acquireObservationPeer(origin);
                // The native client offers permessage-deflate by default; the server does not accept it.
                expect(replacement.extensions).toBe("");
                const snapshot = yield* Effect.promise(() => {
                  const next = nextFrame(replacement);
                  subscribe(replacement, {
                    messageId: "reserved_bit_replacement",
                  });
                  return next;
                });
                expect(snapshot).toMatchObject({
                  correlationId: "reserved_bit_replacement",
                  kind: "snapshot",
                  sequence: "0",
                });
                yield* verifyObservationInputBarrier(replacement, []);
                yield* expectFragmentReadCounts(fixture, observationCapacity);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* Effect.all(
                  healthy.map((socket) =>
                    verifyObservationInputBarrier(socket, []),
                  ),
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("5 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(new Error("Reserved-bit fixture timed out.")),
                    ),
                  ),
                ),
              ),
            fixture.serverInput,
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
  );
});

describe("Node API native fragment-count boundary", () => {
  it.each(["complete", "overflow", "deadline"] as const)(
    "preserves the pinned fragment limit and subscription deadline on %s",
    (mode) =>
      Effect.runPromise(
        Effect.gen(function* () {
          // Pinned ws8.21.2 server default, not a new protocol or runtime option.
          const maxFragments = 16_384;
          const fixture = yield* fragmentationInput;
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const healthy = yield* acquireFragmentationPeers(origin);
                const peer = yield* acquireUnacknowledgedPeer(origin);
                const text = subscriptionText({
                  maxBatchRecords: 1,
                  messageId: "fragment_count_subscription",
                });
                const empty = Buffer.alloc(0);
                expect(Buffer.byteLength(text)).toBeLessThan(1024);
                yield* Effect.sync(() => {
                  peer.socket.send(text, { binary: false, fin: false });
                  Array.from({ length: maxFragments - 2 }).forEach(() => {
                    peer.socket.send(empty, { binary: false, fin: false });
                  });
                });
                // Control frames must not consume the remaining data-fragment slot.
                yield* verifyObservationInputBarrier(peer.socket, []);
                expect(yield* peer.dataFrameCount).toBe(0);
                yield* expectFragmentReadCounts(
                  fixture,
                  observationCapacity - 1,
                );
                yield* TestClock.adjust("4999 millis");
                expect(yield* Deferred.isDone(peer.closeRequested)).toBe(false);
                if (mode === "complete") {
                  const snapshot = yield* Effect.promise(() => {
                    const next = nextFrame(peer.socket);
                    peer.socket.send(empty, { binary: false, fin: true });
                    return next;
                  });
                  expect(snapshot).toMatchObject({
                    correlationId: "fragment_count_subscription",
                    kind: "snapshot",
                    sequence: "0",
                  });
                  // Another application message proves the fragment counter reset.
                  yield* verifyObservationInputBarrier(peer.socket, [
                    "ignored",
                  ]);
                  yield* expectFragmentReadCounts(fixture, observationCapacity);
                  yield* TestClock.adjust("1 millis");
                  expect(yield* Deferred.isDone(peer.closeRequested)).toBe(
                    false,
                  );
                  expect(yield* peer.dataFrameCount).toBe(1);
                  yield* Effect.sync(() => {
                    peer.socket.terminate();
                  });
                  yield* Deferred.await(fixture.interrupted);
                  yield* Deferred.await(peer.closed);
                } else {
                  yield* sendSubscriptionFragment(peer.socket, empty, {
                    binary: false,
                    fin: false,
                  });
                  yield* verifyObservationInputBarrier(peer.socket, []);
                  expect(yield* Deferred.isDone(peer.closeRequested)).toBe(
                    false,
                  );
                  if (mode === "deadline") {
                    yield* TestClock.adjust("1 millis");
                    yield* finishFragmentFailure(peer, "deadline");
                  } else {
                    // Fragment 16,385 is empty and has no FIN, but still exceeds the native limit.
                    yield* sendSubscriptionFragment(peer.socket, empty, {
                      binary: false,
                      fin: false,
                    });
                    expect(yield* Deferred.await(peer.closeRequested)).toEqual({
                      code: 1008,
                      reason: "",
                    });
                    yield* Deferred.await(peer.closed);
                    expect(yield* peer.dataFrameCount).toBe(0);
                  }
                  yield* expectFragmentReadCounts(
                    fixture,
                    observationCapacity - 1,
                  );
                }
                const replacement = yield* acquireObservationPeer(origin);
                const snapshot = yield* Effect.promise(() => {
                  const next = nextFrame(replacement);
                  subscribe(replacement, {
                    messageId: "fragment_count_replacement",
                  });
                  return next;
                });
                expect(snapshot).toMatchObject({
                  correlationId: "fragment_count_replacement",
                  kind: "snapshot",
                });
                yield* verifyObservationInputBarrier(replacement, []);
                yield* expectFragmentReadCounts(
                  fixture,
                  observationCapacity + (mode === "complete" ? 1 : 0),
                );
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* Effect.all(
                  healthy.map((socket) =>
                    verifyObservationInputBarrier(socket, []),
                  ),
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Fragment-count fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            fixture.serverInput,
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
    10_000,
  );
});

describe("Node API fragmented subscription admission", () => {
  it.each(["complete", "deadline", "oversized", "binary", "utf8"] as const)(
    "preserves message and deadline boundaries on %s",
    (mode) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const fixture = yield* fragmentationInput;
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const healthy = yield* acquireFragmentationPeers(origin);
                const peer = yield* acquireUnacknowledgedPeer(origin);
                const [first, second] = fragmentInput(mode === "utf8");
                const binary = mode === "binary";
                yield* sendSubscriptionFragment(peer.socket, first, {
                  binary,
                  fin: false,
                });
                yield* verifyObservationInputBarrier(peer.socket, []);
                yield* expectFragmentReadCounts(
                  fixture,
                  observationCapacity - 1,
                );
                expect(yield* peer.dataFrameCount).toBe(0);
                yield* TestClock.adjust("4 seconds");
                yield* sendSubscriptionFragment(peer.socket, second, {
                  binary,
                  fin: false,
                });
                yield* verifyObservationInputBarrier(peer.socket, []);
                yield* TestClock.adjust("999 millis");
                // Empty continuation frames and pings must not restart subscription admission.
                yield* sendSubscriptionFragment(peer.socket, Buffer.alloc(0), {
                  binary,
                  fin: false,
                });
                yield* verifyObservationInputBarrier(peer.socket, []);
                expect(yield* Deferred.isDone(peer.closeRequested)).toBe(false);
                expect(yield* peer.dataFrameCount).toBe(0);
                yield* expectFragmentReadCounts(
                  fixture,
                  observationCapacity - 1,
                );
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                if (mode === "complete") {
                  const snapshot = yield* Effect.promise(() => {
                    const frame = nextFrame(peer.socket);
                    peer.socket.send(Buffer.alloc(0), { binary, fin: true });
                    return frame;
                  });
                  expect(snapshot).toMatchObject({
                    correlationId: "fragmented_subscription",
                    kind: "snapshot",
                    sequence: "0",
                  });
                  yield* verifyObservationInputBarrier(peer.socket, []);
                  yield* expectFragmentReadCounts(fixture, observationCapacity);
                  yield* TestClock.adjust("1 millis");
                  expect(yield* Deferred.isDone(peer.closeRequested)).toBe(
                    false,
                  );
                  expect(yield* peer.dataFrameCount).toBe(1);
                  yield* Effect.sync(() => {
                    peer.socket.terminate();
                  });
                  yield* Deferred.await(fixture.interrupted);
                  yield* Deferred.await(peer.closed);
                } else {
                  yield* mode === "deadline"
                    ? TestClock.adjust("1 millis")
                    : sendSubscriptionFragment(
                        peer.socket,
                        mode === "oversized"
                          ? Buffer.from(" ")
                          : Buffer.alloc(0),
                        {
                          binary,
                          fin: mode !== "oversized",
                        },
                      );
                  yield* finishFragmentFailure(peer, mode);
                  yield* expectFragmentReadCounts(
                    fixture,
                    observationCapacity - 1,
                  );
                }
                const replacement = yield* acquireObservationPeer(origin);
                const snapshot = yield* Effect.promise(() => {
                  const frame = nextFrame(replacement);
                  subscribe(replacement, { messageId: "fragment_replacement" });
                  return frame;
                });
                expect(snapshot).toMatchObject({
                  correlationId: "fragment_replacement",
                  kind: "snapshot",
                  sequence: "0",
                });
                yield* verifyObservationInputBarrier(replacement, []);
                yield* expectFragmentReadCounts(
                  fixture,
                  observationCapacity + (mode === "complete" ? 1 : 0),
                );
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* Effect.all(
                  healthy.map((socket) =>
                    verifyObservationInputBarrier(socket, []),
                  ),
                );
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("8 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Fragmented subscription fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            fixture.serverInput,
          );
        }).pipe(
          Effect.provide(TestClock.layer()),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      ),
    10_000,
  );
});

describe("Node API observation peer ownership", () => {
  it("releases admission when a peer leaves during a saturated snapshot read", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Ref.make(0);
        const full = yield* Deferred.make<true>();
        const interrupted = yield* Deferred.make<true>();
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const sockets = yield* Effect.forEach(
                Array.from({ length: observationCapacity }),
                () =>
                  Effect.acquireRelease(
                    Effect.promise(() => openWebSocket(origin)),
                    (socket) =>
                      Effect.sync(() => {
                        socket.terminate();
                      }),
                  ),
              );
              yield* Effect.sync(() => {
                sockets.forEach((socket) => {
                  subscribe(socket);
                });
              });
              yield* Deferred.await(full);
              const first = sockets[0];
              if (first === undefined) throw new Error("Missing fixture peer.");
              yield* interruptObservationPeer(first, "disconnect");
              yield* Deferred.await(interrupted).pipe(
                Effect.timeout("1 second"),
              );
              yield* acquireObservationPeer(origin);
              const result = yield* Effect.promise(() => post(origin));
              expect(result.status).toBe(200);
              yield* Effect.promise(() => result.arrayBuffer());
            }).pipe(Effect.scoped),
          {
            ...input(),
            database: {
              ...input().database,
              readEventJournalSnapshot: () =>
                Ref.updateAndGet(started, (count) => count + 1).pipe(
                  Effect.tap((count) =>
                    count === observationCapacity
                      ? Deferred.succeed(full, true)
                      : Effect.void,
                  ),
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
                ),
            },
          },
        );
      }),
    );
  });

  it.each([
    { failure: "disconnect", stage: "snapshot" },
    { failure: "disconnect", stage: "events" },
    { failure: "oversized", stage: "snapshot" },
    { failure: "oversized", stage: "events" },
    { failure: "invalid_utf8", stage: "snapshot" },
    { failure: "invalid_utf8", stage: "events" },
  ] as const)(
    "releases a blocked $stage read on $failure",
    async ({ failure, stage }) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const reading = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const blockedRead = Deferred.succeed(reading, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const socket = yield* Effect.acquireRelease(
                  Effect.promise(() => openWebSocket(origin)),
                  (value) =>
                    Effect.sync(() => {
                      value.terminate();
                    }),
                );
                yield* Effect.sync(() => {
                  subscribe(socket);
                });
                yield* Deferred.await(reading);
                yield* interruptObservationPeer(socket, failure);
                // The callback must release the read before server-scope cleanup.
                yield* Deferred.await(interrupted).pipe(
                  Effect.timeout("1 second"),
                );
                const result = yield* Effect.promise(() => post(origin));
                expect(result.status).toBe(200);
                yield* Effect.promise(() => result.arrayBuffer());
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords:
                  stage === "events"
                    ? () => blockedRead
                    : input().database.listObservationRecords,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot:
                  stage === "snapshot"
                    ? () => blockedRead
                    : input().database.readEventJournalSnapshot,
              },
            },
          );
        }),
      );
    },
  );
});

const makeRecoveryInput = (
  recovery: ReturnType<
    NodeApiServerInput["database"]["readEventJournalSnapshot"]
  >,
) =>
  Effect.gen(function* () {
    const snapshots = yield* Ref.make(0);
    return {
      ...input(),
      database: {
        listObservationRecords: ({ afterCursor }) =>
          afterCursor === "0"
            ? Effect.succeed([event("7", "session_one", "session")])
            : Effect.fail(
                makeNodeRuntimeError(
                  "saturated",
                  "Fixture backpressure.",
                  true,
                ),
              ),
        observationCommits: quietObservationCommits,
        readEventJournalSnapshot: () =>
          Ref.updateAndGet(snapshots, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 1
                ? Effect.succeed({
                    aggregates: [],
                    eventCursor: "0",
                    oldestAvailableEventCursor: "1",
                  })
                : recovery,
            ),
          ),
      },
    } satisfies NodeApiServerInput;
  });

const expectRecoveryPosition = (frames: readonly NodeApiObservationFrame[]) => {
  expect(frames).toHaveLength(3);
  expect(frames[1]).toMatchObject({
    checkpoint: { eventCursor: "7" },
    kind: "event",
    sequence: "1",
  });
  expect(frames[2]).toMatchObject({
    correlationId: "observation_request_01",
    sequence: "2",
    streamId: frames[1]?.streamId,
    terminal: true,
  });
};

const initializationSeed = () =>
  withServer(observeUntilTerminal, {
    ...failingJournalInput(),
    database: {
      ...failingJournalInput().database,
      readEventJournalSnapshot: () =>
        Effect.succeed({
          aggregates: [],
          eventCursor: "7",
          oldestAvailableEventCursor: "1",
        }),
    },
  }).pipe(Effect.map((frames) => requireSnapshot(frames).checkpoint.cursor));

describe("Node API initialization failure evidence", () => {
  it.each([
    { retryable: true, stage: "snapshot" },
    { retryable: false, stage: "snapshot" },
    { retryable: true, stage: "resume" },
    { retryable: false, stage: "resume" },
  ] as const)(
    "does not invent an origin checkpoint after saturated $stage initialization (retryable=$retryable)",
    ({ retryable, stage }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const afterCursor =
            stage === "resume" ? yield* initializationSeed() : undefined;
          const reads = yield* Ref.make(0);
          const failed = makeNodeRuntimeError(
            "saturated",
            "Fixture initialization unavailable.",
            retryable,
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const peer = yield* acquireUnacknowledgedPeer(origin);
                yield* Effect.sync(() => {
                  subscribe(peer.socket, {
                    ...(afterCursor === undefined ? {} : { afterCursor }),
                    messageId: "initialization_failure",
                  });
                });
                expect(yield* Deferred.await(peer.closeRequested)).toEqual({
                  code: NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
                  reason: "saturated",
                });
                const frames = yield* peer.frames;
                expect(frames).toHaveLength(1);
                expect(frames[0]).toMatchObject({
                  correlationId: "initialization_failure",
                  data: {
                    error: {
                      code: failed.code,
                      message: failed.message,
                      retryable: failed.retryable,
                    },
                  },
                  kind: "error",
                  sequence: "0",
                  terminal: true,
                });
                expect(frames[0]).not.toHaveProperty("checkpoint");
                expect(yield* Ref.get(reads)).toBe(1);
                yield* TestClock.adjust("999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                yield* TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                expect(yield* peer.dataFrameCount).toBe(1);
                const replacement = yield* acquireObservationPeer(origin);
                yield* verifyObservationInputBarrier(replacement, []);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                expect(yield* Ref.get(reads)).toBe(1);
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("3 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Initialization evidence fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            {
              ...input(),
              database: {
                listObservationRecords: () =>
                  Effect.die(
                    new Error(
                      "Unexpected replay after initialization failure.",
                    ),
                  ),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () =>
                  Ref.updateAndGet(reads, (count) => count + 1).pipe(
                    Effect.flatMap((count) =>
                      count === 1
                        ? Effect.fail(failed)
                        : Effect.succeed({
                            aggregates: [],
                            eventCursor: "9",
                            oldestAvailableEventCursor: "4",
                          }),
                    ),
                  ),
              },
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
    5000,
  );
});

describe("Node API terminal recovery", () => {
  it.each(["snapshot", "resume"] as const)(
    "retains an established %s checkpoint before the first event",
    (stage) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const afterCursor = yield* initializationSeed();
          const reads = yield* Ref.make(0);
          const pages = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const frames = yield* observeUntilTerminal(
                  origin,
                  stage === "resume" ? { afterCursor } : {},
                );
                expect(frames).toHaveLength(stage === "resume" ? 1 : 2);
                const gap = frames.at(-1);
                expect(gap).toMatchObject({
                  checkpoint: { cursor: afterCursor, eventCursor: "7" },
                  correlationId: "observation_request_01",
                  data: {
                    headEventCursor: "9",
                    oldestAvailableEventCursor: "4",
                    reason: "backpressure",
                  },
                  kind: "gap",
                  sequence: "1",
                  terminal: true,
                });
                if (stage === "snapshot") {
                  const snapshot = requireSnapshot(frames);
                  expect(gap?.streamId).toBe(snapshot.streamId);
                  expect(snapshot.checkpoint.cursor).toBe(afterCursor);
                }
                expect(yield* Ref.get(reads)).toBe(2);
                expect(yield* Ref.get(pages)).toBe(1);
              }),
            {
              ...input(),
              database: {
                listObservationRecords: ({ afterCursor: cursor }) =>
                  Ref.update(pages, (count) => count + 1).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        expect(cursor).toBe("7");
                      }),
                    ),
                    Effect.andThen(
                      Effect.fail(
                        makeNodeRuntimeError(
                          "saturated",
                          "Fixture first-page backpressure.",
                          true,
                        ),
                      ),
                    ),
                  ),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () =>
                  Ref.updateAndGet(reads, (count) => count + 1).pipe(
                    Effect.map((count) => ({
                      aggregates: [],
                      eventCursor: count === 1 ? "7" : "9",
                      oldestAvailableEventCursor: "4",
                    })),
                  ),
              },
            },
          );
        }),
      ),
  );

  it.each([
    { head: "3", oldest: "5" },
    { head: "9", oldest: "0" },
    { head: "0", oldest: "4" },
    { head: "09", oldest: "4" },
    { head: "9", oldest: "04" },
    { head: "private_bounds", oldest: "4" },
    { head: "9", oldest: "private_bounds" },
    { head: "9223372036854775808", oldest: "4" },
    { head: "9", oldest: "9223372036854775808" },
    { head: "-1", oldest: "0" },
  ])(
    "keeps the original error for inconsistent recovery $oldest through $head",
    ({ head, oldest }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reads = yield* Ref.make(0);
          const fixture = yield* makeRecoveryInput(
            Ref.update(reads, (count) => count + 1).pipe(
              Effect.as({
                aggregates: [],
                eventCursor: head,
                oldestAvailableEventCursor: oldest,
              }),
            ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const peer = yield* acquireUnacknowledgedPeer(origin);
                yield* Effect.sync(() => {
                  subscribe(peer.socket);
                });
                expect(yield* Deferred.await(peer.closeRequested)).toEqual({
                  code: NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
                  reason: "saturated",
                });
                const frames = yield* peer.frames;
                expectRecoveryPosition(frames);
                expect(frames[2]).toMatchObject({
                  data: {
                    error: {
                      code: "saturated",
                      message: "Fixture backpressure.",
                      retryable: true,
                    },
                  },
                  kind: "error",
                });
                expect(frames[2]).not.toHaveProperty("checkpoint");
                expect(JSON.stringify(frames)).not.toContain("private_bounds");
                expect(yield* peer.dataFrameCount).toBe(3);
                expect(yield* Ref.get(reads)).toBe(1);
                yield* TestClock.adjust("999 millis");
                expect(yield* Deferred.isDone(peer.closed)).toBe(false);
                yield* TestClock.adjust("1 millis");
                yield* Deferred.await(peer.closed);
                const replacement = yield* acquireObservationPeer(origin);
                yield* verifyObservationInputBarrier(replacement, []);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                expect(yield* Ref.get(reads)).toBe(1);
              }).pipe(
                Effect.scoped,
                Effect.raceFirst(
                  TestClock.withLive(Effect.sleep("3 seconds")).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Error("Invalid recovery fixture timed out."),
                      ),
                    ),
                  ),
                ),
              ),
            fixture,
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
    5000,
  );

  it.each([
    { head: "9", oldest: "4", recovery: "available" },
    { head: "0", oldest: "1", recovery: "available" },
    { head: "3", oldest: "4", recovery: "available" },
    { head: "9", oldest: "8", recovery: "available" },
    { head: "9", oldest: "9", recovery: "available" },
    {
      head: "9223372036854775807",
      oldest: "9223372036854775806",
      recovery: "available",
    },
    { head: "0", oldest: "1", recovery: "failed" },
  ] as const)(
    "uses $recovery journal-bound evidence $oldest through $head without inventing a gap",
    ({ head, oldest, recovery }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const fixture = yield* makeRecoveryInput(
            recovery === "available"
              ? Effect.succeed({
                  aggregates: [],
                  eventCursor: head,
                  oldestAvailableEventCursor: oldest,
                })
              : Effect.fail(
                  makeNodeRuntimeError(
                    "storage_failed",
                    "Private recovery detail.",
                  ),
                ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                const frames = yield* collectTerminalFrames(socket);
                expectRecoveryPosition(frames);
                if (recovery === "available") {
                  const sent = frames[1];
                  if (sent?.kind !== "event")
                    throw new Error("Missing event checkpoint.");
                  expect(frames[2]).toMatchObject({
                    checkpoint: sent.checkpoint,
                    data: {
                      headEventCursor: head,
                      oldestAvailableEventCursor: oldest,
                      reason: "backpressure",
                      recovery: "resubscribe-without-cursor",
                    },
                    kind: "gap",
                  });
                } else {
                  expect(frames[2]).toMatchObject({
                    data: { error: { code: "saturated", retryable: true } },
                    kind: "error",
                  });
                  expect(JSON.stringify(frames)).not.toContain(
                    "Private recovery detail",
                  );
                }
                expect((yield* Fiber.join(closed)).code).toBe(
                  NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
                );
              }).pipe(Effect.scoped),
            fixture,
          );
        }),
      ),
  );

  it.each(["deadline", "disconnect"] as const)(
    "releases stalled terminal recovery on %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const reading = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const fixture = yield* makeRecoveryInput(
            Deferred.succeed(reading, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
            ),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                const frames = yield* collectTerminalFrames(socket).pipe(
                  Effect.forkChild,
                );
                yield* Deferred.await(reading);
                if (finish === "deadline") {
                  yield* TestClock.adjust("999 millis");
                  expect(yield* Deferred.isDone(interrupted)).toBe(false);
                  yield* TestClock.adjust("1 millis");
                  expect(yield* Deferred.isDone(interrupted)).toBe(true);
                  const received = yield* Fiber.join(frames);
                  expectRecoveryPosition(received);
                  expect(received[2]).toMatchObject({
                    data: { error: { code: "saturated" } },
                    kind: "error",
                  });
                  expect((yield* Fiber.join(closed)).code).toBe(
                    NODE_API_WEBSOCKET_CLOSE_CODES.saturated,
                  );
                } else {
                  yield* interruptObservationPeer(socket, "disconnect");
                }
                yield* Deferred.await(interrupted);
                yield* acquireObservationPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(Effect.scoped),
            fixture,
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );
});

describe("Node API retained-history resume", () => {
  it.each([
    { after: "0", head: "9", kind: "gap", oldest: "4" },
    { after: "2", head: "9", kind: "gap", oldest: "4" },
    { after: "3", head: "9", kind: "error", oldest: "4" },
    { after: "4", head: "9", kind: "error", oldest: "4" },
    { after: "9", head: "9", kind: "error", oldest: "4" },
    { after: "10", head: "9", kind: "reset", oldest: "4" },
    { after: "0", head: "0", kind: "error", oldest: "1" },
    { after: "7", head: "0", kind: "reset", oldest: "1" },
    {
      after: "9223372036854775805",
      head: "9223372036854775807",
      kind: "gap",
      oldest: "9223372036854775807",
    },
    {
      after: "9223372036854775806",
      head: "9223372036854775807",
      kind: "error",
      oldest: "9223372036854775807",
    },
  ] as const)(
    "fences cursor $after against retained $oldest through $head with $kind",
    ({ after, head, kind, oldest }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const seed = requireSnapshot(
            yield* withServer(observeUntilTerminal, failingJournalInput()),
          );
          const reads = yield* Ref.make<string[]>([]);
          const boundsReads = yield* Ref.make(0);
          const cursor = rewriteCursor(seed.checkpoint.cursor, {
            eventCursor: after,
          });
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                const frames = yield* collectTerminalFrames(socket, {
                  afterCursor: cursor,
                });
                expect(frames).toHaveLength(1);
                const terminal = frames[0];
                expect(terminal).toMatchObject({
                  correlationId: "observation_request_01",
                  kind,
                  terminal: true,
                });
                expect(yield* Ref.get(boundsReads)).toBe(1);
                expect(yield* Ref.get(reads)).toEqual(
                  kind === "error" ? [after] : [],
                );
                if (kind === "gap") {
                  expect(terminal).toMatchObject({
                    checkpoint: { cursor, eventCursor: after },
                    data: {
                      headEventCursor: head,
                      oldestAvailableEventCursor: oldest,
                      reason: "cursor_expired",
                      recovery: "resubscribe-without-cursor",
                    },
                    sequence: "0",
                  });
                } else if (kind === "reset") {
                  expect(terminal).toMatchObject({
                    data: { reason: "cursor_invalid" },
                    sequence: "0",
                  });
                } else {
                  expect(terminal).toMatchObject({
                    data: { error: { code: "storage_failed" } },
                    sequence: "1",
                  });
                }
                const code = (yield* Fiber.join(closed)).code;
                expect(code).toBe(
                  kind === "error"
                    ? NODE_API_WEBSOCKET_CLOSE_CODES.protocolInvalid
                    : NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
                );
                if (kind === "gap") {
                  const fresh = requireSnapshot(
                    yield* observeUntilTerminal(origin),
                  );
                  expect(fresh.checkpoint.eventCursor).toBe(head);
                  expect(fresh.sequence).toBe("0");
                  expect(yield* Ref.get(reads)).toEqual([head]);
                }
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: ({ afterCursor }) =>
                  Ref.update(reads, (values) => [...values, afterCursor]).pipe(
                    Effect.andThen(
                      Effect.fail(
                        makeNodeRuntimeError(
                          "storage_failed",
                          "Fixture end of replay.",
                        ),
                      ),
                    ),
                  ),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () =>
                  Ref.update(boundsReads, (count) => count + 1).pipe(
                    Effect.as({
                      aggregates: [],
                      eventCursor: head,
                      oldestAvailableEventCursor: oldest,
                    }),
                  ),
              },
            },
          );
        }),
      ),
  );

  it.each(["authentication", "signature", "scope"] as const)(
    "rejects invalid %s evidence before reading journal bounds",
    (failure) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const seed = requireSnapshot(
            yield* withServer(observeUntilTerminal, failingJournalInput()),
          );
          const reads = yield* Ref.make(0);
          const failRead = Ref.update(reads, (count) => count + 1).pipe(
            Effect.andThen(Effect.never),
          );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                if (failure === "authentication") {
                  yield* Effect.sync(() => {
                    subscribe(socket, {
                      afterCursor: seed.checkpoint.cursor,
                      credential: "x".repeat(43),
                    });
                  });
                  expect((yield* Fiber.join(closed)).code).toBe(
                    NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
                  );
                } else {
                  const frames = yield* collectTerminalFrames(socket, {
                    afterCursor:
                      failure === "signature"
                        ? rewriteCursor(
                            seed.checkpoint.cursor,
                            { eventCursor: "1" },
                            false,
                          )
                        : seed.checkpoint.cursor,
                    ...(failure === "scope"
                      ? {
                          scopes: [
                            {
                              aggregateId: "session_one",
                              aggregateType: "session",
                              kind: "aggregate" as const,
                            },
                          ],
                        }
                      : {}),
                  });
                  expect(frames[0]).toMatchObject({
                    data: {
                      reason:
                        failure === "signature"
                          ? "cursor_invalid"
                          : "scope_changed",
                    },
                    kind: "reset",
                  });
                  yield* Fiber.join(closed);
                }
                expect(yield* Ref.get(reads)).toBe(0);
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: () => failRead,
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () => failRead,
              },
            },
          );
        }),
      ),
  );
});

describe("Node API resume evidence failure", () => {
  it.each([
    { head: "3", oldest: "5" },
    { head: "9", oldest: "0" },
    { head: "0", oldest: "4" },
    { head: "09", oldest: "4" },
    { head: "private_bounds", oldest: "4" },
    { head: "9223372036854775808", oldest: "4" },
  ])(
    "rejects invalid retained $oldest through $head without replay",
    ({ head, oldest }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const seed = requireSnapshot(
            yield* withServer(observeUntilTerminal, failingJournalInput()),
          );
          const reads = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const frames = yield* observeUntilTerminal(origin, {
                  afterCursor: seed.checkpoint.cursor,
                });
                expect(frames).toHaveLength(1);
                expect(frames[0]).toMatchObject({
                  data: { error: { code: "storage_corrupt" } },
                  kind: "error",
                  sequence: "0",
                  terminal: true,
                });
                expect(JSON.stringify(frames)).not.toContain("private_bounds");
                expect(yield* Ref.get(reads)).toBe(0);
              }),
            {
              ...input(),
              database: {
                listObservationRecords: () =>
                  Ref.update(reads, (count) => count + 1).pipe(Effect.as([])),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () =>
                  Effect.succeed({
                    aggregates: [],
                    eventCursor: head,
                    oldestAvailableEventCursor: oldest,
                  }),
              },
            },
          );
        }),
      ),
  );

  it.each(["deadline", "disconnect", "failure"] as const)(
    "releases resume admission on bound-read %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const seed = requireSnapshot(
            yield* withServer(observeUntilTerminal, failingJournalInput()),
          );
          const reading = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const reads = yield* Ref.make(0);
          const bounds =
            finish === "failure"
              ? Effect.fail(
                  makeNodeRuntimeError(
                    "storage_failed",
                    "Fixture bounds unavailable.",
                  ),
                )
              : Deferred.succeed(reading, true).pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
                );
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  Array.from({ length: observationCapacity - 1 }),
                  () => acquireObservationPeer(origin),
                );
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                const frames = yield* collectTerminalFrames(socket, {
                  afterCursor: seed.checkpoint.cursor,
                }).pipe(Effect.forkChild);
                if (finish !== "failure") {
                  yield* Deferred.await(reading);
                  if (finish === "disconnect")
                    yield* interruptObservationPeer(socket, "disconnect");
                  else {
                    yield* TestClock.adjust("999 millis");
                    expect(yield* Deferred.isDone(interrupted)).toBe(false);
                    yield* TestClock.adjust("1 millis");
                    expect(yield* Deferred.isDone(interrupted)).toBe(true);
                  }
                  yield* Deferred.await(interrupted);
                }
                if (finish !== "disconnect") {
                  const received = yield* Fiber.join(frames);
                  expect(received).toHaveLength(1);
                  expect(received[0]).toMatchObject({
                    data: {
                      error: {
                        code:
                          finish === "deadline"
                            ? "deadline_exceeded"
                            : "storage_failed",
                      },
                    },
                    kind: "error",
                    sequence: "0",
                    terminal: true,
                  });
                  yield* Fiber.join(closed);
                }
                expect(yield* Ref.get(reads)).toBe(0);
                yield* acquireObservationPeer(origin);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
              }).pipe(Effect.scoped),
            {
              ...input(),
              database: {
                listObservationRecords: () =>
                  Ref.update(reads, (count) => count + 1).pipe(Effect.as([])),
                observationCommits: quietObservationCommits,
                readEventJournalSnapshot: () => bounds,
              },
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );
});

describe("Node API signed-cursor recovery", () => {
  it.each<{
    readonly changes: Record<string, string>;
    readonly reason: string;
  }>([
    { changes: { instanceId: "instance_previous" }, reason: "epoch_changed" },
    {
      changes: { principalId: "principal_previous" },
      reason: "principal_changed",
    },
    { changes: { policyRevision: "1" }, reason: "policy_changed" },
  ])(
    "fences authenticated claims when $reason",
    async ({ changes, reason }) => {
      await Effect.runPromise(
        withServer(
          (origin) =>
            Effect.gen(function* () {
              const snapshot = requireSnapshot(
                yield* observeUntilTerminal(origin),
              );
              const frames = yield* observeUntilTerminal(origin, {
                afterCursor: rewriteCursor(snapshot.checkpoint.cursor, changes),
              });
              expect(frames).toHaveLength(1);
              expect(frames[0]).toMatchObject({
                data: { reason, recovery: "reauthenticate-and-resnapshot" },
                kind: "reset",
                sequence: "0",
                terminal: true,
              });
            }),
          failingJournalInput(),
        ),
      );
    },
  );

  it("rejects a tampered event cursor even when its claims are otherwise current", async () => {
    await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const snapshot = requireSnapshot(
              yield* observeUntilTerminal(origin),
            );
            const frames = yield* observeUntilTerminal(origin, {
              afterCursor: rewriteCursor(
                snapshot.checkpoint.cursor,
                { eventCursor: "9" },
                false,
              ),
            });
            expect(frames).toHaveLength(1);
            expect(frames[0]).toMatchObject({
              data: { reason: "cursor_invalid" },
              kind: "reset",
            });
          }),
        failingJournalInput(),
      ),
    );
  });

  it("rejects a server-issued cursor after signing-key rotation", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const snapshot = requireSnapshot(
          yield* withServer(observeUntilTerminal, failingJournalInput()),
        );
        const frames = yield* withServer(
          (origin) =>
            observeUntilTerminal(origin, {
              afterCursor: snapshot.checkpoint.cursor,
            }),
          { ...failingJournalInput(), cursorSigningKey: Buffer.alloc(32, 42) },
        );
        expect(frames).toHaveLength(1);
        expect(frames[0]).toMatchObject({
          data: { reason: "cursor_invalid" },
          kind: "reset",
        });
      }),
    );
  });

  it("does not let delimiter-containing identifiers alias a different exact scope", async () => {
    await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const snapshot = requireSnapshot(
              yield* observeUntilTerminal(origin, {
                scopes: [
                  {
                    aggregateId: "one:two",
                    aggregateType: "session",
                    kind: "aggregate",
                  },
                ],
              }),
            );
            const frames = yield* observeUntilTerminal(origin, {
              afterCursor: snapshot.checkpoint.cursor,
              scopes: [
                {
                  aggregateId: "two",
                  aggregateType: "session:one",
                  kind: "aggregate",
                },
              ],
            });
            expect(frames).toHaveLength(1);
            expect(frames[0]).toMatchObject({
              data: { reason: "scope_changed" },
              kind: "reset",
            });
          }),
        failingJournalInput(),
      ),
    );
  });

  it("resumes strictly after the checkpoint with reordered scopes and the next terminal sequence", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const replay = yield* Ref.make(false);
        const reads = yield* Ref.make<string[]>([]);
        const scopes = [
          {
            aggregateId: "session_one",
            aggregateType: "session",
            kind: "aggregate",
          },
          {
            aggregateId: "workspace_one",
            aggregateType: "workspace",
            kind: "aggregate",
          },
        ] as const;
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const snapshot = requireSnapshot(
                yield* observeUntilTerminal(origin, { scopes }),
              );
              yield* Ref.set(replay, true);
              yield* Ref.set(reads, []);
              const frames = yield* observeUntilTerminal(origin, {
                afterCursor: snapshot.checkpoint.cursor,
                scopes: [...scopes].reverse(),
              });
              expect(frames).toHaveLength(2);
              expect(frames[0]).toMatchObject({
                checkpoint: {
                  eventCursor: "10",
                  scopeDigest: snapshot.checkpoint.scopeDigest,
                },
                data: {
                  records: [{ eventCursor: "8" }, { eventCursor: "10" }],
                },
                kind: "event",
                sequence: "1",
                terminal: false,
              });
              expect(frames[1]).toMatchObject({
                kind: "error",
                sequence: "2",
                streamId: frames[0]?.streamId,
                terminal: true,
              });
              expect(frames[0]?.streamId).not.toBe(snapshot.streamId);
              expect(yield* Ref.get(reads)).toEqual(["7", "10"]);
              expect(JSON.stringify(frames)).not.toContain("session_other");
            }),
          {
            ...failingJournalInput(),
            database: {
              listObservationRecords: ({ afterCursor, limit }) =>
                Effect.gen(function* () {
                  expect(limit).toBe(8);
                  yield* Ref.update(reads, (values) => [
                    ...values,
                    afterCursor,
                  ]);
                  if ((yield* Ref.get(replay)) && afterCursor === "7")
                    return [
                      event("8", "session_one", "session"),
                      event("9", "session_other", "session"),
                      event("10", "workspace_one", "workspace"),
                    ];
                  return yield* Effect.fail(
                    makeNodeRuntimeError(
                      "storage_failed",
                      "Fixture end of replay.",
                    ),
                  );
                }),
              observationCommits: quietObservationCommits,
              readEventJournalSnapshot: (identities) =>
                Effect.succeed({
                  aggregates: identities.map((identity) => ({
                    ...identity,
                    revision: "1",
                  })),
                  eventCursor: "7",
                  oldestAvailableEventCursor: "1",
                }),
            },
          },
        );
      }),
    );
  });
});

const isolationScope = (aggregateId: string) =>
  [{ aggregateId, aggregateType: "session", kind: "aggregate" }] as const;

const additionalObservationData = () => [
  subscriptionText({
    maxBatchRecords: 1,
    messageId: "replacement_subscription",
    scopes: isolationScope("session_other"),
  }),
  subscriptionText({
    afterCursor: cursorForgedWithBearer(),
    credential: "x".repeat(43),
    messageId: "replacement_authentication",
  }),
  shutdownBody,
  Buffer.from(JSON.stringify(requestEnvelope("binary_operation"))),
  "not-json",
];

const isolationJournal = Effect.gen(function* () {
  const snapshotStarted = yield* Deferred.make<true>();
  const releaseSnapshot = yield* Deferred.make<true>();
  const eventsStarted = yield* Deferred.make<true>();
  const releaseEvents = yield* Deferred.make<true>();
  const snapshots = yield* Ref.make<string[][]>([]);
  const reads = yield* Ref.make<{ afterCursor: string; limit: number }[]>([]);
  const database: NodeApiServerInput["database"] = {
    listObservationRecords: ({ afterCursor, limit }) =>
      Effect.gen(function* () {
        if (limit === 8) return yield* Effect.never;
        const calls = yield* Ref.updateAndGet(reads, (values) => [
          ...values,
          { afterCursor, limit },
        ]);
        expect(calls.length).toBeLessThanOrEqual(6);
        if (limit === 2 && afterCursor === "0") {
          yield* Deferred.succeed(eventsStarted, true);
          yield* Deferred.await(releaseEvents);
        }
        if (afterCursor === "0")
          return [
            event("1", "session_original", "session"),
            event("2", "session_other", "session"),
          ];
        if (afterCursor === "2")
          return [
            event("3", "session_other", "session"),
            event("4", "session_original", "session"),
          ];
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "storage_failed",
            "Fixture end of isolation journal.",
          ),
        );
      }),
    observationCommits: quietObservationCommits,
    readEventJournalSnapshot: (identities) =>
      Effect.gen(function* () {
        if (identities.length > 0) {
          const calls = yield* Ref.updateAndGet(snapshots, (values) => [
            ...values,
            identities.map(({ aggregateId }) => aggregateId),
          ]);
          expect(calls.length).toBeLessThanOrEqual(2);
        }
        if (identities[0]?.aggregateId === "session_original") {
          yield* Deferred.succeed(snapshotStarted, true);
          yield* Deferred.await(releaseSnapshot);
        }
        return {
          aggregates: identities.map((identity) => ({
            ...identity,
            revision: "0",
          })),
          eventCursor: "0",
          oldestAvailableEventCursor: "1",
        };
      }),
  };
  return {
    database,
    eventsStarted,
    reads,
    releaseEvents,
    releaseSnapshot,
    snapshots,
    snapshotStarted,
  };
});

const expectIsolatedFrames = (
  frames: readonly NodeApiObservationFrame[],
  expected: {
    readonly aggregateId: string;
    readonly correlationId: string;
    readonly cursors: readonly string[];
  },
) => {
  const { aggregateId, correlationId, cursors } = expected;
  const snapshot = requireSnapshot(frames);
  expect(frames).toHaveLength(4);
  expect(snapshot.data.aggregates).toEqual([
    { aggregateId, aggregateType: "session", revision: "0" },
  ]);
  expect(snapshot.checkpoint.coverage).toBe("complete");
  expect(frames.map(({ sequence }) => sequence)).toEqual(["0", "1", "2", "3"]);
  frames.forEach((frame) => {
    expect(frame.correlationId).toBe(correlationId);
    expect(frame.streamId).toBe(snapshot.streamId);
  });
  const events = frames.filter((frame) => frame.kind === "event");
  expect(
    events.map(({ data }) =>
      data.records.map(({ eventCursor }) => eventCursor),
    ),
  ).toEqual(cursors.map((cursor) => [cursor]));
  expect(events.map(({ checkpoint }) => checkpoint.eventCursor)).toEqual([
    "2",
    "4",
  ]);
  events.forEach((frame) => {
    expect(frame.data.records.map((record) => record.aggregateId)).toEqual([
      aggregateId,
    ]);
    expect(frame.checkpoint.scopeDigest).toBe(snapshot.checkpoint.scopeDigest);
  });
  expect(frames[3]).toMatchObject({
    data: { error: { code: "storage_failed" } },
    kind: "error",
    terminal: true,
  });
  return snapshot;
};

const verifyObservationInputBarrier = (
  socket: NodeWS.WebSocket,
  additional: readonly (Buffer | string)[],
) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      additional.forEach((data) => {
        socket.send(data);
      });
    });
    // The echoed ping follows the data on the same ordered connection.
    const payload = Buffer.from("isolation-input-barrier");
    expect(yield* receiveControl(socket, "pong", payload)).toEqual(payload);
  });

const verifyIsolatedReplacement = (
  origin: string,
  original: NodeApiObservationFrame & { kind: "snapshot" },
) =>
  Effect.gen(function* () {
    const frames = yield* observeUntilTerminal(origin, {
      maxBatchRecords: 3,
      messageId: "fresh_subscription",
      scopes: isolationScope("session_other"),
    });
    const fresh = expectIsolatedFrames(frames, {
      aggregateId: "session_other",
      correlationId: "fresh_subscription",
      cursors: ["2", "3"],
    });
    expect(fresh.streamId).not.toBe(original.streamId);
    expect(fresh.checkpoint.scopeDigest).not.toBe(
      original.checkpoint.scopeDigest,
    );
  });

describe("Node API observation additional client data", () => {
  it.each(["back_to_back", "snapshot", "events"] as const)(
    "preserves one subscription and recovers admission after %s client data",
    (stage) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const journal = yield* isolationJournal;
          const executions = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const healthy = yield* Effect.forEach(
                  Array.from({ length: 7 }),
                  () =>
                    Effect.gen(function* () {
                      const socket = yield* acquireObservationPeer(origin);
                      const snapshot = yield* Effect.promise(() => {
                        const frame = nextFrame(socket);
                        subscribe(socket);
                        return frame;
                      });
                      requireSnapshot([snapshot]);
                      return socket;
                    }),
                );
                const socket = yield* acquireObservationPeer(origin);
                const closed = yield* Effect.promise(() =>
                  nextClose(socket),
                ).pipe(Effect.forkChild);
                const additional = additionalObservationData();
                const collecting = yield* collectTerminalFrames(
                  socket,
                  {
                    maxBatchRecords: 2,
                    messageId: "original_subscription",
                    scopes: isolationScope("session_original"),
                  },
                  stage === "back_to_back" ? additional : [],
                ).pipe(Effect.forkChild);
                yield* Deferred.await(journal.snapshotStarted);
                if (stage === "events") {
                  yield* Deferred.succeed(journal.releaseSnapshot, true);
                  yield* Deferred.await(journal.eventsStarted);
                }
                yield* verifyObservationInputBarrier(
                  socket,
                  stage === "back_to_back" ? [] : additional,
                );
                expect(collecting.pollUnsafe()).toBeUndefined();
                expect(yield* Ref.get(journal.snapshots)).toEqual([
                  ["session_original"],
                ]);
                expect(yield* Ref.get(executions)).toBe(0);
                expect(yield* rejectedObservationUpgrade(origin)).toContain(
                  "400",
                );
                yield* Deferred.succeed(journal.releaseSnapshot, true);
                yield* Deferred.succeed(journal.releaseEvents, true);
                const original = expectIsolatedFrames(
                  yield* Fiber.join(collecting),
                  {
                    aggregateId: "session_original",
                    correlationId: "original_subscription",
                    cursors: ["1", "4"],
                  },
                );
                expect((yield* Fiber.join(closed)).reason).toBe(
                  "storage_failed",
                );
                yield* verifyIsolatedReplacement(origin, original);
                expect(yield* Ref.get(journal.snapshots)).toEqual([
                  ["session_original"],
                  ["session_other"],
                ]);
                expect(yield* Ref.get(journal.reads)).toEqual([
                  { afterCursor: "0", limit: 2 },
                  { afterCursor: "2", limit: 2 },
                  { afterCursor: "4", limit: 2 },
                  { afterCursor: "0", limit: 3 },
                  { afterCursor: "2", limit: 3 },
                  { afterCursor: "4", limit: 3 },
                ]);
                expect(yield* Ref.get(executions)).toBe(0);
                yield* Effect.all(
                  healthy.map((peer) =>
                    Effect.gen(function* () {
                      expect(peer.readyState).toBe(NodeWS.WebSocket.OPEN);
                      yield* verifyObservationInputBarrier(peer, []);
                    }),
                  ),
                );
              }).pipe(
                Effect.ensuring(
                  Effect.all([
                    Deferred.succeed(journal.releaseSnapshot, true),
                    Deferred.succeed(journal.releaseEvents, true),
                  ]),
                ),
                Effect.scoped,
              ),
            {
              ...input(),
              database: journal.database,
              executeRequest: () =>
                Ref.update(executions, (count) => count + 1).pipe(
                  Effect.as({
                    response: response("unexpected_execution"),
                    stop: false,
                  }),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );
});

const controlledServer = (serverInput: NodeApiServerInput) =>
  Effect.gen(function* () {
    const scope = yield* Effect.acquireRelease(Scope.make(), (value) =>
      Scope.close(value, Exit.void),
    );
    const api = yield* NodeApiServer;
    const server = yield* api
      .acquire(serverInput)
      .pipe(Effect.provideService(Scope.Scope, scope));
    const closing = yield* Deferred.make<true>();
    const closed = yield* Deferred.make<true>();
    yield* Scope.addFinalizer(scope, Deferred.succeed(closing, true));
    return {
      ...server,
      close: Scope.close(scope, Exit.void).pipe(
        Effect.andThen(Deferred.succeed(closed, true)),
      ),
      closed,
      closing: Deferred.await(closing),
    };
  });

const guardedPost = (
  origin: string,
  extraHeaders: readonly (readonly [string, string])[] = [],
) =>
  Effect.tryPromise({
    catch: () => new Error("The fixture request disconnected."),
    try: (signal) => post(origin, { extraHeaders, signal }),
  });

describe("Node API bounded shutdown", () => {
  it("gives dispatched work its grace period then closes sockets and interrupts handlers", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const interrupted = yield* Ref.make(false);
        const forced = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          executeRequest: () =>
            Deferred.succeed(started, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Ref.set(interrupted, true)),
            ),
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const request = yield* guardedPost(server.origin).pipe(
          Effect.exit,
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("6 seconds");
        expect(yield* Deferred.isDone(server.closed)).toBe(false);
        expect(yield* Ref.get(interrupted)).toBe(false);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(
          Exit.isFailure(yield* guardedPost(server.origin).pipe(Effect.exit)),
        ).toBe(true);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(close);
        expect(yield* Ref.get(forced)).toBe(1);
        expect(yield* Ref.get(interrupted)).toBe(true);
        expect(Exit.isFailure(yield* Fiber.join(request))).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
      ),
    );
  });

  it.each([
    { caller: "connected", cleanup: "complete", outcome: "complete" },
    { caller: "connected", cleanup: "complete", outcome: "defect" },
    { caller: "connected", cleanup: "complete", outcome: "interruption" },
    { caller: "cancelled", cleanup: "complete", outcome: "complete" },
    { caller: "cancelled", cleanup: "complete", outcome: "defect" },
    { caller: "cancelled", cleanup: "complete", outcome: "interruption" },
    { caller: "connected", cleanup: "defect", outcome: "complete" },
    { caller: "cancelled", cleanup: "defect", outcome: "complete" },
    { caller: "connected", cleanup: "interruption", outcome: "complete" },
    { caller: "cancelled", cleanup: "interruption", outcome: "complete" },
    { caller: "connected", cleanup: "defect", outcome: "defect" },
    { caller: "cancelled", cleanup: "defect", outcome: "defect" },
    { caller: "connected", cleanup: "defect", outcome: "interruption" },
    { caller: "cancelled", cleanup: "defect", outcome: "interruption" },
  ] as const)(
    "owns native close and cleanup with $caller caller, $outcome force callback and $cleanup finalizer",
    ({ caller, cleanup, outcome }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const defect = new Error("Injected force callback defect.");
          const cleanupDefect = new Error("Injected handler cleanup defect.");
          const cleanupResult = yield* Deferred.make<Exit.Exit<void>>();
          const finishCleanup = {
            complete: Effect.void,
            defect: Effect.die(cleanupDefect),
            interruption: Effect.interrupt,
          }[cleanup];
          const force = {
            complete: Effect.void,
            defect: Effect.die(defect),
            interruption: Effect.interrupt,
          }[outcome];
          const expectedCredential = Buffer.alloc(32, 37);
          const started = yield* Deferred.make<Uint8Array | undefined>();
          const releaseHandler = yield* Deferred.make<true>();
          const cleanupStarted = yield* Deferred.make<true>();
          const releaseCleanup = yield* Deferred.make<true>();
          const cleanupFinished = yield* Ref.make(0);
          const forced = yield* Ref.make(0);
          yield* Effect.gen(function* () {
            const server = yield* controlledServer({
              ...input(),
              executeRequest: (request, _bearer, attachment) =>
                Deferred.succeed(started, attachment).pipe(
                  Effect.andThen(Deferred.await(releaseHandler)),
                  Effect.as({
                    response: response(request.messageId),
                    stop: false,
                  }),
                  Effect.ensuring(
                    Deferred.succeed(cleanupStarted, true).pipe(
                      Effect.andThen(Deferred.await(releaseCleanup)),
                      Effect.andThen(
                        Effect.sync(() => {
                          expect(attachment).toEqual(expectedCredential);
                        }),
                      ),
                      Effect.andThen(
                        Ref.update(cleanupFinished, (count) => count + 1),
                      ),
                      Effect.andThen(finishCleanup),
                      Effect.onExit((exit) =>
                        Deferred.succeed(cleanupResult, exit).pipe(
                          Effect.asVoid,
                        ),
                      ),
                    ),
                  ),
                ),
              requestForce: Ref.update(forced, (count) => count + 1).pipe(
                Effect.andThen(force),
              ),
            });
            const request = yield* guardedPost(server.origin, [
              [
                NODE_API_INVOCATION_CREDENTIAL_HEADER,
                expectedCredential.toString("base64url"),
              ],
            ]).pipe(Effect.exit, Effect.forkChild);
            const attachment = yield* Deferred.await(started);
            expect(attachment).toEqual(expectedCredential);
            expect(attachment).not.toBe(expectedCredential);
            if (caller === "cancelled") yield* Fiber.interrupt(request);
            const close = yield* server.close.pipe(
              Effect.exit,
              Effect.forkChild,
            );
            yield* server.closing;
            yield* TestClock.adjust("6999 millis");
            expect(yield* Deferred.isDone(cleanupStarted)).toBe(false);
            expect(yield* Ref.get(forced)).toBe(0);
            expect(attachment).toEqual(expectedCredential);
            yield* TestClock.adjust("1 millis");
            yield* TestClock.withLive(
              Deferred.await(cleanupStarted).pipe(Effect.timeout("1 second")),
            );
            expect(yield* Ref.get(forced)).toBe(1);
            if (caller === "connected") {
              const disconnected = yield* TestClock.withLive(
                Fiber.join(request).pipe(Effect.timeout("500 millis")),
              );
              expect(Exit.isFailure(disconnected)).toBe(true);
            }
            expect(
              Exit.isFailure(
                yield* guardedPost(server.origin).pipe(Effect.exit),
              ),
            ).toBe(true);
            // Native close budgets do not bound an uninterruptible Effect finalizer.
            yield* TestClock.adjust("30 seconds");
            expect(yield* Ref.get(forced)).toBe(1);
            expect(yield* Ref.get(cleanupFinished)).toBe(0);
            expect(yield* Deferred.isDone(server.closed)).toBe(false);
            expect(close.pollUnsafe()).toBeUndefined();
            expect(yield* Deferred.isDone(cleanupResult)).toBe(false);
            expect(attachment).toEqual(expectedCredential);
            yield* Deferred.succeed(releaseCleanup, true);
            const exit = yield* Fiber.join(close);
            const finalizerExit = yield* Deferred.await(cleanupResult);
            expect(Exit.isSuccess(finalizerExit)).toBe(cleanup === "complete");
            if (Exit.isFailure(finalizerExit)) {
              if (cleanup === "interruption")
                expect(Cause.hasInterruptsOnly(finalizerExit.cause)).toBe(true);
              else
                expect(Cause.squash(finalizerExit.cause)).toBe(cleanupDefect);
            }
            // Forced teardown ignores expected interruption but preserves its first defect.
            expect(Exit.isSuccess(exit)).toBe(
              outcome === "complete" && cleanup !== "defect",
            );
            if (Exit.isFailure(exit)) {
              if (outcome === "interruption") {
                expect(Cause.hasInterrupts(exit.cause)).toBe(true);
                expect(Cause.hasInterruptsOnly(exit.cause)).toBe(
                  cleanup !== "defect",
                );
                if (cleanup === "defect") {
                  expect(
                    exit.cause.reasons
                      .filter(Cause.isDieReason)
                      .map((reason) => reason.defect),
                  ).toContain(cleanupDefect);
                }
              } else if (outcome === "defect") {
                expect(Cause.squash(exit.cause)).toBe(defect);
                if (cleanup === "defect") {
                  expect(
                    exit.cause.reasons
                      .filter(Cause.isDieReason)
                      .map((reason) => reason.defect),
                  ).toContain(cleanupDefect);
                }
              } else {
                expect(Cause.squash(exit.cause)).toBe(cleanupDefect);
              }
            }
            expect(yield* Ref.get(cleanupFinished)).toBe(1);
            expect(yield* Deferred.isDone(server.closed)).toBe(
              outcome === "complete" && cleanup !== "defect",
            );
            expect(attachment).toEqual(Buffer.alloc(32));
            expect(expectedCredential).toEqual(Buffer.alloc(32, 37));
            yield* TestClock.adjust("30 seconds");
            expect(yield* Ref.get(cleanupFinished)).toBe(1);
            expect(yield* Ref.get(forced)).toBe(1);
            expect(attachment).toEqual(Buffer.alloc(32));
          }).pipe(
            Effect.ensuring(
              Effect.all([
                Deferred.succeed(releaseCleanup, true),
                Deferred.succeed(releaseHandler, true),
              ]),
            ),
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(NodeApiServer.layer),
          Effect.provide(TestClock.layer()),
        ),
      ),
  );

  it("lets cooperative work settle and wipes its credential during drain without force", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const expectedCredential = Buffer.alloc(32, 38);
        const started = yield* Deferred.make<Uint8Array | undefined>();
        const release = yield* Deferred.make<true>();
        const forced = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          executeRequest: (request, _bearer, attachment) =>
            Deferred.succeed(started, attachment).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ response: response(request.messageId), stop: false }),
            ),
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const request = yield* guardedPost(server.origin, [
          [
            NODE_API_INVOCATION_CREDENTIAL_HEADER,
            expectedCredential.toString("base64url"),
          ],
        ]).pipe(Effect.forkChild);
        yield* Effect.addFinalizer(() => Deferred.succeed(release, true));
        const attachment = yield* Deferred.await(started);
        expect(attachment).toEqual(expectedCredential);
        expect(attachment).not.toBe(expectedCredential);
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("6 seconds");
        expect(attachment).toEqual(expectedCredential);
        yield* Deferred.succeed(release, true);
        const result = yield* Fiber.join(request);
        expect(result.status).toBe(200);
        const body = yield* Effect.promise(() => result.text());
        expect(JSON.parse(body) as unknown).toMatchObject({
          correlationId: "request_http_01",
          payload: { ok: true },
        });
        expect(body).not.toContain(expectedCredential.toString("base64url"));
        expect(body).not.toContain(token);
        yield* Fiber.join(close);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(attachment).toEqual(Buffer.alloc(32));
        expect(expectedCredential).toEqual(Buffer.alloc(32, 38));
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
      ),
    );
  });

  it("bounds incomplete HTTP body cleanup during drain without dispatch", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const accepted = yield* Deferred.make<true, Error>();
        const forced = yield* Ref.make(0);
        const calls = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          executeRequest: (request) =>
            Ref.update(calls, (count) => count + 1).pipe(
              Effect.as({ response: response(request.messageId), stop: false }),
            ),
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const request = yield* sendPartialBody(server.origin, accepted).pipe(
          Effect.forkChild,
        );
        yield* Deferred.await(accepted);
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("5 seconds");
        expect(JSON.parse(yield* Fiber.join(request))).toMatchObject({
          payload: { error: { code: "deadline_exceeded" }, ok: false },
        });
        yield* Fiber.join(close);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(yield* Ref.get(calls)).toBe(0);
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
      ),
    );
  });

  it("forces a WebSocket peer that never acknowledges close and releases its blocked reader", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const reading = yield* Deferred.make<true>();
        const interrupted = yield* Ref.make(false);
        const forced = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          database: {
            ...input().database,
            listObservationRecords: () =>
              Deferred.succeed(reading, true).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Ref.set(interrupted, true)),
              ),
          },
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const socket = yield* Effect.acquireRelease(
          Effect.promise(() => openWebSocket(server.origin)),
          (value) =>
            Effect.sync(() => {
              value.terminate();
            }),
        );
        const snapshot = yield* Effect.promise(() => {
          const frame = nextFrame(socket);
          subscribe(socket);
          return frame;
        });
        expect(snapshot.kind).toBe("snapshot");
        yield* Deferred.await(reading);
        yield* Effect.sync(() => {
          socket.pause();
        });
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("6 seconds");
        expect(yield* Deferred.isDone(server.closed)).toBe(false);
        expect(yield* Ref.get(forced)).toBe(0);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(close);
        expect(yield* Ref.get(forced)).toBe(1);
        expect(yield* Ref.get(interrupted)).toBe(true);
        yield* Effect.promise(() => {
          const closed = nextClose(socket);
          socket.resume();
          return closed;
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
      ),
    );
  });
});

const registrationBodyBytes = (name: Uint8Array): Buffer => {
  const marker = "ENCODING_NAME_MARKER";
  const body = Buffer.from(
    JSON.stringify({
      ...requestEnvelope("request_http_encoding"),
      payload: {
        method: "project.register",
        parameters: {
          commandId: "command_http_encoding",
          expectedRevision: "0",
          name: marker,
          rootPath: "/encoding-fixture",
        },
      },
    }),
  );
  const offset = body.indexOf(marker);
  return Buffer.concat([
    body.subarray(0, offset),
    name,
    body.subarray(offset + marker.length),
  ]);
};

const sendEncodedHttpBody = (
  origin: string,
  body: Buffer,
  {
    credential = token,
    framing = "length",
  }: {
    readonly credential?: string;
    readonly framing?: "chunked" | "length";
  } = {},
) =>
  Effect.gen(function* () {
    const peer = yield* acquireHeaderPeer(origin);
    const header =
      framing === "length"
        ? `Content-Length: ${String(body.byteLength)}`
        : "Transfer-Encoding: chunked";
    // One byte per HTTP chunk splits every multibyte code point at the body boundary.
    const wire =
      framing === "length"
        ? body
        : Buffer.concat([
            ...Array.from(body, (byte) =>
              Buffer.from([0x31, 13, 10, byte, 13, 10]),
            ),
            Buffer.from("0\r\n\r\n"),
          ]);
    yield* writePipelineBytes(
      peer,
      Buffer.concat([
        Buffer.from(
          `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${credential}\r\nContent-Type: application/json\r\n${header}\r\n\r\n`,
        ),
        wire,
      ]),
    );
    yield* Deferred.await(peer.ended);
    const text = yield* peer.received;
    const split = text.indexOf("\r\n\r\n");
    expect(split).toBeGreaterThan(0);
    return {
      headers: text.slice(0, split),
      response: localNodeResponseEnvelopeSchema.parse(
        JSON.parse(text.slice(split + 4)),
      ),
    };
  });

const encodingServerInput = (
  seen: Ref.Ref<readonly string[]>,
): NodeApiServerInput => ({
  ...input(),
  executeRequest: (request) =>
    Effect.gen(function* () {
      expect(request.payload.method).toBe("project.register");
      if (request.payload.method === "project.register") {
        const name = request.payload.parameters.name;
        yield* Ref.update(seen, (names) => [...names, name]);
      }
      return {
        response: localNodeErrorResponse(
          makeNodeRuntimeError(
            "command_not_implemented",
            "The encoding fixture does not execute commands.",
          ),
          request.messageId,
        ),
        stop: false,
      };
    }),
});

const runEncodingTest = (
  use: (
    origin: string,
    seen: Ref.Ref<readonly string[]>,
  ) => Effect.Effect<void, Error, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const seen = yield* Ref.make<readonly string[]>([]);
      yield* withServer(
        (origin) => Effect.scoped(use(origin, seen)),
        encodingServerInput(seen),
      );
    }),
  );

const expectEncodingRejected = (
  result: Effect.Success<ReturnType<typeof sendEncodedHttpBody>>,
) => {
  expect(result.headers).toMatch(/^HTTP\/1\.1 400 /u);
  expect(result.headers).toMatch(/connection: close/iu);
  expect(result.response).toMatchObject({
    payload: { error: { code: "frame_invalid" }, ok: false },
  });
  expect(result.response).not.toHaveProperty("correlationId");
};

const malformedUtf8Cases = [
  { hex: "80", label: "isolated continuation" },
  { hex: "ff", label: "invalid leading byte" },
  { hex: "e282", label: "missing continuation" },
  { hex: "c0af", label: "overlong encoding" },
  { hex: "eda080", label: "encoded surrogate" },
  { hex: "f4908080", label: "out-of-range code point" },
];

describe("Node API HTTP body encoding", () => {
  it.each(malformedUtf8Cases)(
    "rejects $label without dispatch and recovers admission",
    ({ hex }) =>
      runEncodingTest((origin, seen) =>
        Effect.gen(function* () {
          expectEncodingRejected(
            yield* sendEncodedHttpBody(
              origin,
              registrationBodyBytes(Buffer.from(hex, "hex")),
            ),
          );
          expect(yield* Ref.get(seen)).toEqual([]);
          const next = yield* sendEncodedHttpBody(
            origin,
            registrationBodyBytes(Buffer.from("Valid name")),
          );
          expect(next.headers).toMatch(/^HTTP\/1\.1 404 /u);
          expect(next.response.correlationId).toBe("request_http_encoding");
          expect(yield* Ref.get(seen)).toEqual(["Valid name"]);
        }),
      ),
  );

  it.each(["length", "chunked"] as const)(
    "preserves valid UTF-8, including a literal replacement character (%s)",
    (framing) =>
      runEncodingTest((origin, seen) =>
        Effect.gen(function* () {
          const name = "Name \u00E9 \u20AC \u{1F600} \uFFFD";
          const result = yield* sendEncodedHttpBody(
            origin,
            registrationBodyBytes(Buffer.from(name)),
            { framing },
          );
          expect(result.headers).toMatch(/^HTTP\/1\.1 404 /u);
          expect(yield* Ref.get(seen)).toEqual([name]);
        }),
      ),
  );

  it("rejects malformed UTF-8 split across HTTP chunks", () =>
    runEncodingTest((origin, seen) =>
      Effect.gen(function* () {
        expectEncodingRejected(
          yield* sendEncodedHttpBody(
            origin,
            registrationBodyBytes(Buffer.from("e282", "hex")),
            { framing: "chunked" },
          ),
        );
        expect(yield* Ref.get(seen)).toEqual([]);
      }),
    ));

  it("preserves authentication precedence over malformed UTF-8", () =>
    runEncodingTest((origin, seen) =>
      Effect.gen(function* () {
        const result = yield* sendEncodedHttpBody(
          origin,
          registrationBodyBytes(Buffer.from("ff", "hex")),
          { credential: "x".repeat(43) },
        );
        expect(result.headers).toMatch(/^HTTP\/1\.1 401 /u);
        expect(result.response).toMatchObject({
          payload: { error: { code: "authentication_failed" }, ok: false },
        });
        expect(result.response).not.toHaveProperty("correlationId");
        expect(yield* Ref.get(seen)).toEqual([]);
      }),
    ));

  it("does not silently strip a leading UTF-8 BOM before JSON parsing", () =>
    runEncodingTest((origin, seen) =>
      Effect.gen(function* () {
        const body = Buffer.concat([
          Buffer.from("efbbbf", "hex"),
          registrationBodyBytes(Buffer.from("Valid name")),
        ]);
        expectEncodingRejected(yield* sendEncodedHttpBody(origin, body));
        expect(yield* Ref.get(seen)).toEqual([]);
      }),
    ));
});

const terminalWaitBody = (id: string, timeoutMs?: number) =>
  JSON.stringify({
    kind: "request",
    messageId: id,
    payload: {
      method: "terminal.wait",
      parameters: {
        terminalId: "terminal_01",
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        until: "exit",
      },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

describe("Node API server", () => {
  it("honors a dispatched shutdown after its requester disconnects", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const stopped = yield* Deferred.make<true>();
        const calls = yield* Ref.make(0);
        const stops = yield* Ref.make(0);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Deferred.succeed(release, true));
              const peer = yield* acquireHeaderPeer(origin);
              yield* writePipelineBytes(
                peer,
                `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(shutdownBody))}\r\n\r\n${shutdownBody}`,
              );
              yield* Deferred.await(started);
              yield* Effect.sync(() => {
                peer.socket.destroy();
              });
              yield* Deferred.await(peer.closed);
              expect(yield* Deferred.isDone(stopped)).toBe(false);
              yield* Deferred.succeed(release, true);
              yield* Deferred.await(stopped).pipe(Effect.timeout("1 second"));
              expect(yield* peer.received).toBe("");
              expect(yield* Ref.get(calls)).toBe(1);
              expect(yield* Ref.get(stops)).toBe(1);
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Effect.gen(function* () {
                expect(request.payload.method).toBe("node.shutdown");
                yield* Ref.update(calls, (count) => count + 1);
                yield* Deferred.succeed(started, true);
                yield* Deferred.await(release);
                return {
                  response: shutdownResponse(request.messageId),
                  stop: true,
                };
              }),
            requestStop: Ref.update(stops, (count) => count + 1).pipe(
              Effect.andThen(Deferred.succeed(stopped, true)),
            ),
          },
        );
      }).pipe(Effect.scoped),
    ));

  it("serves bounded authenticated operation envelopes on exact loopback", async () => {
    await runWithServer((origin) =>
      Effect.promise(async () => {
        const accepted = await post(origin);
        expect(accepted.status).toBe(200);
        expect(accepted.headers.get("access-control-allow-origin")).toBeNull();
        expect(accepted.headers.get("cache-control")).toBe("no-store");
        expect(await accepted.json()).toMatchObject({
          correlationId: "request_http_01",
          payload: {
            ok: true,
            result: { items: [], method: "project.list" },
          },
        });

        const denied = await post(origin, { credential: "x".repeat(43) });
        expect(denied.status).toBe(401);
        expect(await denied.json()).toMatchObject({
          payload: { error: { code: "authentication_failed" }, ok: false },
        });

        await Promise.all(
          [
            [["origin", "https://attacker.example"]] as const,
            [["cookie", "ambient=true"]] as const,
            [["sec-fetch-site", "cross-site"]] as const,
          ].map(async (extraHeaders) => {
            const browserRequest = await post(origin, { extraHeaders });
            expect(browserRequest.status).toBe(401);
            expect(
              browserRequest.headers.get("access-control-allow-origin"),
            ).toBeNull();
          }),
        );

        const unauthenticatedMalformed = await post(origin, {
          body: "{",
          credential: "x".repeat(43),
        });
        expect(unauthenticatedMalformed.status).toBe(401);
      }),
    );
  });

  it("fails closed for malformed and oversized operation requests", async () => {
    await runWithServer((origin) =>
      Effect.promise(async () => {
        const malformed = await post(origin, { body: "{" });
        expect(malformed.status).toBe(400);
        expect(await malformed.json()).toMatchObject({
          payload: { error: { code: "frame_invalid" }, ok: false },
        });

        const oversized = await post(origin, {
          body: `{"padding":"${"x".repeat(1_048_576)}"}`,
        });
        expect(oversized.status).toBe(413);
        expect(await oversized.json()).toMatchObject({
          payload: { error: { code: "frame_too_large" }, ok: false },
        });
      }),
    );
  });

  it("expires an incomplete body before dispatch and recovers admission", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const accepted = yield* Deferred.make<true, Error>();
        const calls = yield* Ref.make(0);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const partial = yield* sendPartialBody(origin, accepted).pipe(
                Effect.forkChild,
              );
              yield* Deferred.await(accepted);
              yield* TestClock.adjust("5 seconds");
              const body = yield* Fiber.join(partial);
              expect(JSON.parse(body)).toMatchObject({
                payload: { error: { code: "deadline_exceeded" }, ok: false },
              });
              expect(yield* Ref.get(calls)).toBe(0);
              const recovered = yield* Effect.promise((signal) =>
                post(origin, { signal }),
              );
              expect(recovered.status).toBe(200);
              yield* Effect.promise(() => recovered.arrayBuffer());
              expect(yield* Ref.get(calls)).toBe(1);
            }),
          {
            ...input(),
            executeRequest: (request) =>
              Ref.update(calls, (count) => count + 1).pipe(
                Effect.as({
                  response: response(request.messageId),
                  stop: false,
                }),
              ),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("does not apply the body deadline after dispatch", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const interrupted = yield* Ref.make(false);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const request = yield* Effect.promise((signal) =>
                post(origin, { signal }),
              ).pipe(Effect.forkChild);
              yield* Deferred.await(started);
              yield* TestClock.adjust("6 seconds");
              expect(yield* Ref.get(interrupted)).toBe(false);
              yield* Deferred.succeed(release, true);
              const result = yield* Fiber.join(request);
              expect(result.status).toBe(200);
              const body = yield* Effect.promise(() => result.json());
              expect(body).toMatchObject({ payload: { ok: true } });
            }),
          {
            ...input(),
            executeRequest: (request) =>
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as({
                  response: response(request.messageId),
                  stop: false,
                }),
                Effect.onInterrupt(() => Ref.set(interrupted, true)),
              ),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("leaves disconnected handler interruption under its owner's shutdown grace", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const interrupted = yield* Ref.make(false);
        const forced = yield* Ref.make(0);
        const server = yield* controlledServer({
          ...input(),
          executeRequest: () =>
            Deferred.succeed(started, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Ref.set(interrupted, true)),
            ),
          requestForce: Ref.update(forced, (count) => count + 1),
        });
        const request = yield* Effect.promise((signal) =>
          post(server.origin, { signal }),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(request);
        const close = yield* server.close.pipe(Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("6999 millis");
        expect(yield* Ref.get(interrupted)).toBe(false);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(yield* Deferred.isDone(server.closed)).toBe(false);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(close);
        expect(yield* Ref.get(interrupted)).toBe(true);
        expect(yield* Ref.get(forced)).toBe(1);
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
      ),
    ));

  it("interrupts terminal.wait on HTTP disconnect and preserves ordinary read capacity", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<true>();
        const released = yield* Deferred.make<true>();
        const permits = yield* Ref.make(1);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const first = yield* Effect.promise((signal) =>
                post(origin, {
                  body: terminalWaitBody("wait_1", 10_000),
                  signal,
                }),
              ).pipe(Effect.forkChild);
              yield* Deferred.await(started);
              yield* Fiber.interrupt(first);
              yield* Deferred.await(released);
              expect(yield* Ref.get(permits)).toBe(1);
              // A second terminal.wait reuses the freed permit right away.
              const second = yield* Effect.promise((signal) =>
                post(origin, {
                  body: terminalWaitBody("wait_2", 10_000),
                  signal,
                }),
              );
              expect(second.status).toBe(200);
              const body = yield* Effect.promise(() => second.json());
              expect(body).toMatchObject({ payload: { ok: true } });
            }),
          {
            ...input(),
            executeRequest: (request) =>
              Effect.gen(function* () {
                const count = yield* Ref.updateAndGet(
                  permits,
                  (value) => value - 1,
                );
                expect(count).toBe(0);
                if (request.messageId === "wait_1") {
                  yield* Deferred.succeed(started, true);
                  return yield* Effect.never.pipe(
                    Effect.onInterrupt(() =>
                      Ref.update(permits, (value) => value + 1).pipe(
                        Effect.andThen(Deferred.succeed(released, true)),
                      ),
                    ),
                  );
                }
                yield* Ref.update(permits, (value) => value + 1);
                return {
                  response: response(request.messageId),
                  stop: false,
                };
              }),
          },
        );
      }),
    ));

  it("caps HTTP terminal.wait concurrency so ordinary reads never starve", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const waitCapacity = NODE_API_MAX_CONNECTIONS - 3;
        const active = yield* Ref.make(0);
        const full = yield* Deferred.make<true>();
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const held = yield* Effect.forEach(
                Array.from({ length: waitCapacity }),
                (_, index) =>
                  Effect.promise((signal) =>
                    post(origin, {
                      body: terminalWaitBody(`wait_cap_${String(index)}`),
                      signal,
                    }),
                  ).pipe(Effect.forkChild),
              );
              yield* Deferred.await(full);
              // Extra terminal.wait saturates at once while ordinary reads still succeed.
              const overflow = yield* Effect.promise((signal) =>
                post(origin, {
                  body: terminalWaitBody("wait_overflow"),
                  signal,
                }),
              );
              expect(overflow.status).toBe(429);
              yield* Effect.promise(() => overflow.arrayBuffer());
              const ordinary = yield* Effect.promise((signal) =>
                post(origin, { signal }),
              );
              expect(ordinary.status).toBe(200);
              yield* Effect.promise(() => ordinary.arrayBuffer());
              yield* Effect.forEach(held, Fiber.interrupt);
            }),
          {
            ...input(),
            executeRequest: (request) => {
              if (request.payload.method === "terminal.wait")
                return Ref.updateAndGet(active, (count) => count + 1).pipe(
                  Effect.tap((count) =>
                    count === waitCapacity
                      ? Deferred.succeed(full, true)
                      : Effect.void,
                  ),
                  Effect.andThen(Effect.never),
                  Effect.ensuring(Ref.update(active, (count) => count - 1)),
                );
              return Effect.succeed({
                response: response(request.messageId),
                stop: false,
              });
            },
          },
        );
      }),
    ));

  it.each(["project.list", "node.shutdown"] as const)(
    "admits only the first pipelined %s request and preserves independent capacity",
    async (method) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const calls = yield* Ref.make(0);
          const full = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const pipeline = yield* exchangePipeline(
                  origin,
                  NODE_API_MAX_CONNECTIONS + 2,
                  method,
                ).pipe(Effect.forkChild);
                yield* Deferred.await(full);
                expect(yield* Ref.get(calls)).toBe(1);
                yield* expectLifecycleResponse(origin);
                expect(yield* Ref.get(calls)).toBe(2);
                yield* TestClock.adjust("1 second");
                const output = yield* Fiber.join(pipeline);
                expect(output.match(/HTTP\/1\.1 200 OK/gu)).toHaveLength(1);
                expect(output).toContain("Connection: close");
                expect(output).toContain('"correlationId":"pipeline_0"');
                expect(output).not.toContain('"correlationId":"pipeline_1"');
                expect(yield* Ref.get(calls)).toBe(2);
                const recovered = yield* Effect.promise((signal) =>
                  post(origin, { signal }),
                );
                expect(recovered.status).toBe(200);
                yield* Effect.promise(() => recovered.arrayBuffer());
              }),
            {
              ...input(),
              executeRequest: (request) =>
                Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(
                    calls,
                    (value) => value + 1,
                  );
                  if (count === 1) {
                    yield* Deferred.succeed(full, true);
                    yield* Effect.sleep("1 second");
                  }
                  return {
                    response:
                      request.payload.method === "node.shutdown"
                        ? shutdownResponse(request.messageId)
                        : response(request.messageId),
                    stop: false,
                  };
                }),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      );
    },
  );

  it.each(["snapshot", "events"] as const)(
    "preserves subscription identity when reading %s fails",
    async (failureStage) => {
      const frames = await Effect.runPromise(
        withServer(
          (origin) =>
            Effect.gen(function* () {
              const socket = yield* Effect.acquireRelease(
                Effect.promise(() => openWebSocket(origin)),
                (value) =>
                  Effect.sync(() => {
                    value.terminate();
                  }),
              );
              return yield* collectTerminalFrames(socket);
            }).pipe(Effect.scoped),
          {
            ...input(),
            database: {
              listObservationRecords: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_failed",
                    "Fixture read failed.",
                  ),
                ),
              observationCommits: quietObservationCommits,
              readEventJournalSnapshot:
                failureStage === "snapshot"
                  ? () =>
                      Effect.fail(
                        makeNodeRuntimeError(
                          "storage_failed",
                          "Fixture snapshot failed.",
                        ),
                      )
                  : input().database.readEventJournalSnapshot,
            },
          },
        ),
      );
      expect(frames).toHaveLength(failureStage === "snapshot" ? 1 : 2);
      const terminal = frames.at(-1);
      expect(terminal).toMatchObject({
        correlationId: "observation_request_01",
        kind: "error",
        sequence: failureStage === "snapshot" ? "0" : "1",
        streamId: frames[0]?.streamId,
        terminal: true,
      });
    },
  );

  it("recovers admission after malformed WebSocket handshakes", async () => {
    await runWithServer((origin) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          sendMalformedUpgrades(origin, NODE_API_MAX_CONNECTIONS * 2),
        );
        yield* acquireObservationPeer(origin);
        const accepted = yield* Effect.promise(() => post(origin));
        expect(accepted.status).toBe(200);
        yield* Effect.promise(() => accepted.arrayBuffer());
      }).pipe(Effect.scoped),
    );
  });

  it("closes a live observation during scoped shutdown", async () => {
    const observed = await runWithServer((origin) =>
      Effect.promise(async () => {
        const socket = await openWebSocket(origin);
        const closed = nextClose(socket);
        subscribe(socket);
        await nextFrame(socket);
        return { closed };
      }),
    );
    expect(await observed.closed).toMatchObject({
      code: NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
      reason: "server_shutdown",
    });
  });

  it("streams a signed snapshot and rejects an invalid resume cursor", async () => {
    await runWithServer((origin) =>
      Effect.promise(async () => {
        const firstSocket = await openWebSocket(origin);
        subscribe(firstSocket);
        const snapshot = await nextFrame(firstSocket);
        expect(snapshot).toMatchObject({
          correlationId: "observation_request_01",
          kind: "snapshot",
          sequence: "0",
          terminal: false,
        });
        if (snapshot.kind !== "snapshot") {
          throw new TypeError("Expected an observation snapshot.");
        }
        expect(snapshot.checkpoint.cursor).toMatch(/^scur_[A-Za-z0-9_-]+$/u);
        firstSocket.close(1000, "client_closed");

        const deniedSocket = await openWebSocket(origin);
        const deniedClose = nextClose(deniedSocket);
        subscribe(deniedSocket, { credential: "x".repeat(43) });
        expect(await deniedClose).toMatchObject({
          code: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
          reason: "authentication_failed",
        });

        const resetSocket = await openWebSocket(origin);
        const closed = nextClose(resetSocket);
        subscribe(resetSocket, {
          afterCursor: cursorForgedWithBearer(),
          messageId: "observation_request_02",
        });
        const reset = await nextFrame(resetSocket);
        expect(reset).toMatchObject({
          correlationId: "observation_request_02",
          data: {
            reason: "cursor_invalid",
            recovery: "reauthenticate-and-resnapshot",
          },
          kind: "reset",
          terminal: true,
        });
        expect(await closed).toMatchObject({
          code: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
          reason: "cursor_invalid",
        });
      }),
    );
  });
});

type TriggerReply = {
  readonly status: number;
  readonly text: string;
};

/** One raw HTTP request, so a header can repeat and a body keeps its exact bytes. */
const rawRequest = (
  origin: string,
  path: string,
  options: {
    readonly body?: Buffer;
    readonly headers?: readonly string[];
    readonly method?: string;
  } = {},
) =>
  Effect.promise(
    () =>
      new Promise<TriggerReply>((resolve, reject) => {
        const body = options.body ?? Buffer.alloc(0);
        const request = httpRequest(`${origin}${path}`, {
          headers: [
            "host",
            new URL(origin).host,
            "content-length",
            String(body.byteLength),
            ...(options.headers ?? ["content-type", "application/json"]),
          ],
          method: options.method ?? "POST",
        });
        request.once("error", reject);
        request.once("response", (reply) => {
          let text = "";
          reply.setEncoding("utf8");
          reply.on("data", (chunk: string) => {
            text += chunk;
          });
          reply.once("end", () => {
            resolve({ status: reply.statusCode ?? 0, text });
          });
        });
        request.end(body);
      }),
  );

const jsonHeaders = (...extra: readonly string[]) => [
  "content-type",
  "application/json",
  ...extra,
];

const triggerId = `trigger_${"a".repeat(32)}`;

const errorCodeOf = (reply: TriggerReply): string | undefined => {
  const envelope = localNodeResponseEnvelopeSchema.parse(
    JSON.parse(reply.text),
  );
  return envelope.payload.ok ? undefined : envelope.payload.error.code;
};

type SignedCall = {
  readonly body: string;
  readonly seconds?: number;
  readonly secret?: string;
};

/** One call signed with the fixture's secret, now unless `seconds` says otherwise. */
const sendSigned = (origin: string, path: string, call: SignedCall) => {
  const bytes = Buffer.from(call.body);
  const seconds = call.seconds ?? Math.floor(Date.now() / 1000);
  return rawRequest(origin, path, {
    body: bytes,
    headers: jsonHeaders(
      ROUTINE_TRIGGER_HEADERS.signature,
      signBody(call.secret ?? signingSecret, seconds, bytes),
      ROUTINE_TRIGGER_HEADERS.timestamp,
      String(seconds),
    ),
  });
};

/** A server whose ingress records every call it receives and answers with one outcome. */
const recording = (
  outcome: Effect.Success<ReturnType<typeof executeTriggerCall>>,
) => {
  const calls: RoutineTriggerCall[] = [];
  const serverInput: NodeApiServerInput = {
    ...input(),
    executeTriggerCall: (call) =>
      Effect.sync(() => {
        calls.push(call);
        return outcome;
      }),
  };
  return { calls, serverInput };
};

describe("Node API signed trigger route", () => {
  it("hands the exact body, the headers and the socket's peer to the ingress and takes no bearer", async () => {
    const body = Buffer.from('{ "a" :  1 }\n');
    const fired = {
      fireId: `fire_${"b".repeat(32)}`,
      outcome: "fired",
    } as const;
    const { calls, serverInput } = recording(fired);
    await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const reply = yield* rawRequest(
              origin,
              routineTriggerPath(triggerId),
              {
                body,
                headers: jsonHeaders(
                  ROUTINE_TRIGGER_HEADERS.signature,
                  "v1=abc",
                  ROUTINE_TRIGGER_HEADERS.timestamp,
                  "1700000000",
                  ROUTINE_TRIGGER_HEADERS.idempotencyKey,
                  "event-1",
                  "x-forwarded-for",
                  "203.0.113.9",
                  "forwarded",
                  "for=203.0.113.9",
                ),
              },
            );
            expect(reply.status).toBe(202);
            expect(JSON.parse(reply.text)).toEqual(fired);
          }),
        serverInput,
      ),
    );
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(Buffer.from(call?.body ?? []).equals(body)).toBe(true);
    // The peer is the socket's address; no header names it.
    expect(call).toMatchObject({
      idempotencyKey: "event-1",
      peer: "127.0.0.1",
      signature: "v1=abc",
      timestamp: "1700000000",
      triggerId,
    });
  });

  it.each([
    { outcome: { fireId: `fire_${"c".repeat(32)}`, outcome: "duplicate" } },
    { outcome: { outcome: "filtered" } },
  ] as const)(
    "answers 200 for a $outcome.outcome call",
    async ({ outcome }) => {
      const { serverInput } = recording(outcome);
      const reply = await Effect.runPromise(
        withServer(
          (origin) =>
            rawRequest(origin, routineTriggerPath(triggerId), {
              body: Buffer.from("{}"),
              headers: jsonHeaders(),
            }),
          serverInput,
        ),
      );
      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.text)).toEqual(outcome);
    },
  );

  it.each([
    { code: "authentication_failed", status: 401 },
    { code: "frame_invalid", status: 400 },
    { code: "frame_too_large", status: 413 },
    { code: "routine_busy", status: 429 },
    { code: "routine_not_active", status: 409 },
    { code: "saturated", status: 429 },
    { code: "storage_conflict", status: 409 },
  ] as const)(
    "maps a refusal with $code to HTTP $status without echoing the signature",
    async ({ code, status }) => {
      const serverInput: NodeApiServerInput = {
        ...input(),
        executeTriggerCall: () =>
          Effect.fail(
            makeNodeRuntimeError(code, "The trigger call was refused."),
          ),
      };
      const reply = await Effect.runPromise(
        withServer(
          (origin) =>
            rawRequest(origin, routineTriggerPath(triggerId), {
              body: Buffer.from("{}"),
              headers: jsonHeaders(
                ROUTINE_TRIGGER_HEADERS.signature,
                `v1=${"d".repeat(64)}`,
              ),
            }),
          serverInput,
        ),
      );
      expect(reply.status).toBe(status);
      expect(errorCodeOf(reply)).toBe(code);
      expect(reply.text).not.toContain("d".repeat(64));
    },
  );

  it("refuses a malformed or browser-origin request before the ingress sees it", async () => {
    const { calls, serverInput } = recording({ outcome: "filtered" });
    const path = routineTriggerPath(triggerId);
    const replies = await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const call = (
              options: Parameters<typeof rawRequest>[2],
              target = path,
            ) =>
              rawRequest(origin, target, {
                body: Buffer.from("{}"),
                ...options,
              });
            return {
              browser: yield* call({
                headers: jsonHeaders("origin", "http://example.com"),
              }),
              contentType: yield* call({
                headers: ["content-type", "text/plain"],
              }),
              cookie: yield* call({
                headers: jsonHeaders("cookie", "session=x"),
              }),
              get: yield* call({ headers: jsonHeaders(), method: "GET" }),
              keyTwice: yield* call({
                headers: jsonHeaders(
                  ROUTINE_TRIGGER_HEADERS.idempotencyKey,
                  "a",
                  ROUTINE_TRIGGER_HEADERS.idempotencyKey,
                  "b",
                ),
              }),
              notATrigger: yield* call(
                { headers: jsonHeaders() },
                "/api/v1/triggers/not-a-trigger",
              ),
              oversized: yield* rawRequest(origin, path, {
                body: Buffer.alloc(1024 * 1024 + 1, 32),
                headers: jsonHeaders(),
              }),
              wrongHost: yield* call({
                headers: jsonHeaders("host", "example.com"),
              }),
            };
          }),
        serverInput,
      ),
    );
    expect(
      Object.fromEntries(
        Object.entries(replies).map(([name, reply]) => [name, reply.status]),
      ),
    ).toEqual({
      browser: 401,
      contentType: 400,
      cookie: 401,
      get: 400,
      keyTwice: 400,
      notATrigger: 400,
      oversized: 413,
      wrongHost: 401,
    });
    expect(calls).toEqual([]);
  });

  it("serves no signed trigger when the Node wires none", async () => {
    const reply = await Effect.runPromise(
      withServer((origin) =>
        rawRequest(origin, routineTriggerPath(triggerId), {
          body: Buffer.from("{}"),
          headers: jsonHeaders(),
        }),
      ),
    );
    expect(reply.status).toBe(404);
    expect(errorCodeOf(reply)).toBe("resource_not_found");
  });

  it("fires one launch for a valid signed call and refuses a replay, a forged signature and a stale timestamp", async () => {
    const fixture = await Effect.runPromise(
      makeTriggerFixture({ filters: [{ equals: "opened", path: "action" }] }),
    );
    const serverInput: NodeApiServerInput = {
      ...input(),
      executeTriggerCall: (call) => executeTriggerCall(fixture.ingress, call),
    };
    const path = routineTriggerPath(fixture.trigger.id);
    const send = (
      origin: string,
      body: string,
      options: Omit<SignedCall, "body"> = {},
    ) => sendSigned(origin, path, { ...options, body });
    const replies = await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const now = Math.floor(Date.now() / 1000);
            const body = '{"action":"opened"}';
            const first = yield* send(origin, body, { seconds: now });
            const replay = yield* send(origin, body, { seconds: now });
            return {
              filtered: yield* send(origin, '{"action":"closed"}'),
              first,
              forged: yield* send(origin, '{"action":"opened","n":2}', {
                secret: "W".repeat(40),
              }),
              replay,
              stale: yield* send(origin, '{"action":"opened","n":3}', {
                seconds: now - 3600,
              }),
            };
          }),
        serverInput,
      ),
    );
    expect(replies.first.status).toBe(202);
    expect(JSON.parse(replies.first.text)).toMatchObject({ outcome: "fired" });
    expect(replies.replay.status).toBe(409);
    expect(errorCodeOf(replies.replay)).toBe("storage_conflict");
    expect(replies.forged.status).toBe(401);
    expect(replies.stale.status).toBe(401);
    expect(replies.filtered.status).toBe(200);
    expect(JSON.parse(replies.filtered.text)).toEqual({ outcome: "filtered" });
    expect(
      fixture.database.prepare("SELECT COUNT(*) AS n FROM routine_fires").get(),
    ).toEqual({ n: 1 });
    expect(JSON.stringify(replies)).not.toContain(signingSecret);
  });

  it("refuses a caller whose socket is outside loopback and the private network with the ingress's code, writes nothing, and serves the same call from loopback", async () => {
    const fixture = await Effect.runPromise(makeTriggerFixture());
    const serverInput: NodeApiServerInput = {
      ...input(),
      executeTriggerCall: (call) => executeTriggerCall(fixture.ingress, call),
    };
    const path = routineTriggerPath(fixture.trigger.id);
    const written = () =>
      [
        "routine_fires",
        "routine_trigger_calls",
        "command_receipts",
        "domain_events",
      ].map((table) =>
        fixture.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(),
      );
    const before = written();
    const body = '{"action":"opened"}';
    const seconds = Math.floor(Date.now() / 1000);
    // A documentation address, and the first one past the 172.16.0.0/12 range.
    const outsiders = ["203.0.113.9", "172.32.0.1"];
    const replies = await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const port = Number(new URL(origin).port);
            const outside = yield* Effect.forEach(outsiders, (address) =>
              Effect.scoped(
                spoofSocketPeer(port, address).pipe(
                  Effect.andThen(sendSigned(origin, path, { body, seconds })),
                ),
              ),
            );
            const unchanged = {
              reads: fixture.reads.count,
              written: written(),
            };
            const loopback = yield* sendSigned(origin, path, { body, seconds });
            return { loopback, outside, unchanged };
          }),
        serverInput,
      ),
    );
    expect(replies.outside.map(({ status }) => status)).toEqual([401, 401]);
    expect(replies.outside.map(errorCodeOf)).toEqual([
      "authentication_failed",
      "authentication_failed",
    ]);
    // The ingress's own words for the peer check, not the one text every other refusal shares.
    expect(
      replies.outside.every(({ text }) =>
        text.includes(
          "Signed triggers take calls from loopback or the private network alone.",
        ),
      ),
    ).toBe(true);
    expect(replies.unchanged).toEqual({ reads: 0, written: before });
    // The refused calls left no replay record: the same signed call fires from loopback.
    expect(replies.loopback.status).toBe(202);
    expect(JSON.parse(replies.loopback.text)).toMatchObject({
      outcome: "fired",
    });
  });

  it("never echoes a weak signing secret in the answer to a rejected operation", async () => {
    const weak = "weak secret with spaces";
    const reply = await Effect.runPromise(
      withServer((origin) =>
        Effect.promise(() =>
          post(origin, {
            body: JSON.stringify({
              ...requestEnvelope("request_weak_secret"),
              payload: {
                method: "routine.trigger.create.confirm",
                parameters: {
                  commandId: "command_01",
                  filters: [],
                  inputDigest: `sha256:${"a".repeat(64)}`,
                  proof: "p".repeat(43),
                  ratePerMinute: 6,
                  routineId: `routine_${"a".repeat(32)}`,
                  signingSecret: weak,
                },
              },
            }),
          }).then(async (response) => ({
            status: response.status,
            text: await response.text(),
          })),
        ),
      ),
    );
    expect(reply.status).toBe(400);
    expect(reply.text).not.toContain(weak);
    expect(reply.text).not.toContain("weak");
  });
});

describe("Node API refused attachments", () => {
  it("answers a refused attachment with 422 and the Node's own code", async () => {
    await Effect.runPromise(
      withServer(
        (origin) =>
          Effect.gen(function* () {
            const refused = yield* Effect.promise((signal) =>
              post(origin, { signal }),
            );
            expect(refused.status).toBe(422);
            expect(yield* Effect.promise(() => refused.json())).toMatchObject({
              payload: {
                error: { code: "turn_attachment_refused", retryable: false },
                ok: false,
              },
            });
          }),
        {
          ...input(),
          executeRequest: (request) =>
            Effect.succeed({
              response: localNodeErrorResponse(
                makeNodeRuntimeError(
                  "turn_attachment_refused",
                  "Attachment refused.",
                ),
                request.messageId,
              ),
              stop: false,
            }),
        },
      ),
    );
  });
});
