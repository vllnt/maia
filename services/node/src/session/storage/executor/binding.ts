import type { DatabaseSync } from "node:sqlite";

import type { Session } from "@maiaos/protocol";
import { Schema } from "effect";

import { readStoredConnection } from "../../../connection/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

export type SessionExecutor = NonNullable<Session["executor"]>;

const executorSchema = Schema.Struct({
  connectionId: Schema.String,
  kind: Schema.Literals(["claude-code", "codex-cli"]),
});
const decodeExecutor = Schema.decodeUnknownSync(executorSchema, {
  onExcessProperty: "error",
});

/** SQL expression returning the binding as JSON, or NULL for Pi Sessions. */
export const sessionExecutorJsonColumn = `(SELECT json_object('connectionId', connection_id, 'kind', executor)
    FROM session_executor_bindings WHERE session_id = sessions.session_id) AS executorJson`;

export const executorFromJson = (
  value: null | string,
): SessionExecutor | undefined => {
  if (value === null) return undefined;
  try {
    return decodeExecutor(JSON.parse(value));
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Session executor binding is invalid.",
    );
  }
};

/** Resolves the requested account; disabled or unknown accounts fail closed. */
export const requireBindableConnection = (
  database: DatabaseSync,
  connectionId: string,
): SessionExecutor => {
  const connection = readStoredConnection(database, connectionId);
  if (connection.state !== "enabled")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The executor connection is disabled.",
    );
  return { connectionId: connection.connectionId, kind: connection.executor };
};

export const insertSessionExecutorBinding = (
  database: DatabaseSync,
  input: {
    readonly executor: SessionExecutor;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      input.sessionId,
      input.executor.kind,
      input.executor.connectionId,
      input.recordedAt,
    );
};
