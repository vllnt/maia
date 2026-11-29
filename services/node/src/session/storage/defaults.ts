import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_DEFAULT_STALE_ERROR_CODE,
  type SessionDefaultsShowParameters,
  type SessionDefaultsShowResult,
} from "@maiaos/protocol";

import { findStoredConnection } from "../../connection/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { executorFromJson } from "./executor/index.js";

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
): SessionDefaultsShowResult["executor"] => {
  const row = database
    .prepare(
      `SELECT json_patch('{}', json_object(
           'connectionId', session_executor_bindings.connection_id,
           'effort', session_executor_bindings.effort,
           'kind', session_executor_bindings.executor,
           'model', session_executor_bindings.model)) AS executorJson
       FROM session_executor_bindings
       JOIN sessions ON sessions.session_id = session_executor_bindings.session_id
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
  executor: SessionDefaultsShowResult["executor"],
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
 * last-used executor in the Project. It writes nothing; the Sessions the
 * person creates are the record it reads.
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
