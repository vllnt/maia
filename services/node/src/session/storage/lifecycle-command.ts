import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  type Session,
  type SessionEvent,
  type SessionResumeParameters,
  type SessionResumeResult,
  sessionResumeResultSchema,
  type SessionStopParameters,
  type SessionStopResult,
  sessionStopResultSchema,
  type SessionUsageLimitSetParameters,
  sessionUsageLimitSetResultSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { listAggregateEvents } from "../../events/index.js";
import { PERSON_ACTOR_ID } from "../../goal/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
  commitCommandInCurrentTransaction,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { markSessionActivity } from "../activity/index.js";
import { requireResumeSlot } from "../spawn-caps/index.js";
import { rejectPendingSessionTurns } from "../turn/storage/index.js";
import { dueUsageLimitReset, usageLimitWakeAt } from "../usage-limit/index.js";

import {
  insertInitialActivation,
  requireStartCapacity,
} from "./activation-command.js";
export { makeSessionInPlaceSwitch } from "./activation-command.js";
import {
  readSessionActivation,
  risingUpdatedAtSql,
  type SessionPiProviderSelection,
  type SessionRuntimeActivation,
} from "./activation-record.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  clearSessionUsageLimit,
  HOLD_FENCED_SESSION_STATES,
  inTransaction,
  markSessionStopped,
  nextSession,
  readSession,
  refuseHeldSwitchFence,
  SESSION_AGGREGATE_TYPE,
  sessionLifecycleRequestDigest,
  sessionRuntimeProfile,
  updateSessionState,
} from "./record/index.js";
import { requireNotArchived } from "./worktree/index.js";

type LifecycleMethod = "session.resume" | "session.stop";

export type SessionLifecycleInput<
  TParameters extends SessionStopParameters = SessionStopParameters,
> = {
  readonly actorId: string;
  readonly maximumActiveSessions?: number;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

type SessionResumeInput = SessionLifecycleInput<SessionResumeParameters> & {
  /** A Node-owned send may infer a local orchestrator census. */
  readonly inferParent?: boolean;
  readonly provider?: SessionPiProviderSelection;
  /** Executor ids whose recorded threads this Node can resume natively. */
  readonly resumableExecutors?: readonly string[];
  /** The due refusal that a Node-owned send is retrying. */
  readonly usageLimitTurnId?: string;
};

/**
 * An idle Session holds no runtime, like a failed one, and a stop ends it, so
 * a parent's cancel ends a child that never started (D-SPAWN).
 */
const STOPPABLE_STATES = new Set<Session["state"]>([
  "failed",
  "idle",
  "recovering",
  "running",
  "starting",
]);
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

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

const requireLifecycleSession = (
  database: DatabaseSync,
  parameters: SessionStopParameters,
  allowed: ReadonlySet<Session["state"]>,
): StoredSession => {
  const current = readSession(database, parameters.sessionId);
  if (!allowed.has(current.state))
    throw conflict(`The session is ${current.state}.`);
  if (current.revision !== parameters.expectedRevision)
    throw conflict(
      `The session revision changed before the command: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  return current;
};

const lifecycleCommand = (input: {
  readonly command: SessionLifecycleInput;
  readonly eventType: "session.resume.requested" | "session.stopped";
  readonly method: LifecycleMethod;
  readonly next: StoredSession;
}): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.command.actorId,
  aggregateId: input.next.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify(sessionRuntimeProfile(input.next)),
  eventType: input.eventType,
  method: input.method,
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.next)),
  targetId: input.next.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const decodeLifecycle = <TResult>(decode: () => TResult): TResult => {
  try {
    return decode();
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session lifecycle result is invalid.",
    );
  }
};

const lifecycleValue = (
  method: LifecycleMethod,
  commandId: string,
  result: PersistedCommandResult,
) => ({
  delivery: result.duplicate ? "duplicate" : "new",
  method,
  receipt: commandReceiptFromPersisted(commandId, result),
  session: projectPersistedSession(JSON.parse(result.resultJson)),
});

const stopResult = (
  commandId: string,
  result: PersistedCommandResult,
): SessionStopResult =>
  decodeLifecycle(() =>
    sessionStopResultSchema.parse(
      lifecycleValue("session.stop", commandId, result),
    ),
  );

const resumeResult = (
  commandId: string,
  result: PersistedCommandResult,
): SessionResumeResult =>
  decodeLifecycle(() =>
    sessionResumeResultSchema.parse(
      lifecycleValue("session.resume", commandId, result),
    ),
  );

const replayed = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
  method: LifecycleMethod,
) =>
  findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method,
    requestDigest: input.requestDigest,
  });

const markActivationStopped = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE session_runtime_activations SET status = 'stopped',
       failure_reason = NULL, failure_code = NULL, failure_message = NULL,
       updated_at = ${risingUpdatedAtSql} WHERE session_id = ?`,
    )
    .run(recordedAt, sessionId);
};

/**
 * Pending turns settle first, each advancing the Session revision, so the
 * stop event lands last and its result carries the final revision.
 */
const commitStop = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
  recordedAt: string,
): PersistedCommandResult => {
  const { sessionId } = input.parameters;
  requireLifecycleSession(database, input.parameters, STOPPABLE_STATES);
  rejectPendingSessionTurns(database, sessionId, recordedAt);
  clearSessionUsageLimit(database, sessionId);
  const next = nextSession(readSession(database, sessionId), {
    recordedAt,
    state: "stopped",
  });
  updateSessionState(database, next, recordedAt);
  markSessionStopped(database, next);
  markActivationStopped(database, sessionId, recordedAt);
  return commitCommandInCurrentTransaction(
    database,
    lifecycleCommand({
      command: input,
      eventType: "session.stopped",
      method: "session.stop",
      next,
    }),
    recordedAt,
  );
};

