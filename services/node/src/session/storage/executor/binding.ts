import type { DatabaseSync } from "node:sqlite";

import type { Session } from "@maiaos/protocol";
import { Schema } from "effect";

import { readStoredConnection } from "../../../connection/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

export type SessionExecutor = NonNullable<Session["executor"]>;

/** What a create request names: an account, and for a gateway the executor and model. */
export type ExecutorBindingRequest = {
  readonly connectionId: string;
  readonly executor?: SessionExecutor["kind"];
  readonly model?: string;
};

const executorSchema = Schema.Struct({
  connectionId: Schema.String,
  kind: Schema.Literals(["claude-code", "codex-cli"]),
  model: Schema.optional(Schema.String),
});
const decodeExecutor = Schema.decodeUnknownSync(executorSchema, {
  onExcessProperty: "error",
});

/** SQL expression returning the binding as JSON, or NULL for Pi Sessions. */
export const sessionExecutorJsonColumn = `(SELECT CASE WHEN model IS NULL
      THEN json_object('connectionId', connection_id, 'kind', executor)
      ELSE json_object('connectionId', connection_id, 'kind', executor, 'model', model) END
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

const refused = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

/** A gateway serves any executor, so the request names one; the model is optional. */
const gatewayBinding = (request: ExecutorBindingRequest): SessionExecutor => {
  if (request.executor === undefined)
    throw refused(
      "A gateway connection serves any executor: name one with --executor.",
    );
  return {
    connectionId: request.connectionId,
    kind: request.executor,
    ...(request.model === undefined ? {} : { model: request.model }),
  };
};

/**
 * Resolves the requested account; disabled or unknown accounts fail closed.
 * A vendor account binds its own executor and the vendor's model.
 */
export const requireBindableConnection = (
  database: DatabaseSync,
  request: ExecutorBindingRequest,
): SessionExecutor => {
  const connection = readStoredConnection(database, request.connectionId);
  if (connection.state !== "enabled")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The executor connection is disabled.",
    );
  if (connection.executor === "gateway") return gatewayBinding(request);
  if (
    request.executor !== undefined &&
    request.executor !== connection.executor
  )
    throw refused(
      `The connection is a ${connection.executor} account, not ${request.executor}.`,
    );
  if (request.model !== undefined)
    throw refused(
      "A model applies to gateway connections; a vendor account uses the vendor's model.",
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
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, created_at)
       VALUES (?, ?, ?, NULLIF(?, ''), ?)`,
    )
    .run(
      input.sessionId,
      input.executor.kind,
      input.executor.connectionId,
      input.executor.model ?? "",
      input.recordedAt,
    );
};
