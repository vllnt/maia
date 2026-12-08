import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  CHECKOUT_FOLDER_SCHEMA_VERSION,
  type CheckoutFolder,
  checkoutFolderSchema,
  type Project,
  PROJECT_SCHEMA_VERSION,
  type ProjectListParameters,
  projectListParametersSchema,
  type ProjectListResult,
  projectListResultSchema,
  type ProjectRegisterParameters,
  projectRegisterParametersSchema,
  type ProjectRegisterResult,
  projectRegisterResultSchema,
  projectSchema,
  type ProjectShowResult,
  projectShowResultSchema,
  type Repository,
  REPOSITORY_SCHEMA_VERSION,
  repositorySchema,
  type Workspace,
  WORKSPACE_SCHEMA_VERSION,
  type WorkspaceListParameters,
  workspaceListParametersSchema,
  type WorkspaceListResult,
  workspaceListResultSchema,
  type WorkspaceRepositoryAttachParameters,
  workspaceRepositoryAttachParametersSchema,
  type WorkspaceRepositoryAttachResult,
  workspaceRepositoryAttachResultSchema,
  workspaceSchema,
  type WorkspaceShowResult,
  workspaceShowResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { insertHomePage } from "../../project-page/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandWithMutation,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  type InspectedRepository,
  repositoryPathKey,
} from "../repository/index.js";

import { insertContainer } from "./container-store.js";
import { insertInitialWorkspaceContext } from "./context.js";

const MAX_REPOSITORIES_PER_PROJECT = 64;
const MAX_CHECKOUT_FOLDERS = 64;

const insertCanonicalCheckoutSql = `INSERT INTO checkout_folders(
  checkout_folder_id, workspace_id, repository_id, role, location_id, path,
  path_key, folder_mode, branch, base_revision, head_revision, dirty,
  ownership_kind, cleanup_policy, creation_receipt_id, state, revision,
  created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
  'canonical', 'never', NULL, ?, ?, ?, ?)`;

type RegisterProjectInput = {
  readonly actorId: string;
  readonly inspected: InspectedRepository;
  readonly parameters: ProjectRegisterParameters;
  readonly requestDigest: string;
};

type AttachRepositoryInput = {
  readonly actorId: string;
  readonly inspected: InspectedRepository;
  readonly parameters: WorkspaceRepositoryAttachParameters;
  readonly requestDigest: string;
};

const projectRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  name: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  updatedAt: Schema.String,
});
const decodeProjectRow = Schema.decodeUnknownSync(projectRowSchema);

const repositoryRowSchema = Schema.Struct({
  createdAt: Schema.String,
  gitCommonDirectory: Schema.String,
  id: Schema.String,
  locationId: Schema.String,
  name: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  rootPath: Schema.String,
  updatedAt: Schema.String,
});
const decodeRepositoryRow = Schema.decodeUnknownSync(repositoryRowSchema);

const workspaceRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeWorkspaceRow = Schema.decodeUnknownSync(workspaceRowSchema);

const checkoutRowSchema = Schema.Struct({
  baseRevision: Schema.String,
  branch: Schema.String,
  cleanupPolicy: Schema.String,
  createdAt: Schema.String,
  creationReceiptId: Schema.NullOr(Schema.String),
  dirty: Schema.BigInt,
  headRevision: Schema.String,
  id: Schema.String,
  locationId: Schema.String,
  mode: Schema.String,
  ownershipKind: Schema.String,
  path: Schema.String,
  repositoryId: Schema.String,
  revision: Schema.BigInt,
  role: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});
const decodeCheckoutRow = Schema.decodeUnknownSync(checkoutRowSchema);

const registerPayloadSchema = Schema.Struct({
  checkoutFolder: Schema.Unknown,
  project: Schema.Unknown,
  repository: Schema.Unknown,
  workspace: Schema.Unknown,
});
const decodeRegisterPayload = Schema.decodeUnknownSync(registerPayloadSchema);

