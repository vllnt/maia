import type { DatabaseSync } from "node:sqlite";

import {
  type TerminalListParameters,
  terminalListParametersSchema,
  type TerminalListResult,
  terminalListResultSchema,
  type TerminalShowResult,
  terminalShowResultSchema,
} from "@maiaos/protocol";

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
