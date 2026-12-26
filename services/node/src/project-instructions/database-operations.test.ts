import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makePreviewProofs } from "../session/preview-proof/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import type { ProjectInstructionsRequest } from "./contract.js";
import { makeProjectInstructionsDatabaseOperations } from "./database-operations.js";
import {
  confirmChange,
  count,
  digestOf,
  events,
  FIRST,
  insertSession,
  makeProjectInstructionsTestStore,
  OPERATOR,
  previewChange,
  rows,
  SECOND,
  showInstructions,
  START,
  stateOf,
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

/** What a caller at revision 0 reads when the instructions already stand at revision 1. */
const STALE_AT_ONE =
  "The Project instructions stand at revision 1, not the expected revision 0.";

describe("a stale expected revision", () => {
  it.effect("is refused at the preview, and changes nothing", () =>
    Effect.gen(function* () {
      const { database, run } = yield* makeProjectInstructionsTestStore;
      yield* writeInstructions(run, { text: FIRST });
      const before = stateOf(database);
      const refused = yield* Effect.flip(
        run(previewChange({ commandId: "command_stale", text: SECOND })),
      );
      expect(refused).toMatchObject({
        code: "storage_conflict",
        message: STALE_AT_ONE,
        retryable: true,
      });
      expect(stateOf(database)).toBe(before);
    }),
  );

  it.effect(
    "is refused at the confirmation when another change landed after the preview, and changes nothing",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(
          previewChange({ commandId: "command_slow", text: SECOND }),
        );
        yield* writeInstructions(run, { text: FIRST });
        const before = stateOf(database);
        const refused = yield* Effect.flip(run(confirmChange(previewed)));
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: STALE_AT_ONE,
          retryable: true,
        });
        expect(stateOf(database)).toBe(before);
        expect(rows(database)).toMatchObject([{ revision: 1, text: FIRST }]);
      }),
  );

  it.effect(
    "is refused for a first write when the Project already has instructions",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(
          previewChange({ commandId: "command_first_a", text: SECOND }),
        );
        yield* writeInstructions(run, { text: FIRST });
        const before = stateOf(database);
        const refused = yield* Effect.flip(run(confirmChange(previewed)));
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: STALE_AT_ONE,
        });
        expect(stateOf(database)).toBe(before);
      }),
  );
});

describe("a confirmation", () => {
  it.effect(
    "is refused after its preview expired, and a replay of an accepted one is not",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        yield* TestClock.setTime(START);
        const slow = yield* run(
          previewChange({ commandId: "command_slow", text: FIRST }),
        );
        yield* TestClock.adjust("30 seconds");
        const refused = yield* Effect.flip(run(confirmChange(slow)));
        expect(refused.code).toBe("storage_conflict");
        expect(rows(database)).toEqual([]);

        const fresh = yield* run(
          previewChange({ commandId: "command_fresh", text: FIRST }),
        );
        const accepted = yield* run(confirmChange(fresh));
        yield* TestClock.adjust("5 minutes");
        const replay = yield* run(confirmChange(fresh));
        expect(replay).toMatchObject({
          delivery: "duplicate",
          receipt: {
            receiptId: "receipt" in accepted ? accepted.receipt.receiptId : "",
          },
          revision: "1",
        });
        expect(count(database, "command_receipts")).toBe(1);
        expect(events(database)).toHaveLength(1);
      }),
  );

  it.effect(
    "is refused with a proof this Node did not mint, with text other than the preview's, or with another digest",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        yield* TestClock.setTime(START);
        const previewed = yield* run(previewChange({ text: FIRST }));
        const otherNode = makeProjectInstructionsDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        const foreign = yield* otherNode.executeProjectInstructionsRequest(
          OPERATOR,
          previewChange({ text: FIRST }),
        );
        const attempts = [
          confirmChange(foreign, { commandId: "command_change" }),
          confirmChange(previewed, { text: SECOND }),
          confirmChange(previewed, { inputDigest: digestOf("another") }),
          confirmChange(previewed, { expectedRevision: "1" }),
          confirmChange(previewed, { validUntil: "2026-11-23T10:10:00.000Z" }),
          confirmChange(previewed, { projectId: "project_absent" }),
        ];
        const errors = yield* Effect.forEach(attempts, (request) =>
          Effect.flip(run(request)),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("storage_conflict");
        });
        expect(rows(database)).toEqual([]);
        expect(count(database, "command_receipts")).toBe(0);
        expect(count(database, "domain_events")).toBe(0);
      }),
  );

  it.effect(
    "binds its preview to the operation, the actor, the command, the revision, the Project and the text",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(
          previewChange({ commandId: "command_pin", text: FIRST }),
        );
        expect(previewed).toMatchObject({
          inputDigest: `sha256:${hash(
            canonicalJson({
              actorId: OPERATOR,
              commandId: "command_pin",
              expectedRevision: "0",
              method: "project.instructions.change.confirm",
              projectId: "project_01",
              text: FIRST,
            }),
          )}`,
        });
      }),
  );

  it.effect(
    "is refused for another actor than the one that previewed it, and changes nothing",
    () =>
      Effect.gen(function* () {
        const { database, operations, run } =
          yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(previewChange({ text: FIRST }));
        const refused = yield* Effect.flip(
          operations.executeProjectInstructionsRequest(
            "actor_other",
            confirmChange(previewed),
          ),
        );
        expect(refused.code).toBe("storage_conflict");
        expect(rows(database)).toEqual([]);
        expect(count(database, "command_receipts")).toBe(0);
        expect(count(database, "domain_events")).toBe(0);
      }),
  );

  it.effect(
    "is refused at another revision than its preview named, even when the Project stands there",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(
          previewChange({ commandId: "command_old", text: SECOND }),
        );
        yield* writeInstructions(run, { text: FIRST });
        const before = stateOf(database);
        const refused = yield* Effect.flip(
          run(confirmChange(previewed, { expectedRevision: "1" })),
        );
        expect(refused.code).toBe("storage_conflict");
        expect(stateOf(database)).toBe(before);
        expect(rows(database)).toMatchObject([{ revision: 1, text: FIRST }]);
      }),
  );

  it.effect(
    "replays one command id as its first receipt and refuses it for other text",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        const previewed = yield* run(previewChange({ text: FIRST }));
        const reused = yield* run(previewChange({ text: SECOND }));
        const first = yield* run(confirmChange(previewed));
        const again = yield* run(confirmChange(previewed));
        const refused = yield* Effect.flip(run(confirmChange(reused)));
        expect(refused.code).toBe("storage_conflict");
        expect(again).toMatchObject({
          delivery: "duplicate",
          digest: digestOf(FIRST),
          revision: "1",
        });
        expect(
          "receipt" in first && "receipt" in again && again.receipt,
        ).toEqual("receipt" in first && first.receipt);
        expect(rows(database)).toMatchObject([{ revision: 1, text: FIRST }]);
        expect(count(database, "command_receipts")).toBe(1);
      }),
  );
});
