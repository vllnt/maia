import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MAX_WORKSPACE_MEMBERSHIPS,
  type Workspace,
  WORKSPACE_CONTEXT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
  type WorkspaceContext,
  type WorkspaceContextShowResult,
  workspaceContextShowResultSchema,
  type WorkspaceMembershipAttachParameters,
  workspaceMembershipAttachParametersSchema,
  type WorkspaceMembershipAttachResult,
  workspaceMembershipAttachResultSchema,
  workspaceMembershipSchema,
  workspaceSchema,
  type WorkspaceSelectParameters,
  workspaceSelectParametersSchema,
  type WorkspaceSelectResult,
  workspaceSelectResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";

const workspaceRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  kind: Schema.String,
  name: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeWorkspaceRow = Schema.decodeUnknownSync(workspaceRowSchema);
const contextRowSchema = Schema.Struct({
  contextRevision: Schema.BigInt,
  projectId: Schema.String,
  repositoryId: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});
const decodeContextRow = Schema.decodeUnknownSync(contextRowSchema);
const memberRowSchema = Schema.Struct({
  projectId: Schema.String,
  projectRevision: Schema.BigInt,
  repositoryId: Schema.String,
  repositoryRevision: Schema.BigInt,
});
const decodeMemberRow = Schema.decodeUnknownSync(memberRowSchema);
const activeRowSchema = Schema.Struct({ workspaceId: Schema.String });
const decodeActiveRow = Schema.decodeUnknownSync(activeRowSchema);
const countRowSchema = Schema.Struct({ value: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);
const mutationPayloadSchema = Schema.Struct({
  context: Schema.Unknown,
  membership: Schema.optional(Schema.Unknown),
  workspace: Schema.Unknown,
});
const decodeMutationPayload = Schema.decodeUnknownSync(mutationPayloadSchema);

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const toWorkspace = (row: unknown): Workspace => {
  const decoded = decodeWorkspaceRow(row);
  return workspaceSchema.parse({
    ...decoded,
    revision: decoded.revision.toString(),
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
  });
};

const readWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): Workspace => {
  const row = statementWithBigInts(
    database,
    `SELECT workspace_id AS id, project_id AS projectId, name, kind, state,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM workspaces WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  return toWorkspace(row);
};

const readContextRow = (database: DatabaseSync, workspaceId: string) => {
  const row = statementWithBigInts(
    database,
    `SELECT workspace_id AS workspaceId,
      selected_project_id AS projectId,
      selected_repository_id AS repositoryId,
      context_revision AS contextRevision, updated_at AS updatedAt
     FROM workspace_contexts WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Workspace is missing its required context.",
    );
  }
  return decodeContextRow(row);
};

const memberSelect = `SELECT workspace_memberships.project_id AS projectId,
  workspace_memberships.repository_id AS repositoryId,
  projects.revision AS projectRevision,
  repositories.revision AS repositoryRevision
 FROM workspace_memberships
 JOIN projects ON projects.project_id = workspace_memberships.project_id
 JOIN repositories
   ON repositories.repository_id = workspace_memberships.repository_id
   AND repositories.project_id = workspace_memberships.project_id
 WHERE workspace_memberships.workspace_id = ?
 ORDER BY workspace_memberships.project_id, workspace_memberships.repository_id
 LIMIT ?`;

const toPromptMember = (row: unknown) => {
  const member = decodeMemberRow(row);
  return {
    projectId: member.projectId,
    projectRevision: member.projectRevision.toString(),
    repositoryId: member.repositoryId,
    repositoryRevision: member.repositoryRevision.toString(),
  };
};

const readMembers = (database: DatabaseSync, workspaceId: string) => {
  const rows = statementWithBigInts(database, memberSelect).all(
    workspaceId,
    MAX_WORKSPACE_MEMBERSHIPS + 1,
  );
  if (rows.length === 0 || rows.length > MAX_WORKSPACE_MEMBERSHIPS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Workspace membership set is invalid.",
    );
  }
  return rows.map(toPromptMember);
};

export const readWorkspaceContext = (
  database: DatabaseSync,
  workspaceId: string,
): { readonly context: WorkspaceContext; readonly workspace: Workspace } => {
  const workspace = readWorkspace(database, workspaceId);
  const stored = readContextRow(database, workspaceId);
  const context = {
    contextRevision: stored.contextRevision.toString(),
    schemaVersion: WORKSPACE_CONTEXT_SCHEMA_VERSION,
    systemPromptInput: {
      contextRevision: stored.contextRevision.toString(),
      focus: {
        projectId: stored.projectId,
        repositoryId: stored.repositoryId,
      },
      members: readMembers(database, workspaceId),
      schemaVersion: WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
      workspaceId,
      workspaceRevision: workspace.revision,
    },
    updatedAt: stored.updatedAt,
    workspaceId,
    workspaceRevision: workspace.revision,
  } satisfies WorkspaceContext;
  return { context, workspace };
};

