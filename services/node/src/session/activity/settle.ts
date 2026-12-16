import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_ACTIVITY_SUBJECT_TYPE,
  SESSION_STATUS_SUBJECT_TYPE,
  type SessionActivity,
  sessionStatusSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { INBOX_PERSON_PRINCIPAL, postInboxItem } from "../../inbox/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  type BeforeCommitContext,
  inImmediateTransaction,
  onBeforeCommit,
} from "../../storage/transaction/index.js";

import {
  activityOf,
  type ActivityState,
  type ActivityValue,
} from "./activity.js";
import { readPrompt } from "./prompt.js";
import {
  readArmedTriggers,
  readFrontPrompt,
  readLatestTurnId,
  readLatestTurnState,
  readRunningSignal,
  statusKey,
  statusOf,
  type StatusValue,
} from "./status.js";

const SESSION_ACTIVITY_KIND = "session.activity.changed";
const SESSION_STATUS_KIND = "session.status.changed";

/** The Sessions a write touched in the open transaction, with the time of that write. */
const touched = new WeakMap<DatabaseSync, Map<string, string>>();

const STATES = [
  "idle",
  "starting",
  "running",
  "waiting-approval",
  "interrupted",
  "recovering",
  "stopping",
  "stopped",
  "failed",
] as const satisfies readonly ActivityState[];

const sessionRowSchema = Schema.Struct({
  activity: Schema.NullOr(
    Schema.Literals(["stopped", "waiting_approval", "working", "idle"]),
  ),
  approvalId: Schema.NullOr(Schema.String),
  state: Schema.Literals(STATES),
  status: Schema.NullOr(Schema.String),
  statusApprovalId: Schema.NullOr(Schema.String),
});

type SessionRow = Schema.Schema.Type<typeof sessionRowSchema>;

const decodeSessionRow = Schema.decodeUnknownSync(sessionRowSchema);

/** The earliest approval that still waits for a person, if any. */
const frontApproval = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT approval_id AS approvalId FROM session_approvals
       WHERE session_id = ? AND status = 'pending' AND expires_at > ?
         AND kind != 'question'
       ORDER BY created_at, approval_id LIMIT 1`,
    )
    .get(sessionId, now);
  return typeof row?.approvalId === "string" ? row.approvalId : undefined;
};

/** Whether the Session has a turn waiting, dispatching or running. */
export const hasActiveTurn = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 AS active FROM session_turns
       WHERE session_id = ? AND state IN ('queued', 'dispatching', 'running')
       LIMIT 1`,
    )
    .get(sessionId) !== undefined;

/** Whether the Session marked itself as waiting on a background job (`session.background.mark`). */
const waitsOnBackground = (
  database: DatabaseSync,
  sessionId: string,
): boolean =>
  database
    .prepare(
      "SELECT 1 AS marked FROM session_background_marks WHERE session_id = ? LIMIT 1",
    )
    .get(sessionId) !== undefined;

const readSessionRow = (
  database: DatabaseSync,
  sessionId: string,
): SessionRow | undefined => {
  const row = database
    .prepare(
      `SELECT state, activity, activity_approval_id AS approvalId,
         status, status_approval_id AS statusApprovalId
       FROM sessions WHERE session_id = ?`,
    )
    .get(sessionId);
  return row === undefined ? undefined : decodeSessionRow(row);
};

/** The live activity of a Session at `now`, or undefined for an unknown Session. */
export const readSessionActivity = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): ActivityValue | undefined => {
  const row = readSessionRow(database, sessionId);
  if (row === undefined) return undefined;
  const approvalId = frontApproval(database, sessionId, now);
  return activityOf({
    ...(approvalId === undefined ? {} : { frontApprovalId: approvalId }),
    hasActiveTurn: hasActiveTurn(database, sessionId),
    state: row.state,
  });
};

