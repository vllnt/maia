import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Project,
  PROJECT_SCHEMA_VERSION,
  projectSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
import {
  parseProjectMetadataRequest,
  parseProjectMetadataResult,
  type ProjectMetadataRequest,
  type ProjectMetadataResult,
} from "../../contract/index.js";
import { readContainer } from "../store/index.js";
import { insertProjectRow, showProject } from "../store/index.js";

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
type LifecyclePreviewRequest = Extract<
  ProjectMetadataRequest,
  { method: "project.archive.preview" | "project.restore.preview" }
>;
type LifecycleConfirmRequest = Extract<
  ProjectMetadataRequest,
  { method: "project.archive.confirm" | "project.restore.confirm" }
>;
type LifecyclePreview = Extract<
  ProjectMetadataResult,
  { method: "project.archive.preview" | "project.restore.preview" }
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
const retainPreview = (
  database: DatabaseSync,
  value: LifecyclePreview | Preview,
): void => {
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
  request: { readonly parameters: { readonly proof: string } },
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
    // A rename keeps an archived Project archived, in its result and replay.
    ...(previous?.archivedAt === undefined
      ? {}
      : { archivedAt: previous.archivedAt }),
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
/** A refusal names up to five live Sessions and counts the rest. */
const NAMED_SESSIONS = 5;
const decodeLiveSessionRow = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    title: Schema.NullOr(Schema.String),
    total: Schema.Number,
  }),
);
/** The first live Sessions, each row with the count of them all. */
const liveSessionsSql = `SELECT s.session_id AS id, s.title,
    count(*) OVER () AS total FROM sessions s
  JOIN workspaces w ON w.workspace_id = s.workspace_id
  WHERE w.project_id = ? AND s.state NOT IN ('stopped', 'failed')
  ORDER BY s.sequence LIMIT ${String(NAMED_SESSIONS)}`;
/**
 * Archive refuses a Project with a Session that has not ended: the person
 * stops each one first, so archiving never stops a Session itself.
 */
const requireNoLiveSession = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const rows = database
    .prepare(liveSessionsSql)
    .all(projectId)
    .map((row) => decodeLiveSessionRow(row));
  const total = rows[0]?.total ?? 0;
  if (total === 0) return;
  const named = rows.map(({ id, title }) =>
    title === null ? id : `${id} "${title.slice(0, 40)}"`,
  );
  const more =
    total > rows.length ? ` and ${String(total - rows.length)} more` : "";
  throw makeNodeRuntimeError(
    "storage_conflict",
    `The Project has Sessions that have not ended: ${named.join(", ")}${more}. Stop each one (maia session stop), then archive the Project.`,
  );
};
const lifecycleBinding = (
  actorId: string,
  request: LifecycleConfirmRequest | LifecyclePreviewRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  expectedRevision: request.parameters.expectedRevision,
  method: request.method.replace(".preview", ".confirm"),
  projectId: request.parameters.projectId,
});
const lifecycleDigest = (
  actorId: string,
  request: LifecycleConfirmRequest | LifecyclePreviewRequest,
) => `sha256:${hash(JSON.stringify(lifecycleBinding(actorId, request)))}`;
const lifecycleIdentity = (
  actorId: string,
  request: LifecycleConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      ...lifecycleBinding(actorId, request),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});
const requireLifecycleState = (archiving: boolean, project: Project): void => {
  if (archiving === (project.archivedAt !== undefined))
    throw makeNodeRuntimeError(
      "storage_conflict",
      archiving
        ? "The Project is already archived."
        : "The Project is not archived.",
    );
};
/** The Project at the revision the person saw, in the state the verb leaves. */
const currentForLifecycle = (
  context: Context,
  request: LifecycleConfirmRequest | LifecyclePreviewRequest,
): Project => {
  const { method, parameters } = request;
  const { database, now } = context;
  const { project } = showProject(database, parameters.projectId);
  requireForwardTime(now, project);
  if (project.revision !== parameters.expectedRevision) throw conflict();
  advanceSignedSqliteInteger(BigInt(project.revision));
  const archiving = method.startsWith("project.archive.");
  requireLifecycleState(archiving, project);
  if (archiving) requireNoLiveSession(database, project.id);
  return project;
};
const makeLifecyclePreview = (
  context: Context,
  request: LifecyclePreviewRequest,
  project: Project,
): LifecyclePreview => {
  const value = parseProjectMetadataResult({
    ...request.parameters,
    actorId: context.actorId,
    expiresAt: new Date(Date.parse(context.now) + 30_000).toISOString(),
    inputDigest: lifecycleDigest(context.actorId, request),
    issuedAt: context.now,
    method: request.method,
    name: project.name,
    proof: randomBytes(32).toString("base64url"),
  });
  if (
    value.method !== "project.archive.preview" &&
    value.method !== "project.restore.preview"
  )
    throw conflict();
  return value;
};
const previewLifecycle = (
  context: Context,
  request: LifecyclePreviewRequest,
): ProjectMetadataResult =>
  inImmediateTransaction(context.database, () => {
    const project = currentForLifecycle(context, request);
    const value = makeLifecyclePreview(context, request, project);
    retainPreview(context.database, value);
    return value;
  });
