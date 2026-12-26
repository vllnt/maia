import { Effect, Fiber, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { sessionCreateRequestDigest } from "../../../session/storage/record/index.js";
import {
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
} from "../../../testing/database/index.js";
import {
  configuredConnection,
  migratedTo,
} from "../../../testing/storage/index.js";
import { nodeDatabaseInternals } from "../index.js";
import { storageTest } from "../testing/database-fixture.js";

import { readSessionSettings } from "./index.js";
import { makeSessionOperations } from "./session.js";

describe("Session operations", () => {
  storageTest(
    "persists a Session only while it holds the write permit",
    Effect.gen(function* () {
      const database = yield* configuredConnection(":memory:", (connection) => {
        migratedTo(nodeDatabaseInternals.latestSchemaVersion)(connection);
        seedSessionTestWorkspace(connection, {
          projectId: "project_01",
          revision: 2n,
          workspaceId: "workspace_01",
        });
        seedSessionTestPrimaryCheckout(connection, {
          path: "/workspace/project",
          workspaceId: "workspace_01",
        });
      });
      const semaphore = yield* Semaphore.make(1);
      const operations = makeSessionOperations(
        database,
        semaphore,
        yield* readSessionSettings,
      );
      const parameters = {
        commandId: "command_lock_create",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      } as const;
      const countSessions = () =>
        database.prepare("SELECT COUNT(*) AS total FROM sessions").get();

      // The test holds the permit, so the write waits for it and no row exists.
      const creating = yield* semaphore.withPermit(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            operations.createSession({
              actorId: "actor_local_user",
              parameters,
              requestDigest: sessionCreateRequestDigest(parameters),
            }),
            { startImmediately: true },
          );
          yield* Effect.yieldNow;
          expect(countSessions()).toEqual({ total: 0 });
          return fiber;
        }),
      );

      yield* Fiber.join(creating);
      expect(countSessions()).toEqual({ total: 1 });
    }),
  );
});
