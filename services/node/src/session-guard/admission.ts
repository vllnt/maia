import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_GUARD_ERROR_CODES,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  type SessionCreateParameters,
  sessionGrantWithin,
  type SessionGuardLimits,
  type SessionRole,
} from "@maiaos/protocol";
import { DateTime, Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { childOfSql } from "../session/storage/parent-link/index.js";

import { sessionGuardLimits } from "./limits.js";

/** States in which a Session is over and no longer counts as a live child. */
const ENDED_STATES = "('failed', 'stopped')";

export type SessionLineage = {
  readonly depth: number;
  readonly parentSessionId?: string;
  readonly role: SessionRole;
};

const lineageRowSchema = Schema.Struct({
  depth: Schema.Number,
  parentSessionId: Schema.NullOr(Schema.String),
  role: Schema.Literals(["orchestrator", "worker"]),
});
const decodeLineageRow = Schema.decodeUnknownSync(lineageRowSchema);
const countRowSchema = Schema.Struct({ count: Schema.Number });
const decodeCount = (row: unknown): number =>
  Schema.decodeUnknownSync(countRowSchema)(row).count;
const subtreeCountsRowSchema = Schema.Struct({
  live: Schema.NullOr(Schema.Number),
  total: Schema.Number,
});
const decodeSubtreeCounts = Schema.decodeUnknownSync(subtreeCountsRowSchema);

/** A Session created before S18, or by `session.spawn`, is a depth-1 worker. */
export const readSessionLineage = (
  database: DatabaseSync,
  sessionId: string,
): SessionLineage => {
  const row = database
    .prepare(
      `SELECT role, parent_session_id AS parentSessionId, depth
       FROM session_lineage WHERE session_id = ?`,
    )
    .get(sessionId);
  if (row === undefined) return { depth: 1, role: "worker" };
  const value = decodeLineageRow(row);
  return {
    depth: value.depth,
    ...(value.parentSessionId === null
      ? {}
      : { parentSessionId: value.parentSessionId }),
    role: value.role,
  };
};

export const insertSessionLineage = (
  database: DatabaseSync,
  sessionId: string,
  lineage: SessionLineage,
): void => {
  if (lineage.parentSessionId === undefined) {
    database
      .prepare(
        "INSERT INTO session_lineage(session_id, role, depth) VALUES (?, ?, ?)",
      )
      .run(sessionId, lineage.role, lineage.depth);
    return;
  }
  database
    .prepare(
      `INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
       VALUES (?, ?, ?, ?)`,
    )
    .run(sessionId, lineage.role, lineage.parentSessionId, lineage.depth);
};

const guardTripped = (
  limit: keyof SessionGuardLimits,
  message: string,
  retryable: boolean,
) => makeNodeRuntimeError(SESSION_GUARD_ERROR_CODES[limit], message, retryable);

const liveChildren = (database: DatabaseSync, parentSessionId: string) =>
  decodeCount(
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM session_lineage AS lineage
         JOIN sessions ON sessions.session_id = lineage.session_id
         WHERE lineage.parent_session_id = ?
           AND sessions.state NOT IN ${ENDED_STATES}`,
      )
      .get(parentSessionId),
  );

const parentRowSchema = Schema.Struct({
  state: Schema.String,
  workspaceId: Schema.String,
});

/** A child's parent exists in the child's Workspace and has not ended. */
export const requireLiveParent = (
  database: DatabaseSync,
  parentSessionId: string,
  workspaceId: string,
): void => {
  const row = database
    .prepare(
      "SELECT state, workspace_id AS workspaceId FROM sessions WHERE session_id = ?",
    )
    .get(parentSessionId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The parent Session was not found.",
    );
  const parent = Schema.decodeUnknownSync(parentRowSchema)(row);
  if (parent.workspaceId !== workspaceId)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A child Session must be created in its parent's Workspace.",
    );
  if (parent.state === "failed" || parent.state === "stopped")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A Session that has ended cannot create children.",
    );
};

/**
 * A child's role reaches no operation its parent's lacks (D-363), by the
 * predicate every child-creation path asks. Host authority stays out of this
 * comparison: a Session's credential never creates a host-authority child.
 */
const requireRoleWithin = (child: SessionRole, parent: SessionRole): void => {
  const sandboxed = { hostAuthority: false } as const;
  if (
    !sessionGrantWithin(
      { ...sandboxed, role: child },
      { ...sandboxed, role: parent },
    )
  )
    throw makeNodeRuntimeError(
      SESSION_SPAWN_WIDER_ERROR_CODE,
      "A child Session cannot take a role with operations its parent lacks.",
    );
};

/** Whether a create makes a Session that writes: a coding Session in its own worktree, or one with host authority. */
export const createsWritingSession = (
  parameters: Pick<SessionCreateParameters, "hostAuthority" | "worktree">,
): boolean =>
  parameters.worktree !== undefined || parameters.hostAuthority === true;

const writesRowSchema = Schema.Struct({ writes: Schema.Number });

/**
 * A child's access never exceeds its parent's (D-480): the children of a
 * Session without a worktree or host authority read too, so a person decides
 * where code changes start.
 */
const requireAccessWithin = (
  database: DatabaseSync,
  parentSessionId: string,
): void => {
  const row = database
    .prepare(
      `SELECT (host_authority = 1 OR EXISTS (
         SELECT 1 FROM session_worktrees WHERE session_id = sessions.session_id
       )) AS writes FROM sessions WHERE session_id = ?`,
    )
    .get(parentSessionId);
  if (Schema.decodeUnknownSync(writesRowSchema)(row).writes === 1) return;
  throw makeNodeRuntimeError(
    SESSION_SPAWN_WIDER_ERROR_CODE,
    "This Session only reads, so it cannot create a child that writes. Next: create a child without a worktree, or a person can start a coding Session with `maia session create --base <ref>`.",
  );
};

/**
 * The role, access, depth and live-children guards of a new child, read in
 * the same write transaction that inserts it, so concurrent creates never
 * pass together.
 */
export const requireChildAdmission = (
  database: DatabaseSync,
  input: {
    readonly parentSessionId: string;
    readonly role: SessionRole;
    readonly workspaceId: string;
    /** The child writes: see `createsWritingSession`. */
    readonly writes: boolean;
  },
): SessionLineage => {
  requireLiveParent(database, input.parentSessionId, input.workspaceId);
  const parent = readSessionLineage(database, input.parentSessionId);
  requireRoleWithin(input.role, parent.role);
  if (input.writes) requireAccessWithin(database, input.parentSessionId);
  const limits = sessionGuardLimits(database, input.parentSessionId);
  const depth = parent.depth + 1;
  if (depth > limits.maxDepth)
    throw guardTripped(
      "maxDepth",
      `The Session depth limit is ${String(limits.maxDepth)}; a child of this Session would have depth ${String(depth)}.`,
      false,
    );
  const live = liveChildren(database, input.parentSessionId);
  if (live >= limits.maxLiveChildren)
    throw guardTripped(
      "maxLiveChildren",
      `The live children limit is ${String(limits.maxLiveChildren)} per parent Session, and this Session has ${String(live)}.`,
      true,
    );
  return { depth, parentSessionId: input.parentSessionId, role: input.role };
};

/** Whether the Project's depth guard admits a child of a Session at this lineage. */
export const guardAdmitsChildOf = (
  database: DatabaseSync,
  lineage: SessionLineage & { readonly parentSessionId: string },
): boolean =>
  lineage.depth <
  sessionGuardLimits(database, lineage.parentSessionId).maxDepth;

/** A Session's place in its tree, which decides the tools the Node shows it. */
export type SessionSubtree = {
  /**
   * The Project's depth guard admits a child of this Session. The spawn
   * depth cap and the Session's role are separate questions.
   */
  readonly childDepthAdmitted: boolean;
  /** Every child it created, ended ones included. */
  readonly children: number;
  readonly liveChildren: number;
};

/**
 * Reads what the depth guard would decide for a child of this Session, and
 * the Session's direct children across all parent-link tables. A read for
 * display and tool projection: the create transaction decides.
 */
export const readSessionSubtree = (
  database: DatabaseSync,
  sessionId: string,
): SessionSubtree => {
  const counts = decodeSubtreeCounts(
    database
      .prepare(
        `SELECT COUNT(*) AS total,
           SUM(sessions.state NOT IN ${ENDED_STATES}) AS live
         FROM sessions WHERE ${childOfSql}`,
      )
      .get(sessionId, sessionId, sessionId),
  );
  return {
    childDepthAdmitted: guardAdmitsChildOf(database, {
      ...readSessionLineage(database, sessionId),
      parentSessionId: sessionId,
    }),
    children: counts.total,
    liveChildren: counts.live ?? 0,
  };
};

/** The leases-per-Session guard, read in the write transaction that grants a lease. */
export const requireLeaseAdmission = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const limits = sessionGuardLimits(database, sessionId);
  const held = decodeCount(
    database
      .prepare(
        `SELECT COUNT(DISTINCT lease_id) AS count FROM leases
         WHERE owner_kind = 'session' AND owner_id = ? AND state = 'active'`,
      )
      .get(sessionId),
  );
  if (held >= limits.maxLeasesPerSession)
    throw guardTripped(
      "maxLeasesPerSession",
      `The leases limit is ${String(limits.maxLeasesPerSession)} per Session, and this Session holds ${String(held)}.`,
      true,
    );
};

const minuteBefore = (recordedAt: string): string =>
  DateTime.formatIso(
    DateTime.subtract(DateTime.makeUnsafe(recordedAt), { minutes: 1 }),
  );

/** The messages-per-minute guard of a sender, read in the transaction that sends. */
export const requireMessageAdmission = (
  database: DatabaseSync,
  senderSessionId: string,
  recordedAt: string,
): void => {
  const limits = sessionGuardLimits(database, senderSessionId);
  const sent = decodeCount(
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM session_messages
         WHERE sender_session_id = ? AND created_at > ?`,
      )
      .get(senderSessionId, minuteBefore(recordedAt)),
  );
  if (sent >= limits.maxMessagesPerMinute)
    throw guardTripped(
      "maxMessagesPerMinute",
      `The messages limit is ${String(limits.maxMessagesPerMinute)} per Session per minute, and this Session sent ${String(sent)} in the last minute.`,
      true,
    );
};
