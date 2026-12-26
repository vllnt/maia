import {
  EXECUTOR_IDS,
  type Session,
  type SessionResumeParameters,
  type SessionResumeResult,
  sessionResumeResultSchema,
} from "@maiaos/protocol";

import { listAggregateEvents } from "../../../events/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { requireResumeSlot } from "../../spawn-caps/index.js";
import { dueUsageLimitReset } from "../../usage-limit/index.js";
import {
  insertInitialActivation,
  readSessionActivation,
  requireStartCapacity,
  risingUpdatedAtSql,
  type SessionPiProviderSelection,
  type SessionRuntimeActivation,
} from "../activation/index.js";
import type { StoredSession } from "../projection/index.js";
import {
  inTransaction,
  nextSession,
  refuseHeldSwitchFence,
  SESSION_AGGREGATE_TYPE,
  updateSessionState,
} from "../record/index.js";
import { requireNotArchived } from "../worktree/index.js";

import {
  conflict,
  decodeLifecycle,
  lifecycleCommand,
  type LifecycleDatabase,
  lifecycleValue,
  replayed,
  requireLifecycleSession,
  type SessionLifecycleInput,
} from "./persisted.js";

type SessionResumeInput = SessionLifecycleInput<SessionResumeParameters> & {
  /** A Node-owned send may infer a local orchestrator census. */
  readonly inferParent?: boolean;
  readonly provider?: SessionPiProviderSelection;
  /** Executor ids whose recorded threads this Node can resume natively. */
  readonly resumableExecutors?: readonly string[];
  /** The due refusal that a Node-owned send is retrying. */
  readonly usageLimitTurnId?: string;
};

/** States in which a Session is over and no longer counts as a live child. */
const ENDED_STATES = new Set<Session["state"]>(["failed", "stopped"]);

/**
 * A recovering Session is resumable too: its runtime keeps ending before the
 * Session starts, and a resume gives it a fresh set of tries. The queue stays.
 */
const RESUMABLE_STATES = new Set<Session["state"]>([
  "failed",
  "recovering",
  "stopped",
]);

const resumeResult = (
  commandId: string,
  result: PersistedCommandResult,
): SessionResumeResult =>
  decodeLifecycle(() =>
    sessionResumeResultSchema.parse(
      lifecycleValue("session.resume", commandId, result),
    ),
  );

/** Missing or pruned history cannot prove that an absent activation is an initial start. */
const neverStarted = (
  database: LifecycleDatabase,
  session: StoredSession,
  after = "0",
): boolean => {
  if (session.state !== "stopped") return false;
  const events = listAggregateEvents(database, {
    afterAggregateSequence: after,
    aggregateId: session.id,
    aggregateType: SESSION_AGGREGATE_TYPE,
    limit: 100,
  });
  const first = BigInt(after) + 1n;
  if (
    !events.every(
      (event, index) =>
        BigInt(event.aggregateSequence) === first + BigInt(index) &&
        (event.aggregateSequence !== "1" ||
          event.eventType === "session.created") &&
        event.eventType !== "session.start.requested" &&
        event.eventType !== "session.resume.requested",
    )
  )
    return false;
  const last = events.at(-1)?.aggregateSequence ?? after;
  return (
    last === session.revision ||
    (events.length === 100 && neverStarted(database, session, last))
  );
};

const requireResumableActivation = (
  database: LifecycleDatabase,
  session: StoredSession,
): SessionRuntimeActivation | undefined => {
  const activation = readSessionActivation(database, session.id);
  if (activation === undefined && !neverStarted(database, session))
    throw conflict("The session has no runtime to resume.");
  if (activation === undefined) return;
  if (session.runtime === EXECUTOR_IDS.pi && activation.provider === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "Resuming a Pi Session needs its recorded provider selection.",
    );
  return activation;
};

