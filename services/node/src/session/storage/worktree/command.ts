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
  state: "archived" | "removed",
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