export const showActiveWorkspaceContext = (
  database: DatabaseSync,
): WorkspaceContextShowResult => {
  const row = database
    .prepare(
      "SELECT workspace_id AS workspaceId FROM active_workspace_context WHERE singleton = 1",
    )
    .get();
  if (row === undefined) {
    const contextCount = statementWithBigInts(
      database,
      "SELECT count(*) AS value FROM workspace_contexts",
    ).get();
    const hasContexts =
      contextCount !== undefined && decodeCountRow(contextCount).value > 0n;
    throw makeNodeRuntimeError(
      hasContexts ? "storage_corrupt" : "resource_not_found",
      hasContexts
        ? "The active Workspace context pointer is missing."
        : "No active Workspace context exists.",
    );
  }
  return workspaceContextShowResultSchema.parse({
    ...readWorkspaceContext(database, decodeActiveRow(row).workspaceId),
    method: "workspace.context.show",
  });
};

type InitialWorkspaceContext = {
  readonly projectId: string;
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
};

const insertInitialMembership = (
  database: DatabaseSync,
  input: InitialWorkspaceContext,
): void => {
  database
    .prepare(
      `INSERT INTO workspace_memberships(
        workspace_id, project_id, repository_id, created_at
      ) VALUES (?, ?, ?, ?)`,
    )
    .run(
      input.workspaceId,
      input.projectId,
      input.repositoryId,
      input.recordedAt,
    );
};

const insertInitialFocus = (
  database: DatabaseSync,
  input: InitialWorkspaceContext,
): void => {
  database
    .prepare(
      `INSERT INTO workspace_contexts(
        workspace_id, selected_project_id, selected_repository_id,
        context_revision, updated_at
      ) VALUES (?, ?, ?, 1, ?)`,
    )
    .run(
      input.workspaceId,
      input.projectId,
      input.repositoryId,
      input.recordedAt,
    );
};

export const insertInitialWorkspaceContext = (
  database: DatabaseSync,
  input: InitialWorkspaceContext,
): void => {
  const authorityAvailable = database
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workspace_contexts'",
    )
    .get();
  if (authorityAvailable === undefined) return;
  insertInitialMembership(database, input);
  insertInitialFocus(database, input);
  database
    .prepare(
      `INSERT INTO active_workspace_context(singleton, workspace_id, updated_at)
       VALUES (1, ?, ?) ON CONFLICT(singleton) DO NOTHING`,
    )
    .run(input.workspaceId, input.recordedAt);
};

type WorkspaceMutationInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

type MembershipAttachInput =
  WorkspaceMutationInput<WorkspaceMembershipAttachParameters>;
type SelectInput = WorkspaceMutationInput<WorkspaceSelectParameters>;

const decodeMutationResult = <TResult>(
  result: PersistedCommandResult,
  decode: (payload: ReturnType<typeof decodeMutationPayload>) => TResult,
): TResult => {
  try {
    return decode(decodeMutationPayload(JSON.parse(result.resultJson)));
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Workspace context mutation result is invalid.",
    );
  }
};

export const workspaceMembershipResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): WorkspaceMembershipAttachResult =>
  decodeMutationResult(result, (payload) =>
    workspaceMembershipAttachResultSchema.parse({
      context: payload.context,
      delivery: result.duplicate ? "duplicate" : "new",
      membership: payload.membership,
      method: "workspace.membership.attach",
      receipt: commandReceiptFromPersisted(commandId, result),
      workspace: payload.workspace,
    }),
  );

export const workspaceSelectResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): WorkspaceSelectResult =>
  decodeMutationResult(result, (payload) =>
    workspaceSelectResultSchema.parse({
      context: payload.context,
      delivery: result.duplicate ? "duplicate" : "new",
      method: "workspace.select",
      receipt: commandReceiptFromPersisted(commandId, result),
      workspace: payload.workspace,
    }),
  );

const requireWorkspaceFence = (
  workspace: Workspace,
  expectedRevision: string,
): void => {
  if (workspace.state !== "ready" || workspace.revision !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Workspace changed before the context mutation was committed.",
      true,
    );
  }
};

