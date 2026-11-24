import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { getAggregateRevision } from "../../storage/journal/index.js";

import { PROJECT_KNOWLEDGE_AGGREGATE } from "./contract.js";

const fileRowSchema = Schema.Struct({
  bytes: Schema.Number,
  path: Schema.String,
  sha256: Schema.String,
  updatedAt: Schema.String,
});
const decodeFile = Schema.decodeUnknownSync(fileRowSchema, {
  onExcessProperty: "error",
});

/** What `list` shows of a stored file: its place, size, digest and time; the text stays in its row. */
export type StoredKnowledgeFile = typeof fileRowSchema.Type;

export const sha256Of = (bytes: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

export const staleRevision = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project's knowledge files changed since the expected revision.",
    true,
  );

export const requireProject = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const found = database
    .prepare("SELECT 1 AS found FROM projects WHERE project_id = ?")
    .get(projectId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project was not found.",
    );
};

/** The set's revision: 0 for a Project that never had knowledge files. */
export const knowledgeRevision = (
  database: DatabaseSync,
  projectId: string,
): string =>
  getAggregateRevision(database, {
    aggregateId: projectId,
    aggregateType: PROJECT_KNOWLEDGE_AGGREGATE,
  }) ?? "0";

export const requireRevision = (
  database: DatabaseSync,
  projectId: string,
  expectedRevision: string,
): void => {
  if (knowledgeRevision(database, projectId) !== expectedRevision)
    throw staleRevision();
};

export const listStoredFiles = (
  database: DatabaseSync,
  projectId: string,
): readonly StoredKnowledgeFile[] =>
  database
    .prepare(
      `SELECT path, bytes, sha256, updated_at AS updatedAt
         FROM project_knowledge_files WHERE project_id = ? ORDER BY path`,
    )
    .all(projectId)
    .map((row) => decodeFile(row));

export const totalsOf = (
  files: readonly { readonly bytes: number }[],
): { readonly fileCount: number; readonly totalBytes: number } => ({
  fileCount: files.length,
  totalBytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
});
