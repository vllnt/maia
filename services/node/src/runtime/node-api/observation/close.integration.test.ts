import type { Socket } from "node:net";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_QUEUE_BYTES,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  nodeApiObservationSubscribeSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Metric, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../../../testing/observation-commits.js";

import { makeNodeApiObservationWebSocket } from "./close.js";
import { nodeApiObservationByteAdmissionError } from "./events-watch/index.js";
import { serveNodeApiObservation } from "./observation.js";

const token = Buffer.alloc(32, 1).toString("base64url");
const instanceId = "instance_close_pressure";
const MAX_FILL_BYTES = 32 * 1024 * 1024;
const closeReason = "authentication_failed";
const closeCode = NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed;
// Hang guards for waits on a real signal. They end a stuck test and nothing
// else, so they stay generous: a loaded machine must slow the test, not fail it.
const SIGNAL_GUARD = "30 seconds";
const TEST_GUARD = "60 seconds";
const TEST_TIMEOUT_MS = 300_000;
// Loopback TCP can absorb a write the silent peer seemed to block (buffer
// autotuning under machine load), which ends the fixture's premise, not the
// product's behavior. The scenario then reruns on a fresh fixture.
const PRESSURE_ATTEMPTS = 5;

class PressureLost extends Error {
  constructor() {
    super("The kernel absorbed the blocked write while the peer read nothing.");
  }
}

type PeerClose = { readonly code: number; readonly reason: string };
const watchClose = (
  socket: NodeWS.WebSocket,
  closed: Deferred.Deferred<PeerClose>,
) => {
  socket.once("close", (code, reason) => {
    Deferred.doneUnsafe(
      closed,
      Effect.succeed({ code, reason: reason.toString() }),
    );
  });
};

const acquireFixture = Effect.gen(function* () {
  const connected = yield* Deferred.make<
    { readonly native: Socket; readonly socket: NodeWS.WebSocket },
    Error
  >();
  const listening = yield* Deferred.make<number, Error>();
  const opened = yield* Deferred.make<true, Error>();
  const serverClosed = yield* Deferred.make<PeerClose>();
  const receiving = yield* Deferred.make<true>();
  const clientClosed = yield* Deferred.make<PeerClose>();
  const closeRequested = yield* Deferred.make<{
    readonly bufferedBytes: number;
    readonly code?: number;
    readonly state: number;
  }>();
  const productionWebSocket = yield* makeNodeApiObservationWebSocket;
  // Observe the public close boundary after production admission has run.
  class ObservedWebSocket extends productionWebSocket {
    override close(code?: number, reason?: Buffer | string): void {
      super.close(code, reason);
      Deferred.doneUnsafe(
        closeRequested,
        Effect.succeed({
          bufferedBytes: this.bufferedAmount,
          ...(code === undefined ? {} : { code }),
          state: this.readyState,
        }),
      );
    }
  }
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const listener = new NodeWS.WebSocketServer({
        autoPong: false,
        host: "127.0.0.1",
        maxPayload: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
        perMessageDeflate: false,
        port: 0,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- ws owns this constructor option name.
        WebSocket: ObservedWebSocket,
      });
      listener.on("error", (error) => {
        Deferred.doneUnsafe(listening, Effect.fail(error));
        Deferred.doneUnsafe(connected, Effect.fail(error));
      });
      listener.once("listening", () => {
        const address = listener.address();
        if (typeof address === "string" || address === null) {
          Deferred.doneUnsafe(
            listening,
            Effect.fail(new Error("Missing loopback test address.")),
          );
        } else Deferred.doneUnsafe(listening, Effect.succeed(address.port));
      });
      listener.once("connection", (socket, request) => {
        socket.on("error", (error) => {
          Deferred.doneUnsafe(connected, Effect.fail(error));
        });
        watchClose(socket, serverClosed);
        const onListener = (event: string | symbol): void => {
          if (event !== "message") return;
          socket.off("newListener", onListener);
          Deferred.doneUnsafe(receiving, Effect.succeed(true));
        };
        socket.on("newListener", onListener);
        socket.once("close", () => {
          socket.off("newListener", onListener);
        });
        Deferred.doneUnsafe(
          connected,
          Effect.succeed({ native: request.socket, socket }),
        );
      });
      return listener;
    }),
    (listener) =>
      Effect.callback<true, Error>((resume) => {
        listener.clients.forEach((socket) => {
          socket.terminate();
        });
        listener.close((error) => {
          resume(
            error === undefined ? Effect.succeed(true) : Effect.fail(error),
          );
        });
      }).pipe(Effect.timeout(SIGNAL_GUARD), TestClock.withLive, Effect.orDie),
  );
  const port = yield* Deferred.await(listening);
  const received = { binaryBytes: 0, textFrames: 0 };
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = new NodeWS.WebSocket(`ws://127.0.0.1:${String(port)}`, {
        perMessageDeflate: false,
      });
      socket.on("error", (error) => {
        Deferred.doneUnsafe(opened, Effect.fail(error));
      });
      socket.once("open", () => {
        socket.pause();
        Deferred.doneUnsafe(opened, Effect.succeed(true));
      });
      socket.on("message", (data, binary) => {
        if (binary)
          received.binaryBytes += Buffer.isBuffer(data)
            ? data.byteLength
            : Buffer.byteLength(data.toString());
        else received.textFrames += 1;
      });
      watchClose(socket, clientClosed);
      return socket;
    }),
    (socket) =>
      Effect.sync(() => {
        socket.terminate();
      }),
  );
  yield* Deferred.await(opened);
  const accepted = yield* Deferred.await(connected);
  return {
    ...accepted,
    client,
    clientClosed,
    closeRequested,
    received,
    receiving,
    server,
    serverClosed,
  };
});
type Fixture = Effect.Success<typeof acquireFixture>;

