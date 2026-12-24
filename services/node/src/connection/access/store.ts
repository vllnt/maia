import {
  type ConnectionGrantListResult,
  connectionGrantSetConfirmResultSchema,
  type ConnectionPoolListResult,
  connectionPoolSetConfirmResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import type {
  ConnectionRequest,
  ConnectionResult,
  ConnectionStoreContext,
} from "../records/index.js";

import {
  commitGrant,
  type GrantConfirmRequest,
  grantIdentity,
  previewGrant,
  type RequireConnection,
} from "./grant.js";
import {
  commitPool,
  type PoolConfirmRequest,
  poolIdentity,
  previewPool,
} from "./pool.js";
import { accessConflict } from "./preview.js";
import {
  GRANT_ROW_SELECT,
  grantFromRow,
  grantSequence,
  POOL_ROW_SELECT,
  poolFromRow,
  poolSequence,
} from "./record.js";

export type AccessRequest = Extract<
  ConnectionRequest,
  { readonly method: `connection.${"grant" | "pool"}.${string}` }
>;

export const isAccessRequest = (
  request: ConnectionRequest,
): request is AccessRequest =>
  request.method.startsWith("connection.grant.") ||
  request.method.startsWith("connection.pool.");

const storedResult = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);

const confirmedFrom = (
  request: GrantConfirmRequest | PoolConfirmRequest,
  persisted: PersistedCommandResult,
): ConnectionResult => {
  const value = {
    ...Schema.decodeUnknownSync(storedResult)(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(
      request.parameters.commandId,
      persisted,
    ),
  };
  return request.method === "connection.grant.set.confirm"
    ? connectionGrantSetConfirmResultSchema.parse(value)
    : connectionPoolSetConfirmResultSchema.parse(value);
};

const confirmGrant = (
  context: ConnectionStoreContext,
  request: GrantConfirmRequest,
): ConnectionResult => {
  const existing = findPersistedCommand(
    context.database,
    grantIdentity(context.actorId, request),
  );
  return confirmedFrom(request, existing ?? commitGrant(context, request));
};

const confirmPool = (
  context: ConnectionStoreContext,
  request: PoolConfirmRequest,
): ConnectionResult => {
  const existing = findPersistedCommand(
    context.database,
    poolIdentity(context.actorId, request),
  );
  return confirmedFrom(request, existing ?? commitPool(context, request));
};

/** SQLite binds a signed 64-bit integer; a larger sequence names no row. */
const MAXIMUM_SEQUENCE = 2n ** 63n - 1n;

/** Cursors name the last row's sequence; a malformed or out-of-range cursor fails closed. */
const afterSequence = (cursor: string | undefined): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined || BigInt(match[1]) > MAXIMUM_SEQUENCE)
    throw accessConflict("The list cursor is invalid.");
  return BigInt(match[1]);
};

type GrantListRequest = Extract<
  AccessRequest,
  { method: "connection.grant.list" }
>;
type PoolListRequest = Extract<
  AccessRequest,
  { method: "connection.pool.list" }
>;

/** The first `limit` rows, and the cursor naming the last of them when more follow. */
const pageOf = <TRow>(
  rows: readonly TRow[],
  limit: number,
  sequenceOf: (row: TRow) => bigint,
) => {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    cursor:
      rows.length > limit && last !== undefined
        ? { nextCursor: `cursor_${sequenceOf(last).toString()}` }
        : {},
    visible,
  };
};

const GRANT_LIST_SQL = `${GRANT_ROW_SELECT}
     WHERE sequence > ? AND (? = '' OR connection_id = ?) AND (? = '' OR state = ?)
       AND (? = '' OR (scope_kind = ? AND scope_id = ?))
     ORDER BY sequence LIMIT ?`;

const listGrants = (
  context: ConnectionStoreContext,
  request: GrantListRequest,
): ConnectionGrantListResult => {
  const { afterCursor, connectionId, limit, scope, state } = request.parameters;
  const statement = context.database.prepare(GRANT_LIST_SQL);
  statement.setReadBigInts(true);
  const { cursor, visible } = pageOf(
    statement.all(
      afterSequence(afterCursor),
      connectionId ?? "",
      connectionId ?? "",
      state ?? "",
      state ?? "",
      scope?.id ?? "",
      scope?.kind ?? "",
      scope?.id ?? "",
      limit + 1,
    ),
    limit,
    grantSequence,
  );
  return {
    items: visible.map(grantFromRow),
    method: "connection.grant.list",
    ...cursor,
  };
};

const listPools = (
  context: ConnectionStoreContext,
  request: PoolListRequest,
): ConnectionPoolListResult => {
  const { afterCursor, limit, scope } = request.parameters;
  const statement = context.database.prepare(
    `${POOL_ROW_SELECT}
     WHERE sequence > ? AND (? = '' OR (scope_kind = ? AND scope_id = ?))
     ORDER BY sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  const { cursor, visible } = pageOf(
    statement.all(
      afterSequence(afterCursor),
      scope?.id ?? "",
      scope?.kind ?? "",
      scope?.id ?? "",
      limit + 1,
    ),
    limit,
    poolSequence,
  );
  return {
    items: visible.map((row) => poolFromRow(context.database, row)),
    method: "connection.pool.list",
    ...cursor,
  };
};

/** Grants and pools: reads, previews and receipted confirmations in one store. */
export const executeAccessStoreRequest = (
  context: ConnectionStoreContext,
  request: AccessRequest,
  requireConnection: RequireConnection,
): ConnectionResult => {
  switch (request.method) {
    case "connection.grant.list":
      return listGrants(context, request);
    case "connection.grant.set.preview":
      return previewGrant(context, request, requireConnection);
    case "connection.grant.set.confirm":
      return confirmGrant(context, request);
    case "connection.pool.list":
      return listPools(context, request);
    case "connection.pool.set.preview":
      return previewPool(context, request);
    case "connection.pool.set.confirm":
      return confirmPool(context, request);
  }
};
