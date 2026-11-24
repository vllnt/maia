import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  PROJECT_KNOWLEDGE_PREVIEW_TTL_MS,
  PROJECT_KNOWLEDGE_UPLOAD_TTL_MS,
} from "../stored/index.js";
import {
  addFiles,
  type AddInput,
  chunkRequest,
  commitRequest,
  confirmAddRequest,
  count,
  failureOf,
  knowledgeEvents,
  listRequest,
  makeKnowledgeTestStore,
  openAdd,
  OPERATOR,
  OTHER_ACTOR,
  OTHER_PROJECT,
  previewAdd,
  PROJECT,
  receiptOf,
  seedFiles,
  sendFile,
  sha256Text,
  storedText,
} from "../testing/store-fixture.js";

const bytesOf = (text: string) => Buffer.from(text, "utf8");

describe("an add that lands", () => {
  it.effect(
    "stores every file, journals one receipt and one event, and clears the upload",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const guide = "the launch code is hawthorn";
        const landed = yield* addFiles(store, {
          files: [
            ["docs/guide.md", guide],
            ["notes.md", "second"],
          ],
        });
        expect(landed).toMatchObject({
          added: 2,
          delivery: "new",
          fileCount: 2,
          method: "project.knowledge.add.commit",
          projectId: PROJECT,
          replaced: 0,
          revision: "1",
          totalBytes: 33,
        });
        expect(storedText(store.database, "docs/guide.md")).toBe(guide);
        expect(storedText(store.database, "notes.md")).toBe("second");
        expect(knowledgeEvents(store.database)).toEqual([
          {
            aggregateId: PROJECT,
            aggregateType: "project-knowledge",
            commandId: "command_add",
            payload: {
              fileCount: 2,
              previousRevision: "0",
              projectId: PROJECT,
              revision: "1",
              totalBytes: 33,
            },
            sequence: 1,
          },
        ]);
        expect(count(store.database, "project_knowledge_uploads")).toBe(0);
        expect(count(store.database, "project_knowledge_upload_chunks")).toBe(
          0,
        );
        expect(count(store.database, "command_receipts")).toBe(1);
      }),
  );

  it.effect("keeps a byte order mark and counts its bytes", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: [["bom.md", "﻿hello"]] });
      expect(storedText(store.database, "bom.md")).toBe("﻿hello");
      expect(yield* store.run(listRequest())).toMatchObject({
        files: [{ bytes: 8, path: "bom.md" }],
      });
    }),
  );

  it.effect("stores an empty file from a manifest entry alone", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: [["empty.md", ""]] });
      expect(storedText(store.database, "empty.md")).toBe("");
    }),
  );

  it.effect("replaces a stored path and counts it as replaced", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: [["a.md", "one"]] });
      const second = yield* addFiles(store, {
        commandId: "command_two",
        expectedRevision: "1",
        files: [["a.md", "two!"]],
      });
      expect(second).toMatchObject({
        added: 0,
        fileCount: 1,
        replaced: 1,
        revision: "2",
        totalBytes: 4,
      });
      expect(storedText(store.database, "a.md")).toBe("two!");
    }),
  );

  it.effect(
    "answers a retried commit with the first receipt and writes nothing twice",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const first = yield* addFiles(store, { files: [["a.md", "one"]] });
        const retry = yield* store.run(commitRequest());
        expect(retry).toMatchObject({ delivery: "duplicate", revision: "1" });
        expect(receiptOf(first)).toBeDefined();
        expect(receiptOf(retry)).toEqual(receiptOf(first));
        expect(knowledgeEvents(store.database)).toHaveLength(1);
        expect(count(store.database, "command_receipts")).toBe(1);
      }),
  );

  it.effect(
    "refuses a retried command ID that names another Project, and changes nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* addFiles(store, { files: [["a.md", "one"]] });
        const failure = yield* failureOf(
          store.run(commitRequest("command_add", OTHER_PROJECT)),
        );
        expect(failure.code).toBe("storage_conflict");
        expect(failure.message).toBe(
          "The command identifier was already used for different input.",
        );
        expect(storedText(store.database, "a.md")).toBe("one");
        expect(count(store.database, "project_knowledge_files")).toBe(1);
        expect(knowledgeEvents(store.database)).toHaveLength(1);
        expect(count(store.database, "command_receipts")).toBe(1);
      }),
  );
});