const attachPayloadSchema = Schema.Struct({
  checkoutFolder: Schema.Unknown,
  repository: Schema.Unknown,
  workspace: Schema.Unknown,
});
const decodeAttachPayload = Schema.decodeUnknownSync(attachPayloadSchema);
const countRowSchema = Schema.Struct({ value: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const toProject = (row: unknown): Project => {
  const decoded = decodeProjectRow(row);
  return projectSchema.parse({
    createdAt: decoded.createdAt,
    id: decoded.id,
    name: decoded.name,
    revision: decoded.revision.toString(),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    updatedAt: decoded.updatedAt,
  });
};

const toRepository = (row: unknown): Repository => {
  const decoded = decodeRepositoryRow(row);
  return repositorySchema.parse({
    createdAt: decoded.createdAt,
    id: decoded.id,
    locationId: decoded.locationId,
    name: decoded.name,
    projectId: decoded.projectId,
    revision: decoded.revision.toString(),
    schemaVersion: REPOSITORY_SCHEMA_VERSION,
    updatedAt: decoded.updatedAt,
    vcs: "git",
  });
};

const toWorkspace = (row: unknown): Workspace => {
  const decoded = decodeWorkspaceRow(row);
  return workspaceSchema.parse({
    createdAt: decoded.createdAt,
    id: decoded.id,
    kind: decoded.kind,
    name: decoded.name,
    projectId: decoded.projectId,
    revision: decoded.revision.toString(),
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    state: decoded.state,
    updatedAt: decoded.updatedAt,
  });
};

const toCheckoutOwnership = (
  row: typeof checkoutRowSchema.Type,
): CheckoutFolder["ownership"] => {
  if (row.ownershipKind === "canonical") {
    return { cleanup: "never", kind: "canonical" };
  }
  if (row.ownershipKind === "imported") {
    return { cleanup: "unregister-only", kind: "imported" };
  }
  if (row.creationReceiptId === null) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Maia-created checkout has no creation receipt.",
    );
  }
  return {
    cleanup: "plan-required",
    creationReceiptId: row.creationReceiptId,
    kind: "maia-created",
  };
};

const toCheckout = (row: unknown): CheckoutFolder => {
  const decoded = decodeCheckoutRow(row);
  return checkoutFolderSchema.parse({
    baseRevision: decoded.baseRevision,
    branch: decoded.branch,
    createdAt: decoded.createdAt,
    dirty: decoded.dirty === 1n,
    headRevision: decoded.headRevision,
    id: decoded.id,
    locationId: decoded.locationId,
    mode: decoded.mode,
    ownership: toCheckoutOwnership(decoded),
    repositoryId: decoded.repositoryId,
    revision: decoded.revision.toString(),
    role: decoded.role,
    schemaVersion: CHECKOUT_FOLDER_SCHEMA_VERSION,
    state: decoded.state,
    updatedAt: decoded.updatedAt,
    workspaceId: decoded.workspaceId,
  });
};

const requireRepositoryIdentityAvailable = (
  database: DatabaseSync,
  inspected: InspectedRepository,
): void => {
  const existing = database
    .prepare(
      `SELECT repository_id FROM repositories
       WHERE root_path_key = ? OR git_common_directory_key = ?
       OR (root_device = ? AND root_inode = ?)
       OR (git_common_device = ? AND git_common_inode = ?)
       LIMIT 1`,
    )
    .get(
      repositoryPathKey(inspected.rootPath),
      repositoryPathKey(inspected.gitCommonDirectory),
      inspected.rootIdentity.device.toString(),
      inspected.rootIdentity.inode.toString(),
      inspected.gitCommonDirectoryIdentity.device.toString(),
      inspected.gitCommonDirectoryIdentity.inode.toString(),
    );
  if (existing !== undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Git repository is already registered as a Project; a worktree of it is a checkout of that Project, not a new one.",
    );
  }
};

const decodePersistedMutationResult = <TResult>(
  message: string,
  decode: () => TResult,
): TResult => {
  try {
    return decode();
  } catch (error) {
    if (error instanceof NodeRuntimeError) {
      throw error;
    }
    throw makeNodeRuntimeError("storage_corrupt", message);
  }
};

export const projectRegisterResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): ProjectRegisterResult =>
  decodePersistedMutationResult(
    "The persisted project registration result is invalid.",
    () => {
      const payload = decodeRegisterPayload(JSON.parse(result.resultJson));
      return projectRegisterResultSchema.parse({
        checkoutFolder: checkoutFolderSchema.parse(payload.checkoutFolder),
        delivery: result.duplicate ? "duplicate" : "new",
        method: "project.register",
        project: projectSchema.parse(payload.project),
        receipt: commandReceiptFromPersisted(commandId, result),
        repository: repositorySchema.parse(payload.repository),
        workspace: workspaceSchema.parse(payload.workspace),
      });
    },
  );