/** The live status of a Session at `now`, or undefined for an unknown Session. */
export const readSessionStatus = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): StatusValue | undefined => {
  const row = readSessionRow(database, sessionId);
  if (row === undefined) return undefined;
  const front = readFrontPrompt(database, sessionId, now);
  const latestTurnState = readLatestTurnState(database, sessionId);
  const signal = readRunningSignal(database, sessionId);
  const status = statusOf({
    armedTriggers: readArmedTriggers(database, sessionId),
    backgroundWait: waitsOnBackground(database, sessionId),
    hasActiveTurn: hasActiveTurn(database, sessionId),
    ...(latestTurnState === undefined ? {} : { latestTurnState }),
    ...(front === undefined ? {} : { prompt: front }),
    ...(signal === undefined ? {} : { signal }),
    state: row.state,
  });
  if (status.approvalId === undefined) return status;
  return readPrompt(database, status.approvalId) === undefined
    ? { status: "unknown" }
    : status;
};

/** A command that caused the change, when its receipt is in the journal. */
const causalCommand = (
  database: DatabaseSync,
  commandId: string | undefined,
): { readonly commandId?: string } =>
  commandId !== undefined &&
  database
    .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
    .get(commandId) !== undefined
    ? { commandId }
    : {};

type Change = {
  readonly from: null | SessionActivity;
  readonly next: ActivityValue;
};

const payloadOf = ({ from, next }: Change): string =>
  JSON.stringify({
    ...(next.approvalId === undefined ? {} : { approvalId: next.approvalId }),
    from,
    to: next.activity,
  });

/**
 * The status the checkpoint columns last announced, or none before the first.
 * An unreadable status is `unknown` and names no prompt, as a live `unknown`
 * does, so the two compare equal.
 */
const checkpointOf = (row: SessionRow): StatusValue | undefined => {
  if (row.status === null) return undefined;
  const decoded = sessionStatusSchema.safeParse(row.status);
  if (!decoded.success) return { status: "unknown" };
  const { data: status } = decoded;
  return row.statusApprovalId === null || status === "unknown"
    ? { status }
    : { approvalId: row.statusApprovalId, status };
};

type Moment = { readonly commandId?: string; readonly recordedAt: string };

const settleActivity = (
  database: DatabaseSync,
  sessionId: string,
  at: Moment,
): void => {
  const row = readSessionRow(database, sessionId);
  const next = readSessionActivity(database, sessionId, at.recordedAt);
  if (row === undefined || next === undefined) return;
  if (
    row.activity === next.activity &&
    (row.approvalId ?? "") === (next.approvalId ?? "")
  )
    return;
  appendDerivedEvent(database, {
    aggregateId: sessionId,
    aggregateType: SESSION_ACTIVITY_SUBJECT_TYPE,
    ...causalCommand(database, at.commandId),
    kind: SESSION_ACTIVITY_KIND,
    payloadJson: payloadOf({ from: row.activity, next }),
    recordedAt: at.recordedAt,
  });
  database
    .prepare(
      "UPDATE sessions SET activity = ?, activity_approval_id = NULLIF(?, '') WHERE session_id = ?",
    )
    .run(next.activity, next.approvalId ?? "", sessionId);
};

type Outcome = Moment & {
  readonly sessionId: string;
  readonly status: StatusValue["status"];
};

/**
 * A Session's own outcome waits for the person: the work done, or a failure.
 * A child's outcome belongs to the orchestrator that made it.
 */
const hasTurnRecovery = (
  database: DatabaseSync,
  sessionId: string,
  turnId: string,
) =>
  database
    .prepare(
      "SELECT 1 FROM session_usage_limits WHERE session_id = ? AND turn_id = ? AND retry_at IS NOT NULL",
    )
    .get(sessionId, turnId) !== undefined;

const announceOutcome = (
  database: DatabaseSync,
  { recordedAt, sessionId, status }: Outcome,
): void => {
  if (status !== "done" && status !== "error") return;
  const isChild =
    database
      .prepare(
        "SELECT 1 FROM session_lineage WHERE session_id = ? AND parent_session_id IS NOT NULL",
      )
      .get(sessionId) !== undefined;
  if (isChild) return;
  const turnId = readLatestTurnId(database, sessionId);
  if (
    status === "error" &&
    turnId !== undefined &&
    hasTurnRecovery(database, sessionId, turnId)
  )
    return;
  postInboxItem(
    database,
    {
      kind: status === "done" ? "finished_session" : "failed_turn",
      principalId: INBOX_PERSON_PRINCIPAL,
      sessionId,
      ...(turnId === undefined ? {} : { turnId }),
    },
    recordedAt,
  );
};

