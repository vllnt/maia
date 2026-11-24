import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  projectInstructionsChangeConfirmResultSchema,
  projectInstructionsChangedSchema,
  projectInstructionsChangePreviewResultSchema,
  projectInstructionsShowResultSchema,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { makePreviewProofs } from "../session/preview-proof/index.js";
import { seedSessionTestWorkspace } from "../testing/database.js";

import { makeProjectInstructionsDatabaseOperations } from "./database-operations.js";
import {
  absent,
  confirmChange,
  insertSession,
  makeProjectInstructionsTestStore,
  OPERATOR,
  previewChange,
  showInstructions,
  writeInstructions,
} from "./testing/store-fixture.js";

const START = Date.parse("2026-11-23T10:00:00.000Z");
const FIRST = "Run the tests before you finish.";
const SECOND = "Run the tests and the linter before you finish.";

/** What a caller at revision 0 reads when the instructions already stand at revision 1. */
const STALE_AT_ONE =
  "The Project instructions stand at revision 1, not the expected revision 0.";

const digestOf = (text: string): string =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);

const rows = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT project_id AS projectId, revision, text, digest,
         updated_at AS updatedAt, command_id AS commandId
       FROM project_instructions`,
    )
    .all();

const events = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT aggregate_type AS aggregateType, aggregate_id AS aggregateId,
         aggregate_sequence AS sequence, command_id AS commandId,
         source, payload_json AS payload
       FROM domain_events WHERE event_type = 'project.instructions.changed'
       ORDER BY event_id`,
    )
    .all()
    .map((row) => ({
      aggregateId: row.aggregateId,
      aggregateType: row.aggregateType,
      commandId: row.commandId,
      payload: JSON.parse(String(row.payload)) as unknown,
      sequence: row.sequence,
      source: row.source,
    }));

/** What a refused change must leave alone: the document, every receipt and every event. */
const stateOf = (database: DatabaseSync): string =>
  [
    "project_instructions",
    "command_receipts",
    "domain_events",
    "aggregate_revisions",
  ]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");

