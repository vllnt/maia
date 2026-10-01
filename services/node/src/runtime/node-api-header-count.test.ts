import { createConnection } from "node:net";

import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_HEADER_COUNT,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import { Deferred, Effect, Ref, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../storage/observation-commits.test-support.js";

import { NodeApiServer } from "./node-api-server.js";

const token = Buffer.alloc(32, 27).toString("base64url");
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