describe("the caps at preview", () => {
  it.effect(
    "refuses a file over the per-file cap and names the cap before anything is stored",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const failure = yield* failureOf(
          store.run(
            previewAdd({
              manifest: [
                { bytes: 1_048_577, path: "big.md", sha256: sha256Text("x") },
              ],
            }),
          ),
        );
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain(
          "per-file cap of 1048576 bytes (1 MiB)",
        );
        expect(count(store.database, "project_knowledge_uploads")).toBe(0);
      }),
  );

  it.effect("refuses a set over the Project's byte cap", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      seedFiles(
        store.database,
        Array.from({ length: 16 }, (_, index) => ({
          bytes: 1_048_576,
          path: `big${String(index)}.md`,
        })),
      );
      const failure = yield* failureOf(
        store.run(previewAdd({ files: [["one-more.md", "x"]] })),
      );
      expect(failure.code).toBe("frame_invalid");
      expect(failure.message).toContain(
        "per-Project cap of 16777216 bytes (16 MiB)",
      );
    }),
  );

  it.effect(
    "refuses a new file over the file-count cap but accepts a replacement at the cap",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        seedFiles(
          store.database,
          Array.from({ length: 256 }, (_, index) => ({
            bytes: 1,
            path: `f${String(index)}.md`,
          })),
        );
        const failure = yield* failureOf(
          store.run(previewAdd({ files: [["extra.md", "x"]] })),
        );
        expect(failure.message).toContain("cap of 256 files");
        const replacement = yield* store.run(
          previewAdd({ files: [["f0.md", "y"]] }),
        );
        expect(replacement).toMatchObject({ fileCount: 256, replaced: 1 });
      }),
  );

  it.effect("refuses a preview at a stale revision", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const failure = yield* failureOf(
        store.run(
          previewAdd({ expectedRevision: "3", files: [["a.md", "x"]] }),
        ),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect("refuses a preview for a Project that does not exist", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const failure = yield* failureOf(
        store.run(
          previewAdd({ files: [["a.md", "x"]], projectId: "project_missing" }),
        ),
      );
      expect(failure.code).toBe("resource_not_found");
    }),
  );
});

