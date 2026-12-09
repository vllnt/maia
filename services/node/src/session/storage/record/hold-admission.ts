import type { DatabaseSync } from "node:sqlite";

import type { HoldSession, HoldTarget } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  findGrantRefusal,
  requireConnectionGrant,
} from "../../../connection/index.js";
import {
  type ActiveHoldMatch,
  findActiveHold,
  requireActiveProject,
  requireAdmission,
} from "../../../hold/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { StoredSession } from "../projection/index.js";

import { readSession } from "./record.js";

export { requireActiveProject } from "../../../hold/index.js";

/** The Project and account a Session's work runs under. */
const subjectOf = (session: Pick<StoredSession, "executor" | "projectId">) => ({
  ...(session.executor === undefined
    ? {}
    : { connectionId: session.executor.connectionId }),
  projectId: session.projectId,
});

/**
 * Rejects new work on an archived Project, on a Project and account while a
 * hold names either, and when no grant offers the account to the Project or
 * its Workspace. Callers run it inside the transaction that admits the work.
 */
export const requireWorkAdmission = (
  database: DatabaseSync,
  subject: ReturnType<typeof subjectOf>,
): void => {
  requireActiveProject(database, subject.projectId);
  requireAdmission(database, subject);
  requireConnectionGrant(database, subject);
};

/** The admission of new work for a Session: its Project and account. */
export const requireSessionAdmission = (
  database: DatabaseSync,
  session: Pick<StoredSession, "executor" | "projectId">,
): void => {
  requireWorkAdmission(database, subjectOf(session));
};

/** The active hold on a stored Session's Project or account, if any. */
export const findSessionHold = (
  database: DatabaseSync,
  sessionId: string,
): ActiveHoldMatch | undefined =>
  findActiveHold(database, subjectOf(readSession(database, sessionId)));

/**
 * The refusal that applies when no grant offers a stored Session's account to
 * its Project or Workspace. Launch, recovery and queued-turn dispatch ask it.
 */
export const findSessionGrantRefusal = (
  database: DatabaseSync,
  sessionId: string,
): NodeRuntimeError | undefined =>
  findGrantRefusal(database, subjectOf(readSession(database, sessionId)));

/** The Session states a `stop` hold fences: a runtime is live or launching. */
export const HOLD_FENCED_SESSION_STATES = [
  "recovering",
  "running",
  "starting",
] as const;

const fenceRowSchema = Schema.Struct({
  connectionId: Schema.NullOr(Schema.String),
  projectId: Schema.String,
  sessionId: Schema.String,
  state: Schema.Literals(HOLD_FENCED_SESSION_STATES),
});
const decodeFenceRow = Schema.decodeUnknownSync(fenceRowSchema);

const idsOf = (
  targets: readonly HoldTarget[],
  kind: HoldTarget["kind"],
): string =>
  JSON.stringify(
    targets.filter((target) => target.kind === kind).map((target) => target.id),
  );

/** Sessions with a live or launching runtime on a held Project or account, oldest first. */
export const listHoldFenceSessions = (
  database: DatabaseSync,
  targets: readonly HoldTarget[],
  limit: number,
): readonly HoldSession[] =>
  database
    .prepare(
      `SELECT sessions.session_id AS sessionId, workspaces.project_id AS projectId,
         binding.connection_id AS connectionId, sessions.state AS state
       FROM sessions
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       LEFT JOIN session_executor_bindings AS binding
         ON binding.session_id = sessions.session_id
       WHERE sessions.state IN (SELECT value FROM json_each(?))
         AND (workspaces.project_id IN (SELECT value FROM json_each(?))
           OR binding.connection_id IN (SELECT value FROM json_each(?)))
       ORDER BY sessions.sequence LIMIT ?`,
    )
    .all(
      JSON.stringify(HOLD_FENCED_SESSION_STATES),
      idsOf(targets, "project"),
      idsOf(targets, "connection"),
      limit,
    )
    .map((row) => {
      const { connectionId, ...value } = decodeFenceRow(row);
      return connectionId === null ? value : { ...value, connectionId };
    });
