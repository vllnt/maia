import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  addFiles,
  makeKnowledgeTestStore,
  PROJECT,
  seedFiles,
  sha256Text,
} from "../testing/store-fixture.js";

import { isProjectKnowledgeRequest } from "./contract.js";
import {
  knowledgeRevision,
  listStoredFiles,
  requireProject,
  requireRevision,
  sha256Of,
  staleRevision,
  totalsOf,
} from "./records.js";

describe("the records of a Project's knowledge", () => {
  it("digests bytes as sha256 with its prefix", () => {
    expect(sha256Of(Buffer.from("abcd"))).toBe(sha256Text("abcd"));
  });

  it("marks a stale revision as a retryable storage conflict", () => {
    expect(staleRevision()).toMatchObject({
      code: "storage_conflict",
      retryable: true,
    });
  });

  it.effect(
    "reads revision 0 for a Project that never held knowledge and the landed revision after",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        expect(knowledgeRevision(store.database, PROJECT)).toBe("0");
        yield* addFiles(store, { files: [["a.md", "abcd"]] });
        expect(knowledgeRevision(store.database, PROJECT)).toBe("1");
      }),
  );

  it.effect("accepts the current revision and refuses any other", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      expect(() => {
        requireRevision(store.database, PROJECT, "0");
      }).not.toThrow();
      expect(() => {
        requireRevision(store.database, PROJECT, "1");
      }).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    }),
  );

  it.effect(
    "refuses a Project that does not exist and accepts one that does",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        expect(() => {
          requireProject(store.database, PROJECT);
        }).not.toThrow();
        expect(() => {
          requireProject(store.database, "project_missing");
        }).toThrow(expect.objectContaining({ code: "resource_not_found" }));
      }),
  );

  it.effect("lists a Project's files by path with their totals", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(store.database, [
        { bytes: 3, path: "b.md" },
        { bytes: 2, path: "a.md" },
      ]);
      const files = listStoredFiles(store.database, PROJECT);
      expect(files.map(({ path }) => path)).toEqual(["a.md", "b.md"]);
      expect(totalsOf(files)).toEqual({ fileCount: 2, totalBytes: 5 });
      expect(totalsOf([])).toEqual({ fileCount: 0, totalBytes: 0 });
    }),
  );
});

describe("isProjectKnowledgeRequest", () => {
  it("recognises the knowledge methods and no other", () => {
    expect(
      isProjectKnowledgeRequest({
        method: "project.knowledge.list",
        parameters: { projectId: PROJECT },
      }),
    ).toBe(true);
    expect(
      isProjectKnowledgeRequest({
        method: "project.guard.show",
        parameters: { projectId: PROJECT },
      }),
    ).toBe(false);
  });
});