describe("the confirmation", () => {
  it.effect("refuses a proof with a changed character", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const input: AddInput = { files: [["a.md", "x"]] };
      const preview = yield* store.run(previewAdd(input));
      const request = confirmAddRequest(input, preview);
      const proof = request.parameters.proof;
      const forged = `${proof.startsWith("A") ? "B" : "A"}${proof.slice(1)}`;
      const failure = yield* failureOf(
        store.run({
          ...request,
          parameters: { ...request.parameters, proof: forged },
        }),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(count(store.database, "project_knowledge_uploads")).toBe(0);
    }),
  );

  it.effect("refuses a proof once its preview expired", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const input: AddInput = { files: [["a.md", "x"]] };
      const preview = yield* store.run(previewAdd(input));
      yield* TestClock.adjust(PROJECT_KNOWLEDGE_PREVIEW_TTL_MS + 1);
      const failure = yield* failureOf(
        store.run(confirmAddRequest(input, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect("refuses a manifest other than the one previewed", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const preview = yield* store.run(previewAdd({ files: [["a.md", "x"]] }));
      const failure = yield* failureOf(
        store.run(confirmAddRequest({ files: [["a.md", "y"]] }, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect("refuses a proof another actor earned", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const input: AddInput = { files: [["a.md", "x"]] };
      const preview = yield* store.run(previewAdd(input));
      const failure = yield* failureOf(
        store.runAs(OTHER_ACTOR, confirmAddRequest(input, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect("answers a retried confirmation with the upload already open", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const input: AddInput = { files: [["a.md", "x"]] };
      const { confirmed } = yield* openAdd(store, input);
      const preview = yield* store.run(previewAdd(input));
      const again = yield* store.run(confirmAddRequest(input, preview));
      expect(again).toEqual(confirmed);
      expect(count(store.database, "project_knowledge_uploads")).toBe(1);
    }),
  );

  it.effect("refuses a command ID that opened an upload for other files", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "x"]] });
      const other: AddInput = { files: [["b.md", "y"]] };
      const preview = yield* store.run(previewAdd(other));
      const failure = yield* failureOf(
        store.run(confirmAddRequest(other, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(failure.message).toContain("already used for different input");
    }),
  );

  it.effect("refuses a command ID that already landed", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: [["a.md", "x"]] });
      const next: AddInput = { expectedRevision: "1", files: [["b.md", "y"]] };
      const preview = yield* store.run(previewAdd(next));
      const failure = yield* failureOf(
        store.run(confirmAddRequest(next, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(failure.message).toContain("already used");
    }),
  );

  it.effect("refuses a confirmation after the revision moved", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const slow: AddInput = {
        commandId: "command_slow",
        files: [["slow.md", "x"]],
      };
      const preview = yield* store.run(previewAdd(slow));
      yield* addFiles(store, { files: [["fast.md", "y"]] });
      const failure = yield* failureOf(
        store.run(confirmAddRequest(slow, preview)),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );

  it.effect(
    "refuses a confirmation when the set grew over a cap since the preview",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const input: AddInput = { files: [["one-more.md", "x"]] };
        const preview = yield* store.run(previewAdd(input));
        seedFiles(
          store.database,
          Array.from({ length: 16 }, (_, index) => ({
            bytes: 1_048_576,
            path: `big${String(index)}.md`,
          })),
        );
        const failure = yield* failureOf(
          store.run(confirmAddRequest(input, preview)),
        );
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("per-Project cap");
        expect(count(store.database, "project_knowledge_uploads")).toBe(0);
      }),
  );

  it.effect(
    "holds at most four open uploads for a Project and frees a slot when one expires",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* Effect.forEach(["c1", "c2", "c3", "c4"], (commandId) =>
          openAdd(store, { commandId, files: [[`${commandId}.md`, "abcd"]] }),
        );
        yield* store.run(
          chunkRequest({
            bytes: bytesOf("abcd"),
            commandId: "c1",
            offset: 0,
            path: "c1.md",
          }),
        );
        const fifth: AddInput = { commandId: "c5", files: [["c5.md", "abcd"]] };
        const refused = yield* failureOf(openAdd(store, fifth));
        expect(refused.code).toBe("storage_conflict");
        expect(refused.message).toContain("4 open knowledge uploads");
        yield* TestClock.adjust(PROJECT_KNOWLEDGE_UPLOAD_TTL_MS + 1);
        yield* openAdd(store, fifth);
        expect(count(store.database, "project_knowledge_uploads")).toBe(1);
        expect(count(store.database, "project_knowledge_upload_chunks")).toBe(
          0,
        );
      }),
  );

  it.effect("counts the open uploads of each Project apart", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* Effect.forEach(["c1", "c2", "c3", "c4"], (commandId) =>
        openAdd(store, { commandId, files: [["a.md", "abcd"]] }),
      );
      const opened = yield* openAdd(store, {
        commandId: "c5",
        files: [["a.md", "abcd"]],
        projectId: OTHER_PROJECT,
      });
      expect(opened.confirmed).toMatchObject({ projectId: OTHER_PROJECT });
    }),
  );
});

