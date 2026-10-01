import { createConnection } from "node:net";

import {
  COMMAND_RECEIPT_SCHEMA_VERSION,
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
} from "@maiaos/protocol";
import { Deferred, Effect, Metric, Ref, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../storage/observation-commits.test-support.js";

import { NodeApiServer } from "./node-api-server.js";

const token = Buffer.alloc(32, 23).toString("base64url");
const messageId = "request_slow_http";
const recordedAt = "2026-09-04T00:00:00.000Z";
// A schema-valid fixture, not a persisted receipt or execution qualification.
// receipt.get permits an opaque result; its transport envelope still has a byte cap.
const makeResponse = (text: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId: messageId,
    kind: "response",
    messageId: "response_slow_http",
    payload: {
      ok: true,
      result: {
        method: "receipt.get",
        receipt: {
          actorId: "actor_fixture",
          aggregateRevision: "1",
          commandId: "command_fixture",
          createdAt: recordedAt,
          eventCursor: "1",
          method: "fixture.read",
          receiptId: "receipt_fixture",
          schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
          state: "succeeded",
          target: { id: "fixture_one", type: "fixture" },
          updatedAt: recordedAt,
        },
        result: { fixtureText: text },
      },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

const acquireFixture = Effect.gen(function* () {
  const base = makeResponse("");
  const response = makeResponse(
    "x".repeat(
      MAX_NODE_API_BODY_BYTES - Buffer.byteLength(JSON.stringify(base)),
    ),
  );
  const expected = Buffer.from(JSON.stringify(response));
  expect(expected.byteLength).toBe(MAX_NODE_API_BODY_BYTES);
  const dispatched = yield* Deferred.make<true>();
  const calls = yield* Ref.make(0);
  const controls = yield* Ref.make(0);
  const server = yield* (yield* NodeApiServer).acquire({
    cursorSigningKey: Buffer.alloc(32, 24),
    database: {
      listObservationRecords: () =>
        Effect.die(new Error("Unexpected observation read.")),
      observationCommits: quietObservationCommits,
      readEventJournalSnapshot: () =>
        Effect.die(new Error("Unexpected snapshot read.")),
    },
    executeRequest: (request) =>
      request.payload.method === "node.shutdown"
        ? Ref.update(controls, (count) => count + 1).pipe(
            Effect.as({
              response: localNodeResponseEnvelopeSchema.parse({
                correlationId: request.messageId,
                kind: "response",
                messageId: `response_${request.messageId}`,
                payload: {
                  ok: true,
                  result: { accepted: true, method: "node.shutdown" },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              }),
              stop: false,
            }),
          )
        : Effect.gen(function* () {
            expect(request.payload.method).toBe("receipt.get");
            expect(request.messageId).toBe(messageId);
            yield* Ref.update(calls, (count) => count + 1);
            yield* Deferred.succeed(dispatched, true);
            return { response, stop: false };
          }),
    instanceId: "instance_http_pressure",
    localCredential: token,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  const connected = yield* Deferred.make<true, Error>();
  const ended = yield* Deferred.make<true, Error>();
  const closed = yield* Deferred.make<true>();
  const chunks: Buffer[] = [];
  const received = { bytes: 0 };
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const url = new URL(server.origin);
      const peer = createConnection({
        host: url.hostname,
        port: Number(url.port),
      });
      peer.on("error", (error) => {
        Deferred.doneUnsafe(connected, Effect.fail(error));
        Deferred.doneUnsafe(ended, Effect.fail(error));
      });
      peer.once("connect", () => {
        Deferred.doneUnsafe(connected, Effect.succeed(true));
      });
      peer.once("end", () => {
        Deferred.doneUnsafe(ended, Effect.succeed(true));
      });
      peer.once("close", () => {
        Deferred.doneUnsafe(closed, Effect.succeed(true));
      });
      peer.on("data", (data: Buffer) => {
        received.bytes += data.byteLength;
        if (received.bytes > MAX_NODE_API_BODY_BYTES + 8192) {
          Deferred.doneUnsafe(
            ended,
            Effect.fail(new Error("HTTP fixture response exceeded its cap.")),
          );
          peer.destroy();
        } else chunks.push(data);
      });
      peer.pause();
      return peer;
    }),
    (peer) =>
      Effect.sync(() => {
        peer.destroy();
      }),
  );
  yield* Deferred.await(connected);
  const request = JSON.stringify({
    kind: "request",
    messageId,
    payload: {
      method: "receipt.get",
      parameters: { commandId: "command_fixture" },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });
  yield* Effect.sync(() => {
    socket.write(
      `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(server.origin).host}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(request))}\r\n\r\n${request}`,
    );
  });
  yield* Deferred.await(dispatched);
  return {
    calls,
    chunks,
    closed,
    controls,
    ended,
    expected,
    received,
    server,
    socket,
  };
});

const writeOutcomes = Metric.snapshot.pipe(
  Effect.map((samples) => {
    const sample = samples.find(
      ({ id }) => id === "maia_node_http_write_outcomes_total",
    );
    if (sample?.type !== "Frequency")
      throw new Error("Missing HTTP write outcomes.");
    return [...sample.state.occurrences].filter(([, count]) => count > 0);
  }),
);

const runTest = <TError>(
  program: Effect.Effect<void, TError, NodeApiServer | Scope.Scope>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep("8 seconds")).pipe(
          Effect.andThen(
            Effect.fail(new Error("HTTP slow-reader fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const expectControl = (origin: string, id: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      catch: (cause) => new Error("Control fixture request failed.", { cause }),
      try: (signal) =>
        fetch(`${origin}/api/v1/operations`, {
          body: JSON.stringify({
            kind: "request",
            messageId: id,
            payload: { method: "node.shutdown", parameters: {} },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          headers: [
            ["authorization", `Bearer ${token}`],
            ["content-type", "application/json"],
          ],
          method: "POST",
          signal,
        }),
    });
    expect(response.status).toBe(200);
    const value = yield* Effect.tryPromise({
      catch: (cause) =>
        new Error("Control fixture response failed.", { cause }),
      try: () => response.json(),
    });
    expect(localNodeResponseEnvelopeSchema.parse(value)).toMatchObject({
      correlationId: id,
      payload: { ok: true, result: { method: "node.shutdown" } },
    });
  });

const expectDelivered = (fixture: Effect.Success<typeof acquireFixture>) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      fixture.socket.resume();
    });
    yield* Deferred.await(fixture.ended);
    const received = Buffer.concat(fixture.chunks);
    const split = received.indexOf("\r\n\r\n");
    expect(split).toBeGreaterThan(0);
    const headers = received.subarray(0, split).toString();
    expect(headers).toMatch(/^HTTP\/1\.1 200 /u);
    expect(headers).toMatch(/connection: close/iu);
    expect(headers).toContain(
      `content-length: ${String(MAX_NODE_API_BODY_BYTES)}`,
    );
    expect(received.subarray(split + 4)).toEqual(fixture.expected);
    expect(
      localNodeResponseEnvelopeSchema.parse(
        JSON.parse(received.subarray(split + 4).toString()),
      ),
    ).toEqual(JSON.parse(fixture.expected.toString()));
  });

describe("full-listener unary slow reader", () => {
  it.each(["resume", "disconnect"] as const)(
    "preserves independent control and bounded response ownership on %s",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const fixture = yield* acquireFixture;
          yield* TestClock.withLive(Effect.sleep("200 millis"));
          expect(fixture.socket.isPaused()).toBe(true);
          expect(fixture.received.bytes).toBe(0);
          expect(yield* Ref.get(fixture.calls)).toBe(1);
          const before = yield* writeOutcomes;
          // Native buffering varies by host; paused application reads do not prove a blocked write.
          expect([[], [["completed", 1]]]).toContainEqual(before);
          yield* expectControl(fixture.server.origin, "control_while_paused");
          expect(fixture.received.bytes).toBe(0);
          yield* mode === "resume"
            ? expectDelivered(fixture)
            : Effect.sync(() => {
                fixture.socket.destroy();
              });
          yield* Deferred.await(fixture.closed);
          yield* TestClock.adjust("6 seconds");
          yield* expectControl(fixture.server.origin, "control_after_peer");
          expect(yield* Ref.get(fixture.calls)).toBe(1);
          expect(yield* Ref.get(fixture.controls)).toBe(2);
          const outcomes = yield* writeOutcomes;
          if (mode === "resume" || before.length > 0)
            expect(outcomes).toEqual([["completed", 3]]);
          else {
            expect(outcomes.reduce((sum, [, count]) => sum + count, 0)).toBe(3);
            expect([2, 3]).toContain(
              outcomes.find(([outcome]) => outcome === "completed")?.[1],
            );
          }
          if (mode === "disconnect") expect(fixture.received.bytes).toBe(0);
          expect(JSON.stringify(yield* Metric.snapshot)).not.toContain(
            "fixtureText",
          );
        }),
      ),
    10_000,
  );
});