const reopenActivation = (input: {
  readonly activation: SessionRuntimeActivation;
  readonly database: LifecycleDatabase;
  readonly recordedAt: string;
  readonly resume: boolean;
}): void => {
  input.database
    .prepare(
      input.resume
        ? `UPDATE session_runtime_activations SET status = 'recovering',
           failure_reason = NULL, failure_code = NULL, failure_message = NULL,
       updated_at = ${risingUpdatedAtSql} WHERE session_id = ?`
        : `UPDATE session_runtime_activations SET status = 'queued',
           runtime_thread_id = NULL, runtime_session_id = NULL, executable_version = NULL,
           failure_reason = NULL, failure_code = NULL, failure_message = NULL,
       updated_at = ${risingUpdatedAtSql} WHERE session_id = ?`,
    )
    .run(input.recordedAt, input.activation.sessionId);
};

const resumesThread = (
  activation: SessionRuntimeActivation,
  input: SessionResumeInput,
): boolean =>
  activation.runtimeThreadId !== undefined &&
  (activation.executor === undefined ||
    input.resumableExecutors === undefined ||
    input.resumableExecutors.includes(activation.executor.kind));

const requireResumeCapacity = (
  database: LifecycleDatabase,
  current: StoredSession,
  {
    input,
    recordedAt,
  }: { readonly input: SessionResumeInput; readonly recordedAt: string },
): void => {
  const earlyProbeReset =
    input.usageLimitTurnId === undefined
      ? undefined
      : dueUsageLimitReset(
          database,
          { sessionId: current.id, turnId: input.usageLimitTurnId },
          recordedAt,
        );
  requireStartCapacity(database, current, {
    ...(earlyProbeReset === undefined ? {} : { earlyProbeReset }),
    recordedAt,
    ...(input.maximumActiveSessions === undefined
      ? {}
      : { maximumActiveSessions: input.maximumActiveSessions }),
  });
};

const prepareResume = (
  database: LifecycleDatabase,
  input: SessionResumeInput,
  recordedAt: string,
) => {
  const current = requireLifecycleSession(
    database,
    input.parameters,
    RESUMABLE_STATES,
  );
  requireNotArchived(database, current.id);
  refuseHeldSwitchFence(database, current.id);
  // A stopped or failed child becomes live again here (D-336); a recovering one is live already.
  if (current.parentSessionId !== undefined && ENDED_STATES.has(current.state))
    requireResumeSlot(database, current.parentSessionId, {
      claim: input.parameters.parent,
      inferLocalParent: input.inferParent,
    });
  const activation = requireResumableActivation(database, current);
  requireResumeCapacity(database, current, { input, recordedAt });
  return {
    activation,
    current,
    resume: activation !== undefined && resumesThread(activation, input),
  };
};

const commitResume = (
  database: LifecycleDatabase,
  input: SessionResumeInput,
  recordedAt: string,
): PersistedCommandResult => {
  const prepared = prepareResume(database, input, recordedAt);
  const { activation, current, resume } = prepared;
  const next = nextSession(current, {
    recordedAt,
    state: resume ? "recovering" : "starting",
  });
  updateSessionState(database, next, recordedAt);
  if (activation === undefined)
    insertInitialActivation({
      commandId: input.parameters.commandId,
      database,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      recordedAt,
      session: current,
    });
  else reopenActivation({ activation, database, recordedAt, resume });
  const command = lifecycleCommand({
    command: input,
    eventType: "session.resume.requested",
    method: "session.resume",
    next,
  });
  return commitCommandInCurrentTransaction(database, command, recordedAt);
};

/**
 * Resumes a stopped, failed or recovering Session: on its recorded runtime
 * thread when its executor can resume one, otherwise from a fresh launch.
 */
export const resumeSession = (
  database: LifecycleDatabase,
  input: SessionResumeInput,
  recordedAt: string,
): SessionResumeResult =>
  resumeResult(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        replayed(database, input, "session.resume") ??
        commitResume(database, input, recordedAt),
    ),
  );