describe("the chunks", () => {
  it.effect(
    "refuses a chunk whose bytes do not match its digest and stores nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "abcd"]] });
        const failure = yield* failureOf(
          store.run(
            chunkRequest({
              bytes: bytesOf("abcd"),
              offset: 0,
              path: "a.md",
              sha256: sha256Text("other"),
            }),
          ),
        );
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("does not match its digest");
        expect(count(store.database, "project_knowledge_upload_chunks")).toBe(
          0,
        );
      }),
  );

  it.effect(
    "refuses base64 that is not the one encoding of its bytes and stores nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "A"]] });
        const failure = yield* failureOf(
          store.run(
            chunkRequest({
              bytes: bytesOf("A"),
              data: "QR==",
              offset: 0,
              path: "a.md",
            }),
          ),
        );
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("base64");
        expect(count(store.database, "project_knowledge_upload_chunks")).toBe(
          0,
        );
      }),
  );

  it.effect(
    "refuses a chunk that leaves a gap and names the offset the file expects",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "abcdefgh"]] });
        const failure = yield* failureOf(
          store.run(
            chunkRequest({ bytes: bytesOf("efgh"), offset: 4, path: "a.md" }),
          ),
        );
        expect(failure.code).toBe("storage_conflict");
        expect(failure.message).toContain("starts at offset 0");
      }),
  );

  it.effect("refuses a chunk that overlaps stored bytes", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abcdefgh"]] });
      yield* store.run(
        chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "a.md" }),
      );
      const failure = yield* failureOf(
        store.run(
          chunkRequest({ bytes: bytesOf("cdef"), offset: 2, path: "a.md" }),
        ),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(failure.message).toContain("starts at offset 4");
    }),
  );

  it.effect("acknowledges a repeated chunk and stores it once", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abcd"]] });
      const request = chunkRequest({
        bytes: bytesOf("abcd"),
        offset: 0,
        path: "a.md",
      });
      const first = yield* store.run(request);
      expect(yield* store.run(request)).toEqual(first);
      expect(count(store.database, "project_knowledge_upload_chunks")).toBe(1);
    }),
  );

  it.effect("refuses a different chunk at an offset that holds one", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abcd"]] });
      yield* store.run(
        chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "a.md" }),
      );
      const failure = yield* failureOf(
        store.run(
          chunkRequest({ bytes: bytesOf("wxyz"), offset: 0, path: "a.md" }),
        ),
      );
      expect(failure.code).toBe("storage_conflict");
      expect(failure.message).toContain("differs from the one stored");
    }),
  );

  it.effect("refuses a chunk that runs past the declared size", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abc"]] });
      const failure = yield* failureOf(
        store.run(
          chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "a.md" }),
        ),
      );
      expect(failure.code).toBe("frame_invalid");
      expect(failure.message).toContain("runs past the 3 bytes declared");
    }),
  );

  it.effect("refuses a chunk over the chunk cap", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      const manifest = [
        { bytes: 600_000, path: "a.md", sha256: sha256Text("x") },
      ];
      yield* openAdd(store, { manifest });
      const failure = yield* failureOf(
        store.run(
          chunkRequest({
            bytes: Buffer.alloc(524_289, 97),
            offset: 0,
            path: "a.md",
          }),
        ),
      );
      expect(failure.code).toBe("frame_invalid");
      expect(count(store.database, "project_knowledge_upload_chunks")).toBe(0);
    }),
  );

  it.effect("refuses a path outside the manifest", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abcd"]] });
      const failure = yield* failureOf(
        store.run(
          chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "b.md" }),
        ),
      );
      expect(failure.code).toBe("frame_invalid");
      expect(failure.message).toContain("not in this upload's manifest");
    }),
  );

  it.effect(
    "keeps an upload from another actor, another Project or no command out of reach",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "abcd"]] });
        const chunk = chunkRequest({
          bytes: bytesOf("abcd"),
          offset: 0,
          path: "a.md",
        });
        const byOther = yield* failureOf(store.runAs(OTHER_ACTOR, chunk));
        const inOther = yield* failureOf(
          store.run(
            chunkRequest({
              bytes: bytesOf("abcd"),
              offset: 0,
              path: "a.md",
              projectId: OTHER_PROJECT,
            }),
          ),
        );
        const unknown = yield* failureOf(
          store.run(
            chunkRequest({
              bytes: bytesOf("abcd"),
              commandId: "command_none",
              offset: 0,
              path: "a.md",
            }),
          ),
        );
        expect([byOther.code, inOther.code, unknown.code]).toEqual([
          "resource_not_found",
          "resource_not_found",
          "resource_not_found",
        ]);
      }),
  );

  it.effect("refuses a chunk after the upload expired", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "abcd"]] });
      yield* TestClock.adjust(PROJECT_KNOWLEDGE_UPLOAD_TTL_MS + 1);
      const failure = yield* failureOf(
        store.run(
          chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "a.md" }),
        ),
      );
      expect(failure.code).toBe("storage_conflict");
    }),
  );
});

