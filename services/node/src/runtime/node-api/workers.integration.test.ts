import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
} from "@maiaos/protocol";
import { Cause, Deferred, Effect, Exit, Fiber, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../../testing/observation-commits.js";

import type { NodeApiServerInput } from "./http-routes/index.js";
import { NodeApiServer } from "./server.js";

const token = Buffer.alloc(32, 40).toString("base64url");
const cursorSigningKey = Buffer.alloc(32, 41);
const instanceId = "instance_node_api_stalled_force_test";

const response = (correlationId: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId,
    kind: "response",
    messageId: "response_stalled_force_01",
    payload: {
      ok: true,
      result: { items: [], method: "project.list" },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

const input = (): NodeApiServerInput => ({
  cursorSigningKey,
  database: {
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
  },
  executeRequest: () =>
    Effect.die(new Error("Unexpected default fixture execution.")),
  instanceId,
  localCredential: token,
  requestForce: Effect.void,
  requestStop: Effect.void,
});

const requestEnvelope = {
  kind: "request",
  messageId: "request_stalled_force_01",
  payload: {
    method: "project.list",
    parameters: { afterCursor: "0", limit: 1 },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
} as const;

const guardedPost = (
  origin: string,
  extraHeaders: readonly (readonly [string, string])[] = [],
) =>
  Effect.tryPromise({
    catch: () => new Error("The fixture request disconnected."),
    try: (signal) => {
      const headers = new Headers([
        ["authorization", `Bearer ${token}`],
        ["content-type", "application/json"],
      ]);
      extraHeaders.forEach(([name, value]) => {
        headers.set(name, value);
      });
      return fetch(`${origin}/api/v1/operations`, {
        body: JSON.stringify(requestEnvelope),
        headers,
        method: "POST",
        signal,
      });
    },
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

type StalledForceCase = {
  readonly caller: "cancelled" | "connected";
  readonly outcome: "complete" | "defect";
};

const stalledForceCase = ({ caller, outcome }: StalledForceCase) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const forceDefect = new Error("Injected gated force callback defect.");
      const expectedCredential = Buffer.alloc(32, 39);
      const started = yield* Deferred.make<Uint8Array | undefined>();
      const releaseHandler = yield* Deferred.make<true>();
      const forceStarted = yield* Deferred.make<true>();
      const releaseForce = yield* Deferred.make<true>();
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
                ),
              ),
            ),
          requestForce: Ref.update(forced, (count) => count + 1).pipe(
            Effect.andThen(Deferred.succeed(forceStarted, true)),
            Effect.andThen(Deferred.await(releaseForce)),
            Effect.andThen(
              outcome === "complete" ? Effect.void : Effect.die(forceDefect),
            ),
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
        const close = yield* server.close.pipe(Effect.exit, Effect.forkChild);
        yield* server.closing;
        yield* TestClock.adjust("6999 millis");
        expect(yield* Deferred.isDone(forceStarted)).toBe(false);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(yield* Deferred.isDone(cleanupStarted)).toBe(false);
        expect(attachment).toEqual(expectedCredential);
        if (caller === "connected")
          expect(request.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        yield* TestClock.withLive(
          Deferred.await(forceStarted).pipe(Effect.timeout("1 second")),
        );
        expect(yield* Ref.get(forced)).toBe(1);
        if (caller === "connected") {
          const disconnected = yield* TestClock.withLive(
            Fiber.join(request).pipe(Effect.timeout("500 millis")),
          );
          expect(Exit.isFailure(disconnected)).toBe(true);
        }
        expect(
          Exit.isFailure(yield* guardedPost(server.origin).pipe(Effect.exit)),
        ).toBe(true);
        yield* TestClock.adjust("30 seconds");
        expect(yield* Ref.get(forced)).toBe(1);
        expect(yield* Deferred.isDone(cleanupStarted)).toBe(false);
        expect(yield* Ref.get(cleanupFinished)).toBe(0);
        expect(yield* Deferred.isDone(server.closed)).toBe(false);
        expect(close.pollUnsafe()).toBeUndefined();
        expect(attachment).toEqual(expectedCredential);
        yield* Deferred.succeed(releaseForce, true);
        yield* TestClock.withLive(
          Deferred.await(cleanupStarted).pipe(Effect.timeout("1 second")),
        );
        expect(yield* Ref.get(cleanupFinished)).toBe(0);
        expect(close.pollUnsafe()).toBeUndefined();
        expect(attachment).toEqual(expectedCredential);
        yield* Deferred.succeed(releaseCleanup, true);
        const exit = yield* Fiber.join(close);
        expect(Exit.isSuccess(exit)).toBe(outcome === "complete");
        if (Exit.isFailure(exit))
          expect(Cause.squash(exit.cause)).toBe(forceDefect);
        expect(yield* Ref.get(cleanupFinished)).toBe(1);
        expect(yield* Deferred.isDone(server.closed)).toBe(
          outcome === "complete",
        );
        expect(attachment).toEqual(Buffer.alloc(32));
        expect(expectedCredential).toEqual(Buffer.alloc(32, 39));
        yield* TestClock.adjust("30 seconds");
        expect(yield* Ref.get(forced)).toBe(1);
        expect(yield* Ref.get(cleanupFinished)).toBe(1);
        expect(attachment).toEqual(Buffer.alloc(32));
      }).pipe(
        Effect.ensuring(
          Effect.all([
            Deferred.succeed(releaseCleanup, true),
            Deferred.succeed(releaseForce, true),
            Deferred.succeed(releaseHandler, true),
          ]),
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
    ),
  );

describe("Node API stalled force callback", () => {
  it.each([
    { caller: "connected", outcome: "complete" },
    { caller: "connected", outcome: "defect" },
    { caller: "cancelled", outcome: "complete" },
    { caller: "cancelled", outcome: "defect" },
  ] as const)(
    "closes native peers while a $outcome force callback is gated for a $caller caller",
    stalledForceCase,
  );
});
