import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type Hold,
  HOLD_SCHEMA_VERSION,
  holdSchema,
  type HoldTarget,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

export const HOLD_AGGREGATE_TYPE = "hold";

/**
 * The reason of the hold an update's drain places on every Project. It stays
 * on the released hold, so a Node start can tell a Session cut by an update
 * restart from one cut by a stop nobody planned.
 */
export const UPDATE_HOLD_REASON = "Node update";

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

const holdRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  reason: Schema.String,
  revision: Schema.BigInt,
  running: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeHoldRow = Schema.decodeUnknownSync(holdRowSchema);
const targetRowSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["connection", "project"]),
});
const decodeTargetRow = Schema.decodeUnknownSync(targetRowSchema);

export const HOLD_ROW_SELECT = `SELECT sequence, hold_id AS id, reason, running,
  state, revision, created_at AS createdAt, updated_at AS updatedAt FROM holds`;

/** Kind, then identifier, in code-unit order: one hold has one canonical form. */
export const canonicalTargets = (
  targets: readonly HoldTarget[],
): readonly HoldTarget[] =>
  targets
    .map((target) => ({ id: target.id, kind: target.kind }))
    .toSorted((left, right) => {
      const leftKey = `${left.kind}:${left.id}`;
      const rightKey = `${right.kind}:${right.id}`;
      if (leftKey === rightKey) return 0;
      return leftKey < rightKey ? -1 : 1;
    });

const readTargets = (
  database: DatabaseSync,
  holdId: string,
): readonly HoldTarget[] =>
  database
    .prepare(
      `SELECT target_kind AS kind, target_id AS id FROM hold_targets
       WHERE hold_id = ? ORDER BY position`,
    )
    .all(holdId)
    .map((row) => decodeTargetRow(row));

/** Decodes one `holds` row with its targets; a malformed row fails closed. */
export const holdFromRow = (database: DatabaseSync, row: unknown): Hold => {
  const { revision, sequence: _sequence, ...value } = decodeHoldRow(row);
  return holdSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: HOLD_SCHEMA_VERSION,
    targets: readTargets(database, value.id),
  });
};

export const holdSequence = (row: unknown): bigint =>
  decodeHoldRow(row).sequence;

export const readHold = (database: DatabaseSync, holdId: string): Hold => {
  const row = statement(database, `${HOLD_ROW_SELECT} WHERE hold_id = ?`).get(
    holdId,
  );
  if (row === undefined)
    throw makeNodeRuntimeError("resource_not_found", "The hold was not found.");
  return holdFromRow(database, row);
};

export const insertHold = (database: DatabaseSync, hold: Hold): void => {
  database
    .prepare(
      `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      hold.id,
      hold.reason,
      hold.running,
      hold.state,
      BigInt(hold.revision),
      hold.createdAt,
      hold.updatedAt,
    );
  const insertTarget = database.prepare(
    "INSERT INTO hold_targets(hold_id, target_kind, target_id, position) VALUES (?, ?, ?, ?)",
  );
  hold.targets.forEach((target, position) => {
    insertTarget.run(hold.id, target.kind, target.id, position);
  });
};

/** Compare-and-set from the previewed revision; a missed row never gets a receipt. */
export const releaseHoldRow = (
  database: DatabaseSync,
  hold: Hold,
  expectedRevision: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE holds SET state = 'released', revision = ?, updated_at = ?
       WHERE hold_id = ? AND state = 'active' AND revision = ?`,
    )
    .run(
      BigInt(hold.revision),
      hold.updatedAt,
      hold.id,
      BigInt(expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The hold changed before its release was persisted.",
      true,
    );
};

const targetTable = {
  connection: "SELECT 1 FROM connections WHERE connection_id = ?",
  project: "SELECT 1 FROM projects WHERE project_id = ?",
} as const;

/** A hold names existing targets; a mistyped identifier fails closed. */
export const requireExistingTargets = (
  database: DatabaseSync,
  targets: readonly HoldTarget[],
): void => {
  const missing = targets.find(
    (target) =>
      database.prepare(targetTable[target.kind]).get(target.id) === undefined,
  );
  if (missing !== undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The hold target ${missing.kind} ${missing.id} was not found.`,
    );
};
