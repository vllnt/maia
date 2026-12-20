import type { DatabaseSync } from "node:sqlite";

import type { FailureDetail, Session } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
} from "../../storage/journal/index.js";
import type { AutoResumeOutcome } from "../resume/index.js";
import {
  failSessionInFlightTurns,
  rejectPendingSessionTurns,
} from "../turn/storage/index.js";

import {
  markActivationFailed,
  markActivationReady,
  markActivationRecovering,
  markActivationRestartQueued,
  markRecoveryReason,
} from "./activation-mutations.js";
import {
  readSessionActivation,
  risingUpdatedAtSql,
  type SessionActivationFailureReason,
  type SessionRuntimeActivation,
} from "./activation-record.js";
import type { StoredSession } from "./projection/index.js";
import {
  inTransaction,
  readSession,
  SESSION_AGGREGATE_TYPE,
  type SessionEventWrite,
  sessionRuntimeProfile,
} from "./record/index.js";
import { notePendingHandoff } from "./restart-handoff.js";

export const claimQueuedSessionActivation = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): SessionRuntimeActivation | undefined => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const activation = readSessionActivation(database, sessionId);
    if (activation?.status !== "queued") {
      database.exec("COMMIT");
      return;
    }
    database
      .prepare(
        `UPDATE session_runtime_activations
         SET status = 'launching', updated_at = ${risingUpdatedAtSql}
         WHERE session_id = ?`,
      )
      .run(recordedAt, sessionId);
    const claimed = readSessionActivation(database, sessionId);
    database.exec("COMMIT");
    return claimed;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

/**
 * Whether a later stop moved the Session past the activation attempt that
 * holds `stopRevision`; a write from that attempt must change nothing.
 */
export const isStaleActivationAttempt = (
  database: DatabaseSync,
  sessionId: string,
  stopRevision: string | undefined,
): boolean =>
  stopRevision !== undefined &&
  readSessionActivation(database, sessionId)?.stopRevision !== stopRevision;

type ActivationCompletion = {
  readonly executableVersion: string;
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
  readonly sessionId: string;
  readonly stopRevision?: string;
};

type ActivationEvent = SessionEventWrite & {
  readonly activation: SessionRuntimeActivation;
  readonly database: DatabaseSync;
  readonly mutate: () => void;
  readonly recordedAt: string;
  readonly session: StoredSession;
};

const appendActivationEvent = (input: ActivationEvent): void => {
  appendFollowUpEventWithMutation({
    database: input.database,
    event: {
      aggregateId: input.session.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.activation.commandId,
      eventPayloadJson: JSON.stringify({
        ...input.eventPayload,
        ...sessionRuntimeProfile(input.session),
      }),
      eventType: input.eventType,
      expectedRevision: BigInt(input.session.revision),
    },
    mutate: input.mutate,
    recordedAt: input.recordedAt,
  });
};

const appendRestartEvent = (
  input: Pick<
    ActivationEvent,
    "activation" | "database" | "recordedAt" | "session"
  >,
): void => {
  const { database, recordedAt, session } = input;
  appendActivationEvent({
    ...input,
    eventPayload: {},
    eventType: "session.start.requested",
    mutate: () => {
      markActivationRestartQueued({
        database,
        recordedAt,
        revision: advanceSignedSqliteInteger(session.revision),
        sessionId: session.id,
      });
    },
  });
};

/** The same live recovery cycle may replace a definitively unavailable resume. */
export const queueSessionRestart = (
  database: DatabaseSync,
  expected: Pick<
    SessionRuntimeActivation,
    "sessionId" | "stopRevision" | "updatedAt"
  >,
  recordedAt: string,
): boolean =>
  inTransaction(database, () => {
    const activation = readSessionActivation(database, expected.sessionId);
    const session = readSession(database, expected.sessionId);
    if (
      activation?.status !== "recovering" ||
      session.state !== "recovering" ||
      activation.updatedAt !== expected.updatedAt ||
      activation.stopRevision !== expected.stopRevision ||
      session.archivedAt !== undefined
    )
      return false;
    appendRestartEvent({ activation, database, recordedAt, session });
    return true;
  });