const settleStatus = (
  database: DatabaseSync,
  sessionId: string,
  at: Moment,
): void => {
  const row = readSessionRow(database, sessionId);
  const next = readSessionStatus(database, sessionId, at.recordedAt);
  if (row === undefined || next === undefined) return;
  const from = checkpointOf(row);
  if (statusKey(from) === statusKey(next)) return;
  appendDerivedEvent(database, {
    aggregateId: sessionId,
    aggregateType: SESSION_STATUS_SUBJECT_TYPE,
    ...causalCommand(database, at.commandId),
    kind: SESSION_STATUS_KIND,
    payloadJson: JSON.stringify({
      ...(next.approvalId === undefined ? {} : { approvalId: next.approvalId }),
      from: from === undefined ? row.status : from.status,
      to: next.status,
    }),
    recordedAt: at.recordedAt,
  });
  database
    .prepare(
      "UPDATE sessions SET status = ?, status_approval_id = NULLIF(?, '') WHERE session_id = ?",
    )
    .run(next.status, next.approvalId ?? "", sessionId);
  announceOutcome(database, { ...at, sessionId, status: next.status });
};

/**
 * Announces a Session's activity and status if either differs from its last
 * announcement. The checkpoint columns on the Session row are that
 * announcement, so a late or repeated call announces nothing twice.
 */
export const settleSessionActivity = (
  database: DatabaseSync,
  sessionId: string,
  at: Moment,
): void => {
  settleActivity(database, sessionId, at);
  settleStatus(database, sessionId, at);
};

const forgetMarks = (database: DatabaseSync): void => {
  touched.delete(database);
};

const flush = (database: DatabaseSync, context: BeforeCommitContext): void => {
  const marked = touched.get(database);
  if (marked === undefined || marked.size === 0) return;
  touched.delete(database);
  [...marked.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .forEach(([sessionId, recordedAt]) => {
      settleSessionActivity(database, sessionId, {
        ...context,
        recordedAt,
      });
    });
};

/**
 * Records that a write changed what decides a Session's activity: its state,
 * a turn's state or an approval's status. The transaction settles the Session
 * once, after its last write and before it commits, whatever the count of
 * writes that touch it. Call this beside every such write.
 */
export const markSessionActivity = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): void => {
  const marked = touched.get(database) ?? new Map<string, string>();
  marked.set(sessionId, recordedAt);
  touched.set(database, marked);
  onBeforeCommit(database, flush, forgetMarks);
};

/** Whether the checkpoint still says what the Session does at `now`. */
const isAnnounced = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): boolean => {
  const checkpoint = readSessionRow(database, sessionId);
  const live = readSessionActivity(database, sessionId, now);
  const status = readSessionStatus(database, sessionId, now);
  return (
    checkpoint === undefined ||
    live === undefined ||
    status === undefined ||
    (checkpoint.activity === live.activity &&
      (checkpoint.approvalId ?? "") === (live.approvalId ?? "") &&
      statusKey(checkpointOf(checkpoint)) === statusKey(status))
  );
};

/**
 * Announces every Session whose checkpoint differs from its live activity, in
 * one transaction, and returns the count. A Node runs this at start, so a
 * crash between a write and its settle cannot leave a Session unannounced.
 */
export const reconcileSessionActivity = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const stale = database
    .prepare("SELECT session_id AS sessionId FROM sessions ORDER BY sequence")
    .all()
    .map((row) => String(row.sessionId))
    .filter((sessionId) => !isAnnounced(database, sessionId, recordedAt));
  if (stale.length === 0) return 0;
  inImmediateTransaction(database, () => {
    stale.forEach((sessionId) => {
      markSessionActivity(database, sessionId, recordedAt);
    });
  });
  return stale.length;
};
