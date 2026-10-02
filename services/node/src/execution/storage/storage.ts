import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  EXECUTION_SCHEMA_VERSION,
  type ExecutionCatalogGetResult,
  executionCatalogGetResultSchema,
  type ExecutionProfile,
  executionProfileSchema,
  type ExecutionProviderDescriptor,
  executionProviderDescriptorSchema,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  type PlacementPolicy,
  placementPolicySchema,
  type Workspace,
  type WorkspaceExecutionBinding,
  type WorkspaceExecutionConfigureParameters,
  workspaceExecutionConfigureParametersSchema,
  type WorkspaceExecutionConfigureResult,
  workspaceExecutionConfigureResultSchema,
  type WorkspaceExecutionResolution,
  workspaceExecutionResolutionSchema,
  type WorkspaceExecutionSelection,
  type WorkspaceExecutionShowResult,
  workspaceExecutionShowResultSchema,
  workspaceSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import { showWorkspace } from "../../project-workspace/storage/store.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";

import {
  bindExecutionInstanceForWorkspace,
  findExecutionInstanceForWorkspace,
} from "./instance-storage.js";

const MAX_EXECUTION_RECORDS = 16;
const nullValue: null = JSON.parse("null");

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const providerRowSchema = Schema.Struct({
  binding: Schema.String,
  builtIn: Schema.BigInt,
  deploymentMode: Schema.String,
  id: Schema.String,
  kind: Schema.String,
  reason: Schema.String,
  releaseQualified: Schema.BigInt,
  revision: Schema.BigInt,
  trust: Schema.String,
});
const decodeProviderRow = Schema.decodeUnknownSync(providerRowSchema);

const profileRowSchema = Schema.Struct({
  builtIn: Schema.BigInt,
  id: Schema.String,
  name: Schema.String,
  providerId: Schema.String,
  revision: Schema.BigInt,
});
const decodeProfileRow = Schema.decodeUnknownSync(profileRowSchema);

const policyRowSchema = Schema.Struct({
  builtIn: Schema.BigInt,
  id: Schema.String,
  isNodeDefault: Schema.BigInt,
  name: Schema.String,
  revision: Schema.BigInt,
});
const decodePolicyRow = Schema.decodeUnknownSync(policyRowSchema);

const policyProfileRowSchema = Schema.Struct({ profileId: Schema.String });
const decodePolicyProfileRow = Schema.decodeUnknownSync(policyProfileRowSchema);

const bindingRowSchema = Schema.Struct({
  policyId: Schema.NullOr(Schema.String),
  profileId: Schema.NullOr(Schema.String),
});
const decodeBindingRow = Schema.decodeUnknownSync(bindingRowSchema);

const configurePayloadSchema = Schema.Struct({
  binding: Schema.optional(Schema.Unknown),
  resolution: Schema.Unknown,
  workspace: Schema.Unknown,
});
const decodeConfigurePayload = Schema.decodeUnknownSync(configurePayloadSchema);

const toProvider = (row: unknown): ExecutionProviderDescriptor => {
  const value = decodeProviderRow(row);
  return executionProviderDescriptorSchema.parse({
    binding: value.binding,
    builtIn: value.builtIn === 1n,
    deploymentMode: value.deploymentMode,
    id: value.id,
    kind: value.kind,
    reason: value.reason,
    releaseQualified: value.releaseQualified === 1n,
    revision: value.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
    trust: value.trust,
    unsupportedCapabilities: ["isolation", "ports", "snapshots"],
  });
};

const toProfile = (row: unknown): ExecutionProfile => {
  const value = decodeProfileRow(row);
  return executionProfileSchema.parse({
    builtIn: value.builtIn === 1n,
    id: value.id,
    name: value.name,
    providerId: value.providerId,
    revision: value.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
  });
};