const requireContextFence = (
  stored: ReturnType<typeof readContextRow>,
  expectedRevision: string,
): void => {
  if (stored.contextRevision.toString() !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Workspace context changed before the mutation was committed.",
      true,
    );
  }
};

const requireRepositoryOwner = (
  database: DatabaseSync,
  projectId: string,
  repositoryId: string,
): void => {
  const row = database
    .prepare(
      "SELECT project_id AS projectId FROM repositories WHERE repository_id = ?",
    )
    .get(repositoryId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The repository was not found.",
    );
  }
  const owner = Schema.decodeUnknownSync(
    Schema.Struct({ projectId: Schema.String }),
  )(row).projectId;
  if (owner !== projectId) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The repository does not belong to the requested project.",
    );
  }
};

type MembershipIdentity = {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
};

const membershipExists = (
  database: DatabaseSync,
  identity: MembershipIdentity,
): boolean =>
  database
    .prepare(
      `SELECT 1 FROM workspace_memberships
       WHERE workspace_id = ? AND project_id = ? AND repository_id = ?`,
    )
    .get(identity.workspaceId, identity.projectId, identity.repositoryId) !==
  undefined;

const requireMembershipCapacity = (
  database: DatabaseSync,
  workspaceId: string,
): void => {
  const row = statementWithBigInts(
    database,
    "SELECT count(*) AS value FROM workspace_memberships WHERE workspace_id = ?",
  ).get(workspaceId);
  if (
    row === undefined ||
    decodeCountRow(row).value >= BigInt(MAX_WORKSPACE_MEMBERSHIPS)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Workspace membership limit has been reached.",
    );
  }
};

const nextWorkspace = (workspace: Workspace, recordedAt: string): Workspace =>
  workspaceSchema.parse({
    ...workspace,
    revision: advanceSignedSqliteInteger(workspace.revision).toString(),
    updatedAt: recordedAt,
  });

const updateWorkspace = (
  database: DatabaseSync,
  current: Workspace,
  next: Workspace,
): void => {
  const result = database
    .prepare(
      `UPDATE workspaces SET revision = ?, updated_at = ?
       WHERE workspace_id = ? AND revision = ? AND state = 'ready'`,
    )
    .run(
      BigInt(next.revision),
      next.updatedAt,
      current.id,
      BigInt(current.revision),
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Workspace changed before the context mutation was committed.",
      true,
    );
  }
};

