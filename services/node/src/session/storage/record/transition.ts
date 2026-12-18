import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  SESSION_SCHEMA_VERSION,
  sessionSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { advanceSignedSqliteInteger } from "../../../storage/journal/index.js";
import {
  discardBeforeCommit,
  runBeforeCommit,
} from "../../../storage/transaction/index.js";
import { markSessionActivity } from "../../activity/index.js";
import {
  projectStoredSession,
  type StoredSession,
} from "../projection/index.js";

import { sessionRuntimeProfile } from "./runtime-profile.js";

/**
 * A failure describes the failed state and a recovery reason the recovering
 * state alone; a transition leaves them behind.
 */
const withoutFailure = ({ failure, recovery, ...session }: Session): Session =>
  session;

/** The Session one revision later, in `state`. */
export const nextSession = (
  session: StoredSession,
  input: { readonly recordedAt: string; readonly state: Session["state"] },
): StoredSession => ({
  ...sessionSchema.parse({
    ...withoutFailure(projectStoredSession(session)),
    revision: advanceSignedSqliteInteger(session.revision).toString(),
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: input.state,
    updatedAt: input.recordedAt,
  }),
  ...sessionRuntimeProfile(session),
});

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
export const updateSessionState = (
  database: DatabaseSync,
  session: StoredSession,
  recordedAt: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET state = ?, revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      session.state,
      BigInt(session.revision),
      recordedAt,
      session.id,
      BigInt(session.revision) - 1n,
    );
  if (changes !== 1 && changes !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session changed before its lifecycle was persisted.",
      true,
    );
  markSessionActivity(database, session.id, recordedAt);
};

/**
 * Keeps the revision of a stop event on the Session row, for the attention
 * rules, and releases any switch's fence: a stop wins over the switch, whose
 * commit then fails and whose abort finds the fence no longer its own.
 */
export const markSessionStopped = (
  database: DatabaseSync,
  session: StoredSession,
): void => {
  database
    .prepare(
      "UPDATE sessions SET stop_revision = MAX(COALESCE(stop_revision, 0) + 1, ?), switch_fence = NULL WHERE session_id = ?",
    )
    .run(BigInt(session.revision), session.id);
};

/** An explicit stop or archive cancels any automatic retry. */
export const clearSessionUsageLimit = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database
    .prepare("DELETE FROM session_usage_limits WHERE session_id = ?")
    .run(sessionId);
};

/** Runs `body` in one immediate transaction, rolled back on any failure. */
export const inTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  discardBeforeCommit(database);
  try {
    const value = body();
    runBeforeCommit(database);
    database.exec("COMMIT");
    return value;
  } catch (error) {
    discardBeforeCommit(database);
    database.exec("ROLLBACK");
    throw error;
  }
};

/**
 * Refuses a switch, an edit or a resume, retryably, while a switch holds the
 * Session's fence: that switch alone commits through it or stops the
 * Session, and every way it ends releases the fence.
 */
export const refuseHeldSwitchFence = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const held = database
    .prepare(
      "SELECT 1 FROM sessions WHERE session_id = ? AND switch_fence IS NOT NULL",
    )
    .get(sessionId);
  if (held !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "Another switch is changing this Session; retry once it settles.",
      true,
    );
};
