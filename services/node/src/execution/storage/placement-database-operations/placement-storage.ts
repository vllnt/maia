import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { LOCAL_DEFAULT_POLICY_ID } from "@maiaos/protocol";
import {
  type AttemptPlacement,
  type AttemptPlacementCreateParameters,
  attemptPlacementCreateParametersSchema,
  type AttemptPlacementCreateResult,
  attemptPlacementCreateResultSchema,
  attemptPlacementSchema,
  type ExecutionPlacementShowParameters,
  executionPlacementShowParametersSchema,
  type ExecutionPlacementShowResult,
  executionPlacementShowResultSchema,
  type SessionPlacement,
  type SessionPlacementCreateParameters,
  sessionPlacementCreateParametersSchema,
  type SessionPlacementCreateResult,
  sessionPlacementCreateResultSchema,
  sessionPlacementSchema,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";

const ACTOR_ID = "actor_local_user";
const SQL_NULL: null = JSON.parse("null");
const AGGREGATE_TYPE = "execution-placement";
const PLACEMENT_CREATE_METHOD = "execution.placement.create";

const placementRowSchema = Schema.Struct({
  attemptId: Schema.NullOr(Schema.String),
  attemptRevision: Schema.NullOr(Schema.BigInt),
  createdAt: Schema.String,
  fencingEpoch: Schema.BigInt,
  id: Schema.String,
  instanceId: Schema.String,
  instanceRevision: Schema.BigInt,
  kind: Schema.String,
  policyId: Schema.NullOr(Schema.String),
  policyRevision: Schema.NullOr(Schema.BigInt),
  profileId: Schema.String,
  profileRevision: Schema.BigInt,
  revision: Schema.BigInt,
  runId: Schema.NullOr(Schema.String),
  selectionId: Schema.String,
  selectionKind: Schema.String,
  selectionRevision: Schema.BigInt,
  selectionSource: Schema.String,
  sessionId: Schema.NullOr(Schema.String),
  sessionRevision: Schema.NullOr(Schema.BigInt),
  taskId: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});
type PlacementRow = typeof placementRowSchema.Type;
const decodePlacementRow = Schema.decodeUnknownSync(placementRowSchema);

const placementSelect = `SELECT placement_id AS id, placement_kind AS kind,
 session_id AS sessionId, session_revision AS sessionRevision,
 run_id AS runId, task_id AS taskId, attempt_id AS attemptId,
 attempt_revision AS attemptRevision, workspace_id AS workspaceId,
 workspace_revision AS workspaceRevision, instance_id AS instanceId,
 instance_revision AS instanceRevision, profile_id AS profileId,
 profile_revision AS profileRevision, selection_kind AS selectionKind,
 selection_source AS selectionSource, selection_id AS selectionId,
 selection_revision AS selectionRevision, policy_id AS policyId,
 policy_revision AS policyRevision, revision, fencing_epoch AS fencingEpoch,
 created_at AS createdAt, updated_at AS updatedAt
 FROM execution_placements`;

const commonPlacement = (row: PlacementRow) => ({
  authority: {
    reason: "local_provider_unbound" as const,
    status: "unavailable" as const,
  },
  createdAt: row.createdAt,
  fencingEpoch: row.fencingEpoch.toString(),
  id: row.id,
  instanceId: row.instanceId,
  instanceRevision: row.instanceRevision.toString(),
  lease: {
    reason: "worker_lease_unimplemented" as const,
    status: "unavailable" as const,
  },
  profileId: row.profileId,
  profileRevision: row.profileRevision.toString(),
  revision: row.revision.toString(),
  schemaVersion: "maia.execution-placement/v1alpha1" as const,
  selection: {
    id: row.selectionId,
    kind: row.selectionKind,
    revision: row.selectionRevision.toString(),
    source: row.selectionSource,
  },
  state: "current" as const,
  updatedAt: row.updatedAt,
  workspaceId: row.workspaceId,
  workspaceRevision: row.workspaceRevision.toString(),
});

const placementFromRow = (
  row: PlacementRow,
): AttemptPlacement | SessionPlacement => {
  const common = commonPlacement(row);
  return row.kind === "session"
    ? sessionPlacementSchema.parse({
        ...common,
        kind: "session",
        sessionId: row.sessionId,
        sessionRevision: row.sessionRevision?.toString(),
      })
    : attemptPlacementSchema.parse({
        ...common,
        attemptId: row.attemptId,
        attemptRevision: row.attemptRevision?.toString(),
        kind: "attempt",
        runId: row.runId,
        taskId: row.taskId,
      });
};

const readPlacementBy = (
  database: DatabaseSync,
  where: string,
  value: string,
): AttemptPlacement | SessionPlacement | undefined => {
  const statement = database.prepare(`${placementSelect} WHERE ${where}`);
  statement.setReadBigInts(true);
  const row = statement.get(value);
  return row === undefined
    ? undefined
    : placementFromRow(decodePlacementRow(row));
};

export const readSessionPlacement = (
  database: DatabaseSync,
  sessionId: string,
): SessionPlacement | undefined => {
  const placement = readPlacementBy(database, "session_id = ?", sessionId);
  return placement?.kind === "session" ? placement : undefined;
};

export const showExecutionPlacement = (
  database: DatabaseSync,
  rawParameters: ExecutionPlacementShowParameters,
): ExecutionPlacementShowResult => {
  const parameters =
    executionPlacementShowParametersSchema.parse(rawParameters);
  const placement =
    parameters.kind === "session"
      ? readSessionPlacement(database, parameters.ownerId)
      : readAttemptPlacement(database, parameters.ownerId);
  if (placement !== undefined)
    return executionPlacementShowResultSchema.parse({
      method: "execution.placement.show",
      placement,
    });
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The execution placement was not found.",
  );
};