const updateStoredContext = (input: {
  readonly contextRevision: string;
  readonly database: DatabaseSync;
  readonly projectId: string;
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE workspace_contexts SET selected_project_id = ?,
        selected_repository_id = ?, context_revision = ?, updated_at = ?
       WHERE workspace_id = ? AND context_revision = ?`,
    )
    .run(
      input.projectId,
      input.repositoryId,
      BigInt(input.contextRevision) + 1n,
      input.recordedAt,
      input.workspaceId,
      BigInt(input.contextRevision),
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Workspace context changed before the mutation was committed.",
      true,
    );
  }
};

const persistedWorkspaceMutation = (
  database: DatabaseSync,
  input: WorkspaceMutationInput<{ readonly commandId: string }>,
  method: "workspace.membership.attach" | "workspace.select",
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method,
    requestDigest: input.requestDigest,
  });

const makeMutationCommand = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly eventPayload: unknown;
  readonly eventType: string;
  readonly expectedWorkspaceRevision: string;
  readonly method: "workspace.membership.attach" | "workspace.select";
  readonly requestDigest: string;
  readonly resultJson: string;
  readonly workspaceId: string;
}): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.workspaceId,
  aggregateType: "workspace",
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify(input.eventPayload),
  eventType: input.eventType,
  expectedRevision: BigInt(input.expectedWorkspaceRevision),
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: input.resultJson,
  targetId: input.workspaceId,
  targetType: "workspace",
});

type MembershipAttachmentPlan = {
  readonly context: WorkspaceContext;
  readonly current: Workspace;
  readonly membership: WorkspaceMembershipAttachResult["membership"];
  readonly parameters: WorkspaceMembershipAttachParameters;
  readonly stored: ReturnType<typeof readContextRow>;
  readonly workspace: Workspace;
};

const membershipIdentity = (
  parameters: WorkspaceMembershipAttachParameters | WorkspaceSelectParameters,
): MembershipIdentity => ({
  projectId: parameters.projectId,
  repositoryId: parameters.repositoryId,
  workspaceId: parameters.workspaceId,
});

const requireNewMembership = (
  database: DatabaseSync,
  parameters: WorkspaceMembershipAttachParameters,
): void => {
  requireRepositoryOwner(
    database,
    parameters.projectId,
    parameters.repositoryId,
  );
  requireMembershipCapacity(database, parameters.workspaceId);
  if (!membershipExists(database, membershipIdentity(parameters))) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The repository is already a member of the Workspace.",
  );
};

const attachmentMembers = (
  database: DatabaseSync,
  parameters: WorkspaceMembershipAttachParameters,
) => {
  const projection = readWorkspaceContext(database, parameters.workspaceId);
  return [
    ...projection.context.systemPromptInput.members,
    {
      projectId: parameters.projectId,
      projectRevision: readProjectRevision(database, parameters.projectId),
      repositoryId: parameters.repositoryId,
      repositoryRevision: readRepositoryRevision(
        database,
        parameters.repositoryId,
      ),
    },
  ].toSorted((left, right) =>
    `${left.projectId}\u0000${left.repositoryId}`.localeCompare(
      `${right.projectId}\u0000${right.repositoryId}`,
    ),
  );
};

const prepareMembershipAttachment = (input: {
  readonly database: DatabaseSync;
  readonly parameters: WorkspaceMembershipAttachParameters;
  readonly recordedAt: string;
}): MembershipAttachmentPlan => {
  const current = readWorkspace(input.database, input.parameters.workspaceId);
  const stored = readContextRow(input.database, input.parameters.workspaceId);
  requireWorkspaceFence(current, input.parameters.expectedWorkspaceRevision);
  requireContextFence(stored, input.parameters.expectedContextRevision);
  requireNewMembership(input.database, input.parameters);
  const workspace = nextWorkspace(current, input.recordedAt);
  return {
    context: workspaceContextFromValues({
      contextRevision: advanceSignedSqliteInteger(
        input.parameters.expectedContextRevision,
      ).toString(),
      focus: { projectId: stored.projectId, repositoryId: stored.repositoryId },
      members: attachmentMembers(input.database, input.parameters),
      recordedAt: input.recordedAt,
      workspace,
    }),
    current,
    membership: workspaceMembershipSchema.parse(
      membershipIdentity(input.parameters),
    ),
    parameters: input.parameters,
    stored,
    workspace,
  };
};

const insertMembership = (
  database: DatabaseSync,
  membership: MembershipIdentity,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO workspace_memberships(
        workspace_id, project_id, repository_id, created_at
      ) VALUES (?, ?, ?, ?)`,
    )
    .run(
      membership.workspaceId,
      membership.projectId,
      membership.repositoryId,
      recordedAt,
    );
};

const mutateMembershipAttachment = (input: {
  readonly database: DatabaseSync;
  readonly plan: MembershipAttachmentPlan;
  readonly recordedAt: string;
}): void => {
  const { database, plan, recordedAt } = input;
  const { current, parameters, stored, workspace } = plan;
  requireWorkspaceFence(
    readWorkspace(database, parameters.workspaceId),
    parameters.expectedWorkspaceRevision,
  );
  requireContextFence(
    readContextRow(database, parameters.workspaceId),
    parameters.expectedContextRevision,
  );
  requireNewMembership(database, parameters);
  insertMembership(database, membershipIdentity(parameters), recordedAt);
  updateStoredContext({
    contextRevision: parameters.expectedContextRevision,
    database,
    projectId: stored.projectId,
    recordedAt,
    repositoryId: stored.repositoryId,
    workspaceId: parameters.workspaceId,
  });
  updateWorkspace(database, current, workspace);
};

const commitMembershipAttachment = (input: {
  readonly command: MembershipAttachInput;
  readonly database: DatabaseSync;
  readonly plan: MembershipAttachmentPlan;
  readonly recordedAt: string;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: input.database,
    input: makeMutationCommand({
      actorId: input.command.actorId,
      commandId: input.plan.parameters.commandId,
      eventPayload: input.plan.membership,
      eventType: "workspace.membership.attached",
      expectedWorkspaceRevision:
        input.plan.parameters.expectedWorkspaceRevision,
      method: "workspace.membership.attach",
      requestDigest: input.command.requestDigest,
      resultJson: JSON.stringify({
        context: input.plan.context,
        membership: input.plan.membership,
        workspace: input.plan.workspace,
      }),
      workspaceId: input.plan.parameters.workspaceId,
    }),
    mutate: () => {
      mutateMembershipAttachment(input);
    },
    recordedAt: input.recordedAt,
  });

