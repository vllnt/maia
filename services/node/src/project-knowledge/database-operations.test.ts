import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import {
  seedSessionTestProject,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import { searchKnowledge } from "./read/index.js";
import {
  type AddInput,
  chunkRequest,
  commitRequest,
  confirmAddRequest,
  knowledgeStoreOver,
  listRequest,
  previewAdd,
  PROJECT,
} from "./testing/store-fixture.js";

const openFile = (path: string) => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
  seedSessionTestProject(database, PROJECT);
  return database;
};

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-knowledge-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

describe("Project knowledge across a restart", () => {
  it.effect(
    "resumes an open upload, lands it and keeps its receipt and its index",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryDirectory;
          const path = join(directory, "maia.sqlite");
          yield* TestClock.setTime(Date.parse(sessionTestRecordedAt));
          const input: AddInput = { files: [["a.md", "the code is hawthorn"]] };
          const first = openFile(path);
          const before = yield* knowledgeStoreOver(first);
          const preview = yield* before.run(previewAdd(input));
          yield* before.run(confirmAddRequest(input, preview));
          yield* before.run(
            chunkRequest({
              bytes: Buffer.from("the code "),
              offset: 0,
              path: "a.md",
            }),
          );
          first.close();

          const second = openFile(path);
          const resumed = yield* knowledgeStoreOver(second);
          yield* resumed.run(
            chunkRequest({
              bytes: Buffer.from("is hawthorn"),
              offset: 9,
              path: "a.md",
            }),
          );
          const landed = yield* resumed.run(commitRequest());
          expect(landed).toMatchObject({ delivery: "new", revision: "1" });
          second.close();

          const third = openFile(path);
          const reopened = yield* knowledgeStoreOver(third);
          expect(yield* reopened.run(listRequest())).toMatchObject({
            fileCount: 1,
            revision: "1",
            totalBytes: 20,
          });
          expect(yield* reopened.run(commitRequest())).toMatchObject({
            delivery: "duplicate",
            revision: "1",
          });
          expect(
            searchKnowledge(third, PROJECT, { query: "hawthorn" }).result.hits,
          ).toMatchObject([{ path: "a.md" }]);
          third.close();
        }),
      ),
  );
});
