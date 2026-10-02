import { Buffer } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";

import {
  terminalChunkSchema,
  type TerminalListParameters,
  terminalListParametersSchema,
  type TerminalListResult,
  terminalListResultSchema,
  type TerminalReadParameters,
  terminalReadParametersSchema,
  type TerminalReadResult,
  terminalReadResultSchema,
  type TerminalShowResult,
  terminalShowResultSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  hasLiveTerminalStorage,
  readLiveTerminalSessions,
} from "./live-record.js";
import {
  decodeTerminalRow,
  readTerminal,
  statementWithBigInts,
  terminalFromRow,
  terminalSelect,
} from "./record.js";

const excludeDeletedLiveTerminals = (enabled: boolean): string =>
  enabled
    ? `AND NOT EXISTS (
         SELECT 1 FROM terminal_live_sessions live
         WHERE live.terminal_id = terminals.terminal_id
           AND live.deleted_at IS NOT NULL
       )`
    : "";

const terminalRows = (
  database: DatabaseSync,
  parameters: TerminalListParameters,
  hasLiveStorage: boolean,
) =>
  statementWithBigInts(
    database,
    `${terminalSelect}
     WHERE terminals.workspace_id = ? AND terminals.sequence > ?
       ${excludeDeletedLiveTerminals(hasLiveStorage)}
     ORDER BY terminals.sequence LIMIT ?`,
  )
    .all(
      parameters.workspaceId,
      BigInt(parameters.afterCursor),
      parameters.limit + 1,
    )
    .map(decodeTerminalRow);

export const listTerminals = (
  database: DatabaseSync,
  rawParameters: TerminalListParameters,
): TerminalListResult => {
  const parameters = terminalListParametersSchema.parse(rawParameters);
  const hasLiveStorage = hasLiveTerminalStorage(database);
  const rows = terminalRows(database, parameters, hasLiveStorage);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  const live = hasLiveStorage
    ? readLiveTerminalSessions(
        database,
        visible.map((row) => row.id),
      )
    : new Map<string, never>();
  return terminalListResultSchema.parse({
    items: visible.map((row) => live.get(row.id) ?? terminalFromRow(row)),
    method: "terminal.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showTerminal = (
  database: DatabaseSync,
  terminalId: string,
): TerminalShowResult =>
  terminalShowResultSchema.parse({
    method: "terminal.show",
    terminal: readTerminal(database, terminalId),
  });

type LiveChunkRow = {
  readonly content: Uint8Array;
  readonly cursor: string;
  readonly generation: number;
  readonly recordedAt: string;
};

const readLiveChunkRows = (
  database: DatabaseSync,
  parameters: TerminalReadParameters,
): readonly LiveChunkRow[] =>
  database
    .prepare(
      `SELECT CAST(chunk_cursor AS TEXT) AS cursor, generation, content,
        recorded_at AS recordedAt
       FROM terminal_live_chunks
       WHERE terminal_id = ? AND chunk_cursor > ?
       ORDER BY chunk_cursor LIMIT ?`,
    )
    .all(
      parameters.terminalId,
      BigInt(parameters.afterChunkCursor),
      parameters.limit + 1,
    ) as unknown as readonly LiveChunkRow[];

const unavailableReadResult = (
  terminal: ReturnType<typeof readTerminal>,
): TerminalReadResult =>
  terminalReadResultSchema.parse({
    headChunkCursor: terminal.chunkHead,
    items: [],
    method: "terminal.read",
    terminalId: terminal.id,
  });

const liveReadResult = (
  terminal: Exclude<ReturnType<typeof readTerminal>, { state: "unavailable" }>,
  parameters: TerminalReadParameters,
  rows: readonly LiveChunkRow[],
): TerminalReadResult => {
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  return terminalReadResultSchema.parse({
    headChunkCursor: terminal.chunkHead,
    items: visible.map((row) =>
      terminalChunkSchema.parse({
        bytesBase64: Buffer.from(row.content).toString("base64"),
        capability: terminal.capability,
        cursor: row.cursor,
        generation: row.generation,
        recordedAt: row.recordedAt,
        schemaVersion: "maia.terminal-observer-event/v1alpha1",
        terminalId: terminal.id,
      }),
    ),
    method: "terminal.read",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextChunkCursor: last.cursor }
      : {}),
    terminalId: terminal.id,
  });
};

export const readTerminalChunks = (
  database: DatabaseSync,
  rawParameters: TerminalReadParameters,
): TerminalReadResult => {
  const parameters = terminalReadParametersSchema.parse(rawParameters);
  const terminal = readTerminal(database, parameters.terminalId);
  if (BigInt(parameters.afterChunkCursor) > BigInt(terminal.chunkHead)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The terminal chunk cursor is ahead of the durable terminal head.",
    );
  }
  if (terminal.state === "unavailable") {
    return unavailableReadResult(terminal);
  }
  return liveReadResult(
    terminal,
    parameters,
    readLiveChunkRows(database, parameters),
  );
};
