import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  type SessionArchiveParameters,
  type SessionArchiveResult,
  sessionArchiveResultSchema,
  type SessionUnarchiveParameters,
  type SessionUnarchiveResult,
  sessionUnarchiveResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  MANAGER_OWNER_LABEL,
  readSessionLineage,
  requireManagerSlot,
} from "../../../session-guard/index.js";
import {
  appendFollowUpEventWithMutation,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "../projection/index.js";
import {
  clearSessionUsageLimit,
  inTransaction,
  markSessionStopped,
  nextSession,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
  updateSessionState,
} from "../record/index.js";

import { readSessionWorktree, requireSessionWorktree } from "./record.js";

/** The Node-made snapshot of the worktree that archive keeps on the branch. */
export type SessionArchiveSnapshot = {
  readonly branchRevision: string;
  readonly snapshot: "clean" | "committed";
};

export type ArchiveSessionInput = {
  readonly actorId: string;
  /** The Session revision after any stop the archive made first. */
  readonly currentRevision: string;
  readonly parameters: SessionArchiveParameters;
  readonly requestDigest: string;
  /** What a coding Session's archive keeps; absent for a Session without a worktree. */
  readonly worktree?: {
    readonly pruneAfter: string;
    readonly snapshot: SessionArchiveSnapshot;
  };
};

const ARCHIVABLE_STATES = new Set<Session["state"]>(["idle", "stopped"]);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

const withWorktreeState = (
  session: StoredSession,
  state: "active" | "archived" | "removed",
): StoredSession =>
  session.worktree === undefined
    ? session
    : { ...session, worktree: { ...session.worktree, state } };

const persistedArchive = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      archive: Schema.optional(Schema.Unknown),
      session: Schema.Unknown,
      summary: Schema.optional(Schema.String),
      transcriptPath: Schema.optional(Schema.String),
    }),
  ),
);

/** Decodes a stored or replayed archive with its receipt. */
export const sessionArchiveResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionArchiveResult => {
  try {
    const persisted = persistedArchive(result.resultJson);
    return sessionArchiveResultSchema.parse({
      archive: persisted.archive,
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.archive",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(persisted.session),
      summary: persisted.summary,
      transcriptPath: persisted.transcriptPath,
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session archive result is invalid.",
    );
  }
};

const requireArchivable = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
): StoredSession => {
  const current = readSession(database, input.parameters.sessionId);
  if (input.worktree === undefined) {
    if (readSessionWorktree(database, current.id) !== undefined)
      throw conflict("The Session gained a worktree before the archive.");
  } else if (requireSessionWorktree(database, current.id).state !== "active")
    throw conflict("The coding Session is already archived.");
  if (!ARCHIVABLE_STATES.has(current.state))
    throw conflict(`The session is ${current.state}; stop it first.`);
  if (current.revision !== input.currentRevision)
    throw conflict("The session revision changed before the archive.");
  return current;
};

