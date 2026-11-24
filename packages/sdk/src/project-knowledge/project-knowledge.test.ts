import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T12:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const confirmation = {
  inputDigest: `sha256:${"c".repeat(64)}`,
  proof: "q".repeat(43),
  validUntil: "2026-10-02T12:00:30.000Z",
} as const;
const file = { bytes: 12, path: "notes/plan.md", sha256: digest } as const;
const addInput = {
  commandId: "command_01",
  expectedRevision: "0",
  files: [file],
  projectId: "project_01",
} as const;
const removeInput = {
  commandId: "command_01",
  expectedRevision: "0",
  paths: ["notes/plan.md"],
  projectId: "project_01",
} as const;
const after = { fileCount: 1, totalBytes: 12 } as const;
const receiptFor = (method: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "project_01", type: "project-knowledge" },
    updatedAt: at,
  }) as const;
const changeResult = (method: string) =>
  ({
    ...after,
    actorId: "actor_local_user",
    commandId: "command_01",
    delivery: "new",
    expectedRevision: "0",
    method,
    projectId: "project_01",
    receipt: receiptFor(method),
    revision: "1",
  }) as const;

const listResult = {
  ...after,
  files: [{ ...file, updatedAt: at }],
  inContext: true,
  method: "project.knowledge.list",
  projectId: "project_01",
  revision: "1",
} as const;
const searchResult = {
  hits: [{ path: "notes/plan.md", snippet: "the launch code is blue" }],
  method: "project.knowledge.search",
  projectId: "project_01",
  revision: "1",
} as const;
const addPreviewResult = {
  ...addInput,
  ...after,
  ...confirmation,
  actorId: "actor_local_user",
  method: "project.knowledge.add.preview",
  replaced: 0,
} as const;
const addConfirmInput = { ...addInput, ...confirmation } as const;
const addConfirmResult = {
  actorId: "actor_local_user",
  commandId: "command_01",
  expectedRevision: "0",
  inputDigest: confirmation.inputDigest,
  method: "project.knowledge.add.confirm",
  projectId: "project_01",
  uploadExpiresAt: "2026-10-02T12:10:00.000Z",
} as const;
const chunkInput = {
  commandId: "command_01",
  data: "QUJDRA==",
  offset: 4,
  path: "notes/plan.md",
  projectId: "project_01",
  sha256: digest,
} as const;
const chunkResult = {
  bytes: 4,
  commandId: "command_01",
  method: "project.knowledge.add.chunk",
  offset: 4,
  path: "notes/plan.md",
} as const;
const commitInput = {
  commandId: "command_01",
  projectId: "project_01",
} as const;
const commitResult = {
  ...changeResult("project.knowledge.add.commit"),
  added: 1,
  replaced: 0,
} as const;
const removePreviewResult = {
  ...removeInput,
  ...after,
  ...confirmation,
  actorId: "actor_local_user",
  method: "project.knowledge.remove.preview",
} as const;
const removeConfirmInput = { ...removeInput, ...confirmation } as const;
const removeConfirmResult = {
  ...changeResult("project.knowledge.remove.confirm"),
  inputDigest: confirmation.inputDigest,
  removed: 1,
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const failsWith = (code: string) => (error: unknown) =>
  error instanceof MaiaClientError && error.code === code;

const second = { ...file, path: "notes/two.md" };
const droppedFile = () =>
  clientFor(addPreviewResult).previewProjectKnowledgeAdd(
    { ...addInput, files: [file, second] },
    options,
  );
const droppedPath = () =>
  clientFor(removePreviewResult).previewProjectKnowledgeRemove(
    { ...removeInput, paths: ["notes/plan.md", "notes/two.md"] },
    options,
  );

void test("Project knowledge SDK maps all eight operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listResult, seen).listProjectKnowledge(
      { projectId: "project_01" },
      options,
    ),
    listResult,
  );
  assert.deepEqual(
    await clientFor(searchResult, seen).searchProjectKnowledge(
      { limit: 3, query: "launch code" },
      options,
    ),
    searchResult,
  );
  assert.deepEqual(
    await clientFor(addPreviewResult, seen).previewProjectKnowledgeAdd(
      addInput,
      options,
    ),
    addPreviewResult,
  );
  assert.deepEqual(
    await clientFor(addConfirmResult, seen).confirmProjectKnowledgeAdd(
      addConfirmInput,
      options,
    ),
    addConfirmResult,
  );
  assert.deepEqual(
    await clientFor(chunkResult, seen).sendProjectKnowledgeChunk(
      chunkInput,
      options,
    ),
    chunkResult,
  );
  assert.deepEqual(
    await clientFor(commitResult, seen).commitProjectKnowledgeAdd(
      commitInput,
      options,
    ),
    commitResult,
  );
  assert.deepEqual(
    await clientFor(removePreviewResult, seen).previewProjectKnowledgeRemove(
      removeInput,
      options,
    ),
    removePreviewResult,
  );
  assert.deepEqual(
    await clientFor(removeConfirmResult, seen).confirmProjectKnowledgeRemove(
      removeConfirmInput,
      options,
    ),
    removeConfirmResult,
  );
  assert.deepEqual(seen, [
    {
      method: "project.knowledge.list",
      parameters: { projectId: "project_01" },
    },
    {
      method: "project.knowledge.search",
      parameters: { limit: 3, query: "launch code" },
    },
    { method: "project.knowledge.add.preview", parameters: addInput },
    { method: "project.knowledge.add.confirm", parameters: addConfirmInput },
    { method: "project.knowledge.add.chunk", parameters: chunkInput },
    { method: "project.knowledge.add.commit", parameters: commitInput },
    { method: "project.knowledge.remove.preview", parameters: removeInput },
    {
      method: "project.knowledge.remove.confirm",
      parameters: removeConfirmInput,
    },
  ]);
});

