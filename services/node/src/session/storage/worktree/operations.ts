import type { DatabaseSync } from "node:sqlite";

import type {
  SessionArchiveResult,
  SessionCheckpointRewindConfirmResult,
  SessionSetupConfirmResult,
  SessionUnarchiveResult,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  archiveSession,
  type ArchiveSessionInput,
  recordSessionWorktreeRemoved,
  type SessionWorktreeRemoval,
  unarchiveSession,
  type UnarchiveSessionInput,
} from "./command.js";
import {
  type InjectedSkill,
  isWorkspaceReferencedBySession,
  listDueSessionWorktrees,
  readSessionWorktree,
  recordSessionWorktreeSetup,
  recordSessionWorktreeSkills,
  recordSessionWorktreeTeardown,
  type SessionWorktreeRecord,
  type SessionWorktreeTeardown,
  sessionWorktreeTeardownRecorded,
} from "./record.js";
import {
  recordRewind,
  replayRewind,
  type RewindInput,
  turnActive,
} from "./rewind.js";
import {
  approveSessionWorktreeSetup,
  readSetupApproval,
  readSetupRunDigest,
  replaySetupApproval,
  type SetupApprovalInput,
} from "./setup-approval.js";
import {
  readSessionWorktreeSource,
  type SessionWorktreeSource,
} from "./source.js";

/** Coding Session worktree storage, serialized with every other write. */
export type SessionWorktreeStore = {
  /** Records the script digest a person confirmed for the Project, under a receipt. */
  readonly approveSetup: (
    input: SetupApprovalInput,
  ) => Effect.Effect<SessionSetupConfirmResult, NodeRuntimeError>;
  readonly archive: (
    input: ArchiveSessionInput,
  ) => Effect.Effect<SessionArchiveResult, NodeRuntimeError>;
  /** Whether any Session, in any state, uses the Workspace. */
  readonly isReferenced: (
    workspaceId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly listDue: (
    now: string,
    limit: number,
  ) => Effect.Effect<readonly SessionWorktreeRecord[], NodeRuntimeError>;
  readonly read: (
    sessionId: string,
  ) => Effect.Effect<SessionWorktreeRecord | undefined, NodeRuntimeError>;
  /** The script digest a person confirmed for the Project's canonical Workspace, none before any. */
  readonly readSetupApproval: (
    sourceWorkspaceId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** The digest a Session's setup ran under, none before its process started. */
  readonly readSetupRunDigest: (
    sessionId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  readonly readSource: (
    workspaceId: string,
    purpose?: "provision" | "read",
  ) => Effect.Effect<SessionWorktreeSource, NodeRuntimeError>;
  readonly recordRemoved: (
    input: SessionWorktreeRemoval,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Records a rewind under its receipt, refused once the Session has a turn waiting or running or has moved. */
  readonly recordRewind: (
    input: RewindInput,
  ) => Effect.Effect<SessionCheckpointRewindConfirmResult, NodeRuntimeError>;
  readonly recordSetup: (input: {
    readonly sessionId: string;
    /** The digest of the script that launched; none when none did. */
    readonly setupDigest?: string;
    readonly state: "failed" | "succeeded";
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly recordSkills: (input: {
    readonly sessionId: string;
    readonly skills: readonly InjectedSkill[];
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals how the Session's teardown ended, once. */
  readonly recordTeardown: (
    input: SessionWorktreeTeardown,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The rewind a command already recorded; a retry replays it. */
  readonly replayRewind: (
    input: Pick<RewindInput, "actorId" | "commandId" | "requestDigest">,
  ) => Effect.Effect<
    SessionCheckpointRewindConfirmResult | undefined,
    NodeRuntimeError
  >;
  /** The approval a command already recorded; a retry replays it. */
  readonly replaySetupApproval: (
    input: Pick<SetupApprovalInput, "actorId" | "commandId" | "requestDigest">,
  ) => Effect.Effect<SessionSetupConfirmResult | undefined, NodeRuntimeError>;
  /** Whether the Session's teardown already has its record. */
  readonly teardownRecorded: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /** Whether a turn of the Session is waiting, dispatching or running. */
  readonly turnActive: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /** Restores an archived Session, and its worktree while the Node has not pruned it. */
  readonly unarchive: (
    input: UnarchiveSessionInput,
  ) => Effect.Effect<SessionUnarchiveResult, NodeRuntimeError>;
};

const read = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The coding Session worktree store could not be read.",
      ),
    try: operation,
  });

const write = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
        try: () => operation(recordedAt),
      });
    }),
  );

/** The one-time setup outcome of a coding Session. */
const recordSetup =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): SessionWorktreeStore["recordSetup"] =>
  (input) =>
    write(
      semaphore,
      "The Maia session worktree setup could not be persisted.",
      (at) => {
        recordSessionWorktreeSetup(database, { ...input, recordedAt: at });
      },
    );

