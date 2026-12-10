import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  type Session,
  SESSION_DEFAULT_STALE_ERROR_CODE,
  SESSION_EFFORT_LEVELS,
  type SessionDefaultsShowParameters,
  type SessionDefaultsShowResult,
  sessionEffortLevels,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  findStoredConnection,
  requireBindableAccount,
} from "../../../connection/index.js";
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
  effort: Schema.optional(
    Schema.Literals(SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex]),
  ),
  kind: Schema.String,
  model: Schema.optional(Schema.String),
});
const decodeExecutor = Schema.decodeUnknownSync(executorSchema, {
  onExcessProperty: "error",
});

const effectiveEffortSql = `CASE WHEN sessions.executor_effort_default = 1 THEN NULL
  ELSE COALESCE(sessions.executor_effort, session_current_binding.effort) END`;

/**
 * SQL expression returning the binding as JSON, or NULL for Pi Sessions. The
 * model and effort are the ones the next turn takes: a value set on the
 * running Session (`session.settings.set`) over the binding's.
 */
export const sessionExecutorJsonColumn = `(SELECT json_patch('{}', json_object(
      'connectionId', connection_id,
      'effort', ${effectiveEffortSql},
      'kind', executor,
      'model', COALESCE(sessions.executor_model, model)))
    FROM session_current_binding WHERE session_id = sessions.session_id) AS executorJson`;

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
  const levels = sessionEffortLevels(executor.kind);
  if (!levels.includes(effort))
    throw refused(
      `Effort '${effort}' is not supported by ${executor.kind}: use ${levels.join(", ")}.`,
    );
  return { ...executor, effort };
};

/**
 * Resolves the requested account; disabled or unknown accounts fail closed.
 * A vendor account binds its own executor; a gateway binds the executor the
 * request names. Either binds the model the request names.
 */
export const requireBindableConnection = (
  database: DatabaseSync,
  request: ExecutorBindingRequest,
): SessionExecutor =>
  withEffort(
    {
      connectionId: request.connectionId,
      kind: requireBindableAccount(database, request),
      ...(request.model === undefined ? {} : { model: request.model }),
    },
    request.effort,
  );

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
      `INSERT INTO session_executor_bindings(session_id, sequence, executor, connection_id, model, effort, created_at)
       VALUES (?, COALESCE((SELECT max(sequence) FROM session_executor_bindings WHERE session_id = ?), 0) + 1, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?)`,
    )
    .run(
      input.sessionId,
      input.sessionId,
      input.executor.kind,
      input.executor.connectionId,
      input.executor.model ?? "",
      input.executor.effort ?? "",
      input.recordedAt,
    );
};

/** Who reads the defaults: the person whose creates the Node remembers. */
export type SessionDefaultsInput = {
  readonly actorId: string;
  readonly parameters: SessionDefaultsShowParameters;
};

/** The Project a read names, or the Project of the Workspace it names. */
const projectOf = (
  database: DatabaseSync,
  parameters: SessionDefaultsShowParameters,
): string => {
  const row =
    "projectId" in parameters
      ? database
          .prepare(
            "SELECT project_id AS projectId FROM projects WHERE project_id = ?",
          )
          .get(parameters.projectId)
      : database
          .prepare(
            "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = ?",
          )
          .get(parameters.workspaceId);
  if (typeof row?.projectId !== "string")
    throw makeNodeRuntimeError(
      "resource_not_found",
      "projectId" in parameters
        ? "The Project was not found."
        : "The workspace was not found.",
    );
  return row.projectId;
};

/**
 * The binding of the person's newest Session in the Project that has an
 * executor: the harness, account, model and effort that Session runs on.
 */
const lastExecutor = (
  database: DatabaseSync,
  input: { readonly actorId: string; readonly projectId: string },
): SessionExecutor | undefined => {
  const row = database
    .prepare(
      `SELECT json_patch('{}', json_object(
           'connectionId', session_current_binding.connection_id,
           'effort', ${effectiveEffortSql},
           'kind', session_current_binding.executor,
           'model', COALESCE(sessions.executor_model, session_current_binding.model))) AS executorJson
       FROM session_current_binding
       JOIN sessions ON sessions.session_id = session_current_binding.session_id
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       JOIN command_receipts ON command_receipts.target_id = sessions.session_id
         AND command_receipts.method = 'session.create'
       WHERE workspaces.project_id = ? AND command_receipts.actor_id = ?
       ORDER BY command_receipts.event_cursor DESC
       LIMIT 1`,
    )
    .get(input.projectId, input.actorId);
  return typeof row?.executorJson === "string"
    ? executorFromJson(row.executorJson)
    : undefined;
};

/** The refusal names a default whose account no longer exists or takes Sessions; the Node never picks another. */
const requireUsableAccount = (
  database: DatabaseSync,
  executor: SessionExecutor | undefined,
): void => {
  if (executor === undefined) return;
  const stored = findStoredConnection(database, executor.connectionId);
  if (stored?.connection.state === "enabled") return;
  throw makeNodeRuntimeError(
    SESSION_DEFAULT_STALE_ERROR_CODE,
    `The last-used account ${executor.connectionId} of this Project ${stored === undefined ? "no longer exists" : "is not enabled"}: name a harness or an account.`,
  );
};

/**
 * What a create that names no selection takes (UXF-8-r1): the person's
 * last-used executor binding in the Project. It writes nothing; the Sessions
 * the person creates are the record it reads.
 */
export const readSessionDefaults = (
  database: DatabaseSync,
  { actorId, parameters }: SessionDefaultsInput,
): SessionDefaultsShowResult => {
  const projectId = projectOf(database, parameters);
  const executor = lastExecutor(database, { actorId, projectId });
  requireUsableAccount(database, executor);
  return {
    ...(executor === undefined ? {} : { executor }),
    method: "session.defaults.show",
    projectId,
  };
};