export const readAttemptPlacement = (
  database: DatabaseSync,
  attemptId: string,
): AttemptPlacement | undefined => {
  const placement = readPlacementBy(database, "attempt_id = ?", attemptId);
  return placement?.kind === "attempt" ? placement : undefined;
};

const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const sessionPlacementRequestDigest = (
  parameters: SessionPlacementCreateParameters,
): string =>
  hash([
    PLACEMENT_CREATE_METHOD,
    sessionPlacementCreateParametersSchema.parse(parameters),
  ]);
export const attemptPlacementRequestDigest = (
  parameters: AttemptPlacementCreateParameters,
): string =>
  hash([
    PLACEMENT_CREATE_METHOD,
    attemptPlacementCreateParametersSchema.parse(parameters),
  ]);

const requireDigest = (actual: string, expected: string): void => {
  if (actual === expected) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The execution placement request digest is invalid.",
  );
};

const scalarRowSchema = Schema.Struct({
  revision: Schema.BigInt,
  workspaceId: Schema.String,
});
const attemptIdentityRowSchema = Schema.Struct({
  revision: Schema.BigInt,
  runId: Schema.String,
  taskId: Schema.String,
  workspaceId: Schema.String,
});
const instanceRowSchema = Schema.Struct({
  profileId: Schema.String,
  revision: Schema.BigInt,
  workspaceId: Schema.String,
});
const decodeScalarRow = Schema.decodeUnknownSync(scalarRowSchema);
const decodeAttemptIdentityRow = Schema.decodeUnknownSync(
  attemptIdentityRowSchema,
);
const decodeInstanceRow = Schema.decodeUnknownSync(instanceRowSchema);

const readSessionIdentity = (database: DatabaseSync, sessionId: string) => {
  const statement = database.prepare(
    `SELECT workspace_id AS workspaceId, revision FROM sessions WHERE session_id = ?`,
  );
  statement.setReadBigInts(true);
  const row = statement.get(sessionId);
  if (row !== undefined) return decodeScalarRow(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Session was not found.",
  );
};

