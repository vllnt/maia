import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
  type TeamWorkspaceBootstrapApplyResult,
  teamWorkspaceBootstrapApplyResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  getPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type ApplyRequest,
  applyRequestDigest,
  type BootstrapBinding,
} from "./binding.js";
import { BOOTSTRAP_AGGREGATE_ID, BOOTSTRAP_EVENT_TYPE } from "./policy.js";

export type Ownership = "owned" | "partial" | "unowned";

export type CommitInput = {
  readonly binding: BootstrapBinding;
  readonly expiresAt: string;
  readonly inputDigest: string;
  readonly now: () => string;
  readonly previewId: string;
};

const IDENTITY_TABLES = [
  "control_node_identities",
  "team_users",
  "team_devices",
  "team_client_registrations",
  "team_workspaces",
  "team_workspace_user_memberships",
  "team_workspace_device_memberships",
  "team_client_active_contexts",
] as const;

const AUTHENTICATION_KIND = "local-os-profile-owner";
const totalRowSchema = Schema.Struct({ total: Schema.Number });
const decodeTotal = Schema.decodeUnknownSync(totalRowSchema);
const storedResultSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);
const decodeStoredResult = Schema.decodeUnknownSync(storedResultSchema);

const total = (
  database: DatabaseSync,
  sql: string,
  ...values: readonly SQLInputValue[]
): number => decodeTotal(database.prepare(sql).get(...values)).total;

export const readBootstrapOwnership = (database: DatabaseSync): Ownership => {
  const revision =
    getAggregateRevision(database, {
      aggregateId: BOOTSTRAP_AGGREGATE_ID,
      aggregateType: TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
    }) ?? "0";
  const rows = IDENTITY_TABLES.map((table) =>
    total(database, `SELECT count(*) AS total FROM ${table}`),
  );
  const receipts = total(
    database,
    "SELECT count(*) AS total FROM command_receipts WHERE method = ?",
    TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  );
  // A receipt must carry revision 1, the bootstrap's one event: a bootstrap
  // whose receipt lost it fails closed as partial.
  const settled = total(
    database,
    "SELECT count(*) AS total FROM command_receipts WHERE method = ? AND aggregate_revision = 1",
    TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  );
  if (revision === "0" && [...rows, receipts].every((count) => count === 0))
    return "unowned";
  return revision === "1" &&
    [...rows, receipts, settled].every((count) => count === 1)
    ? "owned"
    : "partial";
};

const requireUnowned = (database: DatabaseSync): void => {
  const ownership = readBootstrapOwnership(database);
  if (ownership === "owned")
    throw makeNodeRuntimeError(
      "bootstrap_already_completed",
      "This Node already has an owner.",
    );
  if (ownership === "partial")
    throw makeNodeRuntimeError(
      "bootstrap_integrity_failed",
      "The Node holds partial ownership evidence and refuses to bootstrap.",
    );
};

const insert = (
  database: DatabaseSync,
  sql: string,
  ...values: readonly SQLInputValue[]
): void => {
  database.prepare(sql).run(...values);
};

const writeOwner = (
  database: DatabaseSync,
  binding: BootstrapBinding,
  now: string,
): void => {
  insert(
    database,
    `INSERT INTO control_node_identities(slot, node_id, node_epoch,
       revision, created_at, updated_at) VALUES (1, ?, ?, 1, ?, ?)`,
    binding.nodeId,
    binding.nodeEpoch,
    now,
    now,
  );
  insert(
    database,
    `INSERT INTO team_users(user_id, display_name, state, revision,
       created_at, updated_at) VALUES (?, ?, 'active', 1, ?, ?)`,
    binding.userId,
    binding.ownerDisplayName,
    now,
    now,
  );
};

const writeDevice = (
  database: DatabaseSync,
  binding: BootstrapBinding,
  now: string,
): void => {
  insert(
    database,
    `INSERT INTO team_devices(device_id, user_id, authentication_kind,
       state, revision, created_at, updated_at)
     VALUES (?, ?, ?, 'active', 1, ?, ?)`,
    binding.deviceId,
    binding.userId,
    AUTHENTICATION_KIND,
    now,
    now,
  );
  insert(
    database,
    `INSERT INTO team_client_registrations(client_id, device_id, kind,
       state, revision, created_at, updated_at)
     VALUES (?, ?, 'cli', 'active', 1, ?, ?)`,
    binding.clientId,
    binding.deviceId,
    now,
    now,
  );
};

const writeWorkspace = (
  database: DatabaseSync,
  binding: BootstrapBinding,
  now: string,
): void => {
  insert(
    database,
    `INSERT INTO team_workspaces(team_workspace_id, kind, name, state,
       revision, created_at, updated_at)
     VALUES (?, 'team-workspace', ?, 'active', 1, ?, ?)`,
    binding.teamWorkspaceId,
    binding.workspaceName,
    now,
    now,
  );
  insert(
    database,
    `INSERT INTO team_workspace_user_memberships(team_workspace_id,
       user_id, role, state, revision, created_at, updated_at)
     VALUES (?, ?, 'owner', 'active', 1, ?, ?)`,
    binding.teamWorkspaceId,
    binding.userId,
    now,
    now,
  );
};

