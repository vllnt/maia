import type {
  Session,
  SessionArchiveParameters,
  SessionArchiveResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  sessionArchiveResultFromCommand,
  type SessionWorktreeRecord,
} from "../storage/index.js";
import {
  sessionArchiveRequestDigest,
  sessionLifecycleRequestDigest,
} from "../storage/record/index.js";
import {
  derivedCommandId,
  type SessionWorktreeService,
} from "../worktree/index.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionArchiveServices = {
  readonly database: Pick<
    NodeDatabaseResource,
    "findCommand" | "sessionWorktrees" | "showSession" | "stopSession"
  >;
  /** Ends the live runtime of a stopped Session; answers whether it ended. */
  readonly endRuntime: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /** Absent on a Node without coding Sessions; a Session without a worktree needs none. */
  readonly worktrees?: SessionWorktreeService;
};

const STOPPABLE_STATES = new Set<Session["state"]>([
  "failed",
  "recovering",
  "running",
  "starting",
]);

export const codingSessionsUnavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "Coding Sessions are not enabled by this node.",
  );

const conflict = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("storage_conflict", message, true);

/** The stop an archive makes first, under a command derived from its own. */
const archiveStop = (parameters: SessionArchiveParameters) => {
  const stop = {
    commandId: derivedCommandId("command_archive_stop", parameters.commandId),
    expectedRevision: parameters.expectedRevision,
    sessionId: parameters.sessionId,
  };
  return {
    requestDigest: sessionLifecycleRequestDigest("session.stop", stop),
    stop,
  };
};

/** A Session already at rest keeps its revision, if this archive stopped it before. */
const restingRevision = Effect.fn("Session.archiveRestingRevision")(function* (
  services: SessionArchiveServices,
  parameters: SessionArchiveParameters,
  session: Session,
) {
  if (session.revision === parameters.expectedRevision) return session.revision;
  const { requestDigest, stop } = archiveStop(parameters);
  const earlierStop = yield* services.database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: stop.commandId,
    method: "session.stop",
    requestDigest,
  });
  return earlierStop === undefined
    ? yield* Effect.fail(
        conflict("The session revision changed before the archive."),
      )
    : session.revision;
});

/**
 * Brings a coding Session to rest: a running one stops durably first, at the
 * revision the caller saw; a retry finds that stop. Answers the revision the
 * archive then compares against.
 */
const stopForArchive = Effect.fn("Session.stopForArchive")(function* (
  services: SessionArchiveServices,
  parameters: SessionArchiveParameters,
) {
  const { session } = yield* services.database.showSession(
    parameters.sessionId,
  );
  if (!STOPPABLE_STATES.has(session.state))
    return yield* restingRevision(services, parameters, session);
  const { requestDigest, stop } = archiveStop(parameters);
  const stopped = yield* services.database.stopSession({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: stop,
    requestDigest,
  });
  return stopped.session.revision;
});

/** The worktree to keep, or none for a Session that never had one. */
const requireArchivableWorktree = (
  record: SessionWorktreeRecord | undefined,
): Effect.Effect<SessionWorktreeRecord | undefined, NodeRuntimeError> =>
  record === undefined || record.state === "active"
    ? Effect.succeed(record)
    : Effect.fail(conflict("The coding Session is already archived."));

const runtimeStillStopping = () =>
  makeNodeRuntimeError(
    "saturated",
    "The Session's runtime is still stopping; retry the archive.",
    true,
  );

/** The worktree part of an archive: its snapshot commit and when it prunes. */
type SessionArchiveWorktree = NonNullable<
  Parameters<
    SessionArchiveServices["database"]["sessionWorktrees"]["archive"]
  >[0]["worktree"]
>;

/**
 * One hold of the Session's permit from the snapshot to the archived row, so
 * no checkpoint or rewind writes the files between them.
 */
const archiveHeld = <TValue>(
  worktrees: SessionWorktreeService,
  record: SessionWorktreeRecord,
  archive: (
    worktree: SessionArchiveWorktree,
  ) => Effect.Effect<TValue, NodeRuntimeError>,
) =>
  worktrees.checkpoints.exclusive(
    record.sessionId,
    Effect.gen(function* () {
      return yield* archive({
        pruneAfter: yield* worktrees.pruneAfter,
        snapshot: yield* worktrees.snapshot(record),
      });
    }),
  );

const commitArchive = Effect.fn("Session.commitArchive")(function* (
  services: SessionArchiveServices,
  parameters: SessionArchiveParameters,
  requestDigest: string,
) {
  const record = yield* requireArchivableWorktree(
    yield* services.database.sessionWorktrees.read(parameters.sessionId),
  );
  const currentRevision = yield* stopForArchive(services, parameters);
  if (!(yield* services.endRuntime(parameters.sessionId)))
    return yield* Effect.fail(runtimeStillStopping());
  const { database, worktrees } = services;
  if (record !== undefined && worktrees === undefined)
    return yield* Effect.fail(codingSessionsUnavailable());
  const archive = (worktree?: SessionArchiveWorktree) =>
    database.sessionWorktrees.archive({
      actorId: LOCAL_USER_ACTOR_ID,
      currentRevision,
      parameters,
      requestDigest,
      ...(worktree === undefined ? {} : { worktree }),
    });
  return record === undefined || worktrees === undefined
    ? yield* archive()
    : yield* archiveHeld(worktrees, record, archive);
});

const replayedArchive = (
  commandId: string,
  persisted: Parameters<typeof sessionArchiveResultFromCommand>[1],
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted session archive result is invalid.",
      ),
    try: () => sessionArchiveResultFromCommand(commandId, persisted),
  });

/**
 * Archives a coding Session: it stops (durably, then its runtime ends), the
 * Node commits its uncommitted work to the Session branch, and the worktree
 * waits for its delayed, proven removal. The branch always stays. A Session
 * without a worktree has nothing to keep: it stops and ends its runtime, and
 * that retires it.
 */
export const archiveSession = Effect.fn("Session.archive")(function* (
  services: SessionArchiveServices,
  parameters: SessionArchiveParameters,
): Effect.fn.Return<SessionArchiveResult, NodeRuntimeError> {
  const requestDigest = sessionArchiveRequestDigest(parameters);
  const existing = yield* services.database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: parameters.commandId,
    method: "session.archive",
    requestDigest,
  });
  return existing === undefined
    ? yield* commitArchive(services, parameters, requestDigest)
    : yield* replayedArchive(parameters.commandId, existing);
});
