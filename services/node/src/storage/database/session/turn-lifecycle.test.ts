import { DatabaseSync } from "node:sqlite";

import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  startSession,
} from "../../../session/storage/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../../session/storage/record/index.js";
import {
  sendTurn,
  turnSendRequestDigest,
} from "../../../session/turn/storage/index.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
} from "../../../testing/database/index.js";
import { nodeDatabaseInternals } from "../index.js";
import { makePaths, release } from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
  it("reads a claim's refusal inside the lock: a claim that waited for it claims nothing once the Node stops", async () => {
    const paths = await makePaths();
    const resource = await Effect.runPromise(
      nodeDatabaseInternals.acquireAtVersion(
        paths,
        nodeDatabaseInternals.latestSchemaVersion,
      ),
    );
    const seeding = new DatabaseSync(paths.databasePath);
    seedSessionTestWorkspace(seeding, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    seedSessionTestPrimaryCheckout(seeding, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const actorId = "actor_local_user";
    const createParameters = {
      commandId: "command_claim_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const sessionId = createSession(
      seeding,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      "2026-08-10T08:00:00.000Z",
    ).session.id;
    const startParameters = {
      commandId: "command_claim_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      seeding,
      {
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      seeding,
      sessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      seeding,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_claim",
        runtimeThreadId: "runtime_thread_claim",
        sessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    const turnParameters = {
      commandId: "command_claim_turn",
      expectedRevision: "3",
      input: { text: "Prompt", type: "text" },
      sessionId,
    } as const;
    sendTurn(
      seeding,
      {
        actorId,
        parameters: turnParameters,
        requestDigest: turnSendRequestDigest(turnParameters),
      },
      "2026-08-10T08:00:04.000Z",
    );
    seeding.close();

    let stopping = false;
    const holdsLock = await Effect.runPromise(Deferred.make<true>());
    const releaseLock = await Effect.runPromise(Deferred.make<true>());
    // One claim holds the database lock; the claim under test queues behind it.
    const holder = resource.claimNextQueuedTurn(
      sessionId,
      Deferred.succeed(holdsLock, true).pipe(
        Effect.andThen(Deferred.await(releaseLock)),
        Effect.as(true),
      ),
    );
    const claim = await Effect.runPromise(
      Effect.gen(function* () {
        const holding = yield* Effect.forkChild(holder);
        yield* Deferred.await(holdsLock);
        const waiting = yield* Effect.forkChild(
          resource.claimNextQueuedTurn(
            sessionId,
            Effect.sync(() => stopping),
          ),
        );
        // Let the claim reach the lock, request the stop while it waits, then
        // release the lock.
        yield* Effect.sleep("50 millis");
        stopping = true;
        yield* Deferred.succeed(releaseLock, true);
        yield* Fiber.join(holding);
        return yield* Fiber.join(waiting);
      }),
    );

    expect(claim).toBeUndefined();
    const queued = await Effect.runPromise(
      resource.claimNextQueuedTurn(sessionId),
    );
    expect(queued?.state).toBe("dispatching");
    await release(resource);
  });
});