export const workspaceAttachResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): WorkspaceRepositoryAttachResult =>
  decodePersistedMutationResult(
    "The persisted repository attachment result is invalid.",
    () => {
      const payload = decodeAttachPayload(JSON.parse(result.resultJson));
      return workspaceRepositoryAttachResultSchema.parse({
        checkoutFolder: checkoutFolderSchema.parse(payload.checkoutFolder),
        delivery: result.duplicate ? "duplicate" : "new",
        method: "workspace.repository.attach",
        receipt: commandReceiptFromPersisted(commandId, result),
        repository: repositorySchema.parse(payload.repository),
        workspace: workspaceSchema.parse(payload.workspace),
      });
    },
  );

type ProjectGraph = {
  readonly checkoutFolder: CheckoutFolder;
  readonly project: Project;
  readonly repository: Repository;
  readonly workspace: Workspace;
};

const insertRegisteredProject = (
  database: DatabaseSync,
  project: Project,
): void => {
  const containerId = `container_${project.id.slice(8)}`;
  insertContainer(database, {
    ...project,
    id: containerId,
    revision: "1",
    schemaVersion: "maia.container/v1",
  });
  database
    .prepare(
      "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('container', ?, 1)",
    )
    .run(containerId);
  insertProjectRow(database, project, containerId);
};

/** A Project row and its Home Page, in the caller's transaction. */
export const insertProjectRow = (
  database: DatabaseSync,
  raw: Project,
  containerId: string,
): void => {
  const project = projectSchema.parse(raw);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      project.id,
      project.name,
      BigInt(project.revision),
      project.createdAt,
      project.updatedAt,
      containerId,
    );
  insertHomePage(database, project.id, project.createdAt);
};

const repositoryLocationValues = (inspected: InspectedRepository) =>
  [
    inspected.rootPath,
    repositoryPathKey(inspected.rootPath),
    inspected.rootIdentity.device.toString(),
    inspected.rootIdentity.inode.toString(),
    inspected.gitCommonDirectory,
    repositoryPathKey(inspected.gitCommonDirectory),
    inspected.gitCommonDirectoryIdentity.device.toString(),
    inspected.gitCommonDirectoryIdentity.inode.toString(),
  ] as const;

const insertRepositoryRow = (input: {
  readonly database: DatabaseSync;
  readonly inspected: InspectedRepository;
  readonly repository: Repository;
}): void => {
  const { database, inspected, repository } = input;
  database
    .prepare(
      `INSERT INTO repositories(
        repository_id, project_id, name, location_id, root_path, root_path_key,
        root_device, root_inode, git_common_directory,
        git_common_directory_key, git_common_device, git_common_inode,
        vcs, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'git', ?, ?, ?)`,
    )
    .run(
      repository.id,
      repository.projectId,
      repository.name,
      repository.locationId,
      ...repositoryLocationValues(inspected),
      BigInt(repository.revision),
      repository.createdAt,
      repository.updatedAt,
    );
};

const insertWorkspaceRow = (
  database: DatabaseSync,
  workspace: Workspace,
): void => {
  database
    .prepare(
      `INSERT INTO workspaces(
        workspace_id, project_id, name, kind, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      workspace.id,
      workspace.projectId,
      workspace.name,
      workspace.kind,
      workspace.state,
      BigInt(workspace.revision),
      workspace.createdAt,
      workspace.updatedAt,
    );
};

const insertCanonicalCheckoutRow = (input: {
  readonly checkoutFolder: CheckoutFolder;
  readonly database: DatabaseSync;
  readonly inspected: InspectedRepository;
}): void => {
  const { checkoutFolder, database, inspected } = input;
  database
    .prepare(insertCanonicalCheckoutSql)
    .run(
      checkoutFolder.id,
      checkoutFolder.workspaceId,
      checkoutFolder.repositoryId,
      checkoutFolder.role,
      checkoutFolder.locationId,
      inspected.rootPath,
      repositoryPathKey(inspected.rootPath),
      checkoutFolder.mode,
      checkoutFolder.branch,
      checkoutFolder.baseRevision,
      checkoutFolder.headRevision,
      checkoutFolder.dirty ? 1 : 0,
      checkoutFolder.state,
      BigInt(checkoutFolder.revision),
      checkoutFolder.createdAt,
      checkoutFolder.updatedAt,
    );
};

const insertWorkspaceRevision = (
  database: DatabaseSync,
  workspace: Workspace,
): void => {
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('workspace', ?, 1)`,
    )
    .run(workspace.id);
};

