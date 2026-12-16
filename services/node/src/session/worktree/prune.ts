import { DateTime, Effect, Ref } from "effect";

import type {
  SessionWorktreeRecord,
  SessionWorktreeTeardown,
} from "../storage/index.js";

import {
  derivedCommandId,
  type SessionWorktreeServiceInput,
} from "./context.js";
import {
  readProjectScripts,
  readProjectTeardown,
  runProjectScript,
} from "./lifecycle.js";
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

type Outcome = Omit<SessionWorktreeTeardown, "sessionId">;

const UNCONFIRMED =
  "The Project's setup and teardown scripts are new or changed and wait for a person's confirmation (session.setup.preview, then session.setup.confirm), so the teardown did not run.";

const skipped = (reason: string): Outcome => ({ reason, state: "skipped" });

/** Runs a confirmed teardown and answers how it ended; `digest` names the confirmed scripts. */
const runTeardown = Effect.fn("SessionWorktree.runTeardown")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
  confirmed: { readonly command: readonly string[]; readonly digest: string },
) {
  const spawned = yield* Ref.make(false);
  const ran = yield* Effect.result(
    runProjectScript(input, record, {
      command: confirmed.command,
      onSpawn: Ref.set(spawned, true),
      role: "teardown",
    }),
  );
  const launched = yield* Ref.get(spawned);
  return {
    ...(ran._tag === "Failure" ? { reason: ran.failure.message } : {}),
    state: ran._tag === "Failure" ? "failed" : "succeeded",
    ...(launched ? { teardownDigest: confirmed.digest } : {}),
  } satisfies Outcome;
});

/**
 * Runs the teardown of a confirmed Project script pair and answers how it
 * ended, or nothing when the Project names no teardown. A new or changed
 * script, or one the Node cannot read, never runs: the Node skips it and
 * names the reason.
 */
const attempt = Effect.fn("SessionWorktree.teardownAttempt")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const command = yield* Effect.result(readProjectTeardown(input, record));
  if (command._tag === "Failure") return skipped(command.failure.message);
  if (command.success === undefined) return;
  const scripts = yield* Effect.result(
    readProjectScripts(input, record, command.success),
  );
  if (scripts._tag === "Failure") return skipped(scripts.failure.message);
  const { digest } = scripts.success.script;
  const approved = yield* input.database.sessionWorktrees.readSetupApproval(
    record.sourceWorkspaceId,
  );
  if (approved !== digest) return skipped(UNCONFIRMED);
  return yield* runTeardown(input, record, {
    command: command.success,
    digest,
  });
});

const reported = (record: SessionWorktreeRecord, outcome: Outcome) =>
  outcome.state === "succeeded"
    ? Effect.void
    : Effect.logWarning(
        `maia.node.session_worktree_teardown_${outcome.state}`,
        new Map<string, unknown>([
          ["reason", outcome.reason ?? ""],
          ["sessionId", record.sessionId],
        ]),
      );

const teardownOnce = Effect.fn("SessionWorktree.teardown")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  if (record.setupCommand === undefined) return;
  if (yield* input.database.sessionWorktrees.teardownRecorded(record.sessionId))
    return;
  const outcome = yield* attempt(input, record);
  if (outcome === undefined) return;
  yield* input.database.sessionWorktrees.recordTeardown({
    ...outcome,
    sessionId: record.sessionId,
  });
  yield* reported(record, outcome);
});

/**
 * The Project's teardown, once, right before the Node removes a Session's
 * worktree. It never fails the removal: a failed or skipped teardown is
 * journaled as `session.teardown.completed` with its reason and logged, and
 * the removal goes on. Leased ports are not held for it; they end when the
 * Session stops.
 */
export const teardownBeforeRemoval = (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
): Effect.Effect<void> =>
  teardownOnce(input, record).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.session_worktree_teardown_unrecorded",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", record.sessionId],
        ]),
      ),
    ),
  );

/**
 * Plans and applies the removal; answers its proof, or none when blocked.
 * Once the plan admits the removal, the Project's teardown runs, then the
 * Node plans again, so the removal applies to the worktree the teardown
 * left.
 */
const removeWorktree = Effect.fn("SessionWorktree.removeWorktree")(function* (
  input: SessionWorktreeServiceInput,
  record: SessionWorktreeRecord,
) {
  const admitted = yield* input.worktrees.planRemove(record.workspaceId);
  if (!admitted.plan.eligible)
    return yield* logBlocked(record, admitted.plan.blockers);
  yield* teardownBeforeRemoval(input, record);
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