describe("the commit", () => {
  it.effect(
    "leaves nothing visible when a file received fewer bytes than declared",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "abcdefgh"]] });
        yield* store.run(
          chunkRequest({ bytes: bytesOf("abcd"), offset: 0, path: "a.md" }),
        );
        const failure = yield* failureOf(store.run(commitRequest()));
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("received 4 of its 8 bytes");
        expect(count(store.database, "project_knowledge_files")).toBe(0);
        expect(knowledgeEvents(store.database)).toHaveLength(0);
        expect(count(store.database, "project_knowledge_uploads")).toBe(1);
      }),
  );

  it.effect(
    "leaves nothing visible when the whole file does not match its digest",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const manifest = [
          { bytes: 4, path: "a.md", sha256: sha256Text("abcd") },
        ];
        yield* openAdd(store, { manifest });
        yield* sendFile(store, { bytes: bytesOf("wxyz"), path: "a.md" });
        const failure = yield* failureOf(store.run(commitRequest()));
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("does not match its digest");
        expect(count(store.database, "project_knowledge_files")).toBe(0);
      }),
  );

  it.effect(
    "leaves nothing visible when a later file of the upload is not whole",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, {
          files: [
            ["a.md", "abcd"],
            ["b.md", "efgh"],
          ],
        });
        yield* sendFile(store, { bytes: bytesOf("abcd"), path: "a.md" });
        yield* failureOf(store.run(commitRequest()));
        expect(count(store.database, "project_knowledge_files")).toBe(0);
      }),
  );

  it.effect(
    "leaves nothing visible when a file holds bytes that are not UTF-8",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        const bytes = Buffer.from([255, 254, 253]);
        yield* openAdd(store, {
          manifest: [{ bytes: 3, path: "a.bin", sha256: sha256Text(bytes) }],
        });
        yield* sendFile(store, { bytes, path: "a.bin" });
        const failure = yield* failureOf(store.run(commitRequest()));
        expect(failure.message).toContain("is not valid UTF-8 text");
        expect(count(store.database, "project_knowledge_files")).toBe(0);
      }),
  );

  it.effect("leaves nothing visible when a file holds a NUL byte", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* openAdd(store, { files: [["a.md", "ab\u0000cd"]] });
      yield* sendFile(store, { bytes: bytesOf("ab\u0000cd"), path: "a.md" });
      const failure = yield* failureOf(store.run(commitRequest()));
      expect(failure.message).toContain("holds a NUL byte");
      expect(count(store.database, "project_knowledge_files")).toBe(0);
    }),
  );

  it.effect(
    "refuses a commit after the revision moved and keeps the upload",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, {
          commandId: "command_slow",
          files: [["slow.md", "abcd"]],
        });
        yield* sendFile(store, {
          bytes: bytesOf("abcd"),
          commandId: "command_slow",
          path: "slow.md",
        });
        yield* addFiles(store, { files: [["fast.md", "y"]] });
        const failure = yield* failureOf(
          store.run(commitRequest("command_slow")),
        );
        expect(failure.code).toBe("storage_conflict");
        expect(failure.message).toBe(
          "The Project's knowledge files changed since the expected revision.",
        );
        expect(storedText(store.database, "slow.md")).toBeUndefined();
        expect(count(store.database, "project_knowledge_uploads")).toBe(1);
      }),
  );

  it.effect(
    "refuses a commit when the set grew over a cap after the upload opened",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["one-more.md", "x"]] });
        yield* sendFile(store, { bytes: bytesOf("x"), path: "one-more.md" });
        seedFiles(
          store.database,
          Array.from({ length: 16 }, (_, index) => ({
            bytes: 1_048_576,
            path: `big${String(index)}.md`,
          })),
        );
        const failure = yield* failureOf(store.run(commitRequest()));
        expect(failure.code).toBe("frame_invalid");
        expect(failure.message).toContain("per-Project cap");
        expect(storedText(store.database, "one-more.md")).toBeUndefined();
      }),
  );

  it.effect(
    "keeps another actor and another Project from committing an upload",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* openAdd(store, { files: [["a.md", "abcd"]] });
        yield* sendFile(store, { bytes: bytesOf("abcd"), path: "a.md" });
        const byOther = yield* failureOf(
          store.runAs(OTHER_ACTOR, commitRequest()),
        );
        const inOther = yield* failureOf(
          store.run(commitRequest("command_add", OTHER_PROJECT)),
        );
        expect([byOther.code, inOther.code]).toEqual([
          "resource_not_found",
          "resource_not_found",
        ]);
        expect(count(store.database, "project_knowledge_files")).toBe(0);
      }),
  );

  it.effect("lists what landed with sizes and digests but no text", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: [["a.md", "abcd"]] });
      const listed = yield* store.run(listRequest());
      expect(listed).toMatchObject({
        fileCount: 1,
        files: [{ bytes: 4, path: "a.md", sha256: sha256Text("abcd") }],
        inContext: true,
        revision: "1",
        totalBytes: 4,
      });
      expect(JSON.stringify(listed)).not.toContain('abcd"');
      expect(OPERATOR).toBe("actor_local_user");
    }),
  );
});