const requireActiveActivation = (
  database: DatabaseSync,
  sessionId: string,
): SessionRuntimeActivation => {
  const activation = readSessionActivation(database, sessionId);
  if (
    activation?.status === "launching" ||
    activation?.status === "recovering"
  ) {
    return activation;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The session activation is no longer active.",
    true,
  );
};

const validateCompletionSession = (
  activation: SessionRuntimeActivation,
  session: StoredSession,
): void => {
  const valid =
    (activation.status === "launching" && session.state === "starting") ||
    (activation.status === "recovering" && session.state === "recovering");
  if (!valid) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The active runtime session state is invalid.",
    );
  }
};

const validateRecoveryIdentity = (
  activation: SessionRuntimeActivation,
  input: ActivationCompletion,
): void => {
  // A runtime that held no conversation opened a new one, under a new identity.
  if (
    activation.status === "recovering" &&
    activation.empty !== true &&
    (activation.runtimeThreadId !== input.runtimeThreadId ||
      activation.runtimeSessionId !== input.runtimeSessionId)
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The resumed runtime identity does not match its durable session.",
    );
  }
};

const requireCompletionState = (
  database: DatabaseSync,
  input: ActivationCompletion,
): readonly [SessionRuntimeActivation, StoredSession] => {
  const activation = requireActiveActivation(database, input.sessionId);
  const session = readSession(database, input.sessionId);
  validateCompletionSession(activation, session);
  validateRecoveryIdentity(activation, input);
  return [activation, session];
};

type CompletionEventInput = {
  readonly activation: SessionRuntimeActivation;
  readonly completion: ActivationCompletion;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly session: StoredSession;
};

/** A fresh runtime waits for its first ordinary turn; its handoff outlives a prune. */
const noteFreshRuntime = (input: CompletionEventInput): void => {
  if (input.activation.status === "recovering") return;
  notePendingHandoff(input.database, {
    recordedAt: input.recordedAt,
    sessionId: input.session.id,
  });
};

const appendCompletionEvent = (input: CompletionEventInput): void => {
  const revision = advanceSignedSqliteInteger(input.session.revision);
  appendActivationEvent({
    activation: input.activation,
    database: input.database,
    eventPayload: {
      executableVersion: input.completion.executableVersion,
    },
    eventType:
      input.activation.status === "recovering"
        ? "session.runtime.resumed"
        : "session.runtime.started",
    mutate: () => {
      markActivationReady({
        database: input.database,
        executableVersion: input.completion.executableVersion,
        recordedAt: input.recordedAt,
        revision,
        runtimeSessionId: input.completion.runtimeSessionId,
        runtimeThreadId: input.completion.runtimeThreadId,
        sessionId: input.completion.sessionId,
      });
    },
    recordedAt: input.recordedAt,
    session: input.session,
  });
  noteFreshRuntime(input);
};

export const completeSessionActivation = (
  database: DatabaseSync,
  input: ActivationCompletion,
  recordedAt: string,
): Session => {
  if (isStaleActivationAttempt(database, input.sessionId, input.stopRevision))
    return readSession(database, input.sessionId);
  // The start and its kept handoff commit together, or neither does.
  inTransaction(database, () => {
    const [activation, session] = requireCompletionState(database, input);
    appendCompletionEvent({
      activation,
      completion: input,
      database,
      recordedAt,
      session,
    });
  });
  return readSession(database, input.sessionId);
};

const appendRecoveryEvent = (input: {
  readonly activation: SessionRuntimeActivation;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly session: StoredSession;
}): void => {
  const revision = advanceSignedSqliteInteger(input.session.revision);
  appendActivationEvent({
    ...input,
    eventPayload: {},
    eventType: "session.runtime.recovery.requested",
    mutate: () => {
      markActivationRecovering({
        database: input.database,
        recordedAt: input.recordedAt,
        revision,
        sessionId: input.session.id,
      });
    },
  });
};

