import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  SESSION_SCHEMA_VERSION,
  type SessionResumeResult,
  sessionResumeResultSchema,
  sessionSchema,
  type SessionStopParameters,
  type SessionStopResult,
  sessionStopResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  appendFollowUpEventWithMutation,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/sqlite-integer.js";
import { failPendingSessionTurnsForStop } from "../turn/storage/index.js";

import { requireStartCapacity } from "./activation-command.js";
import {
  readSessionActivation,
  type SessionRuntimeActivation,
} from "./activation-record.js";
import { HOLD_FENCED_SESSION_STATES } from "./hold-admission.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./persisted-session.js";
import { sessionRuntimeProfile } from "./runtime-profile.js";
import { readSession, SESSION_AGGREGATE_TYPE } from "./session-record.js";

type LifecycleMethod = "session.resume" | "session.stop";

export type SessionLifecycleInput = {
  readonly actorId: string;
  readonly parameters: SessionStopParameters;
  readonly requestDigest: string;
};

const STOPPABLE_STATES = new Set<Session["state"]>([
  "failed",
  "recovering",
  "running",
  "starting",
]);
const RESUMABLE_STATES = new Set<Session["state"]>(["failed", "stopped"]);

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
    throw conflict("The session revision changed before the command.");
  return current;
};

const nextSession = (
  session: StoredSession,
  input: { readonly recordedAt: string; readonly state: Session["state"] },
): StoredSession => ({
  ...sessionSchema.parse({
    ...projectStoredSession(session),
    revision: advanceSignedSqliteInteger(session.revision).toString(),
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: input.state,
    updatedAt: input.recordedAt,
  }),
  ...sessionRuntimeProfile(session),
});

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
const updateSessionState = (
  database: DatabaseSync,
  session: StoredSession,
  recordedAt: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET state = ?, revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      session.state,
      BigInt(session.revision),
      recordedAt,
      session.id,
      BigInt(session.revision) - 1n,
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict("The session changed before its lifecycle was persisted.");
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

const inTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = body();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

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
       failure_reason = NULL, updated_at = ? WHERE session_id = ?`,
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
  failPendingSessionTurnsForStop(database, sessionId, recordedAt);
  const next = nextSession(readSession(database, sessionId), {
    recordedAt,
    state: "stopped",
  });
  updateSessionState(database, next, recordedAt);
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

const HOLD_FENCED_STATES = new Set<Session["state"]>(
  HOLD_FENCED_SESSION_STATES,
);

type HoldStopInput = {
  readonly commandId: string;
  readonly holdId: string;
  readonly sessionId: string;
};

const holdStopEvent = (input: HoldStopInput, next: StoredSession) => ({
  aggregateId: input.sessionId,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(next),
    holdId: input.holdId,
  }),
  eventType: "session.stopped",
  expectedRevision: BigInt(next.revision) - 1n,
});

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
  const { sessionId } = input;
  if (!HOLD_FENCED_STATES.has(readSession(database, sessionId).state))
    throw conflict("The session stopped running before the hold.");
  failPendingSessionTurnsForStop(database, sessionId, recordedAt);
  const next = nextSession(readSession(database, sessionId), {
    recordedAt,
    state: "stopped",
  });
  appendFollowUpEventWithMutation({
    database,
    event: holdStopEvent(input, next),
    mutate: () => {
      updateSessionState(database, next, recordedAt);
      markActivationStopped(database, sessionId, recordedAt);
    },
    recordedAt,
  });
};

const requireResumableActivation = (
  database: DatabaseSync,
  session: StoredSession,
): SessionRuntimeActivation => {
  const activation = readSessionActivation(database, session.id);
  if (activation === undefined)
    throw conflict("The session has no runtime to resume.");
  if (session.runtime === "pi" && activation.provider === undefined)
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
}): void => {
  input.database
    .prepare(
      input.activation.runtimeThreadId === undefined
        ? `UPDATE session_runtime_activations SET status = 'queued',
           failure_reason = NULL, updated_at = ? WHERE session_id = ?`
        : `UPDATE session_runtime_activations SET status = 'recovering',
           failure_reason = NULL, updated_at = ? WHERE session_id = ?`,
    )
    .run(input.recordedAt, input.activation.sessionId);
};

const commitResume = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
  recordedAt: string,
): PersistedCommandResult => {
  const current = requireLifecycleSession(
    database,
    input.parameters,
    RESUMABLE_STATES,
  );
  const activation = requireResumableActivation(database, current);
  requireStartCapacity(database, current, recordedAt);
  const next = nextSession(current, {
    recordedAt,
    state: activation.runtimeThreadId === undefined ? "starting" : "recovering",
  });
  updateSessionState(database, next, recordedAt);
  reopenActivation({ activation, database, recordedAt });
  return commitCommandInCurrentTransaction(
    database,
    lifecycleCommand({
      command: input,
      eventType: "session.resume.requested",
      method: "session.resume",
      next,
    }),
    recordedAt,
  );
};

/**
 * Resumes a stopped or failed Session: on its recorded runtime thread when
 * there is one, otherwise from a fresh launch.
 */
export const resumeSession = (
  database: DatabaseSync,
  input: SessionLifecycleInput,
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
