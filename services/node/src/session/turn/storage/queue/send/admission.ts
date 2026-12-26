import { Schema } from "effect";

import { readStoredConnection } from "../../../../../connection/index.js";
import { requirePersonWhilePaused } from "../../../../../goal/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
} from "../../../../../runtime/errors/index.js";
import { sessionRuntimePolicy } from "../../../../runtime/index.js";
import type { StoredSession } from "../../../../storage/projection/index.js";
import {
  readSession,
  refuseHeldSwitchFence,
  requireSessionAdmission,
} from "../../../../storage/record/index.js";
import { dueUsageLimitReset } from "../../../../usage-limit/index.js";

import type { SendDatabase } from "./database.js";
import type { SendTurnInput } from "./input.js";

const countRowSchema = Schema.Struct({ value: Schema.Number });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

/**
 * A Session takes a turn while it runs, and while it starts or recovers: the
 * turn waits in its queue until it runs. A send through a client resumes or
 * starts any other Session first (`resumeForSend`); this refuses the rest.
 */
const SENDABLE_STATES: ReadonlySet<StoredSession["state"]> = new Set([
  "recovering",
  "running",
  "starting",
]);

/** What makes a Session that takes no turn take one, where no send resumed it. */
const notRunningStep = (state: StoredSession["state"]): string => {
  if (state === "idle") return "start it, then send the turn";
  return state === "stopping"
    ? "send the turn again once it stopped"
    : "resume it, then send the turn";
};

/** What a send's checks read: its parameters, and whether the send resumed the Session. */
export type SendCheck = Pick<
  SendTurnInput,
  "parameters" | "resumeStopRevision" | "usageLimitTurnId"
>;

const sameStopRevision = (
  database: SendDatabase,
  sessionId: string,
  stopRevision: string | undefined,
): boolean =>
  stopRevision !== undefined &&
  database
    .prepare(
      `SELECT 1 FROM sessions WHERE session_id = ?
   AND CAST(COALESCE(stop_revision, 0) AS TEXT) = ?`,
    )
    .get(sessionId, stopRevision) !== undefined;

const requireSendableSession = (
  database: SendDatabase,
  { parameters, resumeStopRevision }: SendCheck,
): StoredSession => {
  const session = readSession(database, parameters.sessionId);
  if (!SENDABLE_STATES.has(session.state)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session is ${session.state}, not running: ${notRunningStep(session.state)}.`,
      true,
    );
  }
  const resumed = sameStopRevision(database, session.id, resumeStopRevision);
  if (
    (resumeStopRevision !== undefined && !resumed) ||
    (!resumed && session.revision !== parameters.expectedRevision)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session revision changed before the turn was accepted: it is now ${session.revision}; retry at that revision with the same command id.`,
      true,
    );
  }
  return session;
};

const requireReadyActivation = (
  database: SendDatabase,
  sessionId: string,
): void => {
  const activation = database
    .prepare(
      `SELECT 1 AS value FROM session_runtime_activations
       WHERE session_id = ? AND status = 'ready'`,
    )
    .get(sessionId);
  if (activation !== undefined) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The session runtime is not ready to accept a turn.",
    true,
  );
};

/**
 * A vendor-limited account would fail the turn at once; refusing it here
 * tells the caller when the account resets instead of queuing a failure.
 */
const requireAvailableAccount = (
  database: SendDatabase,
  session: StoredSession,
  {
    earlyProbeReset,
    recordedAt,
  }: {
    readonly earlyProbeReset?: string;
    readonly recordedAt: string;
  },
): void => {
  if (session.executor === undefined) return;
  const { limitedUntil } = readStoredConnection(
    database,
    session.executor.connectionId,
  );
  if (
    limitedUntil !== null &&
    limitedUntil > recordedAt &&
    limitedUntil !== earlyProbeReset
  )
    throw makeSaturatedError(
      "account",
      `The Session's account is limited until ${limitedUntil}.`,
    );
};

export const requireReadySession = (
  database: SendDatabase,
  check: SendCheck,
  recordedAt: string,
): StoredSession => {
  const session = requireSendableSession(database, check);
  refuseHeldSwitchFence(database, session.id);
  const earlyProbeReset =
    check.usageLimitTurnId === undefined
      ? undefined
      : dueUsageLimitReset(
          database,
          { sessionId: session.id, turnId: check.usageLimitTurnId },
          recordedAt,
        );
  requireSessionAdmission(database, session);
  if (session.state === "running") requireReadyActivation(database, session.id);
  requireAvailableAccount(database, session, {
    ...(earlyProbeReset === undefined ? {} : { earlyProbeReset }),
    recordedAt,
  });
  return session;
};

/**
 * The checks a send makes of its Session, for a turn a Node stop cut that
 * continues as `actorId`'s own: the Session can take a turn, its runtime is
 * ready, its account is not limited, and a pause a person confirmed admits
 * that person alone. A refusal throws the Node's error, as a send's does.
 */
export const requireContinuableSession = (
  database: SendDatabase,
  input: {
    readonly actorId: string;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): void => {
  const session = readSession(database, input.sessionId);
  if (!SENDABLE_STATES.has(session.state)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session is ${session.state}, not running: ${notRunningStep(session.state)}.`,
      true,
    );
  }
  requireSessionAdmission(database, session);
  if (session.state === "running") requireReadyActivation(database, session.id);
  requireAvailableAccount(database, session, { recordedAt: input.recordedAt });
  requirePersonWhilePaused(database, {
    actorId: input.actorId,
    sessionId: session.id,
  });
};

export const requirePendingCapacity = (
  database: SendDatabase,
  sessionId: string,
  usageLimitTurnId?: string,
): void => {
  const count = decodeCountRow(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_turns
         WHERE session_id = ? AND state IN ('queued', 'dispatching', 'running')`,
      )
      .get(sessionId),
  ).value;
  const reserve =
    usageLimitTurnId === undefined &&
    database
      .prepare(
        "SELECT 1 FROM session_usage_limits WHERE session_id = ? AND retry_at IS NOT NULL",
      )
      .get(sessionId) !== undefined
      ? 1
      : 0;
  const maximum = sessionRuntimePolicy.maximumPendingTurnsPerSession - reserve;
  if (count >= maximum) {
    throw makeNodeRuntimeError(
      "turn_queue_full",
      `The Session already holds ${String(maximum)} pending turns (running plus queued): wait for one to finish, or cancel a queued turn.`,
    );
  }
};