void test("a read or preview whose echo differs from the request is an invalid response", async () => {
  const cases = [
    () =>
      clientFor(listResult).listProjectKnowledge(
        { projectId: "project_02" },
        options,
      ),
    () =>
      clientFor(searchResult).searchProjectKnowledge(
        { projectId: "project_02", query: "launch code" },
        options,
      ),
    () =>
      clientFor({
        ...searchResult,
        hits: [searchResult.hits[0], searchResult.hits[0]],
      }).searchProjectKnowledge({ limit: 1, query: "launch code" }, options),
    () =>
      clientFor({
        ...addPreviewResult,
        commandId: "command_02",
      }).previewProjectKnowledgeAdd(addInput, options),
    () =>
      clientFor({
        ...addPreviewResult,
        expectedRevision: "1",
      }).previewProjectKnowledgeAdd(addInput, options),
    () =>
      clientFor({
        ...addPreviewResult,
        files: [{ ...file, path: "notes/other.md" }],
      }).previewProjectKnowledgeAdd(addInput, options),
    () =>
      clientFor({
        ...addPreviewResult,
        files: [{ ...file, sha256: `sha256:${"b".repeat(64)}` }],
      }).previewProjectKnowledgeAdd(addInput, options),
    () =>
      clientFor({
        ...addPreviewResult,
        files: [...addPreviewResult.files, { ...file, path: "extra.md" }],
      }).previewProjectKnowledgeAdd(addInput, options),
    () =>
      clientFor({
        ...removePreviewResult,
        paths: ["notes/other.md"],
      }).previewProjectKnowledgeRemove(removeInput, options),
    () =>
      clientFor({
        ...removePreviewResult,
        projectId: "project_02",
      }).previewProjectKnowledgeRemove(removeInput, options),
  ];
  await Promise.all(
    [...cases, droppedFile, droppedPath].map((run) =>
      assert.rejects(run(), failsWith("invalid_response")),
    ),
  );
});

void test("a chunk acknowledgement that names other bytes is an invalid response", async () => {
  const patches = [
    { bytes: 5 },
    { offset: 0 },
    { path: "notes/other.md" },
    { commandId: "command_02" },
  ];
  await Promise.all(
    patches.map((patch) =>
      assert.rejects(
        clientFor({ ...chunkResult, ...patch }).sendProjectKnowledgeChunk(
          chunkInput,
          options,
        ),
        failsWith("invalid_response"),
      ),
    ),
  );
  assert.deepEqual(
    await clientFor({ ...chunkResult, bytes: 8 }).sendProjectKnowledgeChunk(
      { ...chunkInput, data: "QUJDREVGR0g=" },
      options,
    ),
    { ...chunkResult, bytes: 8 },
  );
  assert.deepEqual(
    await clientFor({ ...chunkResult, bytes: 3 }).sendProjectKnowledgeChunk(
      { ...chunkInput, data: "QUJD" },
      options,
    ),
    { ...chunkResult, bytes: 3 },
  );
  await assert.rejects(
    clientFor({ ...chunkResult, bytes: 4 }).sendProjectKnowledgeChunk(
      { ...chunkInput, data: "QUJD" },
      options,
    ),
    failsWith("invalid_response"),
  );
});

void test("a confirmation or commit whose echo differs from the request has an unknown outcome", async () => {
  const cases = [
    () =>
      clientFor({
        ...addConfirmResult,
        inputDigest: digest,
      }).confirmProjectKnowledgeAdd(addConfirmInput, options),
    () =>
      clientFor({
        ...addConfirmResult,
        projectId: "project_02",
      }).confirmProjectKnowledgeAdd(addConfirmInput, options),
    () =>
      clientFor({
        ...commitResult,
        commandId: "command_02",
        receipt: { ...commitResult.receipt, commandId: "command_02" },
      }).commitProjectKnowledgeAdd(commitInput, options),
    () =>
      clientFor({
        ...commitResult,
        projectId: "project_02",
        receipt: {
          ...commitResult.receipt,
          target: { id: "project_02", type: "project-knowledge" },
        },
      }).commitProjectKnowledgeAdd(commitInput, options),
    () =>
      clientFor({
        ...removeConfirmResult,
        inputDigest: digest,
      }).confirmProjectKnowledgeRemove(removeConfirmInput, options),
    () =>
      clientFor({
        ...removeConfirmResult,
        removed: 2,
      }).confirmProjectKnowledgeRemove(removeConfirmInput, options),
    () =>
      clientFor({
        ...removeConfirmResult,
        expectedRevision: "1",
        receipt: { ...removeConfirmResult.receipt, aggregateRevision: "2" },
        revision: "2",
      }).confirmProjectKnowledgeRemove(removeConfirmInput, options),
  ];
  await Promise.all(
    cases.map((run) => assert.rejects(run(), failsWith("outcome_unknown"))),
  );
});

void test("a result that is not a Project knowledge result is rejected before it reaches the caller", async () => {
  await assert.rejects(
    clientFor({ ...listResult, files: [{ ...file }] }).listProjectKnowledge(
      { projectId: "project_01" },
      options,
    ),
    failsWith("invalid_response"),
  );
  await assert.rejects(
    clientFor({ ...searchResult, rootPath: "/tmp" }).searchProjectKnowledge(
      { query: "launch code" },
      options,
    ),
    failsWith("invalid_response"),
  );
});
