import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Project,
  PROJECT_SCHEMA_VERSION,
  projectSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";
import {
  parseProjectMetadataRequest,
  parseProjectMetadataResult,
  type ProjectMetadataRequest,
  type ProjectMetadataResult,
} from "../project-metadata-contract.js";

import { readContainer } from "./container-store.js";
import { insertProjectRow, showProject } from "./store.js";

type Context = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};
type PreviewRequest = Extract<
  ProjectMetadataRequest,
  { method: "project.create.preview" | "project.rename.preview" }
>;
type ConfirmRequest = Extract<
  ProjectMetadataRequest,
  { method: "project.create.confirm" | "project.rename.confirm" }
>;
type Preview = Extract<
  ProjectMetadataResult,
  { method: "project.create.preview" | "project.rename.preview" }
>;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const conflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Project command or confirmation no longer matches its authority.",
  );
const missing = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The Project or selected container was not found.",
  );
const binding = (
  actorId: string,
  request: ConfirmRequest | PreviewRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  containerId: request.parameters.containerId,
  method: request.method.replace(".preview", ".confirm"),
  name: request.parameters.name,
  ...("projectId" in request.parameters
    ? {
        expectedRevision: request.parameters.expectedRevision,
        projectId: request.parameters.projectId,
      }
    : {
        expectedContainerRevision: request.parameters.expectedContainerRevision,
      }),
});
const digest = (actorId: string, request: ConfirmRequest | PreviewRequest) =>
  `sha256:${hash(JSON.stringify(binding(actorId, request)))}`;