/**
 * Stops a Session: its activation becomes terminal but keeps the runtime
 * thread, queued turns fail as rejected and in-flight turns settle unknown.
 */
export const stopSession = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
  recordedAt: string,
): SessionStopResult =>
  stopResult(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        replayed(database, input, "session.stop") ??
        commitStop(database, input, recordedAt),
    ),
  );

/**
 * A stop the Node makes on its own, such as for a goal that spent its budget
 * (X2b): the stop's own lifecycle digest binds its command ID and revision,
 * so a retry replays the first receipt.
 */
export const stopSessionByNode = (
  database: DatabaseSync,
  input: Omit<SessionLifecycleInput, "requestDigest">,
  recordedAt: string,
): SessionStopResult =>
  stopSession(
    database,
    {
      ...input,
      requestDigest: sessionLifecycleRequestDigest(
        "session.stop",
        input.parameters,
      ),
    },
    recordedAt,
  );

const HOLD_FENCED_STATES = new Set<Session["state"]>(
  HOLD_FENCED_SESSION_STATES,
);

type HoldStopInput = {
  readonly commandId: string;
  readonly holdId: string;
  readonly sessionId: string;
};

/** What a stop event's payload says caused it, as the protocol admits it. */
type StopCause = Extract<
  SessionEvent,
  { readonly eventType: "session.stopped" }
>["payload"];

type CommandStop = {
  readonly cause: StopCause;
  readonly commandId: string;
  readonly sessionId: string;
};

/** The stop event of `next`, citing the command; `cause` joins its payload. */
const stoppedEvent = (
  next: StoredSession,
  { cause, commandId }: CommandStop,
) => ({
  aggregateId: next.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(next),
    ...cause,
  }),
  eventType: "session.stopped",
  expectedRevision: BigInt(next.revision) - 1n,
});

/**
 * Stops one Session inside a command's open transaction: queued turns fail,
 * in-flight turns settle outcome-unknown, and the stop event cites the
 * command, whose receipt covers every stop.
 */
const stopSessionForCommand = (
  database: DatabaseSync,
  input: CommandStop,
  recordedAt: string,
): void => {
  const { sessionId } = input;
  rejectPendingSessionTurns(database, sessionId, recordedAt);
  clearSessionUsageLimit(database, sessionId);
  const next = nextSession(readSession(database, sessionId), {
    recordedAt,
    state: "stopped",
  });
  appendFollowUpEventWithMutation({
    database,
    event: stoppedEvent(next, input),
    mutate: () => {
      updateSessionState(database, next, recordedAt);
      markSessionStopped(database, next);
      markActivationStopped(database, sessionId, recordedAt);
    },
    recordedAt,
  });
};

/**
 * Stops one Session for an emergency hold inside the hold's open transaction:
 * queued turns fail, in-flight turns settle outcome-unknown, and the Session's
 * stop event cites the hold's command, whose receipt covers every stop.
 */
