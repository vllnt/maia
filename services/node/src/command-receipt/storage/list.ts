import type { DatabaseSync } from "node:sqlite";

import {
  type ReceiptListParameters,
  receiptListParametersSchema,
  type ReceiptListResult,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type PersistedReceiptListRow,
  receiptListResultFromPersisted,
} from "./codec.js";
import { resolveReceiptListCursor } from "./cursor.js";

export const RECEIPT_LIST_SELECTED_COLUMNS =
  "command_id AS commandId, receipt_id AS receiptId, method, actor_id AS actorId, created_at AS createdAt, target_id AS targetId, target_type AS targetType";

type PreparedReceiptListQuery = {
  readonly actor?: string;
  readonly after?: {
    readonly commandId: string;
    readonly createdAt: string;
  };
  readonly limit: number;
  readonly method?: string;
  readonly since?: string;
  readonly until?: string;
};

const receiptListRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  createdAt: Schema.String,
  method: Schema.String,
  receiptId: Schema.String,
  targetId: Schema.String,
  targetType: Schema.String,
});
const decodeReceiptListRowShape = Schema.decodeUnknownSync(
  receiptListRowSchema,
  {
    errors: "all",
    onExcessProperty: "error",
    reportInput: false,
  },
);
const decodeReceiptListRow = (row: unknown): PersistedReceiptListRow => {
  try {
    return decodeReceiptListRowShape(row);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted command receipt list row is invalid.",
    );
  }
};

const invalidQuery = () =>
  makeNodeRuntimeError("storage_failed", "The receipt list query is invalid.");

const parseReceiptListQuery = (
  database: DatabaseSync,
  input: unknown,
): PreparedReceiptListQuery => {
  let parsed: ReceiptListParameters;
  try {
    parsed = receiptListParametersSchema.parse(input);
  } catch {
    throw invalidQuery();
  }
  return {
    ...(parsed.actor === undefined ? {} : { actor: parsed.actor }),
    ...(parsed.afterCursor === undefined
      ? {}
      : { after: resolveReceiptListCursor(database, parsed.afterCursor) }),
    limit: parsed.limit,
    ...(parsed.method === undefined ? {} : { method: parsed.method }),
    ...(parsed.since === undefined ? {} : { since: parsed.since }),
    ...(parsed.until === undefined ? {} : { until: parsed.until }),
  };
};

const receiptListFilter = (
  query: PreparedReceiptListQuery,
): {
  readonly clauses: readonly string[];
  readonly parameters: readonly (number | string)[];
} => ({
  clauses: [
    ...(query.actor === undefined ? [] : ["actor_id = ?"]),
    ...(query.method === undefined ? [] : ["method = ?"]),
    ...(query.since === undefined ? [] : ["created_at >= ?"]),
    ...(query.until === undefined ? [] : ["created_at <= ?"]),
    ...(query.after === undefined
      ? []
      : ["(created_at < ? OR (created_at = ? AND command_id < ?))"]),
  ],
  parameters: [
    ...(query.actor === undefined ? [] : [query.actor]),
    ...(query.method === undefined ? [] : [query.method]),
    ...(query.since === undefined ? [] : [query.since]),
    ...(query.until === undefined ? [] : [query.until]),
    ...(query.after === undefined
      ? []
      : [query.after.createdAt, query.after.createdAt, query.after.commandId]),
  ],
});

export const buildReceiptListStatement = (
  query: PreparedReceiptListQuery,
): {
  readonly params: readonly (number | string)[];
  readonly sql: string;
} => {
  const filter = receiptListFilter(query);
  const where =
    filter.clauses.length === 0 ? "" : ` WHERE ${filter.clauses.join(" AND ")}`;
  return {
    params: [...filter.parameters, query.limit + 1],
    sql: `SELECT ${RECEIPT_LIST_SELECTED_COLUMNS}
     FROM command_receipts${where}
     ORDER BY created_at DESC, command_id DESC
     LIMIT ?`,
  };
};

const readReceiptListRows = (
  database: DatabaseSync,
  statement: ReturnType<typeof buildReceiptListStatement>,
): PersistedReceiptListRow[] => {
  try {
    return database
      .prepare(statement.sql)
      .all(...statement.params)
      .map(
        (row) => decodeReceiptListRow(row) satisfies PersistedReceiptListRow,
      );
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Maia command receipt page could not be read.",
    );
  }
};

const projectReceiptListPage = (
  rows: readonly PersistedReceiptListRow[],
  limit: number,
): ReceiptListResult => {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  try {
    return receiptListResultFromPersisted(
      visible,
      rows.length > limit && last !== undefined ? last.commandId : undefined,
    );
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted command receipt list row is invalid.",
    );
  }
};

export const listPersistedReceipts = (
  database: DatabaseSync,
  input: ReceiptListParameters,
): ReceiptListResult => {
  const query = parseReceiptListQuery(database, input);
  return projectReceiptListPage(
    readReceiptListRows(database, buildReceiptListStatement(query)),
    query.limit,
  );
};

export const receiptListInternals = {
  buildReceiptListStatement,
  parseReceiptListQuery,
} as const;