const identity = (actorId: string, request: ConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      ...binding(actorId, request),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});
const selectedProject = (
  database: DatabaseSync,
  containerId: string,
  projectId: string,
): Project => {
  if (
    database
      .prepare(
        "SELECT 1 FROM projects WHERE container_id = ? AND project_id = ?",
      )
      .get(containerId, projectId) === undefined
  )
    throw missing();
  return showProject(database, projectId).project;
};
const requireForwardTime = (
  now: string,
  resource: Pick<Project, "createdAt" | "updatedAt">,
): void => {
  if (now < resource.createdAt || now < resource.updatedAt) throw conflict();
};
const validateCurrent = (
  context: Context,
  request: ConfirmRequest | PreviewRequest,
): void => {
  const current = readContainer(
    context.database,
    request.parameters.containerId,
  );
  if ("expectedContainerRevision" in request.parameters) {
    requireForwardTime(context.now, current);
    if (current.revision !== request.parameters.expectedContainerRevision)
      throw conflict();
    advanceSignedSqliteInteger(BigInt(current.revision));
  } else {
    const project = selectedProject(
      context.database,
      request.parameters.containerId,
      request.parameters.projectId,
    );
    requireForwardTime(context.now, project);
    if (project.revision !== request.parameters.expectedRevision)
      throw conflict();
    advanceSignedSqliteInteger(BigInt(project.revision));
  }
};
const makePreview = (context: Context, request: PreviewRequest): Preview => {
  const value = parseProjectMetadataResult({
    ...request.parameters,
    actorId: context.actorId,
    expiresAt: new Date(Date.parse(context.now) + 30_000).toISOString(),
    inputDigest: digest(context.actorId, request),
    issuedAt: context.now,
    method: request.method,
    projectId:
      "projectId" in request.parameters
        ? request.parameters.projectId
        : `project_${randomUUID().replaceAll("-", "")}`,
    proof: randomBytes(32).toString("base64url"),
  });
  if (
    value.method !== "project.create.preview" &&
    value.method !== "project.rename.preview"
  )
    throw conflict();
  return value;
};
const retainPreview = (database: DatabaseSync, value: Preview): void => {
  database
    .prepare("DELETE FROM project_metadata_previews WHERE expires_at <= ?")
    .run(value.issuedAt);
  if (
    database.prepare("SELECT 1 FROM project_metadata_previews LIMIT 256").all()
      .length >= 256 ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(value.commandId) !== undefined
  )
    throw conflict();
  const { proof, ...stored } = value;
  database
    .prepare(
      "INSERT INTO project_metadata_previews(proof_digest, preview_json, expires_at) VALUES (?, ?, ?)",
    )
    .run(hash(proof), JSON.stringify(stored), value.expiresAt);
};
const preview = (
  context: Context,
  request: PreviewRequest,
): ProjectMetadataResult => {
  const { database } = context;
  database.exec("BEGIN IMMEDIATE");
  try {
    validateCurrent(context, request);
    const value = makePreview(context, request);
    retainPreview(database, value);
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};
const readProof = (
  context: Context,
  request: ConfirmRequest,
): ProjectMetadataResult => {
  const row = context.database
    .prepare(
      "SELECT preview_json AS previewJson FROM project_metadata_previews WHERE proof_digest = ?",
    )
    .get(hash(request.parameters.proof));
  if (row === undefined) throw conflict();
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  return parseProjectMetadataResult({
    ...Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
      JSON.parse(previewJson),
    ),
    proof: request.parameters.proof,
  });
};
const requireProof = (context: Context, request: ConfirmRequest): Preview => {
  const value = readProof(context, request);
  if (
    (value.method !== "project.create.preview" &&
      value.method !== "project.rename.preview") ||
    value.method.replace(".preview", ".confirm") !== request.method ||
    value.actorId !== context.actorId ||
    value.commandId !== request.parameters.commandId ||
    value.containerId !== request.parameters.containerId ||
    value.name !== request.parameters.name ||
    value.inputDigest !== digest(context.actorId, request) ||
    value.inputDigest !== request.parameters.inputDigest ||
    context.now < value.issuedAt ||
    context.now >= value.expiresAt
  )
    throw conflict();
  requireProofTarget(value, request);
  return value;
};
const requireProofTarget = (value: Preview, request: ConfirmRequest): void => {
  if (request.method === "project.create.confirm") {
    if (
      value.method !== "project.create.preview" ||
      value.expectedContainerRevision !==
        request.parameters.expectedContainerRevision
    )
      throw conflict();
  } else if (
    value.method !== "project.rename.preview" ||
    value.projectId !== request.parameters.projectId ||
    value.expectedRevision !== request.parameters.expectedRevision
  )
    throw conflict();
};
const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): ProjectMetadataResult => {
  const payload = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Unknown),
  )(JSON.parse(persisted.resultJson));
  return parseProjectMetadataResult({
    ...payload,
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });
};
const advanceContainer = (
  context: Context,
  containerId: string,
  expectedRevision: string,
): void => {
  const previous = BigInt(expectedRevision);
  const next = advanceSignedSqliteInteger(previous);
  if (
    context.database
      .prepare(
        "UPDATE containers SET revision = ?, updated_at = ? WHERE container_id = ? AND revision = ?",
      )
      .run(next, context.now, containerId, previous).changes !== 1 ||
    context.database
      .prepare(
        "UPDATE aggregate_revisions SET revision = ? WHERE aggregate_type = 'container' AND aggregate_id = ? AND revision = ?",
      )
      .run(next, containerId, previous).changes !== 1
  )
    throw conflict();
};
const renameProject = (
  context: Context,
  request: Extract<ConfirmRequest, { method: "project.rename.confirm" }>,
  project: Project,
): void => {
  if (
    context.database
      .prepare(
        "UPDATE projects SET name = ?, revision = ?, updated_at = ? WHERE project_id = ? AND container_id = ? AND revision = ?",
      )
      .run(
        project.name,
        BigInt(project.revision),
        context.now,
        project.id,
        request.parameters.containerId,
        BigInt(request.parameters.expectedRevision),
      ).changes !== 1
  )
    throw conflict();
};
const mutate = (
  context: Context,
  request: ConfirmRequest,
  project: Project,
): void => {
  requireProof(context, request);
  validateCurrent(context, request);
  const { database } = context;
  if (request.method === "project.create.confirm") {
    advanceContainer(
      context,
      request.parameters.containerId,
      request.parameters.expectedContainerRevision,
    );
    insertProjectRow(database, project, request.parameters.containerId);
  } else renameProject(context, request, project);
  if (
    database
      .prepare("DELETE FROM project_metadata_previews WHERE proof_digest = ?")
      .run(hash(request.parameters.proof)).changes !== 1
  )
    throw conflict();
};
const confirmedProject = (
  context: Context,
  request: ConfirmRequest,
  proof: Preview,
): Project => {
  const previous =
    request.method === "project.rename.confirm"
      ? selectedProject(
          context.database,
          request.parameters.containerId,
          request.parameters.projectId,
        )
      : undefined;
  return projectSchema.parse({
    createdAt: previous?.createdAt ?? context.now,
    id: proof.projectId,
    name: request.parameters.name,
    revision: advanceSignedSqliteInteger(
      BigInt(previous?.revision ?? "0"),
    ).toString(),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    updatedAt: context.now,
  });
};
const resultPayload = (
  context: Context,
  request: ConfirmRequest,
  project: Project,
) => ({
  actorId: context.actorId,
  commandId: request.parameters.commandId,
  containerId: request.parameters.containerId,
  inputDigest: request.parameters.inputDigest,
  method: request.method,
  project,
  ...(request.method === "project.create.confirm"
    ? {
        containerRevision: advanceSignedSqliteInteger(
          BigInt(request.parameters.expectedContainerRevision),
        ).toString(),
        expectedContainerRevision: request.parameters.expectedContainerRevision,
      }
    : { expectedRevision: request.parameters.expectedRevision }),
});
const command = (
  context: Context,
  request: ConfirmRequest,
  project: Project,
) => ({
  ...identity(context.actorId, request),
  aggregateId: project.id,
  aggregateType: "project",
  eventPayloadJson: JSON.stringify({
    containerId: request.parameters.containerId,
    projectId: project.id,
  }),
  eventType:
    request.method === "project.create.confirm"
      ? "project.created"
      : "project.renamed",
  expectedRevision: BigInt(project.revision) - 1n,
  resultJson: JSON.stringify(resultPayload(context, request, project)),
  targetId: project.id,
  targetType: "project",
});
const confirm = (
  context: Context,
  request: ConfirmRequest,
): ProjectMetadataResult => {
  const existing = findPersistedCommand(
    context.database,
    identity(context.actorId, request),
  );
  if (existing !== undefined)
    return resultFromCommand(request.parameters.commandId, existing);
  const proof = requireProof(context, request);
  validateCurrent(context, request);
  const project = confirmedProject(context, request, proof);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: command(context, request, project),
    mutate: () => {
      mutate(context, request, project);
    },
    recordedAt: context.now,
  });
  return resultFromCommand(request.parameters.commandId, persisted);
};
export const executeProjectMetadataStoreRequest = (
  context: Context,
  raw: ProjectMetadataRequest,
): ProjectMetadataResult => {
  const request = parseProjectMetadataRequest(raw);
  switch (request.method) {
    case "project.create.preview":
    case "project.rename.preview":
      return preview(context, request);
    case "project.create.confirm":
    case "project.rename.confirm":
      return confirm(context, request);
  }
};