export const attachWorkspaceMembership = (
  database: DatabaseSync,
  rawInput: MembershipAttachInput,
  recordedAt: string,
): WorkspaceMembershipAttachResult => {
  const parameters = workspaceMembershipAttachParametersSchema.parse(
    rawInput.parameters,
  );
  const command = { ...rawInput, parameters };
  const persisted = persistedWorkspaceMutation(
    database,
    command,
    "workspace.membership.attach",
  );
  const result =
    persisted ??
    commitMembershipAttachment({
      command,
      database,
      plan: prepareMembershipAttachment({ database, parameters, recordedAt }),
      recordedAt,
    });
  return workspaceMembershipResultFromCommand(parameters.commandId, result);
};

const revisionRowSchema = Schema.Struct({ revision: Schema.BigInt });
const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema);

const readRevision = (
  database: DatabaseSync,
  input: {
    readonly id: string;
    readonly idColumn: "project_id" | "repository_id";
    readonly table: "projects" | "repositories";
  },
): string => {
  const row = statementWithBigInts(
    database,
    `SELECT revision FROM ${input.table} WHERE ${input.idColumn} = ?`,
  ).get(input.id);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "A Workspace member is missing.",
    );
  }
  return decodeRevisionRow(row).revision.toString();
};

const readProjectRevision = (database: DatabaseSync, projectId: string) =>
  readRevision(database, {
    id: projectId,
    idColumn: "project_id",
    table: "projects",
  });
const readRepositoryRevision = (database: DatabaseSync, repositoryId: string) =>
  readRevision(database, {
    id: repositoryId,
    idColumn: "repository_id",
    table: "repositories",
  });

const workspaceContextFromValues = (input: {
  readonly contextRevision: string;
  readonly focus: { readonly projectId: string; readonly repositoryId: string };
  readonly members: WorkspaceContext["systemPromptInput"]["members"];
  readonly recordedAt: string;
  readonly workspace: Workspace;
}): WorkspaceContext => ({
  contextRevision: input.contextRevision,
  schemaVersion: WORKSPACE_CONTEXT_SCHEMA_VERSION,
  systemPromptInput: {
    contextRevision: input.contextRevision,
    focus: input.focus,
    members: input.members,
    schemaVersion: WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
    workspaceId: input.workspace.id,
    workspaceRevision: input.workspace.revision,
  },
  updatedAt: input.recordedAt,
  workspaceId: input.workspace.id,
  workspaceRevision: input.workspace.revision,
});

type WorkspaceSelectionPlan = {
  readonly context: WorkspaceContext;
  readonly current: Workspace;
  readonly parameters: WorkspaceSelectParameters;
  readonly workspace: Workspace;
};

const readActiveWorkspaceId = (database: DatabaseSync): string => {
  const row = database
    .prepare(
      "SELECT workspace_id AS workspaceId FROM active_workspace_context WHERE singleton = 1",
    )
    .get();
  if (row !== undefined) return decodeActiveRow(row).workspaceId;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The active Workspace context pointer is missing.",
  );
};

const requireActiveSelectionFence = (
  database: DatabaseSync,
  parameters: WorkspaceSelectParameters,
): string => {
  const activeWorkspaceId = readActiveWorkspaceId(database);
  if (activeWorkspaceId !== parameters.expectedActiveWorkspaceId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The active Workspace changed before selection was committed.",
      true,
    );
  const activeContext = readContextRow(database, activeWorkspaceId);
  if (
    activeContext.contextRevision.toString() !==
    parameters.expectedActiveContextRevision
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The active Workspace context changed before selection was committed.",
      true,
    );
  return activeWorkspaceId;
};

const requireSelectableMembership = (
  database: DatabaseSync,
  parameters: WorkspaceSelectParameters,
): void => {
  if (membershipExists(database, membershipIdentity(parameters))) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The selected repository is not a member of the Workspace.",
  );
};

const requireSelectionChanges = (input: {
  readonly activeWorkspaceId: string;
  readonly parameters: WorkspaceSelectParameters;
  readonly stored: ReturnType<typeof readContextRow>;
}): void => {
  if (
    input.activeWorkspaceId !== input.parameters.workspaceId ||
    input.stored.projectId !== input.parameters.projectId ||
    input.stored.repositoryId !== input.parameters.repositoryId
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The requested Workspace member is already selected.",
  );
};

