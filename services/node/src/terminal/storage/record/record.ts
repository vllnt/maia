import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type Terminal,
  TERMINAL_SCHEMA_VERSION,
  terminalSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  hasLiveTerminalStorage,
  readLiveTerminalSession,
} from "./live-record.js";

export const TERMINAL_AGGREGATE_TYPE = "terminal";

const terminalRowSchema = Schema.Struct({
  chunkHead: Schema.BigInt,
  createdAt: Schema.String,
  id: Schema.String,
  platform: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  state: Schema.String,
  unavailabilityCode: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});

export type TerminalRow = typeof terminalRowSchema.Type;
export type UnavailableTerminal = Extract<
  Terminal,
  { readonly state: "unavailable" }
>;

const decodeTerminalRowValue = Schema.decodeUnknownSync(terminalRowSchema);

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export const terminalSelect = `SELECT terminals.sequence,
  terminals.terminal_id AS id, terminals.workspace_id AS workspaceId,
  terminals.workspace_revision AS workspaceRevision, terminals.platform,
  terminals.unavailability_code AS unavailabilityCode, terminals.state,
  terminals.revision, terminals.chunk_head AS chunkHead,
  terminals.created_at AS createdAt, terminals.updated_at AS updatedAt,
  workspaces.project_id AS projectId
  FROM terminals
  JOIN workspaces ON workspaces.workspace_id = terminals.workspace_id`;

export const decodeTerminalRow = (row: unknown): TerminalRow =>
  decodeTerminalRowValue(row);

const parseUnavailableTerminal = (row: TerminalRow): UnavailableTerminal => {
  const terminal = terminalSchema.parse({
    chunkHead: row.chunkHead.toString(),
    createdAt: row.createdAt,
    id: row.id,
    projectId: row.projectId,
    revision: row.revision.toString(),
    schemaVersion: TERMINAL_SCHEMA_VERSION,
    state: row.state,
    unavailability: {
      code: row.unavailabilityCode,
      platform: row.platform,
    },
    updatedAt: row.updatedAt,
    workspaceId: row.workspaceId,
    workspaceRevision: row.workspaceRevision.toString(),
  });
  if (terminal.state !== "unavailable") {
    throw new TypeError("The legacy Terminal row decoded as a live Terminal.");
  }
  return terminal;
};

export const terminalFromRow = (row: TerminalRow): UnavailableTerminal => {
  try {
    return parseUnavailableTerminal(row);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted terminal record is invalid.",
    );
  }
};

const readLiveTerminalMarker = (
  database: DatabaseSync,
  terminalId: string,
): undefined | { readonly deletedAt: null | string } =>
  database
    .prepare(
      `SELECT deleted_at AS deletedAt FROM terminal_live_sessions
       WHERE terminal_id = ?`,
    )
    .get(terminalId) as undefined | { readonly deletedAt: null | string };

export const readTerminal = (
  database: DatabaseSync,
  terminalId: string,
): Terminal => {
  const row = statementWithBigInts(
    database,
    `${terminalSelect} WHERE terminals.terminal_id = ?`,
  ).get(terminalId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The terminal record was not found.",
    );
  }
  if (!hasLiveTerminalStorage(database)) {
    return terminalFromRow(decodeTerminalRow(row));
  }
  const live = readLiveTerminalMarker(database, terminalId);
  if (live?.deletedAt === null) {
    return readLiveTerminalSession(database, terminalId);
  }
  if (live !== undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal session was deleted.",
    );
  }
  return terminalFromRow(decodeTerminalRow(row));
};