const readAttemptIdentity = (database: DatabaseSync, attemptId: string) => {
  const statement = database.prepare(
    `SELECT run.workspace_id AS workspaceId, attempt.revision,
       attempt.run_id AS runId, attempt.task_id AS taskId
     FROM orchestration_attempts AS attempt
     JOIN orchestration_runs AS run ON run.run_id = attempt.run_id
     WHERE attempt.attempt_id = ?`,
  );
  statement.setReadBigInts(true);
  const row = statement.get(attemptId);
  if (row !== undefined) return decodeAttemptIdentityRow(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Attempt was not found.",
  );
};

const readWorkspaceRevision = (
  database: DatabaseSync,
  workspaceId: string,
): bigint => {
  const statement = database.prepare(
    "SELECT revision FROM workspaces WHERE workspace_id = ? AND state = 'ready'",
  );
  statement.setReadBigInts(true);
  const row = statement.get(workspaceId) as
    undefined | { readonly revision?: bigint };
  if (typeof row?.revision === "bigint") return row.revision;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Workspace was not found.",
  );
};

const readInstanceIdentity = (database: DatabaseSync, instanceId: string) => {
  const statement = database.prepare(
    `SELECT workspace_id AS workspaceId, profile_id AS profileId, revision
     FROM execution_instances WHERE instance_id = ? AND state = 'folder-bound'`,
  );
  statement.setReadBigInts(true);
  const row = statement.get(instanceId);
  if (row !== undefined) return decodeInstanceRow(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The execution instance was not found.",
  );
};

type ResolvedSelection = {
  readonly policyId?: string;
  readonly policyRevision?: bigint;
  readonly profileId: string;
  readonly profileRevision: bigint;
  readonly selectionId: string;
  readonly selectionKind: "policy" | "profile";
  readonly selectionRevision: bigint;
  readonly selectionSource: "node-default" | "workspace";
};
const selectionRowSchema = Schema.Struct({
  policyId: Schema.NullOr(Schema.String),
  profileId: Schema.String,
  profileRevision: Schema.BigInt,
  selectionRevision: Schema.BigInt,
});
const decodeSelectionRow = Schema.decodeUnknownSync(selectionRowSchema);

const resolvePolicySelection = (
  database: DatabaseSync,
  policyId: string,
  source: ResolvedSelection["selectionSource"],
): ResolvedSelection => {
  const statement = database.prepare(
    `SELECT policy.policy_id AS policyId, policy.revision AS selectionRevision,
       profile.profile_id AS profileId, profile.revision AS profileRevision
     FROM execution_placement_policies AS policy
     JOIN execution_placement_policy_profiles AS membership
       ON membership.policy_id = policy.policy_id AND membership.ordinal = 0
     JOIN execution_profiles AS profile ON profile.profile_id = membership.profile_id
     WHERE policy.policy_id = ?`,
  );
  statement.setReadBigInts(true);
  const selected = decodeSelectionRow(statement.get(policyId));
  return {
    policyId: selected.policyId ?? undefined,
    policyRevision: selected.selectionRevision,
    profileId: selected.profileId,
    profileRevision: selected.profileRevision,
    selectionId: policyId,
    selectionKind: "policy",
    selectionRevision: selected.selectionRevision,
    selectionSource: source,
  };
};

const resolveProfileSelection = (
  database: DatabaseSync,
  profileId: string,
): ResolvedSelection => {
  const statement = database.prepare(
    `SELECT NULL AS policyId, profile_id AS profileId,
       revision AS profileRevision, revision AS selectionRevision
     FROM execution_profiles WHERE profile_id = ?`,
  );
  statement.setReadBigInts(true);
  const selected = decodeSelectionRow(statement.get(profileId));
  return {
    profileId,
    profileRevision: selected.profileRevision,
    selectionId: profileId,
    selectionKind: "profile",
    selectionRevision: selected.selectionRevision,
    selectionSource: "workspace",
  };
};