const markWorktreeArchived = (
  database: DatabaseSync,
  worktree: NonNullable<ArchiveSessionInput["worktree"]> & {
    readonly sessionId: string;
  },
  recordedAt: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE session_worktrees SET state = 'archived', snapshot = ?,
       branch_revision = ?, prune_after = ?, updated_at = ?
       WHERE session_id = ? AND state = 'active'`,
    )
    .run(
      worktree.snapshot.snapshot,
      worktree.snapshot.branchRevision,
      worktree.pruneAfter,
      recordedAt,
      worktree.sessionId,
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict("The coding Session worktree changed before the archive.");
};

/** A Session without a worktree has no archive to keep; its command stops it once more. */
const archiveCommand = (input: {
  readonly archive?: SessionArchiveResult["archive"];
  readonly command: ArchiveSessionInput;
  readonly next: StoredSession;
}): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.command.actorId,
  aggregateId: input.next.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(input.next),
    ...input.archive,
  }),
  eventType:
    input.archive === undefined ? "session.stopped" : "session.archived",
  method: "session.archive",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify({
    archive: input.archive,
    session: projectStoredSession(input.next),
    summary: input.command.parameters.summary,
    transcriptPath: input.command.parameters.transcriptPath,
  }),
  targetId: input.next.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const commitRetire = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  const stopped = nextSession(requireArchivable(database, input), {
    recordedAt,
    state: "stopped",
  });
  updateSessionState(database, stopped, recordedAt);
  markSessionStopped(database, stopped);
  return commitCommandInCurrentTransaction(
    database,
    archiveCommand({ command: input, next: stopped }),
    recordedAt,
  );
};

type KeepingInput = ArchiveSessionInput &
  Required<Pick<ArchiveSessionInput, "worktree">>;

const commitKeep = (
  database: DatabaseSync,
  input: KeepingInput,
  recordedAt: string,
): PersistedCommandResult => {
  const { parameters, worktree } = input;
  const current = requireArchivable(database, input);
  const next = withWorktreeState(
    nextSession(current, { recordedAt, state: "stopped" }),
    "archived",
  );
  updateSessionState(database, next, recordedAt);
  markSessionStopped(database, next);
  markWorktreeArchived(
    database,
    { ...worktree, sessionId: parameters.sessionId },
    recordedAt,
  );
  const { branch } = requireSessionWorktree(database, current.id);
  const archive = {
    branch,
    ...worktree.snapshot,
    pruneAfter: worktree.pruneAfter,
  };
  return commitCommandInCurrentTransaction(
    database,
    archiveCommand({ archive, command: input, next }),
    recordedAt,
  );
};

/** The archive is final here: the Project's manager slot frees with it (D-201). */
const markSessionArchived = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): void => {
  database
    .prepare(
      "UPDATE sessions SET archived_at = ? WHERE session_id = ? AND archived_at IS NULL",
    )
    .run(recordedAt, sessionId);
};

const commitArchive = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  clearSessionUsageLimit(database, input.parameters.sessionId);
  const result =
    input.worktree === undefined
      ? commitRetire(database, input, recordedAt)
      : commitKeep(
          database,
          { ...input, worktree: input.worktree },
          recordedAt,
        );
  markSessionArchived(database, input.parameters.sessionId, recordedAt);
  return result;
};

/**
 * Archives a stopped or idle coding Session after the Node committed its
 * worktree snapshot: the Session stops, its worktree waits for pruning and
 * its branch stays. A Session without a worktree stops and keeps nothing.
 */
export const archiveSession = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
  recordedAt: string,
): SessionArchiveResult =>
  sessionArchiveResultFromCommand(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: "session.archive",
          requestDigest: input.requestDigest,
        }) ?? commitArchive(database, input, recordedAt),
    ),
  );

export type SessionWorktreeRemoval = {
  /** The worktree removal command whose operation proved the cleanup. */
  readonly cleanupCommandId: string;
  readonly cleanupOperationId: string;
  readonly sessionId: string;
};

const markWorktreeRemoved = (
  database: DatabaseSync,
  input: SessionWorktreeRemoval,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE session_worktrees SET state = 'removed',
       cleanup_operation_id = ?, updated_at = ?
       WHERE session_id = ? AND state = 'archived'`,
    )
    .run(input.cleanupOperationId, recordedAt, input.sessionId);
};

const removalEvent = (
  input: SessionWorktreeRemoval,
  current: StoredSession,
  branch: string,
) => ({
  aggregateId: current.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.cleanupCommandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(current),
    branch,
    cleanupOperationId: input.cleanupOperationId,
  }),
  eventType: "session.worktree.removed",
  expectedRevision: BigInt(current.revision),
});

/**
 * Records the delayed removal of an archived worktree with the operation that
 * proved it; a replay of the same proof changes nothing.
 */
export const recordSessionWorktreeRemoved = (
  database: DatabaseSync,
  input: SessionWorktreeRemoval,
  recordedAt: string,
): void => {
  const current = readSession(database, input.sessionId);
  const worktree = requireSessionWorktree(database, current.id);
  if (
    worktree.state === "removed" &&
    worktree.cleanupOperationId === input.cleanupOperationId
  )
    return;
  if (worktree.state !== "archived")
    throw conflict("Only an archived coding Session worktree is removed.");
  const next = withWorktreeState(
    nextSession(current, { recordedAt, state: current.state }),
    "removed",
  );
  appendFollowUpEventWithMutation({
    database,
    event: removalEvent(input, current, worktree.branch),
    mutate: () => {
      updateSessionState(database, next, recordedAt);
      markWorktreeRemoved(database, input, recordedAt);
    },
    recordedAt,
  });
};

