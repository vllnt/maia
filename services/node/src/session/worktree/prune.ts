import { DateTime, Effect } from "effect";

import type { SessionWorktreeRecord } from "../storage/index.js";

import {
  derivedCommandId,
  type SessionWorktreeServiceInput,
} from "./context.js";
import { sessionWorktreePolicy } from "./policy.js";

/** The earliest time the Node prunes an archive made now. */
export const pruneAfter = (
  input: SessionWorktreeServiceInput,
): Effect.Effect<string> =>
  DateTime.now.pipe(
    Effect.map((now) =>
      DateTime.formatIso(
        DateTime.add(now, {
          milliseconds:
            input.pruneDelayMilliseconds ??
            sessionWorktreePolicy.pruneDelayMilliseconds,
        }),
      ),
    ),
  );

const logBlocked = (
  record: SessionWorktreeRecord,
  blockers: readonly string[],
) =>
  Effect.logWarning(
    "maia.node.session_worktree_prune_blocked",
    new Map<string, unknown>([
      ["blockers", blockers.join(",")],
      ["sessionId", record.sessionId],
    ]),
  ).pipe(Effect.as(false));

/** Plans and applies the removal; answers its proof, or none when blocked. */
const removeWorktree = Effect.fn("SessionWorktree.removeWorktree")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const { plan } = yield* input.worktrees.planRemove(record.workspaceId);
  if (!plan.eligible) return yield* logBlocked(record, plan.blockers);
  const commandId = derivedCommandId(
    "command_prune",
    record.sessionId,
    plan.id,
  );
  const removed = yield* input.worktrees.remove({
    commandId,
    expectedWorkspaceRevision: plan.workspaceRevision,
    planDigest: plan.digest,
    planId: plan.id,
    workspaceId: record.workspaceId,
  });
  if (removed.operation.state !== "succeeded") return false;
  yield* input.database.sessionWorktrees.recordRemoved({
    cleanupCommandId: commandId,
    cleanupOperationId: removed.operation.id,
    sessionId: record.sessionId,
  });
  return true;
});

/**
 * Removes one archived worktree through the worktree owner, whose removal
 * operation is the cleanup proof: it refuses a dirty, moved or busy
 * worktree and never deletes one Maia did not create. When a removal already
 * succeeded, its operation becomes the record.
 */
export const pruneOne = Effect.fn("SessionWorktree.pruneOne")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const { latestOperation } = yield* input.worktrees.status(record.workspaceId);
  const identity = yield* input.database.readExecutionWorktreeIdentity(
    record.workspaceId,
  );
  if (
    latestOperation.kind !== "remove" ||
    latestOperation.state !== "succeeded" ||
    identity.lifecycleState !== "removed"
  )
    return yield* removeWorktree(input, record);
  yield* input.database.sessionWorktrees.recordRemoved({
    cleanupCommandId: latestOperation.commandId,
    cleanupOperationId: latestOperation.id,
    sessionId: record.sessionId,
  });
  return true;
});

const pruneLogged = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<boolean> =>
  pruneOne(input, record).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_worktree_prune_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", record.sessionId],
        ]),
      ).pipe(Effect.as(false)),
    ),
  );

/** Prunes the archived worktrees whose delay has passed; answers the count. */
export const pruneDue = (
  input: SessionWorktreeServiceInput,
): Effect.Effect<number> =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      input.database.sessionWorktrees.listDue(
        DateTime.formatIso(now),
        sessionWorktreePolicy.pruneBatch,
      ),
    ),
    Effect.flatMap((due) =>
      Effect.forEach(due, (record) => pruneLogged(input, record)),
    ),
    Effect.map((outcomes) => outcomes.filter(Boolean).length),
    Effect.catch(() => Effect.succeed(0)),
  );
