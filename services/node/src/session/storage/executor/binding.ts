import type { DatabaseSync } from "node:sqlite";

import { type Session, SESSION_EFFORT_LEVELS } from "@maiaos/protocol";
import { Schema } from "effect";

import { requireBindableAccount } from "../../../connection/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

export type SessionExecutor = NonNullable<Session["executor"]>;
export type SessionEffort = NonNullable<SessionExecutor["effort"]>;

/** What a create request names: an account, and for a gateway the executor and model. */
export type ExecutorBindingRequest = {
  readonly connectionId: string;
  readonly effort?: SessionEffort;
  readonly executor?: SessionExecutor["kind"];
  readonly model?: string;
};

const executorSchema = Schema.Struct({
  connectionId: Schema.String,
  effort: Schema.optional(Schema.Literals(SESSION_EFFORT_LEVELS["codex-cli"])),
  kind: Schema.Literals(["claude-code", "codex-cli"]),
  model: Schema.optional(Schema.String),
});
const decodeExecutor = Schema.decodeUnknownSync(executorSchema, {
  onExcessProperty: "error",
});

/** SQL expression returning the binding as JSON, or NULL for Pi Sessions. */
export const sessionExecutorJsonColumn = `(SELECT json_patch('{}', json_object(
      'connectionId', connection_id, 'effort', effort, 'kind', executor, 'model', model))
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

/**
 * Passes an effort through unchanged when the executor's vendor defines it, and
 * refuses it otherwise: an effort is never mapped to a near neighbour.
 */
export const withEffort = (
  executor: SessionExecutor,
  effort: SessionEffort | undefined,
): SessionExecutor => {
  if (effort === undefined) return executor;
  const levels: readonly string[] = SESSION_EFFORT_LEVELS[executor.kind];
  if (!levels.includes(effort))
    throw refused(
      `Effort '${effort}' is not supported by ${executor.kind}: use ${levels.join(", ")}.`,
    );
  return { ...executor, effort };
};

/** A gateway serves any executor, so the request names one; the model is optional. */
const gatewayBinding = (request: ExecutorBindingRequest): SessionExecutor => {
  if (request.executor === undefined)
    throw refused(
      "A gateway connection serves any executor: name one with --executor.",
    );
  return withEffort(
    {
      connectionId: request.connectionId,
      kind: request.executor,
      ...(request.model === undefined ? {} : { model: request.model }),
    },
    request.effort,
  );
};

/**
 * Resolves the requested account; disabled or unknown accounts fail closed.
 * A vendor account binds its own executor and the vendor's model.
 */
export const requireBindableConnection = (
  database: DatabaseSync,
  request: ExecutorBindingRequest,
): SessionExecutor => {
  const connection = requireBindableAccount(database, request);
  if (connection.executor === "gateway") return gatewayBinding(request);
  return withEffort(
    { connectionId: connection.connectionId, kind: connection.executor },
    request.effort,
  );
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
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, effort, created_at)
       VALUES (?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?)`,
    )
    .run(
      input.sessionId,
      input.executor.kind,
      input.executor.connectionId,
      input.executor.model ?? "",
      input.executor.effort ?? "",
      input.recordedAt,
    );
};
