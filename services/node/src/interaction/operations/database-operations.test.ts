import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { configureDatabase } from "../../storage/schema/index.js";
import {
  answerRequest,
  cancelRequest,
  createRequest,
  databaseSnapshot,
  interactionFixture,
  seedInteractionFixtureDatabase,
} from "../../testing/storage/index.js";
import {
  MAX_RETAINED_INTERACTIONS,
  MAX_SESSION_INTERACTIONS,
} from "../base/index.js";

import { makeInteractionDatabaseOperations } from "./database-operations.js";

const withFileDatabase = <TResult, TError, TServices>(
  path: string,
  use: (database: DatabaseSync) => Effect.Effect<TResult, TError, TServices>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new DatabaseSync(path)),
    use,
    (database) =>
      Effect.sync(() => {
        database.close();
      }),
  );

it.effect(
  "reconciles the original create/answer after closing and reopening real SQLite",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "maia-interaction-restart-",
      });
      const path = join(root, "state.sqlite");
      const create = createRequest("command_create", {
        expiresAt: "1970-01-01T00:00:02.000Z",
      });
      const first = yield* withFileDatabase(path, (database) =>
        Effect.gen(function* () {
          yield* Effect.sync(() => {
            seedInteractionFixtureDatabase(database);
          });
          const operations = makeInteractionDatabaseOperations(
            database,
            yield* Semaphore.make(1),
            { cursorSecret: "a".repeat(64), makeId: () => "interaction_1" },
          );
          const created = yield* operations.executeInteractionRequest(
            "actor_local_user",
            create,
          );
          const answered = yield* operations.executeInteractionRequest(
            "actor_local_user",
            answerRequest(),
          );
          return { answered, created };
        }),
      );
      yield* TestClock.adjust("3 seconds");
      yield* withFileDatabase(path, (database) =>
        Effect.gen(function* () {
          yield* Effect.sync(() => {
            configureDatabase(database);
          });
          const operations = makeInteractionDatabaseOperations(
            database,
            yield* Semaphore.make(1),
            {
              cursorSecret: "a".repeat(64),
              makeId: () => {
                throw new Error("Replay minted an identifier.");
              },
            },
          );
          const before = yield* databaseSnapshot(database);
          expect(
            yield* operations.executeInteractionRequest(
              "actor_local_user",
              create,
            ),
          ).toEqual({ ...first.created, delivery: "duplicate" });
          expect(
            yield* operations.executeInteractionRequest(
              "actor_local_user",
              answerRequest(),
            ),
          ).toEqual({ ...first.answered, delivery: "duplicate" });
          expect(yield* databaseSnapshot(database)).toEqual(before);
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "bounds retained Session history without pruning closed records",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* Effect.forEach(
        Array.from({ length: MAX_SESSION_INTERACTIONS }, (_, index) => index),
        (index) =>
          Effect.gen(function* () {
            yield* fixture.run(
              createRequest(`command_create_${String(index)}`),
            );
            const cancel = cancelRequest(`command_cancel_${String(index)}`);
            yield* fixture.run({
              ...cancel,
              parameters: {
                ...cancel.parameters,
                interactionId: `interaction_${String(index + 1)}`,
              },
            });
          }),
      );
      const before = yield* databaseSnapshot(fixture.database);
      expect(before.interactions).toHaveLength(MAX_SESSION_INTERACTIONS);
      expect(
        yield* Effect.flip(fixture.run(createRequest("command_full"))),
      ).toMatchObject({ code: "saturated" });
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "enforces the profile-wide retention bound even for a fresh Session",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(
        createRequest("command_seed", {
          expiresAt: "1970-01-01T00:00:00.001Z",
        }),
      );
      yield* Effect.sync(() => {
        const statement = fixture.database
          .prepare(`INSERT INTO interactions(interaction_id,project_id,session_id,actor_id,created_at,expires_at,record_json)
      SELECT ?,project_id,session_id,actor_id,created_at,expires_at,json_set(record_json,'$.interactionId',?)
      FROM interactions WHERE interaction_id = 'interaction_1'`);
        Array.from(
          { length: MAX_RETAINED_INTERACTIONS - 1 },
          (_, index) => index,
        ).forEach((index) => {
          const id = `interaction_retained_${String(index)}`;
          statement.run(id, id);
        });
      });
      yield* TestClock.adjust("1 second");
      const before = yield* databaseSnapshot(fixture.database);
      expect(
        yield* Effect.flip(
          fixture.run(
            createRequest("command_fresh", { sessionId: "session_02" }),
          ),
        ),
      ).toMatchObject({ code: "saturated" });
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
    }).pipe(Effect.scoped),
);