const insertProjectGraph = (input: {
  readonly database: DatabaseSync;
  readonly graph: ProjectGraph;
  readonly inspected: InspectedRepository;
}): void => {
  requireRepositoryIdentityAvailable(input.database, input.inspected);
  insertRegisteredProject(input.database, input.graph.project);
  insertRepositoryRow({
    database: input.database,
    inspected: input.inspected,
    repository: input.graph.repository,
  });
  insertWorkspaceRow(input.database, input.graph.workspace);
  insertCanonicalCheckoutRow({
    checkoutFolder: input.graph.checkoutFolder,
    database: input.database,
    inspected: input.inspected,
  });
  insertInitialWorkspaceContext(input.database, {
    projectId: input.graph.project.id,
    recordedAt: input.graph.workspace.createdAt,
    repositoryId: input.graph.repository.id,
    workspaceId: input.graph.workspace.id,
  });
  insertWorkspaceRevision(input.database, input.graph.workspace);
};

const makeProject = (
  parameters: ProjectRegisterParameters,
  recordedAt: string,
): Project =>
  projectSchema.parse({
    createdAt: recordedAt,
    id: newId("project"),
    name: parameters.name,
    revision: "1",
    schemaVersion: PROJECT_SCHEMA_VERSION,
    updatedAt: recordedAt,
  });

const makePrimaryRepository = (
  project: Project,
  recordedAt: string,
): Repository =>
  repositorySchema.parse({
    createdAt: recordedAt,
    id: newId("repository"),
    locationId: newId("location"),
    name: project.name,
    projectId: project.id,
    revision: "1",
    schemaVersion: REPOSITORY_SCHEMA_VERSION,
    updatedAt: recordedAt,
    vcs: "git",
  });

const makeLocalMainWorkspace = (
  project: Project,
  recordedAt: string,
): Workspace =>
  workspaceSchema.parse({
    createdAt: recordedAt,
    id: newId("workspace"),
    kind: "local-main",
    name: "main",
    projectId: project.id,
    revision: "1",
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    state: "ready",
    updatedAt: recordedAt,
  });

const makeCanonicalCheckout = (input: {
  readonly inspected: InspectedRepository;
  readonly recordedAt: string;
  readonly repository: Repository;
  readonly workspace: Workspace;
}): CheckoutFolder =>
  checkoutFolderSchema.parse({
    baseRevision: input.inspected.headRevision,
    branch: input.inspected.branch,
    createdAt: input.recordedAt,
    dirty: input.inspected.dirty,
    headRevision: input.inspected.headRevision,
    id: newId("checkout"),
    locationId: input.repository.locationId,
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: input.repository.id,
    revision: "1",
    role: "primary",
    schemaVersion: CHECKOUT_FOLDER_SCHEMA_VERSION,
    state: "ready",
    updatedAt: input.recordedAt,
    workspaceId: input.workspace.id,
  });

const makeProjectGraph = (
  input: RegisterProjectInput,
  recordedAt: string,
): ProjectGraph => {
  const parameters = projectRegisterParametersSchema.parse(input.parameters);
  const project = makeProject(parameters, recordedAt);
  const repository = makePrimaryRepository(project, recordedAt);
  const workspace = makeLocalMainWorkspace(project, recordedAt);
  const checkoutFolder = makeCanonicalCheckout({
    inspected: input.inspected,
    recordedAt,
    repository,
    workspace,
  });
  return { checkoutFolder, project, repository, workspace };
};