const resolveSelection = (
  database: DatabaseSync,
  workspaceId: string,
): ResolvedSelection => {
  const binding = database
    .prepare(
      `SELECT profile_id AS profileId, policy_id AS policyId
       FROM workspace_execution_bindings WHERE workspace_id = ?`,
    )
    .get(workspaceId) as
    | undefined
    | { readonly policyId?: null | string; readonly profileId?: null | string };
  if (binding?.profileId != undefined)
    return resolveProfileSelection(database, binding.profileId);
  if (binding?.policyId != undefined)
    return resolvePolicySelection(database, binding.policyId, "workspace");
  return resolvePolicySelection(
    database,
    LOCAL_DEFAULT_POLICY_ID,
    "node-default",
  );
};

const requireExpected = (
  actual: bigint,
  expected: string,
  label: string,
): void => {
  if (actual.toString() === expected) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    `The ${label} revision changed before placement.`,
    true,
  );
};

const placementId = (): string =>
  `placement_${randomUUID().replaceAll("-", "")}`;

const unavailablePlacementAuthority = {
  reason: "local_provider_unbound" as const,
  status: "unavailable" as const,
};
const unavailablePlacementLease = {
  reason: "worker_lease_unimplemented" as const,
  status: "unavailable" as const,
};
type PlacementCommonInput = {
  readonly instance: ReturnType<typeof readInstanceIdentity>;
  readonly instanceId: string;
  readonly placementId: string;
  readonly recordedAt: string;
  readonly selection: ResolvedSelection;
  readonly workspaceRevision: bigint;
};
const placementCommon = (input: PlacementCommonInput) => ({
  authority: unavailablePlacementAuthority,
  createdAt: input.recordedAt,
  fencingEpoch: "1" as const,
  id: input.placementId,
  instanceId: input.instanceId,
  instanceRevision: input.instance.revision.toString(),
  lease: unavailablePlacementLease,
  profileId: input.selection.profileId,
  profileRevision: input.selection.profileRevision.toString(),
  revision: "1" as const,
  schemaVersion: "maia.execution-placement/v1alpha1" as const,
  selection: {
    id: input.selection.selectionId,
    kind: input.selection.selectionKind,
    revision: input.selection.selectionRevision.toString(),
    source: input.selection.selectionSource,
  },
  state: "current" as const,
  updatedAt: input.recordedAt,
  workspaceId: input.instance.workspaceId,
  workspaceRevision: input.workspaceRevision.toString(),
});

type CommandResultInput<TPlacement> = {
  readonly commandId: string;
  readonly method: typeof PLACEMENT_CREATE_METHOD;
  readonly placement: TPlacement;
  readonly result: PersistedCommandResult;
};
const commandResult = <TPlacement extends AttemptPlacement | SessionPlacement>(
  input: CommandResultInput<TPlacement>,
) => ({
  delivery: input.result.duplicate ? ("duplicate" as const) : ("new" as const),
  method: input.method,
  placement: input.placement,
  receipt: commandReceiptFromPersisted(input.commandId, input.result),
});

const decodePersistedPlacement = (
  result: PersistedCommandResult,
): AttemptPlacement | SessionPlacement => {
  try {
    const value: unknown = JSON.parse(result.resultJson);
    return value !== null &&
      typeof value === "object" &&
      "kind" in value &&
      value.kind === "session"
      ? sessionPlacementSchema.parse(value)
      : attemptPlacementSchema.parse(value);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted execution placement is invalid.",
    );
  }
};

const placementCommand = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: typeof PLACEMENT_CREATE_METHOD;
  readonly placement: AttemptPlacement | SessionPlacement;
  readonly requestDigest: string;
}): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.placement.id,
  aggregateType: AGGREGATE_TYPE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    fencingEpoch: input.placement.fencingEpoch,
    instanceId: input.placement.instanceId,
    kind: input.placement.kind,
    workspaceId: input.placement.workspaceId,
  }),
  eventType: "execution.placement.created",
  expectedRevision: 0n,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify(input.placement),
  targetId: input.placement.id,
  targetType: AGGREGATE_TYPE,
});

