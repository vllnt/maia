import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  CONNECTION_SCHEMA_VERSION,
  type ConnectionGrant,
  connectionGrantSchema,
  type ConnectionPool,
  connectionPoolSchema,
  type ConnectionScope,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

export const GRANT_AGGREGATE_TYPE = "connection_grant";
export const POOL_AGGREGATE_TYPE = "connection_pool";

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

const scopeFields = {
  scopeId: Schema.String,
  scopeKind: Schema.Literals(["project", "workspace"]),
};
const grantRowSchema = Schema.Struct({
  ...scopeFields,
  connectionId: Schema.String,
  createdAt: Schema.String,
  grantId: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  state: Schema.Literals(["active", "revoked"]),
  updatedAt: Schema.String,
});
const poolRowSchema = Schema.Struct({
  ...scopeFields,
  createdAt: Schema.String,
  mode: Schema.Literals(["off", "rotate", "single"]),
  poolId: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  updatedAt: Schema.String,
});
const decodeGrantRow = Schema.decodeUnknownSync(grantRowSchema);
const decodePoolRow = Schema.decodeUnknownSync(poolRowSchema);
const memberRowSchema = Schema.Struct({ connectionId: Schema.String });
const decodeMemberRow = Schema.decodeUnknownSync(memberRowSchema);

export const GRANT_ROW_SELECT = `SELECT sequence, grant_id AS grantId,
  connection_id AS connectionId, scope_kind AS scopeKind, scope_id AS scopeId,
  state, revision, created_at AS createdAt, updated_at AS updatedAt
  FROM connection_grants`;
export const POOL_ROW_SELECT = `SELECT sequence, pool_id AS poolId,
  scope_kind AS scopeKind, scope_id AS scopeId, mode, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM connection_pools`;

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** One grant per Connection and scope, so its identifier follows from both. */
export const grantIdFor = (
  connectionId: string,
  scope: ConnectionScope,
): string =>
  `grant_${sha256(JSON.stringify([connectionId, scope.kind, scope.id])).slice(0, 32)}`;

/** One pool per scope, so its identifier follows from the scope. */
export const poolIdFor = (scope: ConnectionScope): string =>
  `pool_${sha256(JSON.stringify([scope.kind, scope.id])).slice(0, 32)}`;

export const grantFromRow = (row: unknown): ConnectionGrant => {
  const {
    revision,
    scopeId,
    scopeKind,
    sequence: _sequence,
    ...value
  } = decodeGrantRow(row);
  return connectionGrantSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    scope: { id: scopeId, kind: scopeKind },
  });
};
export const grantSequence = (row: unknown): bigint =>
  decodeGrantRow(row).sequence;

const readMembers = (
  database: DatabaseSync,
  poolId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT connection_id AS connectionId FROM connection_pool_members
       WHERE pool_id = ? ORDER BY connection_id`,
    )
    .all(poolId)
    .map((row) => decodeMemberRow(row).connectionId);

export const poolFromRow = (database: DatabaseSync, row: unknown) => {
  const {
    revision,
    scopeId,
    scopeKind,
    sequence: _sequence,
    ...value
  } = decodePoolRow(row);
  return connectionPoolSchema.parse({
    ...value,
    members: readMembers(database, value.poolId),
    revision: revision.toString(),
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    scope: { id: scopeId, kind: scopeKind },
  });
};
export const poolSequence = (row: unknown): bigint =>
  decodePoolRow(row).sequence;

export const findGrant = (
  database: DatabaseSync,
  connectionId: string,
  scope: ConnectionScope,
): ConnectionGrant | undefined => {
  const row = statement(
    database,
    `${GRANT_ROW_SELECT} WHERE connection_id = ? AND scope_kind = ? AND scope_id = ?`,
  ).get(connectionId, scope.kind, scope.id);
  return row === undefined ? undefined : grantFromRow(row);
};

export const findPool = (
  database: DatabaseSync,
  scope: ConnectionScope,
): ConnectionPool | undefined => {
  const row = statement(
    database,
    `${POOL_ROW_SELECT} WHERE scope_kind = ? AND scope_id = ?`,
  ).get(scope.kind, scope.id);
  return row === undefined ? undefined : poolFromRow(database, row);
};

const lostRace = (what: string) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The ${what} changed before the change was persisted.`,
    true,
  );
const requireOneChange = (changes: bigint | number, what: string): void => {
  if (Number(changes) !== 1) throw lostRace(what);
};

export const insertGrant = (
  database: DatabaseSync,
  grant: ConnectionGrant,
): void => {
  database
    .prepare(
      `INSERT INTO connection_grants(grant_id, connection_id, scope_kind, scope_id,
         state, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      grant.grantId,
      grant.connectionId,
      grant.scope.kind,
      grant.scope.id,
      grant.state,
      BigInt(grant.revision),
      grant.createdAt,
      grant.updatedAt,
    );
};

/** Compare-and-set from the previewed revision; a missed row never gets a receipt. */
export const updateGrant = (
  database: DatabaseSync,
  grant: ConnectionGrant,
  expectedRevision: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE connection_grants SET state = ?, revision = ?, updated_at = ?
       WHERE grant_id = ? AND revision = ?`,
    )
    .run(
      grant.state,
      BigInt(grant.revision),
      grant.updatedAt,
      grant.grantId,
      BigInt(expectedRevision),
    );
  requireOneChange(changes, "grant");
};

const writeMembers = (database: DatabaseSync, pool: ConnectionPool): void => {
  database
    .prepare("DELETE FROM connection_pool_members WHERE pool_id = ?")
    .run(pool.poolId);
  const insert = database.prepare(
    "INSERT INTO connection_pool_members(pool_id, connection_id) VALUES (?, ?)",
  );
  pool.members.forEach((connectionId) => {
    insert.run(pool.poolId, connectionId);
  });
};

export const insertPool = (
  database: DatabaseSync,
  pool: ConnectionPool,
): void => {
  database
    .prepare(
      `INSERT INTO connection_pools(pool_id, scope_kind, scope_id, mode, revision,
         created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      pool.poolId,
      pool.scope.kind,
      pool.scope.id,
      pool.mode,
      BigInt(pool.revision),
      pool.createdAt,
      pool.updatedAt,
    );
  writeMembers(database, pool);
};

export const updatePool = (
  database: DatabaseSync,
  pool: ConnectionPool,
  expectedRevision: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE connection_pools SET mode = ?, revision = ?, updated_at = ?
       WHERE pool_id = ? AND revision = ?`,
    )
    .run(
      pool.mode,
      BigInt(pool.revision),
      pool.updatedAt,
      pool.poolId,
      BigInt(expectedRevision),
    );
  requireOneChange(changes, "pool");
  writeMembers(database, pool);
};

/** A grant or pool names an existing Project or Workspace; a mistyped identifier fails closed. */
export const requireExistingScope = (
  database: DatabaseSync,
  scope: ConnectionScope,
): void => {
  const sql =
    scope.kind === "project"
      ? "SELECT 1 FROM projects WHERE project_id = ?"
      : "SELECT 1 FROM containers WHERE container_id = ?";
  if (database.prepare(sql).get(scope.id) === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The ${scope.kind} ${scope.id} was not found.`,
    );
};
