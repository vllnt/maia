import type { DatabaseSync } from "node:sqlite";

import { SESSION_PAUSED_ERROR_CODE } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** The person at this Node's operator client; every other actor is an agent, a bot or the Node itself. */
export const PERSON_ACTOR_ID = "actor_local_user";

/** Every parent link a Session has: a lineage parent, a spawn or a delegation. */
const LINKS = `links(parent, child) AS (
    SELECT parent_session_id, session_id FROM session_lineage
      WHERE parent_session_id IS NOT NULL
    UNION ALL SELECT parent_session_id, child_session_id FROM session_spawns
    UNION ALL SELECT parent_session_id, child_session_id FROM session_delegations
  )`;

/** The Sessions directly under a Session, through any parent link; one `?`, the parent's ID. */
export const CHILD_SESSIONS_SQL = `WITH ${LINKS} SELECT child FROM links WHERE parent = ?`;

/**
 * A goal's Session and every Session under it, through any parent link; one
 * `?`, the holder's ID. The lineage depth bounds the links, and `UNION` stops
 * at a Session it has already reached.
 */
export const SESSION_TREE_SQL = `WITH RECURSIVE ${LINKS}, tree(session_id) AS (
    SELECT ?
    UNION SELECT links.child FROM links JOIN tree ON links.parent = tree.session_id
  )`;

/** Whether the Session or a Session above it holds a goal a person paused; one `?`, the Session's ID. */
const UNDER_PAUSE = `WITH RECURSIVE ${LINKS}, line(session_id) AS (
    SELECT ?
    UNION SELECT links.parent FROM links JOIN line ON links.child = line.session_id
  )
  SELECT 1 AS paused FROM line
    JOIN session_goals g ON g.session_id = line.session_id
  WHERE g.paused_by IS NOT NULL LIMIT 1`;

/** Whether a person's pause holds the Session: its own goal or the goal of a Session above it. */
export const isUnderPersonPause = (
  database: DatabaseSync,
  sessionId: string,
): boolean => database.prepare(UNDER_PAUSE).get(sessionId) !== undefined;

/**
 * The one admission rule of a pause (D-364): while a person's pause holds the
 * Session or a Session above it, that person alone adds work under it. Each
 * write owner that adds a turn or a child calls it inside its transaction.
 */
export const requirePersonWhilePaused = (
  database: DatabaseSync,
  input: { readonly actorId: string; readonly sessionId: string },
): void => {
  if (input.actorId === PERSON_ACTOR_ID) return;
  if (!isUnderPersonPause(database, input.sessionId)) return;
  throw makeNodeRuntimeError(
    SESSION_PAUSED_ERROR_CODE,
    "A person paused this Session's goal; only a person adds work under it until they resume it.",
  );
};

/** A person at the operator client, not an agent acting through a Session. */
export const isPerson = (context: {
  readonly actingSessionId?: string;
  readonly actorId: string;
}): boolean =>
  context.actorId === PERSON_ACTOR_ID && context.actingSessionId === undefined;
