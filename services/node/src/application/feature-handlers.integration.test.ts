import { randomBytes } from "node:crypto";

import { it } from "@effect/vitest";
import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import type { MaiaClientError } from "@maiaos/sdk";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Deferred, Effect, Fiber } from "effect";
import { expect } from "vitest";

import { NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/record/index.js";
import { turnSendRequestDigest } from "../session/turn/storage/index.js";

import { sessionPrincipalFixture } from "./testing/session-principal.js";

const actorId = "actor_local_user";
const operatorToken = randomBytes(32).toString("base64url");
/** A hang guard for real SQLite and loopback HTTP, never the assertion. */
const HANG_GUARD_MS = 30_000;

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

/** The SDK client of a real Node API server over the fixture's SQLite database. */
const serveClient = (fixture: Fixture) =>
  Effect.gen(function* () {
    const server = yield* NodeApiServer;
    const resource = yield* server.acquire({
      cursorSigningKey: randomBytes(32),
      database: fixture.database,
      executeRequest: makeLocalNodeRequestExecutor({
        executeControlRequest: (request) => fixture.operator(request),
        localCredential: operatorToken,
        status: () => Effect.die("The status path is not under test."),
      }),
      executeSessionRequest: fixture.sessionExecutor,
      instanceId: "instance_turn_queue",
      localCredential: operatorToken,
      requestForce: Effect.void,
      requestStop: Effect.void,
    });
    return createNodeApiClient({
      credential: operatorToken,
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin: resource.origin,
        transport: "http-websocket",
      },
    });
  }).pipe(Effect.provide(NodeApiServer.layer));

/** A Session with a ready activation, as a launched runtime would leave it. */
const seedReadySession = (fixture: Fixture) =>
  Effect.gen(function* () {
    const { database, workspaceId } = fixture;
    const create = {
      commandId: "command_queue_create",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const { session } = yield* database.createSession({
      actorId,
      parameters: create,
      requestDigest: sessionCreateRequestDigest(create),
    });
    const start = {
      commandId: "command_queue_start",
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    yield* database.startSession({
      actorId,
      parameters: start,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(start),
    });
    yield* database.claimQueuedSessionActivation(session.id);
    yield* database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_queue",
      runtimeThreadId: "runtime_thread_queue",
      sessionId: session.id,
    });
    return session.id;
  });

/** Sends turns through the database path `turn.send` uses and leaves them queued. */
const seedQueuedTurns = (fixture: Fixture, sessionId: string, count: number) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) => {
      const parameters = {
        commandId: `command_queue_send_${String(index)}`,
        expectedRevision: String(3 + index),
        input: { text: `Prompt ${String(index)}`, type: "text" as const },
        sessionId,
      };
      return fixture.database
        .sendTurn({
          actorId,
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        })
        .pipe(Effect.map(({ turn }) => turn.id));
    },
  );

/** The same turns with the first one running. */
const seedRunningTurnWithQueue = (
  fixture: Fixture,
  sessionId: string,
  count: number,
) =>
  Effect.gen(function* () {
    const ids = yield* seedQueuedTurns(fixture, sessionId, count);
    yield* fixture.database.claimNextQueuedTurn(sessionId);
    yield* fixture.database.markTurnRunning({
      runtimeTurnId: "runtime_turn_queue",
      turnId: ids[0] ?? "",
    });
    return ids;
  });

let messages = 0;
const options = () => {
  messages += 1;
  return { messageId: `request_turn_queue_${String(messages)}` };
};

/** The SDK error a Node refusal reaches the caller as. */
const refusal = (attempt: () => Promise<unknown>) =>
  Effect.flip(
    Effect.tryPromise({
      catch: (error) => error as MaiaClientError,
      try: attempt,
    }),
  );

