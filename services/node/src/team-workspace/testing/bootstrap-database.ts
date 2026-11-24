import { DatabaseSync } from "node:sqlite";

import { Crypto, Effect, Semaphore } from "effect";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { makeMigratedTestDatabase } from "../../testing/database.js";
import {
  type BootstrapBinding,
  bootstrapDigest,
  type ConfirmationRecord,
} from "../binding.js";
import { makeTeamWorkspaceDatabaseOperations } from "../database-operations.js";

export const RECORDED_AT = "2026-10-23T09:00:00.000Z";
export const EXPIRES_AT = "2026-10-23T09:02:00.000Z";

export const IDENTITY_TABLES = [
  "control_node_identities",
  "team_users",
  "team_devices",
  "team_client_registrations",
  "team_workspaces",
  "team_workspace_user_memberships",
  "team_workspace_device_memberships",
  "team_client_active_contexts",
] as const;

export const bootstrapBinding: BootstrapBinding = {
  clientId: "client_1",
  commandId: "command_1",
  deviceId: "device_1",
  nodeEpoch: "epoch_1",
  nodeId: "node_1",
  ownerDisplayName: "Ada Lovelace",
  teamWorkspaceId: "team_workspace_1",
  userId: "user_1",
  workspaceName: "Analytical Engines",
};

export const bootstrapInputDigest = bootstrapDigest(bootstrapBinding);

export const bootstrapApplyRequest = {
  commandId: bootstrapBinding.commandId,
  inputDigest: bootstrapInputDigest,
  ownerDisplayName: bootstrapBinding.ownerDisplayName,
  previewId: "preview_1",
  workspaceName: bootstrapBinding.workspaceName,
};

export const bootstrapConfirmation: ConfirmationRecord = {
  commandId: bootstrapBinding.commandId,
  inputDigest: bootstrapInputDigest,
  nodeEpoch: bootstrapBinding.nodeEpoch,
  previewId: "preview_1",
};

export const openBootstrapDatabase = (location = ":memory:"): DatabaseSync => {
  if (location === ":memory:") return makeMigratedTestDatabase(RECORDED_AT);
  const database = new DatabaseSync(location);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, RECORDED_AT);
  return database;
};

export const makeBootstrapStore = (
  database: DatabaseSync,
  gate?: Semaphore.Semaphore,
) =>
  Effect.map(
    gate === undefined ? Semaphore.make(1) : Effect.succeed(gate),
    (semaphore) =>
      makeTeamWorkspaceDatabaseOperations(database, semaphore).teamWorkspace,
  );

export const sequentialCrypto = () => {
  const counter = { value: 0 };
  return Crypto.make({
    digest: (_algorithm, data) => Effect.succeed(data),
    randomBytes: (size) => {
      counter.value += 1;
      return new Uint8Array(size).fill(counter.value);
    },
  });
};

const countOf = (database: DatabaseSync, sql: string): number =>
  Number(database.prepare(sql).get()?.total);

export const writeCounts = (database: DatabaseSync) => ({
  events: countOf(
    database,
    "SELECT count(*) AS total FROM domain_events WHERE aggregate_type = 'control-node-bootstrap'",
  ),
  receipts: countOf(
    database,
    "SELECT count(*) AS total FROM command_receipts WHERE method = 'team-workspace.bootstrap.apply'",
  ),
  revisions: countOf(
    database,
    "SELECT count(*) AS total FROM aggregate_revisions WHERE aggregate_type = 'control-node-bootstrap'",
  ),
  rows: IDENTITY_TABLES.map((table) =>
    countOf(database, `SELECT count(*) AS total FROM ${table}`),
  ),
});

export const EMPTY_COUNTS = {
  events: 0,
  receipts: 0,
  revisions: 0,
  rows: IDENTITY_TABLES.map(() => 0),
};

export const COMMITTED_COUNTS = {
  events: 1,
  receipts: 1,
  revisions: 1,
  rows: IDENTITY_TABLES.map(() => 1),
};
