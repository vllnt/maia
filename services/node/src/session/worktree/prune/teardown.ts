import { Effect, Ref } from "effect";

import type {
  SessionWorktreeRecord,
  SessionWorktreeTeardown,
} from "../../storage/index.js";
import type { SessionWorktreeServiceInput } from "../context/index.js";
import {
  readProjectCommands,
  readProjectScripts,
  runProjectScript,
} from "../lifecycle/index.js";

/** A teardown's outcome, with the words of its reason for the log alone. */
type Outcome = Omit<SessionWorktreeTeardown, "sessionId"> & {
  readonly reason?: string;
};

const UNCONFIRMED =
  "The Project's setup and teardown scripts are new or changed and wait for a person's confirmation (session.setup.preview, then session.setup.confirm), so the teardown did not run.";

const skipped = (
  reasonCode: "unconfirmed" | "unreadable",
  reason: string,
): Outcome => ({ reason, reasonCode, state: "skipped" });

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
    ...(ran._tag === "Failure"
      ? {
          reason: ran.failure.message,
          reasonCode:
            ran.failure.code === "deadline_exceeded"
              ? ("timed_out" as const)
              : ("script_failed" as const),
        }
      : {}),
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
  const commands = yield* Effect.result(readProjectCommands(input, record));
  if (commands._tag === "Failure")
    return skipped("unreadable", commands.failure.message);
  const command = commands.success.teardown;
  if (command === undefined) return;
  const scripts = yield* Effect.result(
    readProjectScripts(input, record, commands.success),
  );
  if (scripts._tag === "Failure")
    return skipped("unreadable", scripts.failure.message);
  const { digest } = scripts.success.script;
  const approved = yield* input.database.sessionWorktrees.readSetupApproval(
    record.sourceWorkspaceId,
  );
  if (approved !== digest) return skipped("unconfirmed", UNCONFIRMED);
  return yield* runTeardown(input, record, { command, digest });
});

const reported = (record: SessionWorktreeRecord, outcome: Outcome) =>
  outcome.state === "succeeded"
    ? Effect.void
    : Effect.logWarning(
        `maia.node.session_worktree_teardown_${outcome.state}`,
        new Map<string, unknown>([
          ["reason", outcome.reason ?? ""],
          ["reasonCode", outcome.reasonCode ?? ""],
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
 * journaled as `session.teardown.completed` with its reason code and logged
 * with its reason, and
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