export const stopSessionForHold = (
  database: DatabaseSync,
  input: HoldStopInput,
  recordedAt: string,
): void => {
  if (!HOLD_FENCED_STATES.has(readSession(database, input.sessionId).state))
    throw conflict("The session stopped running before the hold.");
  stopSessionForCommand(
    database,
    {
      cause: { holdId: input.holdId },
      commandId: input.commandId,
      sessionId: input.sessionId,
    },
    recordedAt,
  );
};

/**
 * Stops the Sessions a restored database left live, inside the restore's
 * open transaction, so the Node's first start on it launches no runtime and
 * continues no turn. Each stop event cites the restore's command.
 */
export const stopSessionsForRestore = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly sessionIds: readonly string[];
  },
  recordedAt: string,
): void => {
  input.sessionIds.forEach((sessionId) => {
    stopSessionForCommand(
      database,
      { cause: { reason: "restored" }, commandId: input.commandId, sessionId },
      recordedAt,
    );
  });
};

/** Missing or pruned history cannot prove that an absent activation is an initial start. */
const neverStarted = (
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  readonly database: DatabaseSync;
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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

const decodeUsageLimitReceipt = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const USAGE_LIMIT_METHOD = "session.usage-limit.set";

const usageLimitCommand = ({
  action,
  commandId,
  expectedRevision,
  sessionId,
}: SessionUsageLimitSetParameters) => ({
  actorId: PERSON_ACTOR_ID,
  commandId,
  method: USAGE_LIMIT_METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([USAGE_LIMIT_METHOD, action, expectedRevision, sessionId]),
    )
    .digest("hex"),
});

const assertUsageLimitAction = (
  limit: NonNullable<StoredSession["usageLimit"]>,
  action: SessionUsageLimitSetParameters["action"],
  now: string,
): void => {
  if (limit.replayable) return;
  if (action !== "snooze")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "This turn cannot be repeated automatically. Review the failed turn before sending a new message.",
    );
  if (limit.resetAt === undefined || limit.resetAt <= now)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "There is no upcoming reset to snooze until. Review the failed turn before sending a new message.",
    );
};

const requirePendingUsageLimit = (
  current: StoredSession,
  { action, expectedRevision }: SessionUsageLimitSetParameters,
  now: string,
) => {
  if (current.revision !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session changed. Read its current usage limit and try again.",
      true,
    );
  const limit = current.usageLimit;
  if (limit === undefined || current.archivedAt !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session has no pending usage limit.",
    );
  assertUsageLimitAction(limit, action, now);
  return limit;
};

const usageLimitRetryAt = (
  limit: NonNullable<StoredSession["usageLimit"]>,
  action: SessionUsageLimitSetParameters["action"],
  now: string,
) => {
  if (!limit.replayable) return Option.getOrNull(Option.none());
  return action === "resume-now" ? now : usageLimitWakeAt(limit, now, 0);
};

const changeUsageLimit = (
  database: DatabaseSync,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const { action, sessionId } = parameters;
  const current = readSession(database, sessionId);
  const limit = requirePendingUsageLimit(current, parameters, now);
  const usageLimit = { ...limit, snoozed: action === "snooze" };
  const revision = advanceSignedSqliteInteger(current.revision);
  const session = { id: sessionId, revision: revision.toString(), usageLimit };
  const retryAt = usageLimitRetryAt(limit, action, now);
  const mutate = () => {
    refuseHeldSwitchFence(database, sessionId);
    database
      .prepare(
        "UPDATE session_usage_limits SET snoozed = ?, retry_at = ? WHERE session_id = ?",
      )
      .run(Number(usageLimit.snoozed), retryAt, sessionId);
    database
      .prepare(
        "UPDATE sessions SET revision = ?, updated_at = ? WHERE session_id = ?",
      )
      .run(revision, now, sessionId);
    markSessionActivity(database, sessionId, now);
  };
  return { current, mutate, session, usageLimit };
};

