import { createConnection } from "node:net";
import type { Writable } from "node:stream";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_HEADER_COUNT,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Deferred, Effect, Fiber, Queue, Ref, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../../testing/observation-commits.js";
import { makeNodeRuntimeError } from "../errors/index.js";

import {
  type CallerGate,
  CallerOperations,
  localNodeErrorResponse,
  OPERATOR_CALLER,
} from "./request/index.js";
import { NODE_API_MAX_CONNECTIONS, NodeApiServer } from "./server.js";
import { nextFrame, subscribe, token } from "./testing/observation-socket.js";
import {
  acquireHeaderPeer,
  acquireObservationPeer,
  expectLifecycleResponse,
  input,
  observationCapacity,
  pipelineRequest,
  post,
  receiveControl,
  response,
  shutdownResponse,
  socketCapacity,
  withServer,
  writePipelineBytes,
} from "./testing/server-fixture.js";

const messageId = "request_header_count";
const requestBody = JSON.stringify({
  kind: "request",
  messageId,
  payload: {
    method: "project.list",
    parameters: { afterCursor: "0", limit: 1 },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
type Transport = "http" | "upgrade";
type Tail = "authority" | "ordinary" | "origin";

const requestBytes = (
  origin: string,
  transport: Transport,
  { count, tail }: { readonly count: number; readonly tail: Tail },
) => {
  const host = new URL(origin).host;
  const headers =
    transport === "http"
      ? [
          `Host: ${host}`,
          `Authorization: Bearer ${token}`,
          "Content-Type: application/json",
          `Content-Length: ${String(Buffer.byteLength(requestBody))}`,
        ]
      : [
          `Host: ${host}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          `Sec-WebSocket-Key: ${Buffer.alloc(16, 3).toString("base64")}`,
          `Sec-WebSocket-Protocol: ${NODE_API_WEBSOCKET_PROTOCOL}`,
        ];
  const last = {
    authority:
      transport === "http" ? `Authorization: Bearer ${token}` : `Host: ${host}`,
    ordinary: "X-Last: end",
    origin: "Origin: https://untrusted.example",
  }[tail];
  const lines = [
    ...headers,
    ...Array.from(
      { length: count - headers.length - 1 },
      (_, index) => `X-Pad-${String(index)}: a`,
    ),
    last,
  ];
  expect(lines).toHaveLength(count);
  const route =
    transport === "http"
      ? `POST ${NODE_API_OPERATION_PATH}`
      : `GET ${NODE_API_OBSERVATION_PATH}`;
  return Buffer.concat([
    Buffer.from(`${route} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`),
    // A masked empty close completes an admitted upgrade without a subscription.
    transport === "http"
      ? Buffer.from(requestBody)
      : Buffer.from([0x88, 0x80, 1, 2, 3, 4]),
  ]);
};

const exchange = (origin: string, bytes: Buffer) =>
  Effect.gen(function* () {
    const connected = yield* Deferred.make<true, Error>();
    const closed = yield* Deferred.make<true, Error>();
    const chunks: Buffer[] = [];
    let total = 0;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const url = new URL(origin);
        const socket = createConnection({
          host: url.hostname,
          port: Number(url.port),
        });
        socket.once("connect", () => {
          Deferred.doneUnsafe(connected, Effect.succeed(true));
          socket.write(bytes);
        });
        socket.on("error", (error) => {
          Deferred.doneUnsafe(connected, Effect.fail(error));
          Deferred.doneUnsafe(closed, Effect.fail(error));
        });
        socket.once("close", () => {
          Deferred.doneUnsafe(closed, Effect.succeed(true));
        });
        socket.on("data", (data: Buffer) => {
          total += data.byteLength;
          if (total > 8192) {
            Deferred.doneUnsafe(
              closed,
              Effect.fail(new Error("Header-count response exceeded its cap.")),
            );
            socket.destroy();
          } else chunks.push(data);
        });
        return socket;
      }),
      (socket) =>
        Effect.sync(() => {
          socket.destroy();
        }),
    );
    yield* Deferred.await(connected);
    yield* Deferred.await(closed);
    return Buffer.concat(chunks).toString("utf8");
  }).pipe(Effect.scoped);

const acquireFixture = Effect.gen(function* () {
  const dispatched = yield* Ref.make(0);
  const server = yield* (yield* NodeApiServer).acquire({
    cursorSigningKey: Buffer.alloc(32, 28),
    database: {
      listObservationRecords: () =>
        Effect.die(new Error("Unexpected header-count journal read.")),
      observationCommits: quietObservationCommits,
      readEventJournalSnapshot: () =>
        Effect.die(new Error("Unexpected header-count snapshot.")),
    },
    executeRequest: (request) =>
      Ref.update(dispatched, (count) => count + 1).pipe(
        Effect.as({
          response: localNodeResponseEnvelopeSchema.parse({
            correlationId: request.messageId,
            kind: "response",
            messageId: "response_header_count",
            payload: {
              ok: true,
              result: { items: [], method: "project.list" },
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          stop: false,
        }),
      ),
    instanceId: "instance_header_count",
    localCredential: token,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { dispatched, origin: server.origin };
});

const withFixture = <TError>(
  use: (
    fixture: Effect.Success<typeof acquireFixture>,
  ) => Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    acquireFixture.pipe(
      Effect.flatMap(use),
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep("3 seconds")).pipe(
          Effect.andThen(
            Effect.fail(new Error("Header-count fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
    ),
  );

const contentLength = `Content-Length: ${String(Buffer.byteLength(requestBody))}`;

const malformedFramingCases = [
  { headers: [contentLength, contentLength], label: "equal duplicate lengths" },
  {
    headers: [contentLength, "Content-Length: 0"],
    label: "conflicting duplicate lengths",
  },
  {
    headers: [contentLength, "Transfer-Encoding: chunked"],
    label: "length with chunked encoding",
  },
  {
    headers: ["Transfer-Encoding: chunked, gzip"],
    label: "non-final chunked encoding",
  },
];

const malformedFramingBytes = (origin: string, headers: readonly string[]) =>
  Buffer.concat([
    Buffer.from(
      [
        `POST ${NODE_API_OPERATION_PATH} HTTP/1.1`,
        `Host: ${new URL(origin).host}`,
        `Authorization: Bearer ${token}`,
        "Content-Type: application/json",
        ...headers,
        "",
        "",
      ].join("\r\n"),
    ),
    Buffer.from(requestBody),
    // A complete, valid second request must not execute behind invalid framing.
    requestBytes(origin, "http", {
      count: MAX_NODE_API_HEADER_COUNT,
      tail: "ordinary",
    }),
  ]);

describe("Node API native HTTP framing boundary", () => {
  it.each(malformedFramingCases)(
    "rejects $label before either operation dispatches",
    ({ headers }) =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          yield* Effect.forEach(Array.from({ length: 12 }), () =>
            Effect.gen(function* () {
              const wire = yield* exchange(
                fixture.origin,
                malformedFramingBytes(fixture.origin, headers),
              );
              expect(wire).toBe(
                "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n",
              );
              expect(wire).not.toContain(token);
              expect(yield* Ref.get(fixture.dispatched)).toBe(0);
            }),
          );
          const next = yield* exchange(
            fixture.origin,
            requestBytes(fixture.origin, "http", {
              count: MAX_NODE_API_HEADER_COUNT,
              tail: "ordinary",
            }),
          );
          expect(next).toMatch(/^HTTP\/1\.1 200 /u);
          expect(next.match(/HTTP\/1\.1 /gu)).toHaveLength(1);
          expect(yield* Ref.get(fixture.dispatched)).toBe(1);
        }),
      ),
  );
});

const cases = (["ordinary", "origin", "authority"] as const).flatMap((tail) => [
  { count: MAX_NODE_API_HEADER_COUNT, tail },
  { count: MAX_NODE_API_HEADER_COUNT + 1, tail },
]);

describe.each(["http", "upgrade"] as const)(
  "Node API %s header-count boundary",
  (transport) => {
    it.each(cases)(
      "enforces $count headers with a final $tail field",
      ({ count, tail }) =>
        withFixture((fixture) =>
          Effect.gen(function* () {
            const accepted =
              count === MAX_NODE_API_HEADER_COUNT && tail === "ordinary";
            const overflow = count > MAX_NODE_API_HEADER_COUNT;
            const normalStatus = accepted
              ? { http: 200, upgrade: 101 }
              : { http: 401, upgrade: 400 };
            const status = overflow ? 431 : normalStatus[transport];
            const wire = yield* exchange(
              fixture.origin,
              requestBytes(fixture.origin, transport, { count, tail }),
            );
            expect(wire).toMatch(
              new RegExp(`^HTTP/1\\.1 ${String(status)} `, "u"),
            );
            expect(wire.match(/HTTP\/1\.1 /gu)).toHaveLength(1);
            expect(yield* Ref.get(fixture.dispatched)).toBe(
              accepted && transport === "http" ? 1 : 0,
            );
            if (overflow) {
              // Native parser rejection has no Maia envelope or validated identity.
              expect(wire).toBe(
                "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n",
              );
            } else if (!accepted && transport === "http") {
              const body = JSON.parse(
                wire.slice(wire.indexOf("\r\n\r\n") + 4),
              ) as unknown;
              expect(body).toMatchObject({
                payload: {
                  error: {
                    code: "authentication_failed",
                  },
                  ok: false,
                },
              });
              expect(body).not.toHaveProperty("correlationId");
            }
            expect(wire).not.toContain(token);
            expect(wire).not.toContain("untrusted.example");
            // Every exchange closes before a new request attempts to reuse admission.
            const next = yield* exchange(
              fixture.origin,
              requestBytes(fixture.origin, "http", {
                count: MAX_NODE_API_HEADER_COUNT,
                tail: "ordinary",
              }),
            );
            expect(next).toMatch(/^HTTP\/1\.1 200 /u);
            expect(yield* Ref.get(fixture.dispatched)).toBe(
              accepted && transport === "http" ? 2 : 1,
            );
          }),
        ),
    );
  },
);

const chunkLimit = 256 * 1024;
const batchSize = 1024;
const empty = Buffer.alloc(0);
const maskByte = 90;

// ws exposes Receiver at runtime; its current declarations omit this export and counters.
type NativeReceiver = Writable & {
  readonly _bufferedBytes: number;
  readonly _buffers: readonly Buffer[];
};
const NATIVE_RECEIVER = (
  NodeWS as unknown as {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ws owns this native export name.
    readonly Receiver: new (
      options: NodeWS.ServerOptions & { readonly isServer: boolean },
    ) => NativeReceiver;
  }
).Receiver;

const frameHeader = (length: number): Buffer => {
  const header = Buffer.alloc(14, maskByte);
  header[0] = 0x81;
  header[1] = 255;
  header.writeBigUInt64BE(BigInt(length), 2);
  return header;
};

const acquireReceiver = Effect.gen(function* () {
  const defaults = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new NodeWS.WebSocketServer({
          autoPong: false,
          maxPayload: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
          noServer: true,
          perMessageDeflate: false,
        }),
    ),
    (server) =>
      Effect.callback<true, Error>((resume) => {
        server.close((error) => {
          resume(error ? Effect.fail(error) : Effect.succeed(true));
        });
      }).pipe(Effect.orDie),
  );
  expect(defaults.options).toMatchObject({
    allowSynchronousEvents: true,
    maxBufferedChunks: chunkLimit,
    maxFragments: 16_384,
    maxPayload: chunkLimit,
    perMessageDeflate: false,
  });
  const messages = yield* Effect.acquireRelease(
    Queue.make<{ readonly binary: boolean; readonly data: Buffer }>({
      capacity: 2,
      strategy: "dropping",
    }),
    Queue.shutdown,
  );
  const error = yield* Deferred.make<Error>();
  const closed = yield* Deferred.make<true>();
  const receiver = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const value = new NATIVE_RECEIVER({
        ...defaults.options,
        isServer: true,
      });
      value.on("message", (data: Buffer, binary: boolean) => {
        if (!Queue.offerUnsafe(messages, { binary, data }))
          value.destroy(new Error("Receiver fixture message cap exceeded."));
      });
      value.on("error", (failure: Error) => {
        Deferred.doneUnsafe(error, Effect.succeed(failure));
      });
      value.once("close", () => {
        Deferred.doneUnsafe(closed, Effect.succeed(true));
      });
      return value;
    }),
    (value) =>
      Effect.sync(() => {
        value.destroy();
      }).pipe(Effect.andThen(Deferred.await(closed))),
  );
  return {
    error,
    messages,
    receive: Queue.take(messages).pipe(
      Effect.raceFirst(Deferred.await(error).pipe(Effect.flatMap(Effect.fail))),
    ),
    receiver,
  };
});

// Batch the Effect scheduling; each write remains a distinct native input chunk.
const feed = (
  receiver: NativeReceiver,
  count: number,
  chunk: (index: number) => Buffer,
) =>
  Effect.forEach(
    Array.from({ length: Math.ceil(count / batchSize) }),
    (_, batch) =>
      Effect.sync(() => {
        const start = batch * batchSize;
        const end = Math.min(count, start + batchSize);
        Array.from({ length: end - start }).forEach((_, offset) => {
          receiver.write(chunk(start + offset));
        });
      }).pipe(Effect.andThen(Effect.yieldNow)),
    { discard: true },
  );

const scopedTest = <TError>(
  program: Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.runPromise(program.pipe(Effect.timeout("10 seconds"), Effect.scoped));

describe("pinned Node API native receiver chunk accounting", () => {
  it(
    "assembles two maximum frames from 64-byte chunks without reaching the chunk guard",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* acquireReceiver;
          const payload = Buffer.alloc(
            MAX_NODE_API_OBSERVATION_FRAME_BYTES,
            0x78 ^ maskByte,
          );
          // One-byte completion stalled in a separate Vitest probe's final native write.
          // Keep this regression bounded; standalone completion is not a parser CPU bound.
          const chunkBytes = 64;
          const count = payload.length / chunkBytes;
          yield* Effect.forEach([0, 1], () =>
            Effect.gen(function* () {
              yield* Effect.sync(() => {
                fixture.receiver.write(frameHeader(payload.length));
              });
              yield* feed(fixture.receiver, count - 1, (index) =>
                payload.subarray(index * chunkBytes, (index + 1) * chunkBytes),
              );
              expect(fixture.receiver._buffers.length).toBe(count - 1);
              expect(fixture.receiver._bufferedBytes).toBe(
                payload.length - chunkBytes,
              );
              expect(yield* Queue.size(fixture.messages)).toBe(0);
              expect(yield* Deferred.isDone(fixture.error)).toBe(false);
              yield* Effect.sync(() => {
                fixture.receiver.write(
                  payload.subarray(payload.length - chunkBytes),
                );
              });
              const frame = yield* fixture.receive;
              expect(frame.binary).toBe(false);
              expect(
                frame.data.equals(Buffer.alloc(payload.length, 0x78)),
              ).toBe(true);
              expect(fixture.receiver._buffers).toHaveLength(0);
              expect(fixture.receiver._bufferedBytes).toBe(0);
              expect(fixture.receiver.errored).toBeNull();
              expect(yield* Queue.size(fixture.messages)).toBe(0);
              expect(yield* Deferred.isDone(fixture.error)).toBe(false);
            }),
          );
        }),
      ),
    15_000,
  );

  it(
    "destroys an incomplete receiver with one-byte chunks on scope exit",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const receiver = yield* Effect.gen(function* () {
            const fixture = yield* acquireReceiver;
            const payload = Buffer.alloc(chunkLimit - 1, 0x78 ^ maskByte);
            yield* Effect.sync(() => {
              fixture.receiver.write(frameHeader(chunkLimit));
            });
            yield* feed(fixture.receiver, payload.length, (index) =>
              payload.subarray(index, index + 1),
            );
            expect(fixture.receiver._buffers).toHaveLength(chunkLimit - 1);
            expect(fixture.receiver._bufferedBytes).toBe(chunkLimit - 1);
            expect(yield* Queue.size(fixture.messages)).toBe(0);
            expect(yield* Deferred.isDone(fixture.error)).toBe(false);
            return fixture.receiver;
          }).pipe(Effect.scoped);
          expect(receiver.destroyed).toBe(true);
          expect(receiver.closed).toBe(true);
        }),
      ),
    15_000,
  );

  it(
    "counts synthetic empty receiver writes and rejects the next chunk at the exact default cap",
    () =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* acquireReceiver;
          yield* Effect.sync(() => {
            fixture.receiver.write(frameHeader(chunkLimit));
          });
          yield* feed(fixture.receiver, chunkLimit, () => empty);
          expect(fixture.receiver._buffers).toHaveLength(chunkLimit);
          expect(fixture.receiver._bufferedBytes).toBe(0);
          expect(yield* Deferred.isDone(fixture.error)).toBe(false);
          yield* Effect.sync(() => {
            fixture.receiver.write(Buffer.from([0x78 ^ maskByte]));
          });
          expect(yield* Deferred.await(fixture.error)).toMatchObject({
            code: "WS_ERR_TOO_MANY_BUFFERED_PARTS",
            message: "Too many buffered chunks",
          });
          expect(yield* Queue.size(fixture.messages)).toBe(0);
        }),
      ),
    15_000,
  );

  it("rejects a declared frame above the byte cap before buffering its payload", () =>
    scopedTest(
      Effect.gen(function* () {
        const fixture = yield* acquireReceiver;
        yield* Effect.sync(() => {
          fixture.receiver.write(frameHeader(chunkLimit + 1));
        });
        expect(yield* Deferred.await(fixture.error)).toMatchObject({
          code: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
        });
        expect(yield* Queue.size(fixture.messages)).toBe(0);
      }),
    ));
});

const acquireBodyPeer = (origin: string, framing: "chunked" | "length") =>
  Effect.gen(function* () {
    const peer = yield* acquireHeaderPeer(origin);
    const header =
      framing === "chunked"
        ? "Transfer-Encoding: chunked"
        : "Content-Length: 100";
    yield* Effect.sync(() => {
      peer.socket.write(
        `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\n${header}\r\nExpect: 100-continue\r\n\r\n`,
      );
    });
    yield* Deferred.await(peer.dataReceived);
    expect(yield* peer.received).toBe("HTTP/1.1 100 Continue\r\n\r\n");
    return peer;
  });

const writeBodyFragment = (
  peer: Effect.Success<ReturnType<typeof acquireBodyPeer>>,
  framing: "chunked" | "length",
) =>
  Effect.callback<true, Error>((resume) => {
    peer.socket.write(framing === "chunked" ? "1\r\n \r\n" : " ", (error) => {
      resume(
        error instanceof Error ? Effect.fail(error) : Effect.succeed(true),
      );
    });
  });

// A request past the connection limit never runs. The Node says so before
// authentication and without data, so a client may retry it.
const expectAdmissionSaturated = (
  origin: string,
  peer: Effect.Success<ReturnType<typeof acquireHeaderPeer>>,
  messageId: string,
) =>
  Effect.gen(function* () {
    yield* writePipelineBytes(
      peer,
      pipelineRequest(origin, messageId, "node.shutdown"),
    );
    yield* Deferred.await(peer.closed);
    const wire = yield* peer.received;
    expect(wire).toContain("429 Too Many Requests");
    expect(
      JSON.parse(wire.slice(wire.indexOf("\r\n\r\n") + 4)) as unknown,
    ).toMatchObject({
      payload: {
        error: { code: "saturated", retryable: true, saturation: "admission" },
        ok: false,
      },
    });
    expect(wire).not.toContain(token);
  });

describe("Node API body and control saturation", () => {
  it.each(["chunked", "length"] as const)(
    "expires ten %s bodies without dispatch despite incoming fragments",
    (framing) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const calls = yield* Ref.make(0);
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                // A second full round catches leaked physical or request permits.
                yield* Effect.forEach([0, 1], () =>
                  Effect.gen(function* () {
                    const peers = yield* Effect.forEach(
                      Array.from({ length: NODE_API_MAX_CONNECTIONS }),
                      () => acquireBodyPeer(origin, framing),
                    );
                    yield* expectAdmissionSaturated(
                      origin,
                      yield* acquireHeaderPeer(origin),
                      "request_denied",
                    );
                    yield* TestClock.adjust("4 seconds");
                    yield* Effect.all(
                      peers.map((peer) => writeBodyFragment(peer, framing)),
                    );
                    yield* TestClock.adjust("999 millis");
                    expect(
                      yield* Effect.all(
                        peers.map((peer) => Deferred.isDone(peer.closed)),
                      ),
                    ).toEqual(peers.map(() => false));
                    yield* TestClock.adjust("1 millis");
                    yield* Effect.all(
                      peers.map((peer) => Deferred.await(peer.closed)),
                    );
                    yield* Effect.all(
                      peers.map((peer) =>
                        Effect.gen(function* () {
                          const output = yield* peer.received;
                          expect(output).toContain("504 Gateway Timeout");
                          expect(output).toContain(
                            '"code":"deadline_exceeded"',
                          );
                          expect(output).not.toContain(token);
                        }),
                      ),
                    );
                    expect(yield* Ref.get(calls)).toBe(0);
                  }).pipe(Effect.scoped),
                );
                yield* expectLifecycleResponse(origin);
                expect(yield* Ref.get(calls)).toBe(1);
              }),
            {
              ...input(),
              executeRequest: (request) =>
                Ref.update(calls, (count) => count + 1).pipe(
                  Effect.as({
                    response: shutdownResponse(request.messageId),
                    stop: false,
                  }),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );

  it("recovers lifecycle access after both body slots expire beside eight observations", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const observations = yield* Effect.forEach(
                Array.from({ length: observationCapacity }),
                () =>
                  Effect.gen(function* () {
                    const peer = yield* acquireObservationPeer(origin);
                    const frame = yield* Effect.promise(() => {
                      const received = nextFrame(peer);
                      subscribe(peer);
                      return received;
                    });
                    expect(frame.kind).toBe("snapshot");
                    return peer;
                  }),
              );
              const bodies = yield* Effect.forEach([0, 1], () =>
                acquireBodyPeer(origin, "length"),
              );
              yield* expectAdmissionSaturated(
                origin,
                yield* acquireHeaderPeer(origin),
                "request_denied",
              );
              yield* TestClock.adjust("4999 millis");
              expect(
                yield* Effect.all(
                  bodies.map((peer) => Deferred.isDone(peer.closed)),
                ),
              ).toEqual([false, false]);
              yield* TestClock.adjust("1 millis");
              yield* Effect.all(
                bodies.map((peer) => Deferred.await(peer.closed)),
              );
              expect(yield* Ref.get(calls)).toBe(0);
              yield* expectLifecycleResponse(origin);
              expect(yield* Ref.get(calls)).toBe(1);
              yield* Effect.all(
                observations.map((peer) =>
                  Effect.gen(function* () {
                    expect(peer.readyState).toBe(NodeWS.WebSocket.OPEN);
                    expect(
                      yield* receiveControl(
                        peer,
                        "pong",
                        Buffer.from("body-expiry"),
                      ),
                    ).toEqual(Buffer.from("body-expiry"));
                  }),
                ),
              );
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Ref.update(calls, (count) => count + 1).pipe(
                Effect.as({
                  response: shutdownResponse(request.messageId),
                  stop: false,
                }),
              ),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it("releases a disconnected body slot without waiting for its deadline", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              const peers = yield* Effect.forEach(
                Array.from({ length: NODE_API_MAX_CONNECTIONS }),
                () => acquireBodyPeer(origin, "length"),
              );
              const first = peers[0];
              if (first === undefined) throw new Error("Missing body peer.");
              yield* Effect.sync(() => {
                first.socket.destroy();
              });
              yield* Deferred.await(first.closed);
              yield* expectLifecycleResponse(origin);
              expect(yield* Ref.get(calls)).toBe(1);
              expect(
                yield* Effect.all(
                  peers.slice(1).map((peer) => Deferred.isDone(peer.closed)),
                ),
              ).toEqual(peers.slice(1).map(() => false));
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Ref.update(calls, (count) => count + 1).pipe(
                Effect.as({
                  response: shutdownResponse(request.messageId),
                  stop: false,
                }),
              ),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    ));

  it.each(["complete", "disconnect"] as const)(
    "retains dispatched control permits until their owner completes: %s",
    (finish) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const calls = yield* Ref.make(0);
          const interrupted = yield* Ref.make(0);
          const full = yield* Deferred.make<true>();
          const firstReleased = yield* Deferred.make<true>();
          const release = yield* Deferred.make<true>();
          yield* withServer(
            (origin) =>
              Effect.gen(function* () {
                const requests = yield* Effect.forEach(
                  Array.from({ length: NODE_API_MAX_CONNECTIONS }),
                  (_, index) =>
                    Effect.gen(function* () {
                      const peer = yield* acquireHeaderPeer(origin);
                      yield* writePipelineBytes(
                        peer,
                        pipelineRequest(
                          origin,
                          `request_control_${String(index)}`,
                          "node.shutdown",
                        ),
                      );
                      return peer;
                    }),
                );
                yield* Deferred.await(full);
                yield* expectAdmissionSaturated(
                  origin,
                  yield* acquireHeaderPeer(origin),
                  "request_denied",
                );
                yield* TestClock.adjust("6 seconds");
                expect(yield* Ref.get(calls)).toBe(NODE_API_MAX_CONNECTIONS);
                expect(yield* Ref.get(interrupted)).toBe(0);
                expect(
                  yield* Effect.all(
                    requests.map((request) => Deferred.isDone(request.closed)),
                  ),
                ).toEqual(requests.map(() => false));
                const first = requests[0];
                if (first === undefined)
                  throw new Error("Missing control request.");
                if (finish === "disconnect") {
                  // Wait for the server's FIN, not merely a local abort callback.
                  yield* Effect.sync(() => {
                    first.socket.end();
                  });
                  yield* Deferred.await(first.closed);
                  const rejected = yield* acquireHeaderPeer(origin);
                  yield* writePipelineBytes(
                    rejected,
                    pipelineRequest(
                      origin,
                      "request_control_rejected",
                      "node.shutdown",
                    ),
                  );
                  yield* Deferred.await(rejected.closed);
                  expect(yield* rejected.received).toContain(
                    "429 Too Many Requests",
                  );
                  expect(yield* rejected.received).toContain(
                    '"code":"saturated"',
                  );
                  expect(yield* Ref.get(interrupted)).toBe(0);
                }
                yield* Deferred.succeed(firstReleased, true);
                if (finish === "complete") {
                  yield* Deferred.await(first.closed);
                  expect(yield* first.received).toContain("200 OK");
                }
                yield* expectLifecycleResponse(origin);
                expect(yield* Ref.get(calls)).toBe(
                  NODE_API_MAX_CONNECTIONS + 1,
                );
                yield* Deferred.succeed(release, true);
                yield* Effect.all(
                  requests.slice(1).map((request) =>
                    Effect.gen(function* () {
                      yield* Deferred.await(request.closed);
                      expect(yield* request.received).toContain("200 OK");
                    }),
                  ),
                );
                expect(yield* Ref.get(interrupted)).toBe(0);
              }).pipe(Effect.scoped),
            {
              ...input(),
              executeRequest: (request) =>
                Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(
                    calls,
                    (value) => value + 1,
                  );
                  if (count === NODE_API_MAX_CONNECTIONS)
                    yield* Deferred.succeed(full, true);
                  if (count <= NODE_API_MAX_CONNECTIONS)
                    yield* Deferred.await(
                      request.messageId === "request_control_0"
                        ? firstReleased
                        : release,
                    );
                  return {
                    response: shutdownResponse(request.messageId),
                    stop: false,
                  };
                }).pipe(
                  Effect.onInterrupt(() =>
                    Ref.update(interrupted, (count) => count + 1),
                  ),
                ),
            },
          );
        }).pipe(Effect.provide(TestClock.layer())),
      ),
  );

  it("answers sockets beyond the connection limit with saturated until the socket cap", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const full = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        yield* withServer(
          (origin) =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Deferred.succeed(release, true));
              const held = yield* Effect.forEach(
                Array.from({ length: NODE_API_MAX_CONNECTIONS }),
                (_, index) =>
                  Effect.gen(function* () {
                    const peer = yield* acquireHeaderPeer(origin);
                    yield* writePipelineBytes(
                      peer,
                      pipelineRequest(
                        origin,
                        `request_held_${String(index)}`,
                        "node.shutdown",
                      ),
                    );
                    return peer;
                  }),
              );
              yield* Deferred.await(full);
              // Sockets 11 to 14 stay silent until the listener refuses the 15th.
              const spare = yield* Effect.forEach(
                Array.from({
                  length: socketCapacity - NODE_API_MAX_CONNECTIONS,
                }),
                () => acquireHeaderPeer(origin),
              );
              const dropped = yield* acquireHeaderPeer(origin);
              yield* Deferred.await(dropped.closed);
              expect(yield* dropped.received).toBe("");
              expect(
                yield* Effect.all(
                  spare.map((peer) => Deferred.isDone(peer.closed)),
                ),
              ).toEqual(spare.map(() => false));
              yield* Effect.forEach(spare, (peer, index) =>
                expectAdmissionSaturated(
                  origin,
                  peer,
                  `request_spare_${String(index)}`,
                ),
              );
              // The SDK reports a refusal, not `correlation_mismatch` or `outcome_unknown`.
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
              const refused = yield* Effect.tryPromise({
                catch: (cause) => cause,
                try: (signal) =>
                  client.listProjects(
                    { afterCursor: "0", limit: 1 },
                    { messageId: "request_sdk_refused", signal },
                  ),
              }).pipe(Effect.flip);
              expect(refused).toMatchObject({
                code: "remote_error",
                remoteError: { code: "saturated", saturation: "admission" },
              });
              expect(yield* Ref.get(calls)).toBe(NODE_API_MAX_CONNECTIONS);
              yield* Deferred.succeed(release, true);
              yield* Effect.all(
                held.map((peer) =>
                  Effect.gen(function* () {
                    yield* Deferred.await(peer.closed);
                    expect(yield* peer.received).toContain("200 OK");
                  }),
                ),
              );
              yield* expectLifecycleResponse(origin);
              expect(yield* Ref.get(calls)).toBe(NODE_API_MAX_CONNECTIONS + 1);
            }).pipe(Effect.scoped),
          {
            ...input(),
            executeRequest: (request) =>
              Effect.gen(function* () {
                const count = yield* Ref.updateAndGet(
                  calls,
                  (value) => value + 1,
                );
                if (count === NODE_API_MAX_CONNECTIONS)
                  yield* Deferred.succeed(full, true);
                if (count <= NODE_API_MAX_CONNECTIONS)
                  yield* Deferred.await(release);
                return {
                  response: shutdownResponse(request.messageId),
                  stop: false,
                };
              }),
          },
        );
      }).pipe(Effect.provide(TestClock.layer())),
    ));
});

describe("Node API refusal statuses", () => {
  // `session.diff` and `session.git.status` refuse a Session that has no
  // worktree with this code; the listener answered it as a server fault.
  it.each(["answered", "failed"] as const)(
    "maps a configuration_invalid refusal the executor %s to 409 with its typed error, never 500",
    (path) =>
      Effect.runPromise(
        withServer(
          (origin) =>
            Effect.gen(function* () {
              const reply = yield* Effect.promise(() => post(origin));
              expect(reply.status).toBe(409);
              expect(yield* Effect.promise(() => reply.json())).toMatchObject({
                payload: {
                  error: {
                    code: "configuration_invalid",
                    message:
                      "The Session has no worktree of its own; a coding Session has one.",
                  },
                  ok: false,
                },
              });
            }),
          {
            ...input(),
            executeRequest: (request) => {
              const refusal = makeNodeRuntimeError(
                "configuration_invalid",
                "The Session has no worktree of its own; a coding Session has one.",
              );
              return path === "failed"
                ? Effect.fail(refusal)
                : Effect.succeed({
                    response: localNodeErrorResponse(
                      refusal,
                      request.messageId,
                    ),
                    stop: false,
                  });
            },
          },
        ),
      ),
  );
});

describe("the caller gate the Node API sets (KNOWLEDGE K2)", () => {
  it("runs an operator's request with the operator gate, so a Page's live blocks read for them", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const seen: CallerGate[] = [];
        const status = yield* withServer(
          (origin) =>
            Effect.promise(() => post(origin).then(({ status: code }) => code)),
          {
            ...input(),
            executeRequest: (request) =>
              Effect.map(CallerOperations, (gate) => {
                seen.push(gate);
                return { response: response(request.messageId), stop: false };
              }),
          },
        );
        expect(status).toBe(200);
        expect(seen).toEqual([OPERATOR_CALLER]);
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

describe("Node API server terminal.wait admission", () => {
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
});
