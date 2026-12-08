import { randomBytes } from "node:crypto";

import {
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  type Session,
  type SessionCreateParameters,
} from "@maiaos/protocol";
import type { MaiaClientError } from "@maiaos/sdk";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Effect } from "effect";

import { NodeApiServer } from "../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../runtime/node-api/request/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import { turnSendRequestDigest } from "../../session/turn/storage/index.js";

import type { sessionPrincipalFixture } from "./session-principal.js";

export const actorId = "actor_local_user";
export const operatorToken = randomBytes(32).toString("base64url");
/** A hang guard for real SQLite and loopback HTTP, never the assertion. */
export const HANG_GUARD_MS = 30_000;

export type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

/** The SDK client of a real Node API server over the fixture's SQLite database. */
export const serveClient = (fixture: Fixture) =>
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

const startStoredSession = (
  database: Fixture["database"],
  session: Pick<Session, "executor" | "id" | "revision">,
) => {
  const start = {
    commandId: "command_queue_start",
    expectedRevision: session.revision,
    sessionId: session.id,
  };
  return database.startSession({
    actorId,
    parameters: start,
    ...(session.executor === undefined
      ? {
          provider: {
            model: "openai-codex/gpt-5.5",
            poolId: "pool_default",
            providerId: "openai-codex",
          },
        }
      : {}),
    requestDigest: sessionStartRequestDigest(start),
  });
};

/** A Session with a ready activation, as a launched runtime would leave it. */
export const seedReadySession = (
  fixture: Fixture,
  route: Pick<SessionCreateParameters, "connectionId" | "executor"> = {},
) =>
  Effect.gen(function* () {
    const { database, workspaceId } = fixture;
    const create = {
      ...route,
      commandId: "command_queue_create",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const { session } = yield* database.createSession({
      actorId,
      parameters: create,
      requestDigest: sessionCreateRequestDigest(create),
    });
    yield* startStoredSession(database, session);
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
export const seedQueuedTurns = (
  fixture: Fixture,
  sessionId: string,
  count: number,
) =>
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
export const seedRunningTurnWithQueue = (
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
export const options = () => {
  messages += 1;
  return { messageId: `request_turn_queue_${String(messages)}` };
};

/** The SDK error a Node refusal reaches the caller as. */
export const refusal = (attempt: () => Promise<unknown>) =>
  Effect.flip(
    Effect.tryPromise({
      catch: (error) => error as MaiaClientError,
      try: attempt,
    }),
  );