const placementOwnerValues = (
  placement: AttemptPlacement | SessionPlacement,
): readonly (bigint | string | typeof SQL_NULL)[] =>
  placement.kind === "session"
    ? [
        placement.sessionId,
        BigInt(placement.sessionRevision),
        SQL_NULL,
        SQL_NULL,
        SQL_NULL,
        SQL_NULL,
      ]
    : [
        SQL_NULL,
        SQL_NULL,
        placement.runId,
        placement.taskId,
        placement.attemptId,
        BigInt(placement.attemptRevision),
      ];

const placementValues = (
  placement: AttemptPlacement | SessionPlacement,
): readonly (bigint | string | typeof SQL_NULL)[] => {
  const policy =
    placement.selection.kind === "policy"
      ? { id: placement.selection.id, revision: placement.selection.revision }
      : undefined;
  return [
    placement.id,
    placement.kind,
    ...placementOwnerValues(placement),
    placement.workspaceId,
    BigInt(placement.workspaceRevision),
    placement.instanceId,
    BigInt(placement.instanceRevision),
    placement.profileId,
    BigInt(placement.profileRevision),
    placement.selection.kind,
    placement.selection.source,
    placement.selection.id,
    BigInt(placement.selection.revision),
    policy?.id ?? SQL_NULL,
    policy === undefined ? SQL_NULL : BigInt(policy.revision),
    placement.createdAt,
    placement.updatedAt,
  ];
};

const insertPlacement = (
  database: DatabaseSync,
  placement: AttemptPlacement | SessionPlacement,
): void => {
  database
    .prepare(
      `INSERT INTO execution_placements(
    placement_id, placement_kind, session_id, session_revision,
    run_id, task_id, attempt_id, attempt_revision,
    workspace_id, workspace_revision, instance_id, instance_revision,
    profile_id, profile_revision, selection_kind, selection_source,
    selection_id, selection_revision, policy_id, policy_revision,
    state, authority_status, authority_reason, lease_status,
    lease_unavailable_reason, revision, fencing_epoch, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
    'current', 'unavailable', 'local_provider_unbound', 'unavailable',
    'worker_lease_unimplemented', 1, 1, ?, ?)`,
    )
    .run(...placementValues(placement));
};

