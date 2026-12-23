import { describe, expect, it } from "vitest";

import {
  agentExposureOf,
  MAIA_FEATURE_OPERATIONS,
} from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  receiptListParametersSchema,
} from "../../local-node/index.js";
import {
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
} from "../index.js";

import {
  projectKnowledgeAddChunkParametersSchema,
  projectKnowledgeAddChunkResultSchema,
  projectKnowledgeAddCommitParametersSchema,
  projectKnowledgeAddCommitResultSchema,
  projectKnowledgeAddConfirmParametersSchema,
  projectKnowledgeAddConfirmResultSchema,
  projectKnowledgeAddPreviewParametersSchema,
  projectKnowledgeAddPreviewResultSchema,
  projectKnowledgeChangedSchema,
  projectKnowledgeListParametersSchema,
  projectKnowledgeListResultSchema,
  projectKnowledgeRemoveConfirmParametersSchema,
  projectKnowledgeRemoveConfirmResultSchema,
  projectKnowledgeRemovePreviewParametersSchema,
  projectKnowledgeRemovePreviewResultSchema,
  projectKnowledgeSearchParametersSchema,
  projectKnowledgeSearchResultSchema,
} from "./contract.js";

const recordedAt = "2026-08-09T20:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const proof = "A".repeat(43);
const file = { bytes: 12, path: "notes/plan.md", sha256: digest };
const confirmation = { inputDigest: digest, proof, validUntil: recordedAt };
const addChange = {
  commandId: "command_01",
  expectedRevision: "0",
  files: [file],
  projectId: "project_01",
};
const removeChange = {
  commandId: "command_01",
  expectedRevision: "0",
  paths: ["notes/plan.md"],
  projectId: "project_01",
};
const after = { fileCount: 1, totalBytes: 12 };

const receiptFor = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: recordedAt,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "project_01", type: "project-knowledge" },
  updatedAt: recordedAt,
});
const changeResult = (method: string) => ({
  ...after,
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "0",
  method,
  projectId: "project_01",
  receipt: receiptFor(method),
  revision: "1",
});

const addPreview = {
  ...addChange,
  ...after,
  ...confirmation,
  actorId: "actor_local_user",
  method: "project.knowledge.add.preview",
  replaced: 0,
};
const addConfirm = {
  actorId: "actor_local_user",
  commandId: "command_01",
  expectedRevision: "0",
  inputDigest: digest,
  method: "project.knowledge.add.confirm",
  projectId: "project_01",
  uploadExpiresAt: recordedAt,
};
const chunk = {
  commandId: "command_01",
  data: "AAAA",
  offset: 0,
  path: "notes/plan.md",
  projectId: "project_01",
  sha256: digest,
};
const chunkResult = {
  bytes: 3,
  commandId: "command_01",
  method: "project.knowledge.add.chunk",
  offset: 0,
  path: "notes/plan.md",
};
const addCommit = {
  ...changeResult("project.knowledge.add.commit"),
  added: 1,
  replaced: 0,
};
const removePreview = {
  ...removeChange,
  ...after,
  ...confirmation,
  actorId: "actor_local_user",
  method: "project.knowledge.remove.preview",
};
const removeConfirm = {
  ...changeResult("project.knowledge.remove.confirm"),
  inputDigest: digest,
  removed: 1,
};
const listResult = {
  ...after,
  files: [{ ...file, updatedAt: recordedAt }],
  inContext: true,
  method: "project.knowledge.list",
  projectId: "project_01",
  revision: "1",
};
const searchResult = {
  hits: [{ path: "notes/plan.md", snippet: "the launch code is blue" }],
  method: "project.knowledge.search",
  projectId: "project_01",
  revision: "1",
};

const manifestOf = (count: number) =>
  Array.from({ length: count }, (_unused, index) => ({
    ...file,
    path: `notes/file-${String(index)}.md`,
  }));

