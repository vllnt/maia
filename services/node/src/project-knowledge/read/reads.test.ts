import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  addFiles,
  failureOf,
  listRequest,
  makeKnowledgeTestStore,
  OTHER_PROJECT,
  OTHER_SESSION,
  PROJECT,
  seedFiles,
  SESSION,
} from "../testing/store-fixture.js";

const CONTEXT_BYTES = 16_384;

describe("listKnowledge", () => {
  it.effect("says a set of exactly the context size travels in context", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [{ bytes: CONTEXT_BYTES, path: "a.md" }]);
      expect(yield* store.run(listRequest())).toMatchObject({
        inContext: true,
        totalBytes: CONTEXT_BYTES,
      });
    }),
  );

  it.effect("says a set one byte over the context size needs the search", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [{ bytes: CONTEXT_BYTES + 1, path: "a.md" }]);
      expect(yield* store.run(listRequest())).toMatchObject({
        inContext: false,
        totalBytes: CONTEXT_BYTES + 1,
      });
    }),
  );

  it.effect("sums the files of the one Project and orders them by path", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [
        { bytes: 3, path: "b.md" },
        { bytes: 2, path: "a.md" },
      ]);
      seedFiles(
        store.database,
        [{ bytes: 9, path: "other.md" }],
        OTHER_PROJECT,
      );
      const listed = yield* store.run(listRequest());
      expect(listed).toMatchObject({
        fileCount: 2,
        revision: "0",
        totalBytes: 5,
      });
      expect(
        listed.method === "project.knowledge.list" &&
          listed.files.map(({ path }) => path),
      ).toEqual(["a.md", "b.md"]);
    }),
  );

  it.effect("refuses a Project that does not exist", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const failure = yield* failureOf(
        store.run(listRequest("project_missing")),
      );
      expect(failure.code).toBe("resource_not_found");
    }),
  );
});

describe("readSessionProjectKnowledge", () => {
  it.effect("gives no files, at revision 0, for a Project with none", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      expect(
        yield* store.operations.readSessionProjectKnowledge(SESSION),
      ).toEqual({ files: [], projectId: PROJECT, revision: "0" });
    }),
  );

  it.effect("gives the files in path order at the Project's revision", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, {
        files: [
          ["b.md", "second"],
          ["a.md", "first"],
        ],
      });
      expect(
        yield* store.operations.readSessionProjectKnowledge(SESSION),
      ).toEqual({
        files: [
          { content: "first", path: "a.md" },
          { content: "second", path: "b.md" },
        ],
        projectId: PROJECT,
        revision: "1",
      });
    }),
  );

  it.effect("gives a set of exactly the context size", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [{ bytes: CONTEXT_BYTES, path: "a.md" }]);
      const set = yield* store.operations.readSessionProjectKnowledge(SESSION);
      expect(set?.files.map(({ path }) => path)).toEqual(["a.md"]);
    }),
  );

  it.effect(
    "gives the revision and no file for a set one byte over the context size",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        seedFiles(store.database, [{ bytes: CONTEXT_BYTES + 1, path: "a.md" }]);
        expect(
          yield* store.operations.readSessionProjectKnowledge(SESSION),
        ).toEqual({ files: [], projectId: PROJECT, revision: "0" });
      }),
  );

  it.effect("holds back the files of another Project", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(
        store.database,
        [{ bytes: 4, path: "other.md" }],
        OTHER_PROJECT,
      );
      expect(
        yield* store.operations.readSessionProjectKnowledge(SESSION),
      ).toMatchObject({ files: [], projectId: PROJECT });
      expect(
        (yield* store.operations.readSessionProjectKnowledge(OTHER_SESSION))
          ?.files,
      ).toHaveLength(1);
    }),
  );

  it.effect("gives each Session the files of its own Project alone", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [{ bytes: 4, path: "own.md" }]);
      seedFiles(
        store.database,
        [{ bytes: 4, path: "other.md" }],
        OTHER_PROJECT,
      );
      const own = yield* store.operations.readSessionProjectKnowledge(SESSION);
      const other =
        yield* store.operations.readSessionProjectKnowledge(OTHER_SESSION);
      expect(own?.files.map(({ path }) => path)).toEqual(["own.md"]);
      expect(other?.files.map(({ path }) => path)).toEqual(["other.md"]);
    }),
  );

  it.effect("gives nothing for a Session the Node does not hold", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      expect(
        yield* store.operations.readSessionProjectKnowledge("session_absent"),
      ).toBeUndefined();
    }),
  );
});
