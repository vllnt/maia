import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makePreviewProofs } from "../session/preview-proof/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database.js";

import type { ProjectInstructionsRequest } from "./contract.js";
import { makeProjectInstructionsDatabaseOperations } from "./database-operations.js";
import {
  confirmChange,
  insertSession,
  OPERATOR,
  previewChange,
  showInstructions,
  TEST_PROOF_KEY,
  writeInstructions,
} from "./testing/store-fixture.js";

const openFile = (path: string) => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
  return database;
};

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-instructions-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

describe("Project instructions across a restart", () => {
  it.effect(
    "keeps the text, its revision and the compare-and-set, and retires the open previews of the old Node",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryDirectory;
          const path = join(directory, "maia.sqlite");
          yield* TestClock.setTime(Date.parse("2026-11-23T10:00:00.000Z"));
          const before = openFile(path);
          seedSessionTestWorkspace(before, {
            projectId: "project_01",
            revision: 2n,
            workspaceId: "workspace_01",
          });
          insertSession(before, "session_01");
          const first = makeProjectInstructionsDatabaseOperations({
            database: before,
            previewProofs: makePreviewProofs(TEST_PROOF_KEY),
            semaphore: yield* Semaphore.make(1),
          });
          const run = (request: ProjectInstructionsRequest) =>
            first.executeProjectInstructionsRequest(OPERATOR, request);
          yield* writeInstructions(run, { text: "Before the restart." });
          const open = yield* run(
            previewChange({
              commandId: "command_open",
              expectedRevision: "1",
              text: "Previewed, not confirmed.",
            }),
          );
          before.close();

          const after = openFile(path);
          const reopened = makeProjectInstructionsDatabaseOperations({
            database: after,
            previewProofs: makePreviewProofs(),
            semaphore: yield* Semaphore.make(1),
          });
          const rerun = (request: ProjectInstructionsRequest) =>
            reopened.executeProjectInstructionsRequest(OPERATOR, request);
          expect(yield* rerun(showInstructions())).toMatchObject({
            instructions: { revision: "1", text: "Before the restart." },
          });
          expect(yield* Effect.flip(rerun(confirmChange(open)))).toMatchObject({
            code: "storage_conflict",
          });
          const stale = yield* Effect.flip(
            rerun(previewChange({ commandId: "command_stale" })),
          );
          expect(stale).toMatchObject({ code: "storage_conflict" });
          const next = yield* writeInstructions(rerun, {
            commandId: "command_next",
            expectedRevision: "1",
            text: "After the restart.",
          });
          expect(next).toMatchObject({
            receipt: { aggregateRevision: "2" },
            revision: "2",
          });
          after.close();
        }),
      ),
  );
});
