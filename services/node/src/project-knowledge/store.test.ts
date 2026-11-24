import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  count,
  failureOf,
  listRequest,
  makeKnowledgeTestStore,
  PROJECT,
} from "./testing/store-fixture.js";

describe("the store's request check", () => {
  it.effect("refuses a request the protocol schema rejects", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const failure = yield* failureOf(
        store.run({
          method: "project.knowledge.list",
          parameters: { projectId: "" },
        }),
      );
      expect(failure).toEqual({
        code: "frame_invalid",
        message: "The Project knowledge request is invalid.",
      });
    }),
  );

  it.effect(
    "refuses a manifest with the same path twice before it stores anything",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const sha256 = `sha256:${"a".repeat(64)}`;
        const failure = yield* failureOf(
          store.run({
            method: "project.knowledge.add.preview",
            parameters: {
              commandId: "command_add",
              expectedRevision: "0",
              files: [
                { bytes: 1, path: "a.md", sha256 },
                { bytes: 1, path: "a.md", sha256 },
              ],
              projectId: PROJECT,
            },
          }),
        );
        expect(failure.code).toBe("frame_invalid");
        expect(count(store.database, "project_knowledge_uploads")).toBe(0);
      }),
  );

  it.effect("leaves a storage fault as a typed storage_failed", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      store.database.exec("DROP TABLE project_knowledge_index");
      store.database.exec("DROP TABLE project_knowledge_files");
      const failure = yield* failureOf(store.run(listRequest()));
      expect(failure).toEqual({
        code: "storage_failed",
        message: "The Project knowledge request could not be completed.",
      });
    }),
  );
});