// Binary fixture frames establish pressure without modifying native writes or
// claiming these frames are product observations. One callback can be pending.
const fillUntilBlocked = (fixture: Fixture) =>
  Effect.gen(function* () {
    const payload = Buffer.alloc(MAX_NODE_API_OBSERVATION_FRAME_BYTES, 1);
    let sentBytes = 0;
    return yield* Effect.gen(function* () {
      if (sentBytes >= MAX_FILL_BYTES)
        return yield* Effect.fail(
          new Error(
            "Loopback peer did not establish native write pressure within the 32 MiB fixture cap.",
          ),
        );
      const complete = yield* Deferred.make<"completed" | "failed">();
      yield* Effect.sync(() => {
        expect(
          nodeApiObservationByteAdmissionError(
            {
              bufferedBytes: fixture.socket.bufferedAmount,
              frameBytes: payload.byteLength,
            },
            payload.byteLength,
          ),
        ).toBeUndefined();
        fixture.socket.send(
          payload,
          { binary: true, compress: false },
          (error) => {
            Deferred.doneUnsafe(
              complete,
              Effect.succeed(error instanceof Error ? "failed" : "completed"),
            );
          },
        );
      });
      sentBytes += payload.byteLength;
      const result = yield* Deferred.await(complete).pipe(
        Effect.timeoutOrElse({
          duration: "200 millis",
          orElse: () => Effect.succeed("pending" as const),
        }),
        TestClock.withLive,
      );
      if (result === "pending") {
        // The kernel may absorb the write between the verdict and these reads.
        if (
          fixture.native.writableLength === 0 ||
          !fixture.native.writableNeedDrain ||
          fixture.socket.bufferedAmount === 0
        )
          return yield* Effect.fail(new PressureLost());
        expect(fixture.socket.bufferedAmount).toBeLessThan(
          NODE_API_OBSERVATION_QUEUE_BYTES,
        );
      } else expect(result).toBe("completed");
      return { complete, pending: result === "pending", sentBytes };
    }).pipe(Effect.repeat({ until: ({ pending }) => pending }));
  });

// The peer stays paused and reads nothing, so the kernel alone can complete a
// fixture frame, and its outcome is "completed". That ends the pressure, and
// later assertions say nothing about the product. A frame that "failed" is the
// socket ending (a close path that terminates), which the assertions after
// this check still judge. Check before each assertion that relies on pressure.
const requirePressure = (complete: Deferred.Deferred<"completed" | "failed">) =>
  Deferred.isDone(complete).pipe(
    Effect.flatMap((done) =>
      done ? Deferred.await(complete) : Effect.succeed("pending" as const),
    ),
    Effect.flatMap((outcome) =>
      outcome === "completed" ? Effect.fail(new PressureLost()) : Effect.void,
    ),
  );

