import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  type SessionArchiveParameters,
  type SessionArchiveResult,
  sessionArchiveResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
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
  inTransaction,
  nextSession,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
  updateSessionState,
} from "../record/index.js";

import { requireSessionWorktree } from "./record.js";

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
  readonly pruneAfter: string;
  readonly requestDigest: string;
  readonly snapshot: SessionArchiveSnapshot;
};

const ARCHIVABLE_STATES = new Set<Session["state"]>(["idle", "stopped"]);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

const withWorktreeState = (
  session: StoredSession,
  state: "archived" | "removed",
): StoredSession =>
  session.worktree === undefined
    ? session
    : { ...session, worktree: { ...session.worktree, state } };

const persistedArchive = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ archive: Schema.Unknown, session: Schema.Unknown }),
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
  const worktree = requireSessionWorktree(database, current.id);
  if (worktree.state !== "active")
    throw conflict("The coding Session is already archived.");
  if (!ARCHIVABLE_STATES.has(current.state))
    throw conflict(`The session is ${current.state}; stop it first.`);
  if (current.revision !== input.currentRevision)
    throw conflict("The session revision changed before the archive.");
  return current;
};

const markWorktreeArchived = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
  recordedAt: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE session_worktrees SET state = 'archived', snapshot = ?,
       branch_revision = ?, prune_after = ?, updated_at = ?
       WHERE session_id = ? AND state = 'active'`,
    )
    .run(
      input.snapshot.snapshot,
      input.snapshot.branchRevision,
      input.pruneAfter,
      recordedAt,
      input.parameters.sessionId,
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict("The coding Session worktree changed before the archive.");
};

const archiveCommand = (input: {
  readonly archive: SessionArchiveResult["archive"];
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
  eventType: "session.archived",
  method: "session.archive",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify({
    archive: input.archive,
    session: projectStoredSession(input.next),
  }),
  targetId: input.next.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const commitArchive = (
  database: DatabaseSync,
  input: ArchiveSessionInput,
  recordedAt: string,
): PersistedCommandResult => {
  const current = requireArchivable(database, input);
  const next = withWorktreeState(
    nextSession(current, { recordedAt, state: "stopped" }),
    "archived",
  );
  updateSessionState(database, next, recordedAt);
  markWorktreeArchived(database, input, recordedAt);
  return commitCommandInCurrentTransaction(
    database,
    archiveCommand({
      archive: {
        branch: requireSessionWorktree(database, current.id).branch,
        branchRevision: input.snapshot.branchRevision,
        pruneAfter: input.pruneAfter,
        snapshot: input.snapshot.snapshot,
      },
      command: input,
      next,
    }),
    recordedAt,
  );
};

/**
 * Archives a stopped or idle coding Session after the Node committed its
 * worktree snapshot: the Session stops, its worktree waits for pruning and
 * its branch stays.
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