describe("a Project's instructions, written by preview and confirmation", () => {
  it.effect(
    "writes revision 1 under a receipt and an event that carry the digest, never the text, and shows it",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        yield* TestClock.setTime(START);
        const previewed = yield* run(previewChange({ text: FIRST }));
        expect(
          projectInstructionsChangePreviewResultSchema.parse(previewed),
        ).toMatchObject({
          actorId: OPERATOR,
          expectedRevision: "0",
          method: "project.instructions.change.preview",
          text: FIRST,
          validUntil: "2026-11-23T10:00:30.000Z",
        });
        expect(rows(database)).toEqual([]);
        expect(count(database, "command_receipts")).toBe(0);

        const confirmed = yield* run(confirmChange(previewed));
        expect(
          projectInstructionsChangeConfirmResultSchema.parse(confirmed),
        ).toMatchObject({
          actorId: OPERATOR,
          delivery: "new",
          digest: digestOf(FIRST),
          expectedRevision: "0",
          method: "project.instructions.change.confirm",
          projectId: "project_01",
          receipt: {
            aggregateRevision: "1",
            method: "project.instructions.change.confirm",
            target: { id: "project_01", type: "project-instructions" },
          },
          revision: "1",
        });
        expect(
          projectInstructionsShowResultSchema.parse(
            yield* run(showInstructions()),
          ),
        ).toEqual({
          instructions: {
            digest: digestOf(FIRST),
            projectId: "project_01",
            revision: "1",
            text: FIRST,
            updatedAt: "2026-11-23T10:00:00.000Z",
          },
          method: "project.instructions.show",
          projectId: "project_01",
        });
        const [event] = events(database);
        expect(events(database)).toHaveLength(1);
        expect(event).toMatchObject({
          aggregateId: "project_01",
          aggregateType: "project-instructions",
          commandId: "command_change",
          sequence: 1,
        });
        expect(projectInstructionsChangedSchema.parse(event?.payload)).toEqual({
          digest: digestOf(FIRST),
          previousRevision: "0",
          projectId: "project_01",
          revision: "1",
        });
        const journal = [
          ...database
            .prepare("SELECT result_json AS body FROM command_receipts")
            .all(),
          ...database
            .prepare("SELECT payload_json AS body FROM domain_events")
            .all(),
        ];
        journal.forEach((row) => {
          expect(String(row.body)).not.toContain(FIRST);
        });
      }),
  );

  it.effect(
    "shows no record before the first write and refuses an unknown Project",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeProjectInstructionsTestStore;
        expect(yield* run(showInstructions())).toEqual({
          instructions: absent,
          method: "project.instructions.show",
          projectId: "project_01",
        });
        const errors = yield* Effect.forEach(
          [
            showInstructions("project_absent"),
            previewChange({ projectId: "project_absent" }),
          ],
          (request) => Effect.flip(run(request)),
        );
        expect(errors.map(({ code }) => code)).toEqual([
          "resource_not_found",
          "resource_not_found",
        ]);
      }),
  );

  it.effect(
    "replaces the text at the expected revision and moves the revision on by one",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        yield* TestClock.setTime(START);
        yield* writeInstructions(run, { text: FIRST });
        yield* TestClock.adjust("5 seconds");
        const second = yield* writeInstructions(run, {
          commandId: "command_second",
          expectedRevision: "1",
          text: SECOND,
        });
        expect(second).toMatchObject({
          digest: digestOf(SECOND),
          receipt: { aggregateRevision: "2" },
          revision: "2",
        });
        expect(rows(database)).toEqual([
          {
            commandId: "command_second",
            digest: digestOf(SECOND),
            projectId: "project_01",
            revision: 2,
            text: SECOND,
            updatedAt: "2026-11-23T10:00:05.000Z",
          },
        ]);
        expect(events(database).map(({ payload }) => payload)).toEqual([
          {
            digest: digestOf(FIRST),
            previousRevision: "0",
            projectId: "project_01",
            revision: "1",
          },
          {
            digest: digestOf(SECOND),
            previousRevision: "1",
            projectId: "project_01",
            revision: "2",
          },
        ]);
      }),
  );

  it.effect(
    "clears with an empty text that keeps the row and its revision, and the next write continues from it",
    () =>
      Effect.gen(function* () {
        const { run } = yield* makeProjectInstructionsTestStore;
        yield* writeInstructions(run, { text: FIRST });
        const cleared = yield* writeInstructions(run, {
          commandId: "command_clear",
          expectedRevision: "1",
          text: "",
        });
        expect(cleared).toMatchObject({ digest: digestOf(""), revision: "2" });
        expect(yield* run(showInstructions())).toMatchObject({
          instructions: { revision: "2", text: "" },
        });
        expect(
          yield* writeInstructions(run, {
            commandId: "command_again",
            expectedRevision: "2",
            text: SECOND,
          }),
        ).toMatchObject({ revision: "3" });
      }),
  );

  it.effect(
    "holds a text of exactly the cap and refuses one byte more before any write",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* makeProjectInstructionsTestStore;
        const largest = "a".repeat(MAX_PROJECT_INSTRUCTIONS_BYTES);
        yield* writeInstructions(run, { text: largest });
        const before = stateOf(database);
        const refused = yield* Effect.flip(
          run(
            previewChange({
              commandId: "command_large",
              expectedRevision: "1",
              text: `${largest}a`,
            }),
          ),
        );
        expect(refused.code).toBe("frame_invalid");
        expect(stateOf(database)).toBe(before);
      }),
  );
});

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

describe("readSessionProjectInstructions", () => {
  it.effect(
    "reads the instructions of the Project a Session belongs to, and none for a Project without",
    () =>
      Effect.gen(function* () {
        const { operations, run } = yield* makeProjectInstructionsTestStore;
        expect(
          yield* operations.readSessionProjectInstructions("session_01"),
        ).toBeUndefined();
        yield* writeInstructions(run, { text: FIRST });
        expect(
          yield* operations.readSessionProjectInstructions("session_01"),
        ).toMatchObject({
          digest: digestOf(FIRST),
          projectId: "project_01",
          revision: "1",
          text: FIRST,
        });
        expect(
          yield* operations.readSessionProjectInstructions("session_absent"),
        ).toBeUndefined();
      }),
  );

  it.effect(
    "gives a Session of another Project none of a Project's instructions, and each Session its own Project's",
    () =>
      Effect.gen(function* () {
        const { database, operations, run } =
          yield* makeProjectInstructionsTestStore;
        seedSessionTestWorkspace(database, {
          projectId: "project_02",
          revision: 2n,
          workspaceId: "workspace_02",
        });
        insertSession(database, "session_02", "workspace_02");
        yield* writeInstructions(run, { text: FIRST });
        expect(
          yield* operations.readSessionProjectInstructions("session_02"),
        ).toBeUndefined();
        yield* writeInstructions(run, {
          commandId: "command_other",
          projectId: "project_02",
          text: SECOND,
        });
        expect(
          yield* operations.readSessionProjectInstructions("session_02"),
        ).toMatchObject({ projectId: "project_02", text: SECOND });
        expect(
          yield* operations.readSessionProjectInstructions("session_01"),
        ).toMatchObject({ projectId: "project_01", text: FIRST });
      }),
  );
});
