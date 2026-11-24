import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { PROJECT_KNOWLEDGE_PREVIEW_TTL_MS } from "../stored/index.js";
import {
  addFiles,
  confirmationOf,
  count,
  failureOf,
  knowledgeEvents,
  type KnowledgeTestStore,
  makeKnowledgeTestStore,
  OTHER_ACTOR,
  previewRemove,
  PROJECT,
  receiptOf,
  storedText,
} from "../testing/store-fixture.js";

type RemoveInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly paths: readonly string[];
};

const confirmRemoveRequest = (
  input: RemoveInput,
  preview: Parameters<typeof confirmationOf>[0],
) =>
  ({
    method: "project.knowledge.remove.confirm",
    parameters: {
      commandId: input.commandId ?? "command_remove",
      expectedRevision: input.expectedRevision,
      paths: input.paths,
      projectId: PROJECT,
      ...confirmationOf(preview),
    },
  }) as const;

const withFiles = Effect.gen(function* () {
  const store = yield* makeKnowledgeTestStore;
  yield* addFiles(store, {
    files: [
      ["a.md", "one"],
      ["b.md", "three"],
    ],
  });
  return store;
});

const removeOnce = (store: KnowledgeTestStore, input: RemoveInput) =>
  Effect.gen(function* () {
    const preview = yield* store.run(previewRemove(input));
    return yield* store.run(confirmRemoveRequest(input, preview));
  });

describe("a removal", () => {
  it.effect("previews the set it would leave and deletes nothing", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const preview = yield* store.run(
        previewRemove({ expectedRevision: "1", paths: ["a.md"] }),
      );
      expect(preview).toMatchObject({
        fileCount: 1,
        method: "project.knowledge.remove.preview",
        totalBytes: 5,
      });
      expect(storedText(store.database, "a.md")).toBe("one");
    }),
  );

  it.effect("deletes the previewed files under one receipt and one event", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const removed = yield* removeOnce(store, {
        expectedRevision: "1",
        paths: ["a.md"],
      });
      expect(removed).toMatchObject({
        delivery: "new",
        fileCount: 1,
        method: "project.knowledge.remove.confirm",
        removed: 1,
        revision: "2",
        totalBytes: 5,
      });
      expect(storedText(store.database, "a.md")).toBeUndefined();
      expect(storedText(store.database, "b.md")).toBe("three");
      expect(
        knowledgeEvents(store.database).map(({ payload }) => payload),
      ).toEqual([
        {
          fileCount: 2,
          previousRevision: "0",
          projectId: PROJECT,
          revision: "1",
          totalBytes: 8,
        },
        {
          fileCount: 1,
          previousRevision: "1",
          projectId: PROJECT,
          revision: "2",
          totalBytes: 5,
        },
      ]);
    }),
  );

  it.effect("refuses a path with no file and names the path", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const failure = yield* failureOf(
        store.run(
          previewRemove({ expectedRevision: "1", paths: ["a.md", "gone.md"] }),
        ),
      );
      expect(failure.code).toBe("resource_not_found");
      expect(failure.message).toContain("gone.md");
      expect(storedText(store.database, "a.md")).toBe("one");
    }),
  );

  it.effect("refuses a preview at a stale revision", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const failure = yield* failureOf(
        store.run(previewRemove({ expectedRevision: "0", paths: ["a.md"] })),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect(
    "refuses a confirmation for paths other than the ones previewed",
    () =>
      Effect.gen(function* () {
        const store = yield* withFiles;
        const preview = yield* store.run(
          previewRemove({ expectedRevision: "1", paths: ["a.md"] }),
        );
        const failure = yield* failureOf(
          store.run(
            confirmRemoveRequest(
              { expectedRevision: "1", paths: ["b.md"] },
              preview,
            ),
          ),
        );
        expect(failure.code).toBe("storage_conflict");
        expect(storedText(store.database, "b.md")).toBe("three");
      }),
  );

  it.effect("refuses a confirmation once its preview expired", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const input = { expectedRevision: "1", paths: ["a.md"] };
      const preview = yield* store.run(previewRemove(input));
      yield* TestClock.adjust(PROJECT_KNOWLEDGE_PREVIEW_TTL_MS + 1);
      const failure = yield* failureOf(
        store.run(confirmRemoveRequest(input, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(storedText(store.database, "a.md")).toBe("one");
    }),
  );

  it.effect("refuses a proof another actor earned", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const input = { expectedRevision: "1", paths: ["a.md"] };
      const preview = yield* store.run(previewRemove(input));
      const failure = yield* failureOf(
        store.runAs(OTHER_ACTOR, confirmRemoveRequest(input, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect("refuses a confirmation after the revision moved", () =>
    Effect.gen(function* () {
      const store = yield* withFiles;
      const input = { expectedRevision: "1", paths: ["a.md"] };
      const preview = yield* store.run(previewRemove(input));
      yield* addFiles(store, {
        commandId: "command_next",
        expectedRevision: "1",
        files: [["c.md", "x"]],
      });
      const failure = yield* failureOf(
        store.run(confirmRemoveRequest(input, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(storedText(store.database, "a.md")).toBe("one");
    }),
  );

  it.effect(
    "answers a retried confirmation with the first receipt, even after the preview expired",
    () =>
      Effect.gen(function* () {
        const store = yield* withFiles;
        const input = { expectedRevision: "1", paths: ["a.md"] };
        const preview = yield* store.run(previewRemove(input));
        const first = yield* store.run(confirmRemoveRequest(input, preview));
        yield* TestClock.adjust(PROJECT_KNOWLEDGE_PREVIEW_TTL_MS + 1);
        const retry = yield* store.run(confirmRemoveRequest(input, preview));
        expect(retry).toMatchObject({ delivery: "duplicate", revision: "2" });
        expect(receiptOf(first)).toBeDefined();
        expect(receiptOf(retry)).toEqual(receiptOf(first));
        expect(knowledgeEvents(store.database)).toHaveLength(2);
        expect(count(store.database, "command_receipts")).toBe(2);
      }),
  );
});