const operations = [
  {
    inputSchema: projectKnowledgeListParametersSchema,
    method: "project.knowledge.list",
    outputSchema: projectKnowledgeListResultSchema,
    parameters: { projectId: "project_01" },
    result: listResult,
  },
  {
    inputSchema: projectKnowledgeAddPreviewParametersSchema,
    method: "project.knowledge.add.preview",
    outputSchema: projectKnowledgeAddPreviewResultSchema,
    parameters: addChange,
    result: addPreview,
  },
  {
    inputSchema: projectKnowledgeAddConfirmParametersSchema,
    method: "project.knowledge.add.confirm",
    outputSchema: projectKnowledgeAddConfirmResultSchema,
    parameters: { ...addChange, ...confirmation },
    result: addConfirm,
  },
  {
    inputSchema: projectKnowledgeAddChunkParametersSchema,
    method: "project.knowledge.add.chunk",
    outputSchema: projectKnowledgeAddChunkResultSchema,
    parameters: chunk,
    result: chunkResult,
  },
  {
    inputSchema: projectKnowledgeAddCommitParametersSchema,
    method: "project.knowledge.add.commit",
    outputSchema: projectKnowledgeAddCommitResultSchema,
    parameters: { commandId: "command_01", projectId: "project_01" },
    result: addCommit,
  },
  {
    inputSchema: projectKnowledgeRemovePreviewParametersSchema,
    method: "project.knowledge.remove.preview",
    outputSchema: projectKnowledgeRemovePreviewResultSchema,
    parameters: removeChange,
    result: removePreview,
  },
  {
    inputSchema: projectKnowledgeRemoveConfirmParametersSchema,
    method: "project.knowledge.remove.confirm",
    outputSchema: projectKnowledgeRemoveConfirmResultSchema,
    parameters: { ...removeChange, ...confirmation },
    result: removeConfirm,
  },
  {
    inputSchema: projectKnowledgeSearchParametersSchema,
    method: "project.knowledge.search",
    outputSchema: projectKnowledgeSearchResultSchema,
    parameters: { query: "launch code" },
    result: searchResult,
  },
] as const;

const withPath = (path: string) =>
  projectKnowledgeAddPreviewParametersSchema.safeParse({
    ...addChange,
    files: [{ ...file, path }],
  }).success;
const previewAccepts = (files: readonly unknown[]) =>
  projectKnowledgeAddPreviewParametersSchema.safeParse({
    ...addChange,
    files,
  }).success;
const removeAccepts = (paths: readonly string[]) =>
  projectKnowledgeRemovePreviewParametersSchema.safeParse({
    ...removeChange,
    paths,
  }).success;
const withData = (data: string) =>
  projectKnowledgeAddChunkParametersSchema.safeParse({ ...chunk, data })
    .success;
const hit = (snippet: string) => ({ path: "notes/plan.md", snippet });
const withHits = (hits: readonly unknown[]) =>
  projectKnowledgeSearchResultSchema.safeParse({ ...searchResult, hits })
    .success;
const searchAccepts = (parameters: Record<string, unknown>) =>
  projectKnowledgeSearchParametersSchema.safeParse(parameters).success;