const beginAuthenticationClose = (fixture: Fixture) =>
  Effect.gen(function* () {
    const serving = yield* serveNodeApiObservation(fixture.socket, {
      cursorSigningKey: Buffer.alloc(32, 1),
      database: {
        listObservationRecords: () =>
          Effect.die(new Error("Unexpected unauthenticated journal read.")),
        observationCommits: quietObservationCommits,
        readEventJournalSnapshot: () =>
          Effect.die(new Error("Unexpected unauthenticated snapshot read.")),
      },
      instanceId,
      localCredential: token,
    }).pipe(Effect.forkChild);
    yield* Deferred.await(fixture.receiving).pipe(
      Effect.timeoutOrElse({
        duration: SIGNAL_GUARD,
        orElse: () =>
          Effect.fail(new Error("Subscription receiver did not attach.")),
      }),
      TestClock.withLive,
    );
    yield* Effect.sync(() => {
      fixture.client.send(
        JSON.stringify(
          nodeApiObservationSubscribeSchema.parse({
            authentication: {
              scheme: "maia.node.bearer/v1",
              token: Buffer.alloc(32, 2).toString("base64url"),
            },
            kind: "subscribe",
            messageId: "observation_close_pressure",
            operationId: "observe.events",
            parameters: {
              maxBatchRecords: 1,
              scopes: [{ instanceId, kind: "node" }],
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
            schemaVersion: NODE_API_SCHEMA_VERSION,
          }),
        ),
      );
    });
    const requested = yield* Deferred.await(fixture.closeRequested).pipe(
      Effect.timeoutOrElse({
        duration: SIGNAL_GUARD,
        orElse: () =>
          Effect.fail(new Error("Authentication close was not requested.")),
      }),
      TestClock.withLive,
    );
    expect(requested.code).toBe(closeCode);
    expect(requested.state).toBe(NodeWS.WebSocket.CLOSING);
    return { requested, serving };
  });

const scopedTest = (scenario: Effect.Effect<void, unknown, Scope.Scope>) =>
  Effect.runPromise(
    scenario.pipe(
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep(TEST_GUARD)).pipe(
          Effect.andThen(
            Effect.fail(new Error("Native close pressure fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideServiceEffect(
        Metric.MetricRegistry,
        Effect.sync((): Metric.MetricRegistry => new Map()),
      ),
      // Each attempt provides a fresh TestClock, metric registry and fixture.
      Effect.retry({
        times: PRESSURE_ATTEMPTS - 1,
        while: (error) => error instanceof PressureLost,
      }),
    ),
  );

describe("observation close behind real TCP write pressure", () => {
  it.each(["resume", "deadline"] as const)(
    "distinguishes close admission from completion on peer %s",
    (mode) =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* acquireFixture;
          const { complete, sentBytes } = yield* fillUntilBlocked(fixture);
          const bufferedBeforeClose = fixture.socket.bufferedAmount;
          const { requested, serving } =
            yield* beginAuthenticationClose(fixture);
          yield* requirePressure(complete);
          // An unmasked short close adds the header, close code and UTF-8 reason.
          expect(requested.bufferedBytes).toBe(
            bufferedBeforeClose + 4 + Buffer.byteLength(closeReason),
          );
          expect(fixture.native.writableLength).toBe(requested.bufferedBytes);
          expect(requested.bufferedBytes).toBeLessThan(
            NODE_API_OBSERVATION_QUEUE_BYTES,
          );
          yield* TestClock.withLive(Effect.sleep("100 millis"));
          yield* requirePressure(complete);
          expect(yield* Deferred.isDone(complete)).toBe(false);
          expect(yield* Deferred.isDone(fixture.serverClosed)).toBe(false);
          expect(yield* Deferred.isDone(fixture.clientClosed)).toBe(false);
          expect(fixture.native.writableLength).toBeGreaterThan(0);
          expect(fixture.received.binaryBytes).toBe(0);
          const admission = (yield* Metric.snapshot).find(
            ({ id }) => id === "maia_node_observation_close_admission_total",
          );
          if (admission?.type !== "Frequency")
            throw new Error("Missing close admission metric.");
          expect(admission.state.occurrences.get("admitted")).toBe(1);
          if (mode === "resume") {
            yield* Effect.sync(() => {
              fixture.client.resume();
            });
            expect(yield* Deferred.await(complete)).toBe("completed");
            expect(yield* Deferred.await(fixture.clientClosed)).toEqual({
              code: closeCode,
              reason: closeReason,
            });
            yield* Deferred.await(fixture.serverClosed);
            yield* Fiber.join(serving);
            expect(fixture.received.binaryBytes).toBe(sentBytes);
          } else {
            yield* TestClock.adjust("999 millis");
            yield* requirePressure(complete);
            expect(yield* Deferred.isDone(fixture.serverClosed)).toBe(false);
            expect(yield* Deferred.isDone(complete)).toBe(false);
            yield* TestClock.adjust("1 millis");
            yield* Fiber.join(serving);
            expect(yield* Deferred.await(fixture.serverClosed)).toMatchObject({
              code: 1006,
            });
            yield* requirePressure(complete);
            expect(yield* Deferred.await(complete)).toBe("failed");
          }
          expect(fixture.native.destroyed).toBe(true);
          expect(fixture.native.writableLength).toBe(0);
          expect(fixture.received.textFrames).toBe(0);
          expect(fixture.socket.listenerCount("ping")).toBe(0);
          expect(fixture.socket.listenerCount("newListener")).toBe(0);
          expect(fixture.server.clients.size).toBe(0);
        }),
      ),
    TEST_TIMEOUT_MS,
  );
});
