import type { DatabaseSync } from "node:sqlite";

import { MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { findPersistedCommand } from "../../storage/journal/index.js";
import {
  type KnowledgeRequestOf,
  type KnowledgeResultOf,
  listStoredFiles,
  MAX_OPEN_PROJECT_KNOWLEDGE_UPLOADS,
  type ProjectKnowledgeStoreContext,
  requireProject,
  requireRevision,
  sha256Of,
} from "../stored/index.js";

import { projectedKnowledge } from "./capacity.js";
import {
  addResultFromCommand,
  commitKnowledgeChange,
  type KnowledgeChange,
} from "./change.js";
import {
  addInputDigest,
  commandIdentity,
  mintConfirmation,
  requireConfirmation,
  uploadDeadline,
} from "./confirmation.js";
import {
  countOpenUploads,
  discardUpload,
  findChunk,
  findUpload,
  insertChunk,
  insertUpload,
  type ManifestFile,
  type OpenUpload,
  purgeExpiredUploads,
  readStagedFile,
  receivedBytes,
  requireOpenUpload,
} from "./upload-staging.js";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const refusal = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

/** What an add shows before it moves a byte: the set it would leave, and a proof to confirm it with. */
export const previewAdd = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.add.preview">,
): KnowledgeResultOf<"project.knowledge.add.preview"> => {
  const { parameters } = request;
  requireProject(context.database, parameters.projectId);
  requireRevision(
    context.database,
    parameters.projectId,
    parameters.expectedRevision,
  );
  const projected = projectedKnowledge(
    listStoredFiles(context.database, parameters.projectId),
    parameters.files,
  );
  return {
    ...parameters,
    ...mintConfirmation(context, addInputDigest(context.actorId, parameters)),
    actorId: context.actorId,
    fileCount: projected.fileCount,
    method: "project.knowledge.add.preview",
    replaced: projected.replaced,
    totalBytes: projected.totalBytes,
  };
};

const requireUnusedCommand = (
  database: DatabaseSync,
  commandId: string,
): void => {
  const used = database
    .prepare("SELECT 1 AS used FROM command_receipts WHERE command_id = ?")
    .get(commandId);
  if (used !== undefined) throw conflict("The command ID was already used.");
};

const requireRoomForUpload = (
  database: DatabaseSync,
  projectId: string,
): void => {
  if (
    countOpenUploads(database, projectId) >= MAX_OPEN_PROJECT_KNOWLEDGE_UPLOADS
  )
    throw conflict(
      `The Project already has ${String(MAX_OPEN_PROJECT_KNOWLEDGE_UPLOADS)} open knowledge uploads; commit or wait for one to expire.`,
    );
};

const confirmResult = (upload: OpenUpload) => ({
  actorId: upload.actorId,
  commandId: upload.commandId,
  expectedRevision: upload.expectedRevision,
  inputDigest: upload.inputDigest,
  method: "project.knowledge.add.confirm" as const,
  projectId: upload.projectId,
  uploadExpiresAt: upload.expiresAt,
});

const reopened = (
  open: OpenUpload,
  expected: OpenUpload,
): KnowledgeResultOf<"project.knowledge.add.confirm"> => {
  if (open.inputDigest !== expected.inputDigest)
    throw conflict("The command ID was already used for different input.");
  return confirmResult(open);
};

const intendedUpload = (
  context: ProjectKnowledgeStoreContext,
  parameters: KnowledgeRequestOf<"project.knowledge.add.confirm">["parameters"],
  inputDigest: string,
): OpenUpload => ({
  actorId: context.actorId,
  commandId: parameters.commandId,
  expectedRevision: parameters.expectedRevision,
  expiresAt: uploadDeadline(context.now),
  inputDigest,
  manifest: parameters.files,
  projectId: parameters.projectId,
});

const admitUpload = (database: DatabaseSync, upload: OpenUpload): void => {
  const { commandId, expectedRevision, manifest, projectId } = upload;
  requireUnusedCommand(database, commandId);
  requireRevision(database, projectId, expectedRevision);
  projectedKnowledge(listStoredFiles(database, projectId), manifest);
  requireRoomForUpload(database, projectId);
};