const recordUsageLimitChange = (
  database: DatabaseSync,
  parameters: SessionUsageLimitSetParameters,
  change: ReturnType<typeof changeUsageLimit> & { readonly now: string },
) => {
  const { expectedRevision, sessionId } = parameters;
  const { current, mutate, now, session, usageLimit } = change;
  return commitCommandWithMutation({
    database,
    input: {
      ...usageLimitCommand(parameters),
      aggregateId: sessionId,
      aggregateType: SESSION_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(current),
        usageLimit,
      }),
      eventType: "session.usage-limit.changed",
      expectedRevision: BigInt(expectedRevision),
      resultJson: JSON.stringify(session),
      targetId: sessionId,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    mutate,
    recordedAt: now,
  });
};

const commitUsageLimitChange = (
  database: DatabaseSync,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const { commandId } = parameters;
  const change = changeUsageLimit(database, parameters, now);
  const { session } = change;
  const result = recordUsageLimitChange(database, parameters, {
    ...change,
    now,
  });
  return sessionUsageLimitSetResultSchema.parse({
    delivery: "new",
    method: USAGE_LIMIT_METHOD,
    receipt: commandReceiptFromPersisted(commandId, result),
    session,
  });
};

export const setSessionUsageLimit = (
  database: DatabaseSync,
  parameters: SessionUsageLimitSetParameters,
  now: string,
) => {
  const existing = findPersistedCommand(
    database,
    usageLimitCommand(parameters),
  );
  if (existing === undefined)
    return commitUsageLimitChange(database, parameters, now);
  return sessionUsageLimitSetResultSchema.parse({
    delivery: "duplicate",
    method: USAGE_LIMIT_METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, existing),
    session: decodeUsageLimitReceipt(existing.resultJson),
  });
};

const expiredSnoozeRow = Schema.decodeUnknownSync(
  Schema.Struct({ commandId: Schema.String, sessionId: Schema.String }),
);

const clearUsageLimitSnooze = (
  database: DatabaseSync,
  current: StoredSession,
  now: string,
): void => {
  const revision = advanceSignedSqliteInteger(current.revision);
  database
    .prepare(
      "UPDATE session_usage_limits SET snoozed = 0, reset_at = NULL WHERE session_id = ?",
    )
    .run(current.id);
  database
    .prepare(
      "UPDATE sessions SET revision = ?, updated_at = ? WHERE session_id = ?",
    )
    .run(revision, now, current.id);
  markSessionActivity(database, current.id, now);
};

type ExpiredSnooze = {
  readonly commandId: string;
  readonly current: StoredSession;
  readonly usageLimit: NonNullable<StoredSession["usageLimit"]>;
};

const recordExpiredSnooze = (
  database: DatabaseSync,
  { commandId, current, usageLimit }: ExpiredSnooze,
  now: string,
): void => {
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: current.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(current),
        usageLimit,
      }),
      eventType: "session.usage-limit.changed",
      expectedRevision: BigInt(current.revision),
    },
    mutate: () => {
      clearUsageLimitSnooze(database, current, now);
    },
    recordedAt: now,
  });
};

const expireUsageLimitSnooze = (
  database: DatabaseSync,
  row: unknown,
  now: string,
): void => {
  const { commandId, sessionId } = expiredSnoozeRow(row);
  const current = readSession(database, sessionId);
  const limit = current.usageLimit;
  if (
    limit?.resetAt === undefined ||
    limit.resetAt > now ||
    (limit.replayable && !limit.snoozed)
  )
    return;
  const usageLimit = {
    replayable: limit.replayable,
    snoozed: false,
    turnId: limit.turnId,
  };
  recordExpiredSnooze(database, { commandId, current, usageLimit }, now);
};

/**
 * Publish the end of a snooze even when the failed turn needs manual review.
 * A Session under a switch fence waits for a later sweep, since the end moves
 * its revision; every Node write shares one semaphore, so the fence cannot
 * open between this read and the write.
 */
export const expireUsageLimitSnoozes = (
  database: DatabaseSync,
  now: string,
): void => {
  const due = database
    .prepare(
      `SELECT l.session_id AS sessionId, t.command_id AS commandId
       FROM session_usage_limits l JOIN session_turns t ON t.turn_id = l.turn_id
       JOIN sessions s ON s.session_id = l.session_id
       WHERE (l.snoozed = 1 OR l.replayable = 0) AND l.reset_at <= ?
         AND s.switch_fence IS NULL
       ORDER BY l.reset_at, l.session_id LIMIT 8`,
    )
    .all(now);
  due.forEach((row) => {
    expireUsageLimitSnooze(database, row, now);
  });
};
