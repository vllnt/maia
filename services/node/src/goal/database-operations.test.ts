import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { sessionTestRecordedAt } from "../testing/database.js";

import { makeGoalDatabaseOperations } from "./database-operations.js";
import {
  absent,
  clearGoal,
  insertSession,
  makeGoalTestStore,
  OPERATOR,
  setGoal,
  showGoal,
  updateGoal,
} from "./testing/store-fixture.js";

const openFile = (path: string) => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
  return database;
};

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-goal-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

describe("goal storage across a restart", () => {
  it.effect(
    "keeps the goal, its revision and the compare-and-set after the Node database reopens",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryDirectory;
          const path = join(directory, "maia.sqlite");
          yield* TestClock.setTime(Date.parse("2026-11-22T10:00:00.000Z"));
          const before = openFile(path);
          insertSession(before, "session_01");
          const first = makeGoalDatabaseOperations({
            database: before,
            semaphore: yield* Semaphore.make(1),
          });
          yield* first.executeGoalRequest(OPERATOR, setGoal({}));
          const updated = yield* first.executeGoalRequest(
            OPERATOR,
            updateGoal({}),
          );
          before.close();

          const after = openFile(path);
          const reopened = makeGoalDatabaseOperations({
            database: after,
            semaphore: yield* Semaphore.make(1),
          });
          expect(
            yield* reopened.executeGoalRequest(OPERATOR, showGoal()),
          ).toEqual({
            goal: "goal" in updated ? updated.goal : absent,
            method: "goal.show",
            revision: "2",
            sessionId: "session_01",
          });
          const stale = yield* Effect.flip(
            reopened.executeGoalRequest(
              OPERATOR,
              updateGoal({ commandId: "command_stale" }),
            ),
          );
          expect(stale).toMatchObject({ code: "storage_conflict" });
          const next = yield* reopened.executeGoalRequest(
            OPERATOR,
            updateGoal({
              commandId: "command_next",
              expectedRevision: "2",
              text: "After restart.",
            }),
          );
          expect(next).toMatchObject({
            goal: { revision: "3", text: "After restart." },
            receipt: { aggregateRevision: "3" },
          });
          after.close();
        }),
      ),
  );
});

describe("readSessionGoal", () => {
  it.effect("reads no record, an active goal and a cleared record", () =>
    Effect.gen(function* () {
      const { operations, run } = yield* makeGoalTestStore;
      expect(yield* operations.readSessionGoal("session_01")).toBeUndefined();
      yield* run(setGoal({}));
      expect(yield* operations.readSessionGoal("session_01")).toMatchObject({
        goal: { revision: "1", text: "Ship the slice." },
        revision: "1",
        sessionId: "session_01",
      });
      yield* run(clearGoal({}));
      expect(yield* operations.readSessionGoal("session_01")).toEqual({
        goal: undefined,
        revision: "2",
        sessionId: "session_01",
      });
    }),
  );
});