const makeProjectRegistrationCommand = (input: {
  readonly command: RegisterProjectInput;
  readonly graph: ProjectGraph;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.graph.project.id,
  aggregateType: "project",
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    projectId: input.graph.project.id,
    repositoryId: input.graph.repository.id,
    workspaceId: input.graph.workspace.id,
  }),
  eventType: "project.registered",
  expectedRevision: 0n,
  method: "project.register",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(input.graph),
  targetId: input.graph.project.id,
  targetType: "project",
});

const commitProjectGraph = (input: {
  readonly command: RegisterProjectInput;
  readonly database: DatabaseSync;
  readonly graph: ProjectGraph;
  readonly recordedAt: string;
}): PersistedCommandResult => {
  const { command, database, graph, recordedAt } = input;
  return commitCommandWithMutation({
    database,
    input: makeProjectRegistrationCommand({ command, graph }),
    mutate: () => {
      insertProjectGraph({
        database,
        graph,
        inspected: command.inspected,
      });
    },
    recordedAt,
  });
};

export const registerProject = (
  database: DatabaseSync,
  input: RegisterProjectInput,
  recordedAt: string,
): ProjectRegisterResult => {
  const graph = makeProjectGraph(input, recordedAt);
  const result = commitProjectGraph({
    command: input,
    database,
    graph,
    recordedAt,
  });
  return projectRegisterResultFromCommand(input.parameters.commandId, result);
};

const projectSelect = `SELECT sequence, project_id AS id, name, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM projects`;

const repositorySelect = `SELECT repository_id AS id, project_id AS projectId,
  name, location_id AS locationId, root_path AS rootPath,
  git_common_directory AS gitCommonDirectory, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM repositories`;

const workspaceSelect = `SELECT sequence, workspace_id AS id,
  project_id AS projectId, name, kind, state, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM workspaces`;

const checkoutFolderSelect = `SELECT checkout_folder_id AS id, workspace_id AS workspaceId,
  repository_id AS repositoryId, role, location_id AS locationId, path,
  folder_mode AS mode,
  branch, base_revision AS baseRevision, head_revision AS headRevision,
  dirty, ownership_kind AS ownershipKind, cleanup_policy AS cleanupPolicy,
  creation_receipt_id AS creationReceiptId, state, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM checkout_folders`;

/** The path key of every registered repository's root, as `repositoryPathKey` makes it. */
export const listRepositoryRootKeys = (
  database: DatabaseSync,
): ReadonlySet<string> =>
  new Set(
    database
      .prepare("SELECT root_path_key AS rootPathKey FROM repositories")
      .all()
      .map(({ rootPathKey }) => String(rootPathKey)),
  );

export const listProjects = (
  database: DatabaseSync,
  rawParameters: ProjectListParameters,
): ProjectListResult => {
  const parameters = projectListParametersSchema.parse(rawParameters);
  const rows = statementWithBigInts(
    database,
    `${projectSelect} WHERE sequence > ? ORDER BY sequence LIMIT ?`,
  )
    .all(BigInt(parameters.afterCursor ?? "0"), parameters.limit + 1)
    .map((row) => decodeProjectRow(row));
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  return projectListResultSchema.parse({
    items: visible.map((row) => toProject(row)),
    method: "project.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showProject = (
  database: DatabaseSync,
  projectId: string,
): ProjectShowResult => {
  const row = statementWithBigInts(
    database,
    `${projectSelect} WHERE project_id = ?`,
  ).get(projectId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The project was not found.",
    );
  }
  const repositories = statementWithBigInts(
    database,
    `${repositorySelect} WHERE project_id = ? ORDER BY sequence LIMIT ?`,
  ).all(projectId, MAX_REPOSITORIES_PER_PROJECT + 1);
  if (repositories.length > MAX_REPOSITORIES_PER_PROJECT) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The project repository set exceeds its resource limit.",
    );
  }
  return projectShowResultSchema.parse({
    method: "project.show",
    project: toProject(row),
    repositories: repositories.map(toRepository),
  });
};

