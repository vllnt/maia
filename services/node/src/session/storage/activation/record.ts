import type { DatabaseSync } from "node:sqlite";

import { isVendorExecutorId } from "@maiaos/protocol";
import { Schema } from "effect";

import { activeServersNamed } from "../../../mcp-servers/index.js";
import {
  activationFromRow,
  activationSelect,
  decodeInstructionRow,
  type SessionActivationStatus,
  type SessionRuntimeActivation,
} from "../activation-record/index.js";
import {
  readToolSelection,
  readToolSelectionRevision,
} from "../tool-selection/index.js";
export {
  type SessionActivationFailureReason,
  type SessionActivationStatus,
  type SessionHostAuthority,
  type SessionPiProviderSelection,
  type SessionRuntimeActivation,
} from "../activation-record/index.js";

/**
 * Adds the instruction of the Agent revision an executor Session started
 * from; Pi Sessions never read the Agent tables.
 */
const withAgentInstruction = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation => {
  if (activation.executor === undefined) return activation;
  const row = database
    .prepare(
      `SELECT json_extract(revisions.spec_json, '$.instruction') AS instruction
       FROM session_agents AS bound JOIN agent_revisions AS revisions
         ON revisions.agent_id = bound.agent_id
        AND revisions.revision = bound.agent_revision
       WHERE bound.session_id = ?`,
    )
    .get(activation.sessionId);
  return row === undefined
    ? activation
    : {
        ...activation,
        executor: {
          ...activation.executor,
          instruction: decodeInstructionRow(row).instruction,
        },
      };
};

/**
 * Adds the MCP servers the Session selected that the registry still holds
 * active; this launch drops one removed since creation. It reads the revision
 * with the selection, so a later edit is newer than this launch.
 */
const activeToolSelection = (database: DatabaseSync, sessionId: string) => {
  const { mcpServers, ...selection } =
    readToolSelection(database, sessionId) ?? {};
  const servers =
    mcpServers === undefined
      ? undefined
      : activeServersNamed(database, mcpServers).map(({ name, transport }) => ({
          name,
          transport,
        }));
  return {
    revision: readToolSelectionRevision(database, sessionId),
    selection,
    servers,
  };
};

const withMcpServers = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation => {
  if (
    activation.executor === undefined ||
    !isVendorExecutorId(activation.executor.kind)
  )
    return activation;
  const { revision, selection, servers } = activeToolSelection(
    database,
    activation.sessionId,
  );
  return {
    ...activation,
    executor: {
      ...activation.executor,
      ...(servers === undefined || servers.length === 0
        ? {}
        : { mcpServers: servers }),
    },
    toolSelection: {
      ...selection,
      ...(servers === undefined
        ? {}
        : { mcpServers: servers.map(({ name }) => name) }),
    },
    toolSelectionRevision: revision,
  };
};

const withExecutorInputs = (
  database: DatabaseSync,
  activation: SessionRuntimeActivation,
): SessionRuntimeActivation =>
  withMcpServers(database, withAgentInstruction(database, activation));

export const readSessionActivation = (
  database: DatabaseSync,
  sessionId: string,
): SessionRuntimeActivation | undefined => {
  const row = database
    .prepare(`${activationSelect} WHERE activation.session_id = ?`)
    .get(sessionId);
  return row === undefined
    ? undefined
    : withExecutorInputs(database, activationFromRow(row));
};

/** A stop fences sends and launches even before the Session has an activation. */
export const readSessionStopRevision = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT CAST(COALESCE(stop_revision, 0) AS TEXT) AS stopRevision
       FROM sessions WHERE session_id = ?`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(Schema.Struct({ stopRevision: Schema.String }))(
        row,
      ).stopRevision;
};

export const listSessionActivations = (
  database: DatabaseSync,
  status: Exclude<SessionActivationStatus, "failed" | "stopped">,
  limit: number,
): readonly SessionRuntimeActivation[] =>
  database
    .prepare(
      `${activationSelect} WHERE activation.status = ?
       ORDER BY activation.created_at LIMIT ?`,
    )
    .all(status, limit)
    .map((row) => withExecutorInputs(database, activationFromRow(row)));

/**
 * The value every write of an activation row gives `updated_at`: the record
 * time, or a millisecond past the row's last value when the clock repeats or
 * steps back. The column always rises, so a value read earlier never matches
 * a row that a later write touched, which binds a recovery reason write to the
 * state it read. A Session has one row, created with it and never recreated.
 */
export const risingUpdatedAtSql = `max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))`;