/**
 * Opens the upload a preview earned. The manifest binds the upload, the caps
 * and the revision hold, and the Node accepts chunks until the upload
 * expires. A retry of the same confirmation answers with the upload already
 * open.
 */
export const confirmAdd = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.add.confirm">,
): KnowledgeResultOf<"project.knowledge.add.confirm"> => {
  const { parameters } = request;
  const { actorId, database, now } = context;
  requireProject(database, parameters.projectId);
  const inputDigest = addInputDigest(actorId, parameters);
  requireConfirmation(context, inputDigest, parameters);
  purgeExpiredUploads(database, now);
  const intended = intendedUpload(context, parameters, inputDigest);
  const open = findUpload(database, parameters.commandId);
  if (open !== undefined) return reopened(open, intended);
  admitUpload(database, intended);
  insertUpload(database, { ...intended, openedAt: now });
  return confirmResult(intended);
};

const decodeBytes = (data: string): Buffer => {
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data)
    throw refusal("The chunk is not canonical base64.");
  if (bytes.byteLength === 0) throw refusal("The chunk holds no bytes.");
  if (bytes.byteLength > MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES)
    throw refusal(
      `The chunk holds ${String(bytes.byteLength)} bytes, over the chunk cap of ${String(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES)} bytes.`,
    );
  return bytes;
};

const requireManifestFile = (
  upload: OpenUpload,
  path: string,
): ManifestFile => {
  const file = upload.manifest.find((entry) => entry.path === path);
  if (file === undefined)
    throw refusal(`The path ${path} is not in this upload's manifest.`);
  return file;
};

type ChunkParameters =
  KnowledgeRequestOf<"project.knowledge.add.chunk">["parameters"];

const acknowledgement = (parameters: ChunkParameters, bytes: number) => ({
  bytes,
  commandId: parameters.commandId,
  method: "project.knowledge.add.chunk" as const,
  offset: parameters.offset,
  path: parameters.path,
});

const isStoredRepeat = (
  database: DatabaseSync,
  parameters: ChunkParameters,
): boolean => {
  const { commandId, offset, path, sha256 } = parameters;
  const prior = findChunk(database, { commandId, offset, path });
  if (prior === undefined) return false;
  if (prior.sha256 === sha256) return true;
  throw conflict(
    `The chunk of ${path} at offset ${String(offset)} differs from the one stored.`,
  );
};

const requireNextChunk = (
  database: DatabaseSync,
  chunk: {
    readonly file: ManifestFile;
    readonly parameters: ChunkParameters;
    readonly size: number;
  },
): void => {
  const { file, parameters, size } = chunk;
  const { commandId, offset, path } = parameters;
  const next = receivedBytes(database, { commandId, path });
  if (offset !== next)
    throw conflict(
      `The next chunk of ${path} starts at offset ${String(next)}.`,
    );
  if (next + size > file.bytes)
    throw refusal(
      `The chunk runs past the ${String(file.bytes)} bytes declared for ${path}.`,
    );
};

/**
 * Stores the next piece of one file of an open upload. Pieces arrive in
 * order, so a gap or an overlap is a conflict that names the offset the file
 * expects. The Node acknowledges a repeat of a stored piece and stores
 * nothing again.
 */
export const receiveChunk = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.add.chunk">,
): KnowledgeResultOf<"project.knowledge.add.chunk"> => {
  const { parameters } = request;
  const { database } = context;
  const upload = requireOpenUpload(context, parameters);
  const file = requireManifestFile(upload, parameters.path);
  const bytes = decodeBytes(parameters.data);
  if (sha256Of(bytes) !== parameters.sha256)
    throw refusal(`The chunk of ${parameters.path} does not match its digest.`);
  const done = acknowledgement(parameters, bytes.byteLength);
  if (isStoredRepeat(database, parameters)) return done;
  requireNextChunk(database, { file, parameters, size: bytes.byteLength });
  insertChunk(database, {
    bytes,
    commandId: parameters.commandId,
    offset: parameters.offset,
    path: parameters.path,
    sha256: parameters.sha256,
  });
  return done;
};