/** The teardown outcome a removal reports, and whether it has one. */
const teardowns = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionWorktreeStore, "recordTeardown" | "teardownRecorded"> => ({
  recordTeardown: (input) =>
    write(
      semaphore,
      "The Maia session worktree teardown could not be persisted.",
      (at) => {
        recordSessionWorktreeTeardown(database, { ...input, recordedAt: at });
      },
    ),
  teardownRecorded: (sessionId) =>
    read(() => sessionWorktreeTeardownRecorded(database, sessionId)),
});

/** A person's confirmation of the Project's setup script, under a receipt. */
const approveSetup =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): SessionWorktreeStore["approveSetup"] =>
  (input) =>
    write(
      semaphore,
      "The Maia session setup approval could not be persisted.",
      (at) => approveSessionWorktreeSetup(database, input, at),
    );

/** Reads and replays of the Project's setup approval. */
const setupApprovals = (
  database: DatabaseSync,
): Pick<
  SessionWorktreeStore,
  "readSetupApproval" | "readSetupRunDigest" | "replaySetupApproval"
> => ({
  readSetupApproval: (sourceWorkspaceId) =>
    read(() => readSetupApproval(database, sourceWorkspaceId)),
  readSetupRunDigest: (sessionId) =>
    read(() => readSetupRunDigest(database, sessionId)),
  replaySetupApproval: (input) =>
    read(() => replaySetupApproval(database, input)),
});

/** The worker Skills each launch of a coding Session injected. */
const recordSkills =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): SessionWorktreeStore["recordSkills"] =>
  (input) =>
    write(
      semaphore,
      "The Maia session worker Skills could not be persisted.",
      (at) => {
        recordSessionWorktreeSkills(database, { ...input, recordedAt: at });
      },
    );

/** A person's rewinds to a checkpoint, each under its receipt. */
const rewinds = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionWorktreeStore,
  "recordRewind" | "replayRewind" | "turnActive"
> => ({
  recordRewind: (input) =>
    write(semaphore, "The Maia session rewind could not be persisted.", (at) =>
      recordRewind(database, input, at),
    ),
  replayRewind: (input) => read(() => replayRewind(database, input)),
  turnActive: (sessionId) => read(() => turnActive(database, sessionId)),
});

/** Archive and its reverse, each one write. */
const archives = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionWorktreeStore, "archive" | "unarchive"> => ({
  archive: (input) =>
    write(semaphore, "The Maia session archive could not be persisted.", (at) =>
      archiveSession(database, input, at),
    ),
  unarchive: (input) =>
    write(
      semaphore,
      "The Maia session unarchive could not be persisted.",
      (at) => unarchiveSession(database, input, at),
    ),
});

export const makeSessionWorktreeStore = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionWorktreeStore => ({
  ...setupApprovals(database),
  ...archives(database, semaphore),
  ...teardowns(database, semaphore),
  ...rewinds(database, semaphore),
  approveSetup: approveSetup(database, semaphore),
  isReferenced: (workspaceId) =>
    read(() => isWorkspaceReferencedBySession(database, workspaceId)),
  listDue: (now, limit) =>
    read(() => listDueSessionWorktrees(database, now, limit)),
  read: (sessionId) => read(() => readSessionWorktree(database, sessionId)),
  readSource: (workspaceId, purpose) =>
    read(() => readSessionWorktreeSource(database, workspaceId, purpose)),
  recordRemoved: (input) =>
    write(
      semaphore,
      "The Maia session worktree removal could not be persisted.",
      (at) => {
        recordSessionWorktreeRemoved(database, input, at);
      },
    ),
  recordSetup: recordSetup(database, semaphore),
  recordSkills: recordSkills(database, semaphore),
});
