import {
  type Session,
  type SessionEvent,
  type SessionStopResult,
  sessionStopResultSchema,
} from "@maiaos/protocol";

import {
  appendFollowUpEventWithMutation,
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { rejectPendingSessionTurns } from "../../turn/storage/index.js";
import { risingUpdatedAtSql } from "../activation/index.js";
export { makeSessionInPlaceSwitch } from "../activation/index.js";
import type { StoredSession } from "../projection/index.js";
import {
  clearSessionUsageLimit,
  HOLD_FENCED_SESSION_STATES,
  inTransaction,
  markSessionStopped,
  nextSession,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionLifecycleRequestDigest,
  sessionRuntimeProfile,
  updateSessionState,
} from "../record/index.js";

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

export type { SessionLifecycleInput } from "./persisted.js";
export { resumeSession } from "./resume.js";
export {
  expireUsageLimitSnoozes,
  setSessionUsageLimit,
} from "./usage-limit.js";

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

const stopResult = (
  commandId: string,
  result: PersistedCommandResult,
): SessionStopResult =>
  decodeLifecycle(() =>
    sessionStopResultSchema.parse(
      lifecycleValue("session.stop", commandId, result),
    ),
  );

const markActivationStopped = (
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
  database: LifecycleDatabase,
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