export type UnarchiveSessionInput = {
  readonly actorId: string;
  readonly parameters: SessionUnarchiveParameters;
  readonly requestDigest: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** Decodes a stored or replayed unarchive with its receipt. */
const unarchiveResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionUnarchiveResult => {
  try {
    return sessionUnarchiveResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.unarchive",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(decodeJson(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session unarchive result is invalid.",
    );
  }
};

/**
 * An archived Session at the revision the caller read. A manager (an
 * orchestrator with an `owner` label) comes back while no other manager holds
 * its Project's slot (D-201), never beside one.
 */
const requireUnarchivable = (
  database: DatabaseSync,
  parameters: SessionUnarchiveParameters,
): StoredSession => {
  const current = readSession(database, parameters.sessionId);
  if (current.archivedAt === undefined)
    // A retry cannot change this answer.
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session is not archived.",
      false,
    );
  if (current.revision !== parameters.expectedRevision)
    throw conflict(
      `The session revision changed before the unarchive: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  if (current.labels?.[MANAGER_OWNER_LABEL] !== undefined)
    requireManagerSlot(database, {
      labels: current.labels,
      lineage: readSessionLineage(database, current.id),
      projectId: current.projectId,
    });
  return current;
};

/**
 * Makes an archived worktree active again while its prune time is ahead;
 * the archive's snapshot stays in its `session.archived` event.
 * The pruning sweep takes an archived worktree once past that time, so a
 * worktree this restores is never removed under it. A checkout the Node
 * records as missing, moved, removing or removed refuses the restore.
 */
const markWorktreeActive = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): void => {
  const gone = database
    .prepare(
      `SELECT 1 FROM execution_worktree_identities AS identity
       JOIN sessions ON sessions.workspace_id = identity.workspace_id
       WHERE sessions.session_id = ? AND identity.lifecycle_state <> 'ready'`,
    )
    .get(sessionId);
  if (gone !== undefined)
    throw conflict(
      "This coding Session's checkout is gone or being removed; create a new Session from its branch.",
    );
  const { changes } = database
    .prepare(
      `UPDATE session_worktrees SET state = 'active', snapshot = NULL,
       branch_revision = NULL, prune_after = NULL, updated_at = ?
       WHERE session_id = ? AND state = 'archived' AND prune_after > ?`,
    )
    .run(recordedAt, sessionId, recordedAt);
  if (changes !== 1 && changes !== 1n)
    throw conflict(
      "The Node pruned this coding Session's worktree, or its prune time has passed; create a new Session from its branch.",
    );
};

/** The Session takes the Project's manager slot back, if it held one. */
const markSessionUnarchived = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  database
    .prepare("UPDATE sessions SET archived_at = NULL WHERE session_id = ?")
    .run(sessionId);
};

const unarchiveCommand = (input: {
  readonly command: UnarchiveSessionInput;
  readonly hasWorktree: boolean;
  readonly next: StoredSession;
}): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.command.actorId,
  aggregateId: input.next.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(input.next),
    ...(input.hasWorktree ? { worktree: "active" } : {}),
  }),
  eventType: "session.unarchived",
  method: "session.unarchive",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.next)),
  targetId: input.next.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const commitUnarchive = (
  database: DatabaseSync,
  input: UnarchiveSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  const current = requireUnarchivable(database, input.parameters);
  const hasWorktree = readSessionWorktree(database, current.id) !== undefined;
  const { archivedAt: _archivedAt, ...next } = withWorktreeState(
    nextSession(current, { recordedAt, state: current.state }),
    "active",
  );
  updateSessionState(database, next, recordedAt);
  markSessionUnarchived(database, current.id);
  if (hasWorktree) markWorktreeActive(database, current.id, recordedAt);
  return commitCommandInCurrentTransaction(
    database,
    unarchiveCommand({ command: input, hasWorktree, next }),
    recordedAt,
  );
};

/**
 * Restores an archived Session at the revision the caller read, with a
 * receipt and a `session.unarchived` event: it comes back stopped, and a
 * coding Session's worktree becomes active again while the Node has not
 * pruned it. A retry under the same command ID replays it.
 */
export const unarchiveSession = (
  database: DatabaseSync,
  input: UnarchiveSessionInput,
  recordedAt: string,
): SessionUnarchiveResult =>
  unarchiveResultFromCommand(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: "session.unarchive",
          requestDigest: input.requestDigest,
        }) ?? commitUnarchive(database, input, recordedAt),
    ),
  );