describe("project knowledge contract", () => {
  it.each(operations)(
    "carries $method through the request and result unions and refuses an extra property",
    ({ inputSchema, method, outputSchema, parameters, result }) => {
      expect(inputSchema.parse(parameters)).toEqual(parameters);
      expect(outputSchema.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(
        inputSchema.safeParse({ ...parameters, actorId: "forged" }).success,
      ).toBe(false);
      expect(
        outputSchema.safeParse({ ...result, rootPath: "/tmp" }).success,
      ).toBe(false);
    },
  );

  it("keeps every operation off the human and agent surfaces it does not belong to, and files receipts only for the two that write one", () => {
    operations.forEach(({ method }) => {
      expect(agentExposureOf(method).access).toBe(
        method === "project.knowledge.list" ||
          method === "project.knowledge.search"
          ? "unsupported"
          : "human-only",
      );
      expect(
        receiptListParametersSchema.safeParse({ limit: 1, method }).success,
      ).toBe(
        method === "project.knowledge.add.commit" ||
          method === "project.knowledge.remove.confirm",
      );
    });
  });

  it("reaches the CLI and a paired operator, its list and remove the reviewed Desktop renderer, and the search only a Session's own credential", () => {
    const knowledge = MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
      method.startsWith("project.knowledge."),
    );
    expect(knowledge.map(({ method }) => method).toSorted()).toEqual(
      operations.map(({ method }) => method).toSorted(),
    );
    knowledge.forEach(({ method, projections }) => {
      const search = method === "project.knowledge.search";
      expect([method, projections.cli, projections.paired]).toEqual([
        method,
        !search,
        !search,
      ]);
      expect([
        method,
        projections.coordinator,
        projections.desktop,
        projections.mobile,
        projections.voice,
      ]).toEqual([
        method,
        false,
        method === "project.knowledge.list" ||
        method === "project.knowledge.remove.preview" ||
        method === "project.knowledge.remove.confirm"
          ? "reviewed-renderer-local-node"
          : false,
        false,
        false,
      ]);
    });
  });

  it("accepts a plain relative path and refuses one that could leave the Project's set", () => {
    ["a.md", "notes/plan.md", "docs/日本語.md", "x".repeat(256)].forEach(
      (path) => {
        expect([path, withPath(path)]).toEqual([path, true]);
      },
    );
    [
      "",
      "/etc/passwd",
      "a//b",
      "a/",
      "./a",
      "a/./b",
      "../a",
      "a/../b",
      "a\\b",
      "a\u0000b",
      "a\nb",
      "a\u007Fb",
      "a\u0085b",
      "x".repeat(257),
      "é".repeat(129),
    ].forEach((path) => {
      expect([path, withPath(path)]).toEqual([path, false]);
    });
    expect(withPath("é".repeat(128))).toBe(true);
  });

  it("bounds the manifest, requires unique paths and a well-formed digest, and takes no negative or fractional size", () => {
    expect(previewAccepts(manifestOf(1))).toBe(true);
    expect(previewAccepts(manifestOf(MAX_PROJECT_KNOWLEDGE_FILES * 4))).toBe(
      true,
    );
    expect(previewAccepts([])).toBe(false);
    expect(
      previewAccepts(manifestOf(MAX_PROJECT_KNOWLEDGE_FILES * 4 + 1)),
    ).toBe(false);
    expect(previewAccepts([file, file])).toBe(false);
    expect(previewAccepts([{ ...file, sha256: "sha256:abc" }])).toBe(false);
    expect(previewAccepts([{ ...file, sha256: digest.toUpperCase() }])).toBe(
      false,
    );
    expect(previewAccepts([{ ...file, bytes: -1 }])).toBe(false);
    expect(previewAccepts([{ ...file, bytes: 1.5 }])).toBe(false);
    expect(previewAccepts([{ ...file, mode: "0777" }])).toBe(false);
    expect(removeAccepts(["a.md", "b.md"])).toBe(true);
    expect(removeAccepts([])).toBe(false);
    expect(removeAccepts(["a.md", "a.md"])).toBe(false);
    expect(removeAccepts(["../a.md"])).toBe(false);
  });

  it("binds a confirmation to a proof of the exact shape the Node seals", () => {
    const confirm = (patch: Record<string, unknown>) =>
      projectKnowledgeAddConfirmParametersSchema.safeParse({
        ...addChange,
        ...confirmation,
        ...patch,
      }).success;
    expect(confirm({})).toBe(true);
    expect(confirm({ proof: "A".repeat(42) })).toBe(false);
    expect(confirm({ proof: `${"A".repeat(42)}=` })).toBe(false);
    expect(confirm({ inputDigest: "sha256:" })).toBe(false);
    expect(confirm({ validUntil: "tomorrow" })).toBe(false);
    expect(
      projectKnowledgeAddConfirmParametersSchema.safeParse(addChange).success,
    ).toBe(false);
  });

  it("takes a chunk of padded base64 within the chunk size, and nothing else", () => {
    const largestBase64 = Math.ceil(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES / 3) * 4;
    expect(withData("AAAA")).toBe(true);
    expect(withData("QQ==")).toBe(true);
    expect(withData("A".repeat(largestBase64))).toBe(true);
    expect(withData("A".repeat(largestBase64 + 4))).toBe(false);
    expect(withData("AAA")).toBe(false);
    expect(withData("AA*A")).toBe(false);
    expect(withData("AAAA\n")).toBe(false);
    expect(withData("AA=A")).toBe(false);
    expect(withData("QQ===")).toBe(false);
    [{ offset: -1 }, { offset: 1.5 }, { sha256: "sha256:00" }].forEach(
      (patch) => {
        expect(
          projectKnowledgeAddChunkParametersSchema.safeParse({
            ...chunk,
            ...patch,
          }).success,
        ).toBe(false);
      },
    );
  });

  it("ties a committed change to its Project, its method and the next revision", () => {
    const outcomes = [
      [
        projectKnowledgeAddCommitResultSchema,
        addCommit,
        "project.knowledge.add.commit",
      ],
      [
        projectKnowledgeRemoveConfirmResultSchema,
        removeConfirm,
        "project.knowledge.remove.confirm",
      ],
    ] as const;
    outcomes.forEach(([schema, result, method]) => {
      const withReceipt = (patch: Record<string, unknown>) =>
        schema.safeParse({
          ...result,
          receipt: { ...result.receipt, ...patch },
        }).success;
      expect(withReceipt({})).toBe(true);
      expect(
        schema.safeParse({ ...result, delivery: "duplicate" }).success,
      ).toBe(true);
      [
        { actorId: "other" },
        { commandId: "command_other" },
        { method: "project.register" },
        { method: method.replace("project.", "workspace.") },
        { target: { id: "project_02", type: "project-knowledge" } },
        { target: { id: "project_01", type: "project" } },
        { aggregateRevision: "2" },
        { state: "failed" },
      ].forEach((patch) => {
        expect([patch, withReceipt(patch)]).toEqual([patch, false]);
      });
      [
        { revision: "2" },
        { expectedRevision: "1" },
        { expectedRevision: "0", revision: "0" },
        { projectId: "project_02" },
        { delivery: "retried" },
      ].forEach((patch) => {
        expect([
          patch,
          schema.safeParse({ ...result, ...patch }).success,
        ]).toEqual([patch, false]);
      });
    });
  });

  it("answers a search with at most the hit cap and snippets cut by bytes, not characters", () => {
    expect(withHits([])).toBe(true);
    expect(
      withHits(
        Array.from({ length: MAX_PROJECT_KNOWLEDGE_SEARCH_HITS }, () =>
          hit("x"),
        ),
      ),
    ).toBe(true);
    expect(
      withHits(
        Array.from({ length: MAX_PROJECT_KNOWLEDGE_SEARCH_HITS + 1 }, () =>
          hit("x"),
        ),
      ),
    ).toBe(false);
    expect(
      withHits([hit("x".repeat(MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES))]),
    ).toBe(true);
    expect(
      withHits([hit("x".repeat(MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES + 1))]),
    ).toBe(false);
    expect(
      withHits([hit("é".repeat(MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES / 2))]),
    ).toBe(true);
    expect(
      withHits([hit("é".repeat(MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES / 2 + 1))]),
    ).toBe(false);
    expect(withHits([{ path: "../secret", snippet: "x" }])).toBe(false);
    expect(withHits([{ ...hit("x"), score: 1 }])).toBe(false);
  });

  it("limits a search query and its hit count, and never lets a caller choose the Project through it", () => {
    expect(searchAccepts({ query: "abc" })).toBe(true);
    expect(searchAccepts({ limit: 1, query: "abc" })).toBe(true);
    expect(
      searchAccepts({ limit: MAX_PROJECT_KNOWLEDGE_SEARCH_HITS, query: "abc" }),
    ).toBe(true);
    expect(searchAccepts({ projectId: "project_01", query: "abc" })).toBe(true);
    expect(searchAccepts({ query: "x".repeat(256) })).toBe(true);
    expect(searchAccepts({ query: "x".repeat(257) })).toBe(false);
    expect(searchAccepts({ limit: 0, query: "abc" })).toBe(false);
    expect(
      searchAccepts({
        limit: MAX_PROJECT_KNOWLEDGE_SEARCH_HITS + 1,
        query: "abc",
      }),
    ).toBe(false);
    expect(searchAccepts({ limit: 1.5, query: "abc" })).toBe(false);
    expect(searchAccepts({})).toBe(false);
    expect(searchAccepts({ query: "abc", workspaceId: "workspace_01" })).toBe(
      false,
    );
  });

  it("lists at most the file cap and reports whether the set rides in each turn", () => {
    const list = (files: readonly unknown[]) =>
      projectKnowledgeListResultSchema.safeParse({ ...listResult, files })
        .success;
    expect(list([])).toBe(true);
    expect(
      list(
        manifestOf(MAX_PROJECT_KNOWLEDGE_FILES).map((entry) => ({
          ...entry,
          updatedAt: recordedAt,
        })),
      ),
    ).toBe(true);
    expect(
      list(
        manifestOf(MAX_PROJECT_KNOWLEDGE_FILES + 1).map((entry) => ({
          ...entry,
          updatedAt: recordedAt,
        })),
      ),
    ).toBe(false);
    expect(list([file])).toBe(false);
    expect(
      projectKnowledgeListResultSchema.safeParse({
        ...listResult,
        inContext: "yes",
      }).success,
    ).toBe(false);
  });

  it("names the set's new size and revision in a change event and nothing of a file", () => {
    const changed = {
      ...after,
      previousRevision: "0",
      projectId: "project_01",
      revision: "1",
    };
    expect(projectKnowledgeChangedSchema.parse(changed)).toEqual(changed);
    [{ path: "notes/plan.md" }, { revision: "0" }, { fileCount: -1 }].forEach(
      (patch) => {
        expect(
          projectKnowledgeChangedSchema.safeParse({ ...changed, ...patch })
            .success,
        ).toBe(false);
      },
    );
  });
});
