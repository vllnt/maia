import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProjectKnowledgeStoreContext } from "../stored/index.js";

const manifestSchema = Schema.Array(
  Schema.Struct({
    bytes: Schema.Number,
    path: Schema.String,
    sha256: Schema.String,
  }),
);
const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(manifestSchema),
);

const uploadRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  expectedRevision: Schema.Number,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  manifestJson: Schema.String,
  projectId: Schema.String,
});
const decodeUpload = Schema.decodeUnknownSync(uploadRowSchema, {
  onExcessProperty: "error",
});

const chunkRowSchema = Schema.Struct({
  byteLength: Schema.Number,
  sha256: Schema.String,
});
const decodeChunk = Schema.decodeUnknownSync(chunkRowSchema, {
  onExcessProperty: "error",
});

const dataRowSchema = Schema.Struct({ data: Schema.Uint8Array });
const decodeData = Schema.decodeUnknownSync(dataRowSchema, {
  onExcessProperty: "error",
});

const countRowSchema = Schema.Struct({ total: Schema.Number });
const decodeCount = Schema.decodeUnknownSync(countRowSchema, {
  onExcessProperty: "error",
});

export type ManifestFile = (typeof manifestSchema.Type)[number];

/** An upload a confirmation opened: the manifest it promised and the time it stops taking chunks. */
export type OpenUpload = {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly expiresAt: string;
  readonly inputDigest: string;
  readonly manifest: readonly ManifestFile[];
  readonly projectId: string;
};

const UPLOAD_COLUMNS = `command_id AS commandId, project_id AS projectId, actor_id AS actorId,
  expected_revision AS expectedRevision, input_digest AS inputDigest,
  manifest_json AS manifestJson, expires_at AS expiresAt`;

const openUploadOf = (row: unknown): OpenUpload => {
  const decoded = decodeUpload(row);
  return {
    actorId: decoded.actorId,
    commandId: decoded.commandId,
    expectedRevision: String(decoded.expectedRevision),
    expiresAt: decoded.expiresAt,
    inputDigest: decoded.inputDigest,
    manifest: decodeManifest(decoded.manifestJson),
    projectId: decoded.projectId,
  };
};

/** The upload a command opened, if any, expired or not. */
export const findUpload = (
  database: DatabaseSync,
  commandId: string,
): OpenUpload | undefined => {
  const row = database
    .prepare(
      `SELECT ${UPLOAD_COLUMNS} FROM project_knowledge_uploads WHERE command_id = ?`,
    )
    .get(commandId);
  return row === undefined ? undefined : openUploadOf(row);
};

const unknownUpload = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This command has no open knowledge upload.",
  );

/**
 * The upload a chunk or a commit reaches. Another Project, another actor and
 * an unknown command look alike, so a refusal reveals nothing about another
 * upload; an expired upload says so.
 */
export const requireOpenUpload = (
  context: ProjectKnowledgeStoreContext,
  target: { readonly commandId: string; readonly projectId: string },
): OpenUpload => {
  const upload = findUpload(context.database, target.commandId);
  if (
    upload?.projectId !== target.projectId ||
    upload.actorId !== context.actorId
  )
    throw unknownUpload();
  if (Date.parse(context.now) >= Date.parse(upload.expiresAt))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The knowledge upload expired; start the command again.",
    );
  return upload;
};

/** Drops every upload past its time with its chunks, so staged bytes never outlive their window. */
export const purgeExpiredUploads = (
  database: DatabaseSync,
  now: string,
): void => {
  database
    .prepare(
      `DELETE FROM project_knowledge_upload_chunks WHERE command_id IN
         (SELECT command_id FROM project_knowledge_uploads WHERE expires_at <= ?)`,
    )
    .run(now);
  database
    .prepare("DELETE FROM project_knowledge_uploads WHERE expires_at <= ?")
    .run(now);
};

export const countOpenUploads = (
  database: DatabaseSync,
  projectId: string,
): number =>
  decodeCount(
    database
      .prepare(
        "SELECT count(*) AS total FROM project_knowledge_uploads WHERE project_id = ?",
      )
      .get(projectId),
  ).total;

export const insertUpload = (
  database: DatabaseSync,
  upload: OpenUpload & { readonly openedAt: string },
): void => {
  database
    .prepare(
      `INSERT INTO project_knowledge_uploads(command_id, project_id, actor_id,
         expected_revision, input_digest, manifest_json, opened_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      upload.commandId,
      upload.projectId,
      upload.actorId,
      Number(upload.expectedRevision),
      upload.inputDigest,
      JSON.stringify(upload.manifest),
      upload.openedAt,
      upload.expiresAt,
    );
};

/** The bytes of a file received so far; chunks arrive in order, so this is the next offset. */
export const receivedBytes = (
  database: DatabaseSync,
  upload: { readonly commandId: string; readonly path: string },
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT COALESCE(SUM(byte_length), 0) AS total
           FROM project_knowledge_upload_chunks WHERE command_id = ? AND path = ?`,
      )
      .get(upload.commandId, upload.path),
  ).total;

export const findChunk = (
  database: DatabaseSync,
  chunk: {
    readonly commandId: string;
    readonly offset: number;
    readonly path: string;
  },
): undefined | { readonly byteLength: number; readonly sha256: string } => {
  const row = database
    .prepare(
      `SELECT byte_length AS byteLength, sha256 FROM project_knowledge_upload_chunks
        WHERE command_id = ? AND path = ? AND byte_offset = ?`,
    )
    .get(chunk.commandId, chunk.path, chunk.offset);
  return row === undefined ? undefined : decodeChunk(row);
};

export const insertChunk = (
  database: DatabaseSync,
  chunk: {
    readonly bytes: Uint8Array;
    readonly commandId: string;
    readonly offset: number;
    readonly path: string;
    readonly sha256: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO project_knowledge_upload_chunks(command_id, path, byte_offset,
         byte_length, sha256, data) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      chunk.commandId,
      chunk.path,
      chunk.offset,
      chunk.bytes.byteLength,
      chunk.sha256,
      chunk.bytes,
    );
};

/** A staged file's bytes in offset order. */
export const readStagedFile = (
  database: DatabaseSync,
  upload: { readonly commandId: string; readonly path: string },
): Buffer =>
  Buffer.concat(
    database
      .prepare(
        `SELECT data FROM project_knowledge_upload_chunks
          WHERE command_id = ? AND path = ? ORDER BY byte_offset`,
      )
      .all(upload.commandId, upload.path)
      .map((row) => decodeData(row).data),
  );

/** Drops an upload with its chunks: its commit landed. */
export const discardUpload = (
  database: DatabaseSync,
  commandId: string,
): void => {
  database
    .prepare("DELETE FROM project_knowledge_upload_chunks WHERE command_id = ?")
    .run(commandId);
  database
    .prepare("DELETE FROM project_knowledge_uploads WHERE command_id = ?")
    .run(commandId);
};