const requireLifecycleProof = (
  context: Context,
  request: LifecycleConfirmRequest,
): void => {
  const value = readProof(context, request);
  const { method, parameters } = request;
  const { actorId, now } = context;
  if (
    (value.method !== "project.archive.preview" &&
      value.method !== "project.restore.preview") ||
    value.method.replace(".preview", ".confirm") !== method ||
    value.actorId !== actorId ||
    value.commandId !== parameters.commandId ||
    value.projectId !== parameters.projectId ||
    value.expectedRevision !== parameters.expectedRevision ||
    value.inputDigest !== lifecycleDigest(actorId, request) ||
    value.inputDigest !== parameters.inputDigest ||
    now < value.issuedAt ||
    now >= value.expiresAt
  )
    throw conflict();
};
/** The Project the confirmation leaves: one revision on, archived or active. */
const lifecycleProject = (
  context: Context,
  request: LifecycleConfirmRequest,
  previous: Project,
): Project =>
  projectSchema.parse({
    ...(request.method === "project.archive.confirm"
      ? { archivedAt: context.now }
      : {}),
    createdAt: previous.createdAt,
    id: previous.id,
    name: previous.name,
    revision: advanceSignedSqliteInteger(BigInt(previous.revision)).toString(),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    updatedAt: context.now,
  });
/** Inside the command's transaction: proof and state again, then the row. */
const writeLifecycle = (
  context: Context,
  request: LifecycleConfirmRequest,
  project: Project,
): void => {
  requireLifecycleProof(context, request);
  const previous = currentForLifecycle(context, request);
  const { database, now } = context;
  if (
    database
      .prepare(
        "UPDATE projects SET archived_at = nullif(?, ''), revision = ?, updated_at = ? WHERE project_id = ? AND revision = ?",
      )
      .run(
        project.archivedAt ?? "",
        BigInt(project.revision),
        now,
        project.id,
        BigInt(previous.revision),
      ).changes !== 1 ||
    database
      .prepare("DELETE FROM project_metadata_previews WHERE proof_digest = ?")
      .run(hash(request.parameters.proof)).changes !== 1
  )
    throw conflict();
};
const lifecycleCommand = (
  context: Context,
  request: LifecycleConfirmRequest,
  project: Project,
) => ({
  ...lifecycleIdentity(context.actorId, request),
  aggregateId: project.id,
  aggregateType: "project",
  eventPayloadJson: JSON.stringify({ projectId: project.id }),
  eventType:
    request.method === "project.archive.confirm"
      ? "project.archived"
      : "project.restored",
  expectedRevision: BigInt(project.revision) - 1n,
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    expectedRevision: request.parameters.expectedRevision,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    project,
  }),
  targetId: project.id,
  targetType: "project",
});
const confirmLifecycle = (
  context: Context,
  request: LifecycleConfirmRequest,
): ProjectMetadataResult => {
  const existing = findPersistedCommand(
    context.database,
    lifecycleIdentity(context.actorId, request),
  );
  if (existing !== undefined)
    return resultFromCommand(request.parameters.commandId, existing);
  requireLifecycleProof(context, request);
  const project = lifecycleProject(
    context,
    request,
    currentForLifecycle(context, request),
  );
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: lifecycleCommand(context, request, project),
    mutate: () => {
      writeLifecycle(context, request, project);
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
    case "project.archive.preview":
    case "project.restore.preview":
      return previewLifecycle(context, request);
    case "project.archive.confirm":
    case "project.restore.confirm":
      return confirmLifecycle(context, request);
  }
};