const writeMemberships = (
  database: DatabaseSync,
  binding: BootstrapBinding,
  now: string,
): void => {
  insert(
    database,
    `INSERT INTO team_workspace_device_memberships(team_workspace_id,
       device_id, user_id, state, revision, created_at, updated_at)
     VALUES (?, ?, ?, 'active', 1, ?, ?)`,
    binding.teamWorkspaceId,
    binding.deviceId,
    binding.userId,
    now,
    now,
  );
  insert(
    database,
    `INSERT INTO team_client_active_contexts(user_id, client_id,
       team_workspace_id, revision, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)`,
    binding.userId,
    binding.clientId,
    binding.teamWorkspaceId,
    now,
    now,
  );
};

const writeRows = (
  database: DatabaseSync,
  binding: BootstrapBinding,
  now: string,
): void => {
  writeOwner(database, binding, now);
  writeDevice(database, binding, now);
  writeWorkspace(database, binding, now);
  writeMemberships(database, binding, now);
};

const storedResult = (input: CommitInput) => ({
  authoritySource: AUTHENTICATION_KIND,
  bootstrapRevision: "1",
  clientId: input.binding.clientId,
  commandId: input.binding.commandId,
  delivery: "new",
  deviceId: input.binding.deviceId,
  inputDigest: input.inputDigest,
  method: TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  nodeId: input.binding.nodeId,
  previewId: input.previewId,
  releaseQualified: false,
  role: "owner",
  schemaVersion: TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  teamWorkspaceId: input.binding.teamWorkspaceId,
  userId: input.binding.userId,
});

const persistedCommand = (input: CommitInput): PersistedCommand => ({
  actorId: input.binding.userId,
  aggregateId: BOOTSTRAP_AGGREGATE_ID,
  aggregateType: TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
  commandId: input.binding.commandId,
  eventPayloadJson: JSON.stringify({
    clientId: input.binding.clientId,
    deviceId: input.binding.deviceId,
    nodeId: input.binding.nodeId,
    role: "owner",
    teamWorkspaceId: input.binding.teamWorkspaceId,
    userId: input.binding.userId,
  }),
  eventType: BOOTSTRAP_EVENT_TYPE,
  expectedRevision: 0n,
  method: TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  requestDigest: applyRequestDigest({
    commandId: input.binding.commandId,
    inputDigest: input.inputDigest,
    ownerDisplayName: input.binding.ownerDisplayName,
    previewId: input.previewId,
    workspaceName: input.binding.workspaceName,
  }),
  resultJson: JSON.stringify(storedResult(input)),
  targetId: input.binding.nodeId,
  targetType: TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
});

const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): TeamWorkspaceBootstrapApplyResult => {
  try {
    return teamWorkspaceBootstrapApplyResultSchema.parse({
      ...decodeStoredResult(persisted.resultJson),
      delivery: persisted.duplicate ? "duplicate" : "new",
      receipt: commandReceiptFromPersisted(commandId, persisted),
    });
  } catch {
    throw makeNodeRuntimeError(
      "bootstrap_integrity_failed",
      "The stored bootstrap result is invalid.",
    );
  }
};

const mapStorageConflict =
  (code: NodeRuntimeErrorCode, message: string) =>
  (error: unknown): unknown =>
    error instanceof NodeRuntimeError && error.code === "storage_conflict"
      ? makeNodeRuntimeError(code, message)
      : error;

const asRevisionConflict = mapStorageConflict(
  "revision_conflict",
  "The bootstrap revision is not 0.",
);

const asBindingMismatch = mapStorageConflict(
  "bootstrap_binding_mismatch",
  "The command identifier already binds another bootstrap request.",
);

const requireSameRequest = (
  database: DatabaseSync,
  prior: PersistedCommandResult,
  request: ApplyRequest,
): void => {
  try {
    findPersistedCommand(database, {
      actorId: prior.actorId,
      commandId: request.commandId,
      method: TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
      requestDigest: applyRequestDigest(request),
    });
  } catch (error) {
    throw asBindingMismatch(error);
  }
};

export const replayBootstrap = (
  database: DatabaseSync,
  request: ApplyRequest,
): TeamWorkspaceBootstrapApplyResult | undefined => {
  const prior = getPersistedCommand(database, request.commandId);
  if (prior === undefined) return undefined;
  const result =
    prior.method === TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD
      ? resultFromCommand(request.commandId, { ...prior, duplicate: true })
      : undefined;
  if (result?.inputDigest !== request.inputDigest)
    throw makeNodeRuntimeError(
      "idempotency_conflict",
      "The command identifier already binds another bootstrap.",
    );
  requireSameRequest(database, prior, request);
  return result;
};

const requireFreshCommand = (database: DatabaseSync, commandId: string) => {
  if (getPersistedCommand(database, commandId) !== undefined)
    throw makeNodeRuntimeError(
      "idempotency_conflict",
      "The command identifier already binds another command.",
    );
};

const requireUnexpired = (expiresAt: string, now: string): void => {
  if (Date.parse(now) >= Date.parse(expiresAt))
    throw makeNodeRuntimeError(
      "bootstrap_preview_expired",
      "The bootstrap preview expired.",
    );
};

export const commitBootstrap = (
  database: DatabaseSync,
  input: CommitInput,
): TeamWorkspaceBootstrapApplyResult => {
  requireUnowned(database);
  requireFreshCommand(database, input.binding.commandId);
  try {
    const persisted = commitCommandWithMutation({
      database,
      input: persistedCommand(input),
      mutate: (recordedAt) => {
        requireUnexpired(input.expiresAt, recordedAt);
        requireUnowned(database);
        writeRows(database, input.binding, recordedAt);
      },
      recordedAt: input.now,
    });
    return resultFromCommand(input.binding.commandId, persisted);
  } catch (error) {
    throw asRevisionConflict(error);
  }
};
