import { DateTime, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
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

/** What the Node runs around one worktree's removal. */
export type RemovalSteps = {
  /** Runs once the removal succeeded, before the Node records it; a failure leaves it unrecorded, so the next sweep runs it again. */
  readonly afterRemoval: (
    record: SessionWorktreeRecord,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The Project's teardown, run right before the removal; it never fails. */
  readonly teardown: (record: SessionWorktreeRecord) => Effect.Effect<void>;
};

/** Runs the steps after a removal, then records it with the operation that removed the worktree. */
const recordRemoved = (
  input: SessionWorktreeServiceInput,
  steps: RemovalSteps,
  removed: {
    readonly commandId: string;
    readonly id: string;
    readonly record: SessionWorktreeRecord;
  },
) =>
  steps.afterRemoval(removed.record).pipe(
    Effect.andThen(
      input.database.sessionWorktrees.recordRemoved({
        cleanupCommandId: removed.commandId,
        cleanupOperationId: removed.id,
        sessionId: removed.record.sessionId,
      }),
    ),
    Effect.as(true),
  );

/**
 * The removal plan once the Project's teardown ran, or none when blocked.
 * The teardown waits for a first plan that admits the removal; the Node then
 * plans again, so the removal applies to the worktree the teardown left.
 */
const planAfterTeardown = Effect.fn("SessionWorktree.planAfterTeardown")(
  function* (
    input: SessionWorktreeServiceInput,
    record: SessionWorktreeRecord,
    steps: RemovalSteps,
  ) {
    const admitted = yield* input.worktrees.planRemove(record.workspaceId);
    if (!admitted.plan.eligible) {
      yield* logBlocked(record, admitted.plan.blockers);
      return false as const;
    }
    yield* steps.teardown(record);
    const { plan } = yield* input.worktrees.planRemove(record.workspaceId);
    if (plan.eligible) return plan;
    yield* logBlocked(record, plan.blockers);
    return false as const;
  },
);

/** Plans and applies the removal; answers its proof, or none when blocked. */
const removeWorktree = Effect.fn("SessionWorktree.removeWorktree")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  steps: RemovalSteps,
) {
  const plan = yield* planAfterTeardown(input, record, steps);
  if (plan === false) return false;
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
  return yield* recordRemoved(input, steps, {
    commandId,
    id: removed.operation.id,
    record,
  });
});

/**
 * Removes one archived worktree through the worktree owner, whose removal
 * operation is the cleanup proof: it refuses a dirty, moved or busy
 * worktree and never deletes one Maia did not create. When a removal already
 * succeeded, the steps after it run again and its operation becomes the
 * record.
 */
export const pruneOne = Effect.fn("SessionWorktree.pruneOne")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  steps: RemovalSteps,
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
    return yield* removeWorktree(input, record, steps);
  return yield* recordRemoved(input, steps, {
    commandId: latestOperation.commandId,
    id: latestOperation.id,
    record,
  });
});

const pruneLogged = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  steps: RemovalSteps,
): Effect.Effect<boolean> =>
  pruneOne(input, record, steps).pipe(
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

/**
 * Prunes the archived worktrees whose delay has passed, each after its
 * Project's teardown; answers the count.
 */
export const pruneDue = (
  input: SessionWorktreeServiceInput,
  steps: RemovalSteps,
): Effect.Effect<number> =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      input.database.sessionWorktrees.listDue(
        DateTime.formatIso(now),
        sessionWorktreePolicy.pruneBatch,
      ),
    ),
    Effect.flatMap((due) =>
      Effect.forEach(due, (record) => pruneLogged(input, record, steps)),
    ),
    Effect.map((outcomes) => outcomes.filter(Boolean).length),
    Effect.catch(() => Effect.succeed(0)),
  );

const logKept = (workspaceId: string, reason: string) =>
  Effect.logWarning(
    "maia.node.session_worktree_discard_kept",
    new Map<string, unknown>([
      ["reason", reason],
      ["workspaceId", workspaceId],
    ]),
  );

/**
 * Removes the checkout a refused Session create provisioned. The checkout
 * stays, and a warning says why, when a Session references the Workspace, the
 * worktree owner's plan has blockers or the removal fails. The reference
 * check runs before the plan and again right before the removal's
 * transaction, in the same synchronous step under the shared writer, where a
 * Session of any state, such as one an adoption created, blocks it.
 * Nothing retries a kept checkout.
 */
export const discardUnownedWorktree = Effect.fn(
  "SessionWorktree.discardUnowned",
)(function* (input: SessionWorktreeServiceInput, workspaceId: string) {
  if (yield* input.database.sessionWorktrees.isReferenced(workspaceId))
    return yield* logKept(workspaceId, "session_references_workspace");
  const { plan } = yield* input.worktrees.planRemove(workspaceId);
  if (!plan.eligible)
    return yield* logKept(workspaceId, plan.blockers.join(","));
  const removed = yield* input.worktrees.remove(
    {
      commandId: derivedCommandId("command_discard", workspaceId, plan.id),
      expectedWorkspaceRevision: plan.workspaceRevision,
      planDigest: plan.digest,
      planId: plan.id,
      workspaceId,
    },
    { unreferencedOnly: true },
  );
  if (removed.operation.state !== "succeeded")
    yield* logKept(workspaceId, `removal_${removed.operation.state}`);
});