type ToolRefresh = {
  readonly refuseWhen?: () => boolean;
  readonly stopRevision?: string;
  readonly toolSelectionRevision: string;
};

/** A refresh has no work while the live turn owns its selection, or after a stop. */
const canRefreshTools = (
  database: DatabaseSync,
  sessionId: string,
  refresh: ToolRefresh,
): boolean =>
  database
    .prepare(
      `SELECT 1 FROM sessions
    WHERE session_id = ?
      AND tool_selection_revision <> ?
      AND COALESCE(stop_revision, 0) = ?
      AND NOT EXISTS (
        SELECT 1 FROM session_turns WHERE session_id = sessions.session_id
          AND state IN ('dispatching', 'running')
      )`,
    )
    .get(
      sessionId,
      BigInt(refresh.toolSelectionRevision),
      BigInt(refresh.stopRevision ?? "0"),
    ) !== undefined;

export const claimReadySessionRecovery = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): SessionRuntimeActivation | undefined =>
  inTransaction(database, () =>
    writeRecoveryClaim(database, sessionId, recordedAt),
  );

/**
 * Claims the recovery of a ready Session whose agent process ended while the
 * Node runs. `continueCut` runs first, in the same transaction: it continues
 * the in-flight turns that may resume and answers its decisions; the claim
 * settles the rest as cut. A Session that is not ready changes nothing.
 */
export const claimRecoveryAfterExit = (
  database: DatabaseSync,
  input: {
    readonly continueCut: () => readonly AutoResumeOutcome[];
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): readonly AutoResumeOutcome[] =>
  inTransaction(database, () => {
    const activation = readSessionActivation(database, input.sessionId);
    if (activation?.status !== "ready") return [];
    const outcomes = input.continueCut();
    writeRecoveryClaim(database, input.sessionId, input.recordedAt);
    return outcomes;
  });

/** Claim the replacement when the tool set is stale and the runtime is between turns. */
export const claimSessionToolRefresh = (
  database: DatabaseSync,
  sessionId: string,
  refresh: ToolRefresh & { readonly recordedAt: string },
): SessionRuntimeActivation | undefined =>
  inTransaction(database, () =>
    refresh.refuseWhen?.() !== true &&
    canRefreshTools(database, sessionId, refresh)
      ? writeRecoveryClaim(database, sessionId, refresh.recordedAt)
      : undefined,
  );

const writeRecoveryClaim = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
) => {
  const activation = readSessionActivation(database, sessionId);
  if (activation?.status !== "ready") return;
  // A turn the runtime never registered would block the queue after the
  // resume. It settles in the transaction that records the recovery.
  failSessionInFlightTurns(database, sessionId, recordedAt);
  const session = readSession(database, sessionId);
  if (session.state !== "running") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The ready runtime session state is invalid.",
    );
  }
  appendRecoveryEvent({ activation, database, recordedAt, session });
  return readSessionActivation(database, sessionId);
};

/**
 * Records why a recovering Session stopped retrying, or clears the reason when
 * a try starts, as a revisioned Session change that clients see. The write
 * binds to one recovery cycle by the activation's `updatedAt`, which a cycle
 * start (a recovery claim or a resume) writes: a try of an older cycle, or a
 * Session that moved on since (resumed, stopped, failed), changes nothing.
 * The reason shares the failure columns, which a recovering activation never
 * otherwise fills.
 */
type RecoveryReasonChange = {
  readonly activation: Pick<
    SessionRuntimeActivation,
    "sessionId" | "updatedAt"
  >;
  readonly database: DatabaseSync;
  readonly failure?: FailureDetail;
  readonly recordedAt: string;
};

/** The cycle's activation and Session, when a change of its reason still applies. */
const readOpenRecoveryCycle = (
  input: RecoveryReasonChange,
): readonly [SessionRuntimeActivation, StoredSession] | undefined => {
  const { activation, database, failure } = input;
  const current = readSessionActivation(database, activation.sessionId);
  const session = readSession(database, activation.sessionId);
  const open =
    current?.status === "recovering" &&
    current.updatedAt === activation.updatedAt &&
    session.state === "recovering" &&
    (session.recovery === undefined) === (failure !== undefined);
  return open ? [current, session] : undefined;
};