const commitPlacement = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly method: typeof PLACEMENT_CREATE_METHOD;
  readonly placement: AttemptPlacement | SessionPlacement;
  readonly recordedAt: string;
  readonly requestDigest: string;
}): PersistedCommandResult => {
  try {
    return commitCommandWithMutation({
      database: input.database,
      input: placementCommand(input),
      mutate: () => {
        insertPlacement(input.database, input.placement);
      },
      recordedAt: input.recordedAt,
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The execution placement conflicts with current authority.",
      true,
    );
  }
};

type PlacementCreateInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

type PlacementTarget = {
  readonly instance: ReturnType<typeof readInstanceIdentity>;
  readonly selection: ResolvedSelection;
  readonly workspaceRevision: bigint;
};

const requirePlacementActor = (actorId: string): void => {
  if (actorId === ACTOR_ID) return;
  throw makeNodeRuntimeError(
    "authentication_failed",
    "The placement actor is invalid.",
  );
};

type ResolvePlacementTargetInput = {
  readonly database: DatabaseSync;
  readonly expectedInstanceRevision: string;
  readonly expectedOwnerRevision: string;
  readonly expectedWorkspaceRevision: string;
  readonly instanceId: string;
  readonly ownerLabel: "Attempt" | "Session";
  readonly ownerRevision: bigint;
  readonly workspaceId: string;
};
const requirePlacementTargetRevisions = (
  input: ResolvePlacementTargetInput,
  instance: ReturnType<typeof readInstanceIdentity>,
  workspaceRevision: bigint,
): void => {
  requireExpected(
    input.ownerRevision,
    input.expectedOwnerRevision,
    input.ownerLabel,
  );
  requireExpected(
    workspaceRevision,
    input.expectedWorkspaceRevision,
    "Workspace",
  );
  requireExpected(
    instance.revision,
    input.expectedInstanceRevision,
    "instance",
  );
};
const resolvePlacementTarget = (
  input: ResolvePlacementTargetInput,
): PlacementTarget => {
  const instance = readInstanceIdentity(input.database, input.instanceId);
  const workspaceRevision = readWorkspaceRevision(
    input.database,
    input.workspaceId,
  );
  requirePlacementTargetRevisions(input, instance, workspaceRevision);
  if (instance.workspaceId !== input.workspaceId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The ${input.ownerLabel} and instance Workspaces differ.`,
    );
  const selection = resolveSelection(input.database, input.workspaceId);
  if (selection.profileId !== instance.profileId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The instance profile differs from placement selection.",
    );
  return { instance, selection, workspaceRevision };
};

const existingPlacementCommand = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly method: typeof PLACEMENT_CREATE_METHOD;
  readonly requestDigest: string;
}): PersistedCommandResult | undefined =>
  findPersistedCommand(input.database, {
    actorId: input.actorId,
    commandId: input.commandId,
    method: input.method,
    requestDigest: input.requestDigest,
  });

const sessionPlacementResult = (input: {
  readonly commandId: string;
  readonly placement: SessionPlacement;
  readonly result: PersistedCommandResult;
}): SessionPlacementCreateResult =>
  sessionPlacementCreateResultSchema.parse(
    commandResult({ ...input, method: PLACEMENT_CREATE_METHOD }),
  );

const attemptPlacementResult = (input: {
  readonly commandId: string;
  readonly placement: AttemptPlacement;
  readonly result: PersistedCommandResult;
}): AttemptPlacementCreateResult =>
  attemptPlacementCreateResultSchema.parse(
    commandResult({ ...input, method: PLACEMENT_CREATE_METHOD }),
  );

const persistedSessionPlacement = (
  result: PersistedCommandResult | undefined,
): SessionPlacement | undefined => {
  if (result === undefined) return undefined;
  const placement = decodePersistedPlacement(result);
  if (placement.kind === "session") return placement;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Session placement result is invalid.",
  );
};

const persistedAttemptPlacement = (
  result: PersistedCommandResult | undefined,
): AttemptPlacement | undefined => {
  if (result === undefined) return undefined;
  const placement = decodePersistedPlacement(result);
  if (placement.kind === "attempt") return placement;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Attempt placement result is invalid.",
  );
};

const persistSessionPlacement = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly parameters: SessionPlacementCreateParameters;
  readonly placement: SessionPlacement;
  readonly recordedAt: string;
  readonly requestDigest: string;
}): SessionPlacementCreateResult => {
  const result = commitPlacement({
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    database: input.database,
    method: PLACEMENT_CREATE_METHOD,
    placement: input.placement,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
  });
  return sessionPlacementResult({
    commandId: input.parameters.commandId,
    placement: input.placement,
    result,
  });
};

const persistAttemptPlacement = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly parameters: AttemptPlacementCreateParameters;
  readonly placement: AttemptPlacement;
  readonly recordedAt: string;
  readonly requestDigest: string;
}): AttemptPlacementCreateResult => {
  const result = commitPlacement({
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    database: input.database,
    method: PLACEMENT_CREATE_METHOD,
    placement: input.placement,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
  });
  return attemptPlacementResult({
    commandId: input.parameters.commandId,
    placement: input.placement,
    result,
  });
};

const replaySessionPlacement = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly parameters: SessionPlacementCreateParameters;
  readonly requestDigest: string;
}): SessionPlacementCreateResult | undefined => {
  const result = existingPlacementCommand({
    ...input,
    commandId: input.parameters.commandId,
    method: PLACEMENT_CREATE_METHOD,
  });
  const placement = persistedSessionPlacement(result);
  return placement === undefined || result === undefined
    ? undefined
    : sessionPlacementResult({
        commandId: input.parameters.commandId,
        placement,
        result,
      });
};

const replayAttemptPlacement = (input: {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly parameters: AttemptPlacementCreateParameters;
  readonly requestDigest: string;
}): AttemptPlacementCreateResult | undefined => {
  const result = existingPlacementCommand({
    ...input,
    commandId: input.parameters.commandId,
    method: PLACEMENT_CREATE_METHOD,
  });
  const placement = persistedAttemptPlacement(result);
  return placement === undefined || result === undefined
    ? undefined
    : attemptPlacementResult({
        commandId: input.parameters.commandId,
        placement,
        result,
      });
};

const prepareSessionPlacement = (input: {
  readonly database: DatabaseSync;
  readonly parameters: SessionPlacementCreateParameters;
  readonly recordedAt: string;
}): SessionPlacement => {
  const owner = readSessionIdentity(input.database, input.parameters.sessionId);
  const target = resolvePlacementTarget({
    database: input.database,
    expectedInstanceRevision: input.parameters.expectedInstanceRevision,
    expectedOwnerRevision: input.parameters.expectedSessionRevision,
    expectedWorkspaceRevision: input.parameters.expectedWorkspaceRevision,
    instanceId: input.parameters.instanceId,
    ownerLabel: "Session",
    ownerRevision: owner.revision,
    workspaceId: owner.workspaceId,
  });
  return sessionPlacementSchema.parse({
    ...placementCommon({
      ...target,
      instanceId: input.parameters.instanceId,
      placementId: placementId(),
      recordedAt: input.recordedAt,
    }),
    kind: "session",
    sessionId: input.parameters.sessionId,
    sessionRevision: owner.revision.toString(),
  });
};

const requireAttemptCorrelation = (
  owner: ReturnType<typeof readAttemptIdentity>,
  parameters: AttemptPlacementCreateParameters,
): void => {
  if (owner.runId === parameters.runId && owner.taskId === parameters.taskId)
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Attempt does not match its requested Run and Task.",
  );
};

const attemptOwnerProjection = (
  owner: ReturnType<typeof readAttemptIdentity>,
  parameters: AttemptPlacementCreateParameters,
) => ({
  attemptId: parameters.attemptId,
  attemptRevision: owner.revision.toString(),
  kind: "attempt" as const,
  runId: parameters.runId,
  taskId: parameters.taskId,
});

const prepareAttemptPlacement = (input: {
  readonly database: DatabaseSync;
  readonly parameters: AttemptPlacementCreateParameters;
  readonly recordedAt: string;
}): AttemptPlacement => {
  const owner = readAttemptIdentity(input.database, input.parameters.attemptId);
  requireAttemptCorrelation(owner, input.parameters);
  const target = resolvePlacementTarget({
    database: input.database,
    expectedInstanceRevision: input.parameters.expectedInstanceRevision,
    expectedOwnerRevision: input.parameters.expectedAttemptRevision,
    expectedWorkspaceRevision: input.parameters.expectedWorkspaceRevision,
    instanceId: input.parameters.instanceId,
    ownerLabel: "Attempt",
    ownerRevision: owner.revision,
    workspaceId: owner.workspaceId,
  });
  return attemptPlacementSchema.parse({
    ...placementCommon({
      ...target,
      instanceId: input.parameters.instanceId,
      placementId: placementId(),
      recordedAt: input.recordedAt,
    }),
    ...attemptOwnerProjection(owner, input.parameters),
  });
};

export const createSessionPlacement = (
  database: DatabaseSync,
  input: PlacementCreateInput<SessionPlacementCreateParameters>,
  recordedAt: string,
): SessionPlacementCreateResult => {
  const parameters = sessionPlacementCreateParametersSchema.parse(
    input.parameters,
  );
  requirePlacementActor(input.actorId);
  requireDigest(input.requestDigest, sessionPlacementRequestDigest(parameters));
  const replay = replaySessionPlacement({ ...input, database, parameters });
  if (replay !== undefined) return replay;
  return persistSessionPlacement({
    ...input,
    database,
    parameters,
    placement: prepareSessionPlacement({ database, parameters, recordedAt }),
    recordedAt,
  });
};

export const createAttemptPlacement = (
  database: DatabaseSync,
  input: PlacementCreateInput<AttemptPlacementCreateParameters>,
  recordedAt: string,
): AttemptPlacementCreateResult => {
  const parameters = attemptPlacementCreateParametersSchema.parse(
    input.parameters,
  );
  requirePlacementActor(input.actorId);
  requireDigest(input.requestDigest, attemptPlacementRequestDigest(parameters));
  const replay = replayAttemptPlacement({ ...input, database, parameters });
  if (replay !== undefined) return replay;
  return persistAttemptPlacement({
    ...input,
    database,
    parameters,
    placement: prepareAttemptPlacement({ database, parameters, recordedAt }),
    recordedAt,
  });
};

const requireCurrentPlacement = (
  placement: AttemptPlacement | SessionPlacement | undefined,
  input: {
    readonly expectedFencingEpoch: string;
    readonly expectedRevision: string;
    readonly instanceId: string;
  },
): AttemptPlacement | SessionPlacement => {
  if (
    placement?.instanceId === input.instanceId &&
    placement.revision === input.expectedRevision &&
    placement.fencingEpoch === input.expectedFencingEpoch
  )
    return placement;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The current execution placement fence does not match.",
    true,
  );
};

export const requireCurrentSessionPlacement = (
  database: DatabaseSync,
  input: {
    readonly expectedFencingEpoch: string;
    readonly expectedRevision: string;
    readonly instanceId: string;
    readonly sessionId: string;
  },
): SessionPlacement => {
  const placement = requireCurrentPlacement(
    readSessionPlacement(database, input.sessionId),
    input,
  );
  if (placement.kind === "session") return placement;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Session placement kind is invalid.",
  );
};

export const requireCurrentAttemptPlacement = (
  database: DatabaseSync,
  input: {
    readonly attemptId: string;
    readonly expectedFencingEpoch: string;
    readonly expectedRevision: string;
    readonly instanceId: string;
  },
): AttemptPlacement => {
  const placement = requireCurrentPlacement(
    readAttemptPlacement(database, input.attemptId),
    input,
  );
  if (placement.kind === "attempt") return placement;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Attempt placement kind is invalid.",
  );
};

type SessionPlacementFenceInput = {
  readonly expectedFencingEpoch: string;
  readonly expectedRevision: string;
  readonly recordedAt: string;
  readonly sessionId: string;
};

const updateSessionPlacementFence = (
  database: DatabaseSync,
  input: SessionPlacementFenceInput,
) =>
  database
    .prepare(
      `UPDATE execution_placements
       SET revision = revision + 1, fencing_epoch = fencing_epoch + 1,
       updated_at = ?
       WHERE session_id = ? AND placement_kind = 'session' AND state = 'current'
         AND revision = ? AND fencing_epoch = ?`,
    )
    .run(
      input.recordedAt,
      input.sessionId,
      BigInt(input.expectedRevision),
      BigInt(input.expectedFencingEpoch),
    );

const relocationFenceChanged =
  "The Session placement fence changed before relocation cutover.";

const requireSessionPlacement = (
  database: DatabaseSync,
  sessionId: string,
): SessionPlacement => {
  const placement = readSessionPlacement(database, sessionId);
  if (placement !== undefined) return placement;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The fenced Session placement is missing.",
  );
};

export const advanceSessionPlacementFence = (
  database: DatabaseSync,
  input: SessionPlacementFenceInput,
): SessionPlacement => {
  const current = readSessionPlacement(database, input.sessionId);
  if (
    current?.revision !== input.expectedRevision ||
    current.fencingEpoch !== input.expectedFencingEpoch
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      relocationFenceChanged,
      true,
    );
  }
  if (updateSessionPlacementFence(database, input).changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session placement could not be fenced.",
      true,
    );
  }
  return requireSessionPlacement(database, input.sessionId);
};