it.effect(
  "lists, cancels, refuses a stale revision and replays a cancel through the SDK client over the Node API",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [running = "", first = "", second = "", third = ""] =
        yield* seedRunningTurnWithQueue(fixture, sessionId, 4);
      const queued = () =>
        Effect.promise(() => client.listTurnQueue({ sessionId }, options()));

      const listed = yield* queued();
      expect(listed.activeTurn).toMatchObject({
        id: running,
        state: "running",
      });
      expect(listed.queue.map(({ id }) => id)).toEqual([first, second, third]);

      const cancel = {
        commandId: "command_queue_cancel",
        expectedRevision: listed.queue[0]?.revision ?? "",
        turnId: first,
      };
      const cancelled = yield* Effect.promise(() =>
        client.cancelTurn(cancel, options()),
      );
      expect(cancelled).toMatchObject({
        delivery: "new",
        outcome: "cancelled",
        turn: { id: first, state: "failed" },
      });
      expect((yield* queued()).queue.map(({ id }) => id)).toEqual([
        second,
        third,
      ]);

      const stale = yield* refusal(() =>
        client.cancelTurn(
          {
            ...cancel,
            commandId: "command_queue_stale",
            expectedRevision: "99",
            turnId: second,
          },
          options(),
        ),
      );
      expect(stale.remoteError).toMatchObject({ code: "storage_conflict" });

      const replayed = yield* Effect.promise(() =>
        client.cancelTurn(cancel, options()),
      );
      expect(replayed.delivery).toBe("duplicate");
      expect(replayed.receipt.receiptId).toBe(cancelled.receipt.receiptId);

      const rebound = yield* refusal(() =>
        client.cancelTurn({ ...cancel, turnId: second }, options()),
      );
      expect(rebound.remoteError).toMatchObject({ code: "storage_conflict" });

      const started = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_queue_running",
            expectedRevision: "1",
            turnId: running,
          },
          options(),
        ),
      );
      expect(started).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: running, state: "running" },
      });

      expect((yield* queued()).queue.map(({ id }) => id)).toEqual([
        second,
        third,
      ]);
      const receipts = yield* Effect.promise(() =>
        client.listReceipts({ limit: 10, method: "turn.cancel" }, options()),
      );
      expect(receipts.items).toHaveLength(2);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "answers a cancel that waits behind a dispatch as already dispatched, and never starts the turn twice",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [first = "", second = ""] = yield* seedQueuedTurns(
        fixture,
        sessionId,
        2,
      );
      // The dispatch barrier: the claim takes the Node's write permit, tells the
      // test, and holds it until the test lets go. The cancel goes out meanwhile.
      const claiming = yield* Deferred.make<true>();
      const letGo = yield* Deferred.make<true>();
      const dispatch = yield* Effect.forkChild(
        fixture.database.claimNextQueuedTurn(
          sessionId,
          Deferred.succeed(claiming, true).pipe(
            Effect.andThen(Deferred.await(letGo)),
            Effect.as(false),
          ),
        ),
      );
      yield* Deferred.await(claiming);
      const cancel = yield* Effect.forkChild(
        Effect.promise(() =>
          client.cancelTurn(
            {
              commandId: "command_race_cancel",
              expectedRevision: "1",
              turnId: first,
            },
            options(),
          ),
        ),
      );
      yield* Deferred.succeed(letGo, true);

      expect((yield* Fiber.join(dispatch))?.id).toBe(first);
      const lost = yield* Fiber.join(cancel);
      expect(lost).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: first, state: "dispatching" },
      });
      const replayed = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_race_cancel",
            expectedRevision: "1",
            turnId: first,
          },
          options(),
        ),
      );
      expect(replayed.delivery).toBe("duplicate");
      expect(replayed.receipt.receiptId).toBe(lost.receipt.receiptId);
      const listed = yield* Effect.promise(() =>
        client.listTurnQueue({ sessionId }, options()),
      );
      expect(listed.activeTurn).toMatchObject({
        id: first,
        state: "dispatching",
      });
      expect(listed.queue.map(({ id }) => id)).toEqual([second]);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "never starts a turn whose cancel won, starts the next one, and refuses an unknown turn",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [first = "", second = ""] = yield* seedQueuedTurns(
        fixture,
        sessionId,
        2,
      );
      const won = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_race_won",
            expectedRevision: "1",
            turnId: first,
          },
          options(),
        ),
      );
      expect(won).toMatchObject({
        outcome: "cancelled",
        turn: { id: first, state: "failed" },
      });
      const dispatched = yield* fixture.database.claimNextQueuedTurn(sessionId);
      expect(dispatched?.id).toBe(second);

      const unknown = yield* refusal(() =>
        client.cancelTurn(
          {
            commandId: "command_race_unknown",
            expectedRevision: "1",
            turnId: "turn_unknown",
          },
          options(),
        ),
      );
      expect(unknown.remoteError).toMatchObject({ code: "resource_not_found" });
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);