export const setRecoveryExhausted = (input: RecoveryReasonChange): void => {
  const { database, failure, recordedAt } = input;
  inTransaction(database, () => {
    const cycle = readOpenRecoveryCycle(input);
    if (cycle === undefined) return;
    const [activation, session] = cycle;
    const revision = advanceSignedSqliteInteger(session.revision);
    appendActivationEvent({
      activation,
      database,
      eventPayload: {
        ...(failure === undefined ? {} : { recovery: failure }),
      },
      eventType: "session.runtime.recovery.updated",
      mutate: () => {
        markRecoveryReason({
          cycle: activation.updatedAt,
          database,
          ...(failure === undefined ? {} : { failure }),
          recordedAt,
          revision,
          sessionId: session.id,
        });
      },
      recordedAt,
      session,
    });
  });
};

const appendFailureEvent = (input: {
  readonly activation: SessionRuntimeActivation;
  readonly database: DatabaseSync;
  readonly failure?: FailureDetail;
  readonly reason: SessionActivationFailureReason;
  readonly recordedAt: string;
  readonly session: StoredSession;
}): void => {
  const revision = advanceSignedSqliteInteger(input.session.revision);
  appendActivationEvent({
    ...input,
    eventPayload: {
      ...(input.failure === undefined ? {} : { failure: input.failure }),
      reason: input.reason,
    },
    eventType: "session.runtime.failed",
    mutate: () => {
      markActivationFailed({
        database: input.database,
        ...(input.failure === undefined ? {} : { failure: input.failure }),
        reason: input.reason,
        recordedAt: input.recordedAt,
        revision,
        sessionId: input.session.id,
      });
    },
  });
};

export const failSessionActivation = (
  database: DatabaseSync,
  input: {
    readonly failure?: FailureDetail;
    readonly reason: SessionActivationFailureReason;
    readonly sessionId: string;
    readonly stopRevision?: string;
  },
  recordedAt: string,
): Session => {
  const activation = readSessionActivation(database, input.sessionId);
  if (
    activation === undefined ||
    isStaleActivationAttempt(database, input.sessionId, input.stopRevision) ||
    activation.status === "failed" ||
    activation.status === "stopped"
  ) {
    return readSession(database, input.sessionId);
  }
  const session = readSession(database, input.sessionId);
  appendFailureEvent({
    activation,
    database,
    ...(input.failure === undefined ? {} : { failure: input.failure }),
    reason: input.reason,
    recordedAt,
    session,
  });
  return readSession(database, input.sessionId);
};

/**
 * Fails the activation and rejects the Session's queued turns in one
 * transaction. An interruption then leaves neither, never a failed Session
 * whose queued turn restart reconciliation would fail as a runtime failure.
 */
export const failSessionActivationRejectingTurns = (
  database: DatabaseSync,
  input: Parameters<typeof failSessionActivation>[1],
  recordedAt: string,
): void => {
  if (isStaleActivationAttempt(database, input.sessionId, input.stopRevision))
    return;
  inTransaction(database, () => {
    failSessionActivation(database, input, recordedAt);
    rejectPendingSessionTurns(database, input.sessionId, recordedAt);
  });
};

/**
 * Records, or with none clears, the synced Skills a Session's launch got and
 * skipped. A launch fact, like the worker Skills of a worktree: the Session
 * row and its revision stay.
 */
export const recordSyncedSkills = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly syncedSkills?: Session["syncedSkills"];
  },
): void => {
  if (input.syncedSkills === undefined)
    database
      .prepare("DELETE FROM session_synced_skills WHERE session_id = ?")
      .run(input.sessionId);
  else
    database
      .prepare(
        `INSERT INTO session_synced_skills(session_id, skills_json, recorded_at)
         VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE
         SET skills_json = excluded.skills_json, recorded_at = excluded.recorded_at`,
      )
      .run(
        input.sessionId,
        JSON.stringify(input.syncedSkills),
        input.recordedAt,
      );
};