const prepareWorkspaceSelection = (input: {
  readonly database: DatabaseSync;
  readonly parameters: WorkspaceSelectParameters;
  readonly recordedAt: string;
}): WorkspaceSelectionPlan => {
  const { database, parameters, recordedAt } = input;
  const current = readWorkspace(database, parameters.workspaceId);
  const stored = readContextRow(database, parameters.workspaceId);
  requireWorkspaceFence(current, parameters.expectedWorkspaceRevision);
  requireContextFence(stored, parameters.expectedContextRevision);
  requireSelectableMembership(database, parameters);
  requireSelectionChanges({
    activeWorkspaceId: requireActiveSelectionFence(database, parameters),
    parameters,
    stored,
  });
  const workspace = nextWorkspace(current, recordedAt);
  return {
    context: selectedContext({ database, parameters, recordedAt, workspace }),
    current,
    parameters,
    workspace,
  };
};

const selectedContext = (input: {
  readonly database: DatabaseSync;
  readonly parameters: WorkspaceSelectParameters;
  readonly recordedAt: string;
  readonly workspace: Workspace;
}): WorkspaceContext =>
  workspaceContextFromValues({
    contextRevision: advanceSignedSqliteInteger(
      input.parameters.expectedContextRevision,
    ).toString(),
    focus: {
      projectId: input.parameters.projectId,
      repositoryId: input.parameters.repositoryId,
    },
    members: readMembers(input.database, input.parameters.workspaceId),
    recordedAt: input.recordedAt,
    workspace: input.workspace,
  });

const writeActiveWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
  recordedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO active_workspace_context(singleton, workspace_id, updated_at)
       VALUES (1, ?, ?) ON CONFLICT(singleton) DO UPDATE SET
         workspace_id = excluded.workspace_id, updated_at = excluded.updated_at`,
    )
    .run(workspaceId, recordedAt);
};

const mutateWorkspaceSelection = (input: {
  readonly database: DatabaseSync;
  readonly plan: WorkspaceSelectionPlan;
  readonly recordedAt: string;
}): void => {
  const { database, plan, recordedAt } = input;
  const { current, parameters, workspace } = plan;
  const stored = readContextRow(database, parameters.workspaceId);
  requireWorkspaceFence(
    readWorkspace(database, parameters.workspaceId),
    parameters.expectedWorkspaceRevision,
  );
  requireContextFence(stored, parameters.expectedContextRevision);
  requireSelectableMembership(database, parameters);
  requireSelectionChanges({
    activeWorkspaceId: requireActiveSelectionFence(database, parameters),
    parameters,
    stored,
  });
  updateStoredContext({
    contextRevision: parameters.expectedContextRevision,
    database,
    projectId: parameters.projectId,
    recordedAt,
    repositoryId: parameters.repositoryId,
    workspaceId: parameters.workspaceId,
  });
  updateWorkspace(database, current, workspace);
  writeActiveWorkspace(database, parameters.workspaceId, recordedAt);
};

const commitWorkspaceSelection = (input: {
  readonly command: SelectInput;
  readonly database: DatabaseSync;
  readonly plan: WorkspaceSelectionPlan;
  readonly recordedAt: string;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: input.database,
    input: makeMutationCommand({
      actorId: input.command.actorId,
      commandId: input.plan.parameters.commandId,
      eventPayload: membershipIdentity(input.plan.parameters),
      eventType: "workspace.selected",
      expectedWorkspaceRevision:
        input.plan.parameters.expectedWorkspaceRevision,
      method: "workspace.select",
      requestDigest: input.command.requestDigest,
      resultJson: JSON.stringify({
        context: input.plan.context,
        workspace: input.plan.workspace,
      }),
      workspaceId: input.plan.parameters.workspaceId,
    }),
    mutate: () => {
      mutateWorkspaceSelection(input);
    },
    recordedAt: input.recordedAt,
  });

export const selectWorkspace = (
  database: DatabaseSync,
  rawInput: SelectInput,
  recordedAt: string,
): WorkspaceSelectResult => {
  const parameters = workspaceSelectParametersSchema.parse(rawInput.parameters);
  const command = { ...rawInput, parameters };
  const persisted = persistedWorkspaceMutation(
    database,
    command,
    "workspace.select",
  );
  const result =
    persisted ??
    commitWorkspaceSelection({
      command,
      database,
      plan: prepareWorkspaceSelection({ database, parameters, recordedAt }),
      recordedAt,
    });
  return workspaceSelectResultFromCommand(parameters.commandId, result);
};