type StagedFile = ManifestFile & { readonly text: string };

const requireText = (path: string, bytes: Buffer): string => {
  const text = (() => {
    try {
      return utf8.decode(bytes);
    } catch {
      throw refusal(`The file ${path} is not valid UTF-8 text.`);
    }
  })();
  if (text.includes("\u0000"))
    throw refusal(`The file ${path} holds a NUL byte, so it is not text.`);
  return text;
};

/** A staged file whole: every byte arrived, the digest matches the manifest and the content is text. */
const verifiedFile = (
  database: DatabaseSync,
  commandId: string,
  file: ManifestFile,
): StagedFile => {
  const bytes = readStagedFile(database, { commandId, path: file.path });
  if (bytes.byteLength !== file.bytes)
    throw refusal(
      `The file ${file.path} received ${String(bytes.byteLength)} of its ${String(file.bytes)} bytes.`,
    );
  if (sha256Of(bytes) !== file.sha256)
    throw refusal(`The file ${file.path} does not match its digest.`);
  return { ...file, text: requireText(file.path, bytes) };
};

const storeFile = (
  database: DatabaseSync,
  stored: { readonly now: string; readonly projectId: string },
  file: StagedFile,
): void => {
  database
    .prepare(
      `INSERT INTO project_knowledge_files(project_id, path, bytes, sha256, content, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, path) DO UPDATE SET bytes = excluded.bytes,
         sha256 = excluded.sha256, content = excluded.content,
         updated_at = excluded.updated_at`,
    )
    .run(
      stored.projectId,
      file.path,
      file.bytes,
      file.sha256,
      file.text,
      stored.now,
    );
};

type AddPlan = {
  readonly identity: KnowledgeChange["identity"];
  readonly staged: readonly StagedFile[];
  readonly upload: OpenUpload;
};

const plannedAdd = (
  context: ProjectKnowledgeStoreContext,
  plan: AddPlan,
): KnowledgeChange => {
  const { database, now } = context;
  const { commandId, expectedRevision, manifest, projectId } = plan.upload;
  requireRevision(database, projectId, expectedRevision);
  const projected = projectedKnowledge(
    listStoredFiles(database, projectId),
    manifest,
  );
  return {
    identity: plan.identity,
    mutate: () => {
      plan.staged.forEach((file) => {
        storeFile(database, { now, projectId }, file);
      });
      discardUpload(database, commandId);
    },
    previousRevision: expectedRevision,
    projectId,
    result: {
      added: plan.staged.length - projected.replaced,
      fileCount: projected.fileCount,
      replaced: projected.replaced,
      totalBytes: projected.totalBytes,
    },
  };
};

/**
 * Makes the upload's files visible, all or none. Each file must be whole and
 * match its digest, the revision must still be the one the preview saw, and
 * the caps must still hold. The receipt and the change event land with them.
 * A retry of a landed commit returns its first receipt.
 */
export const commitAdd = (
  context: ProjectKnowledgeStoreContext,
  request: KnowledgeRequestOf<"project.knowledge.add.commit">,
): KnowledgeResultOf<"project.knowledge.add.commit"> => {
  const { parameters } = request;
  const { actorId, database } = context;
  const identity = commandIdentity(actorId, "project.knowledge.add.commit", {
    bound: parameters.projectId,
    commandId: parameters.commandId,
  });
  const prior = findPersistedCommand(database, identity);
  if (prior !== undefined) return addResultFromCommand(parameters, prior);
  const upload = requireOpenUpload(context, parameters);
  const staged = upload.manifest.map((file) =>
    verifiedFile(database, upload.commandId, file),
  );
  return addResultFromCommand(
    parameters,
    commitKnowledgeChange(
      context,
      plannedAdd(context, { identity, staged, upload }),
    ),
  );
};