const readPolicyProfileIds = (
  database: DatabaseSync,
  policyId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT profile_id AS profileId
       FROM execution_placement_policy_profiles
       WHERE policy_id = ? AND profile_id = ? ORDER BY ordinal LIMIT ?`,
    )
    .all(policyId, LOCAL_HOST_PROFILE_ID, MAX_EXECUTION_RECORDS + 1)
    .map((row) => decodePolicyProfileRow(row).profileId);

const toPolicy = (database: DatabaseSync, row: unknown): PlacementPolicy => {
  const value = decodePolicyRow(row);
  if (value.isNodeDefault !== 1n) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The built-in execution placement policy is not the node default.",
    );
  }
  const profileIds = readPolicyProfileIds(database, value.id);
  if (profileIds.length === 0 || profileIds.length > MAX_EXECUTION_RECORDS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The execution placement policy membership is invalid.",
    );
  }
  return placementPolicySchema.parse({
    builtIn: value.builtIn === 1n,
    id: value.id,
    name: value.name,
    profileIds,
    revision: value.revision.toString(),
    schemaVersion: EXECUTION_SCHEMA_VERSION,
  });
};

const readProviderRows = (database: DatabaseSync): readonly unknown[] =>
  statementWithBigInts(
    database,
    `SELECT provider_id AS id, provider_kind AS kind,
      deployment_mode AS deploymentMode, trust_class AS trust,
      binding_state AS binding, unavailable_reason AS reason,
      built_in AS builtIn, release_qualified AS releaseQualified, revision
     FROM execution_provider_descriptors ORDER BY provider_id LIMIT ?`,
  ).all(MAX_EXECUTION_RECORDS + 1);

const readProfileRows = (database: DatabaseSync): readonly unknown[] =>
  statementWithBigInts(
    database,
    `SELECT profile_id AS id, name, provider_id AS providerId,
      built_in AS builtIn, revision
     FROM execution_profiles WHERE profile_id = ?
     ORDER BY profile_id LIMIT ?`,
  ).all(LOCAL_HOST_PROFILE_ID, MAX_EXECUTION_RECORDS + 1);

const readPolicyRows = (database: DatabaseSync): readonly unknown[] =>
  statementWithBigInts(
    database,
    `SELECT policy_id AS id, name, is_node_default AS isNodeDefault,
      built_in AS builtIn, revision
     FROM execution_placement_policies ORDER BY policy_id LIMIT ?`,
  ).all(MAX_EXECUTION_RECORDS + 1);

const readExecutionCatalogUnchecked = (
  database: DatabaseSync,
): ExecutionCatalogGetResult => {
  const providerRows = readProviderRows(database);
  const profileRows = readProfileRows(database);
  const policyRows = readPolicyRows(database);
  if (
    providerRows.length !== 1 ||
    profileRows.length !== 1 ||
    policyRows.length !== 1
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The built-in execution catalog is incomplete or exceeds its resource limit.",
    );
  }
  return executionCatalogGetResultSchema.parse({
    defaultPolicyId: LOCAL_DEFAULT_POLICY_ID,
    method: "execution.catalog.get",
    policies: policyRows.map((row) => toPolicy(database, row)),
    profiles: profileRows.map(toProfile),
    providers: providerRows.map(toProvider),
  });
};

export const readExecutionCatalog = (
  database: DatabaseSync,
): ExecutionCatalogGetResult => {
  try {
    return readExecutionCatalogUnchecked(database);
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The built-in execution catalog is invalid.",
    );
  }
};

const readBindingSelection = (
  database: DatabaseSync,
  workspaceId: string,
): undefined | WorkspaceExecutionSelection => {
  const row = database
    .prepare(
      `SELECT profile_id AS profileId, policy_id AS policyId
       FROM workspace_execution_bindings WHERE workspace_id = ?`,
    )
    .get(workspaceId);
  if (row === undefined) return undefined;
  const value = decodeBindingRow(row);
  if (value.profileId !== null && value.policyId === null) {
    return { id: value.profileId, kind: "profile" };
  }
  if (value.profileId === null && value.policyId !== null) {
    return { id: value.policyId, kind: "policy" };
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The workspace execution binding is invalid.",
  );
};

const resolveProfileId = (
  database: DatabaseSync,
  selection: WorkspaceExecutionSelection,
): string => {
  const catalog = readExecutionCatalog(database);
  if (selection.kind === "profile") {
    if (selection.id === catalog.profiles[0].id) return selection.id;
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution profile is not available.",
    );
  }
  if (selection.id !== catalog.policies[0].id) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution placement policy is not available.",
    );
  }
  return catalog.policies[0].profileIds[0];
};

const resolveWorkspaceExecution = (input: {
  readonly database: DatabaseSync;
  readonly selection?: WorkspaceExecutionSelection;
  readonly workspace: Workspace;
}): WorkspaceExecutionResolution => {
  const selection = input.selection ?? {
    id: LOCAL_DEFAULT_POLICY_ID,
    kind: "policy" as const,
  };
  return workspaceExecutionResolutionSchema.parse({
    reason: "local_provider_unbound",
    selectedProfileId: resolveProfileId(input.database, selection),
    selection,
    source: input.selection === undefined ? "node-default" : "workspace",
    status: "unavailable",
    workspaceId: input.workspace.id,
    workspaceRevision: input.workspace.revision,
  });
};

const makeBinding = (
  workspace: Workspace,
  selection: undefined | WorkspaceExecutionSelection,
): undefined | WorkspaceExecutionBinding =>
  selection === undefined
    ? undefined
    : {
        selection,
        workspaceId: workspace.id,
        workspaceRevision: workspace.revision,
      };

export const showWorkspaceExecution = (
  database: DatabaseSync,
  workspaceId: string,
): WorkspaceExecutionShowResult => {
  const workspace = showWorkspace(database, workspaceId).workspace;
  const selection = readBindingSelection(database, workspaceId);
  const instance = findExecutionInstanceForWorkspace(database, workspaceId);
  return workspaceExecutionShowResultSchema.parse({
    ...(selection === undefined
      ? {}
      : { binding: makeBinding(workspace, selection) }),
    ...(instance === undefined ? {} : { instance }),
    method: "workspace.execution.show",
    resolution: resolveWorkspaceExecution({ database, selection, workspace }),
    workspace,
  });
};

export const workspaceExecutionConfigureResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): WorkspaceExecutionConfigureResult => {
  try {
    const payload = decodeConfigurePayload(JSON.parse(result.resultJson));
    return workspaceExecutionConfigureResultSchema.parse({
      ...(payload.binding === undefined ? {} : { binding: payload.binding }),
      delivery: result.duplicate ? "duplicate" : "new",
      method: "workspace.execution.configure",
      receipt: commandReceiptFromPersisted(commandId, result),
      resolution: payload.resolution,
      workspace: payload.workspace,
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted workspace execution configuration is invalid.",
    );
  }
};

const nextWorkspace = (
  workspace: Workspace,
  expectedRevision: string,
  recordedAt: string,
): Workspace => {
  if (workspace.state !== "ready" || workspace.revision !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before execution selection was configured.",
      true,
    );
  }
  return workspaceSchema.parse({
    ...workspace,
    revision: advanceSignedSqliteInteger(expectedRevision).toString(),
    updatedAt: recordedAt,
  });
};

const deleteBinding = (database: DatabaseSync, workspaceId: string): void => {
  database
    .prepare("DELETE FROM workspace_execution_bindings WHERE workspace_id = ?")
    .run(workspaceId);
};

type SetConfigurationParameters = Extract<
  WorkspaceExecutionConfigureParameters,
  { operation: "set" }
>;

const upsertBinding = (
  database: DatabaseSync,
  parameters: SetConfigurationParameters,
  recordedAt: string,
): void => {
  resolveProfileId(database, parameters.selection);
  database
    .prepare(
      `INSERT INTO workspace_execution_bindings(
        workspace_id, profile_id, policy_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        profile_id = excluded.profile_id,
        policy_id = excluded.policy_id,
        updated_at = excluded.updated_at`,
    )
    .run(
      parameters.workspaceId,
      parameters.selection.kind === "profile"
        ? parameters.selection.id
        : nullValue,
      parameters.selection.kind === "policy"
        ? parameters.selection.id
        : nullValue,
      recordedAt,
      recordedAt,
    );
};

const persistBinding = (
  database: DatabaseSync,
  parameters: WorkspaceExecutionConfigureParameters,
  recordedAt: string,
): void => {
  if (parameters.operation === "clear") {
    deleteBinding(database, parameters.workspaceId);
  } else {
    upsertBinding(database, parameters, recordedAt);
  }
};

const updateWorkspace = (
  database: DatabaseSync,
  previous: Workspace,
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
      next.id,
      BigInt(previous.revision),
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before execution selection was configured.",
      true,
    );
  }
};

type ConfigureStoreInput = {
  readonly actorId: string;
  readonly parameters: WorkspaceExecutionConfigureParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

type PreparedConfiguration = {
  readonly binding?: WorkspaceExecutionBinding;
  readonly parameters: WorkspaceExecutionConfigureParameters;
  readonly previous: Workspace;
  readonly resolution: WorkspaceExecutionResolution;
  readonly selection?: WorkspaceExecutionSelection;
  readonly workspace: Workspace;
};

const prepareConfiguration = (
  database: DatabaseSync,
  rawParameters: WorkspaceExecutionConfigureParameters,
  recordedAt: string,
): PreparedConfiguration => {
  const parameters =
    workspaceExecutionConfigureParametersSchema.parse(rawParameters);
  const previous = showWorkspace(database, parameters.workspaceId).workspace;
  const workspace = nextWorkspace(
    previous,
    parameters.expectedRevision,
    recordedAt,
  );
  const selection =
    parameters.operation === "set" ? parameters.selection : undefined;
  const binding = makeBinding(workspace, selection);
  const resolution = resolveWorkspaceExecution({
    database,
    selection,
    workspace,
  });
  return {
    ...(binding === undefined ? {} : { binding }),
    parameters,
    previous,
    resolution,
    ...(selection === undefined ? {} : { selection }),
    workspace,
  };
};

const makeConfigureCommand = (
  input: ConfigureStoreInput,
  prepared: PreparedConfiguration,
): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: prepared.workspace.id,
  aggregateType: "workspace",
  commandId: prepared.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    operation: prepared.parameters.operation,
    ...(prepared.selection === undefined
      ? {}
      : { selection: prepared.selection }),
    workspaceId: prepared.workspace.id,
  }),
  eventType: "workspace.execution.configured",
  expectedRevision: BigInt(prepared.parameters.expectedRevision),
  method: "workspace.execution.configure",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    ...(prepared.binding === undefined ? {} : { binding: prepared.binding }),
    resolution: prepared.resolution,
    workspace: prepared.workspace,
  }),
  targetId: prepared.workspace.id,
  targetType: "workspace",
});

const replayConfiguration = (
  database: DatabaseSync,
  input: ConfigureStoreInput,
  parameters: WorkspaceExecutionConfigureParameters,
): undefined | WorkspaceExecutionConfigureResult => {
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "workspace.execution.configure",
    requestDigest: input.requestDigest,
  });
  return existing === undefined
    ? undefined
    : workspaceExecutionConfigureResultFromCommand(
        parameters.commandId,
        existing,
      );
};

const persistPreparedConfiguration = (
  database: DatabaseSync,
  prepared: PreparedConfiguration,
  recordedAt: string,
): void => {
  persistBinding(database, prepared.parameters, recordedAt);
  updateWorkspace(database, prepared.previous, prepared.workspace);
  if (prepared.parameters.operation === "set") {
    bindExecutionInstanceForWorkspace(
      database,
      prepared.workspace.id,
      recordedAt,
    );
  }
};

export const configureWorkspaceExecution = (
  database: DatabaseSync,
  input: ConfigureStoreInput,
): WorkspaceExecutionConfigureResult => {
  const parameters = workspaceExecutionConfigureParametersSchema.parse(
    input.parameters,
  );
  const replay = replayConfiguration(database, input, parameters);
  if (replay !== undefined) return replay;
  const prepared = prepareConfiguration(database, parameters, input.recordedAt);
  const result = commitCommandWithMutation({
    database,
    input: makeConfigureCommand(input, prepared),
    mutate: () => {
      persistPreparedConfiguration(database, prepared, input.recordedAt);
    },
    recordedAt: input.recordedAt,
  });
  return workspaceExecutionConfigureResultFromCommand(
    prepared.parameters.commandId,
    result,
  );
};

export const executionStoreInternals = {
  configureWorkspaceExecution,
  readExecutionCatalog,
  showWorkspaceExecution,
} as const;
