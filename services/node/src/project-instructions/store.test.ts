import { it } from "@effect/vitest";
import {
  MAX_PROJECT_INSTRUCTIONS_BYTES,
  projectInstructionsChangeConfirmResultSchema,
  projectInstructionsChangedSchema,
  projectInstructionsChangePreviewResultSchema,
  projectInstructionsShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { seedSessionTestWorkspace } from "../testing/database/index.js";

import {
  absent,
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
  writeInstructions,
} from "./testing/store-fixture.js";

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