export const listWorkspaces = (
  database: DatabaseSync,
  rawParameters: WorkspaceListParameters,
): WorkspaceListResult => {
  const parameters = workspaceListParametersSchema.parse(rawParameters);
  const rows = statementWithBigInts(
    database,
    `${workspaceSelect} WHERE project_id = ? AND sequence > ?
     ORDER BY sequence LIMIT ?`,
  )
    .all(
      parameters.projectId,
      BigInt(parameters.afterCursor ?? "0"),
      parameters.limit + 1,
    )
    .map((row) => decodeWorkspaceRow(row));
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  return workspaceListResultSchema.parse({
    items: visible.map((row) => toWorkspace(row)),
    method: "workspace.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): WorkspaceShowResult => {
  const row = statementWithBigInts(
    database,
    `${workspaceSelect} WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const checkouts = statementWithBigInts(
    database,
    `${checkoutFolderSelect} WHERE workspace_id = ? ORDER BY sequence LIMIT ?`,
  ).all(workspaceId, MAX_CHECKOUT_FOLDERS + 1);
  if (checkouts.length > MAX_CHECKOUT_FOLDERS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The checkout folder set exceeds its resource limit.",
    );
  }
  return workspaceShowResultSchema.parse({
    checkoutFolders: checkouts.map(toCheckout),
    method: "workspace.show",
    workspace: toWorkspace(row),
  });
};

type AttachedRepositoryWrite = {
  readonly checkoutFolder: CheckoutFolder;
  readonly database: DatabaseSync;
  readonly inspected: InspectedRepository;
  readonly repository: Repository;
  readonly workspace: Workspace;
};

const requireRepositoryCapacity = (
  database: DatabaseSync,
  projectId: string,
): void => {
  const countRow = statementWithBigInts(
    database,
    "SELECT count(*) AS value FROM repositories WHERE project_id = ?",
  ).get(projectId);
  const count = countRow === undefined ? undefined : decodeCountRow(countRow);
  if (
    count === undefined ||
    count.value >= BigInt(MAX_REPOSITORIES_PER_PROJECT)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The project repository limit has been reached.",
    );
  }
};

const requireCurrentWorkspace = (
  database: DatabaseSync,
  workspace: Workspace,
): Workspace => {
  const current = statementWithBigInts(
    database,
    `${workspaceSelect} WHERE workspace_id = ?`,
  ).get(workspace.id);
  if (current === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const currentWorkspace = toWorkspace(current);
  if (
    currentWorkspace.state !== "ready" ||
    currentWorkspace.revision !== (BigInt(workspace.revision) - 1n).toString()
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before the repository was attached.",
      true,
    );
  }
  return currentWorkspace;
};

const insertImportedCheckoutRow = (input: AttachedRepositoryWrite): void => {
  const { checkoutFolder, database, inspected } = input;
  database
    .prepare(
      `INSERT INTO checkout_folders(
        checkout_folder_id, workspace_id, repository_id, role, location_id, path,
        path_key, folder_mode, branch, base_revision, head_revision, dirty,
        ownership_kind, cleanup_policy, creation_receipt_id, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, 'attached', ?, ?, ?, 'canonical', ?, ?, ?, ?,
        'imported', 'unregister-only', NULL, 'ready', 1, ?, ?)`,
    )
    .run(
      checkoutFolder.id,
      checkoutFolder.workspaceId,
      checkoutFolder.repositoryId,
      checkoutFolder.locationId,
      inspected.rootPath,
      repositoryPathKey(inspected.rootPath),
      checkoutFolder.branch,
      checkoutFolder.baseRevision,
      checkoutFolder.headRevision,
      checkoutFolder.dirty ? 1 : 0,
      checkoutFolder.createdAt,
      checkoutFolder.updatedAt,
    );
};

const updateWorkspaceRevision = (
  database: DatabaseSync,
  previous: Workspace,
  next: Workspace,
): void => {
  database
    .prepare(
      `UPDATE workspaces SET revision = ?, updated_at = ?
       WHERE workspace_id = ? AND revision = ? AND state = 'ready'`,
    )
    .run(
      BigInt(next.revision),
      next.updatedAt,
      next.id,
      BigInt(previous.revision),
    );
};

const insertAttachedRepository = (input: AttachedRepositoryWrite): void => {
  requireRepositoryCapacity(input.database, input.repository.projectId);
  const previous = requireCurrentWorkspace(input.database, input.workspace);
  requireRepositoryIdentityAvailable(input.database, input.inspected);
  insertRepositoryRow(input);
  insertImportedCheckoutRow(input);
  updateWorkspaceRevision(input.database, previous, input.workspace);
};

const readWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): Workspace => {
  const row = statementWithBigInts(
    database,
    `${workspaceSelect} WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  return toWorkspace(row);
};

const makeAttachedRepository = (
  workspace: Workspace,
  parameters: WorkspaceRepositoryAttachParameters,
  recordedAt: string,
): Repository =>
  repositorySchema.parse({
    createdAt: recordedAt,
    id: newId("repository"),
    locationId: newId("location"),
    name: parameters.name,
    projectId: workspace.projectId,
    revision: "1",
    schemaVersion: REPOSITORY_SCHEMA_VERSION,
    updatedAt: recordedAt,
    vcs: "git",
  });

const makeImportedCheckout = (input: {
  readonly inspected: InspectedRepository;
  readonly recordedAt: string;
  readonly repository: Repository;
  readonly workspace: Workspace;
}): CheckoutFolder =>
  checkoutFolderSchema.parse({
    baseRevision: input.inspected.headRevision,
    branch: input.inspected.branch,
    createdAt: input.recordedAt,
    dirty: input.inspected.dirty,
    headRevision: input.inspected.headRevision,
    id: newId("checkout"),
    locationId: input.repository.locationId,
    mode: "canonical",
    ownership: { cleanup: "unregister-only", kind: "imported" },
    repositoryId: input.repository.id,
    revision: "1",
    role: "attached",
    schemaVersion: CHECKOUT_FOLDER_SCHEMA_VERSION,
    state: "ready",
    updatedAt: input.recordedAt,
    workspaceId: input.workspace.id,
  });

type AttachmentGraph = {
  readonly checkoutFolder: CheckoutFolder;
  readonly repository: Repository;
  readonly workspace: Workspace;
};

const makeAttachmentGraph = (input: {
  readonly command: AttachRepositoryInput;
  readonly current: Workspace;
  readonly recordedAt: string;
}): AttachmentGraph => {
  const nextRevision = advanceSignedSqliteInteger(
    input.command.parameters.expectedRevision,
  ).toString();
  const workspace = workspaceSchema.parse({
    ...input.current,
    revision: nextRevision,
    updatedAt: input.recordedAt,
  });
  const repository = makeAttachedRepository(
    workspace,
    input.command.parameters,
    input.recordedAt,
  );
  const checkoutFolder = makeImportedCheckout({
    inspected: input.command.inspected,
    recordedAt: input.recordedAt,
    repository,
    workspace,
  });
  return { checkoutFolder, repository, workspace };
};

const makeAttachmentCommand = (input: {
  readonly command: AttachRepositoryInput;
  readonly graph: AttachmentGraph;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.graph.workspace.id,
  aggregateType: "workspace",
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    checkoutFolderId: input.graph.checkoutFolder.id,
    repositoryId: input.graph.repository.id,
    workspaceId: input.graph.workspace.id,
  }),
  eventType: "workspace.repository.attached",
  expectedRevision: BigInt(input.command.parameters.expectedRevision),
  method: "workspace.repository.attach",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(input.graph),
  targetId: input.graph.workspace.id,
  targetType: "workspace",
});

const commitAttachment = (input: {
  readonly command: AttachRepositoryInput;
  readonly database: DatabaseSync;
  readonly graph: AttachmentGraph;
  readonly recordedAt: string;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: input.database,
    input: makeAttachmentCommand(input),
    mutate: () => {
      insertAttachedRepository({
        ...input.graph,
        database: input.database,
        inspected: input.command.inspected,
      });
    },
    recordedAt: input.recordedAt,
  });

export const attachWorkspaceRepository = (
  database: DatabaseSync,
  input: AttachRepositoryInput,
  recordedAt: string,
): WorkspaceRepositoryAttachResult => {
  const parameters = workspaceRepositoryAttachParametersSchema.parse(
    input.parameters,
  );
  const command = { ...input, parameters };
  const current = readWorkspace(database, parameters.workspaceId);
  const graph = makeAttachmentGraph({ command, current, recordedAt });
  const result = commitAttachment({ command, database, graph, recordedAt });
  return workspaceAttachResultFromCommand(parameters.commandId, result);
};

export const projectWorkspaceStoreInternals = {
  attachWorkspaceRepository,
  listProjects,
  listRepositoryRootKeys,
  listWorkspaces,
  registerProject,
  showProject,
  showWorkspace,
} as const;
