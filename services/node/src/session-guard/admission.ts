import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_GUARD_ERROR_CODES,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  sessionGrantWithin,
  type SessionGuardLimits,
  type SessionRole,
} from "@maiaos/protocol";
import { DateTime, Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { sessionGuardLimits } from "./limits.js";

/** States in which a Session is over and no longer counts as a live child. */
const ENDED_STATES = "('failed', 'stopped')";

/** D-151: a Session tree is two levels deep at most, whatever a Project's depth guard allows. */
const MAX_SESSION_TREE_DEPTH = 2;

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

const requireLiveParent = (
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

/** The deepest a child may sit: the Project's depth guard, within the tree's own bound. */
const maxChildDepth = (limits: SessionGuardLimits): number =>
  Math.min(limits.maxDepth, MAX_SESSION_TREE_DEPTH);

/** A Session's place in its tree, which decides the tools the Node shows it. */
export type SessionSubtree = {
  /** The depth guard admits a child of this Session; its role is a separate question. */
  readonly childDepthAdmitted: boolean;
  /** Every child it created, ended ones included. */
  readonly children: number;
  readonly liveChildren: number;
};

/**
 * Reads what `requireChildAdmission` would decide on depth, and the
 * Session's children. A read for display: the create transaction decides.
 */
export const readSessionSubtree = (
  database: DatabaseSync,
  sessionId: string,
): SessionSubtree => ({
  childDepthAdmitted:
    readSessionLineage(database, sessionId).depth + 1 <=
    maxChildDepth(sessionGuardLimits(database, sessionId)),
  children: decodeCount(
    database
      .prepare(
        "SELECT COUNT(*) AS count FROM session_lineage WHERE parent_session_id = ?",
      )
      .get(sessionId),
  ),
  liveChildren: liveChildren(database, sessionId),
});

/**
 * The role, depth and live-children guards of a new child, read in the same write
 * transaction that inserts it, so concurrent creates never pass together.
 */
export const requireChildAdmission = (
  database: DatabaseSync,
  input: {
    readonly parentSessionId: string;
    readonly role: SessionRole;
    readonly workspaceId: string;
  },
): SessionLineage => {
  requireLiveParent(database, input.parentSessionId, input.workspaceId);
  const parent = readSessionLineage(database, input.parentSessionId);
  requireRoleWithin(input.role, parent.role);
  const limits = sessionGuardLimits(database, input.parentSessionId);
  const depth = parent.depth + 1;
  const maxDepth = maxChildDepth(limits);
  if (depth > maxDepth)
    throw guardTripped(
      "maxDepth",
      `The Session depth limit is ${String(maxDepth)}; a child of this Session would have depth ${String(depth)}.`,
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
