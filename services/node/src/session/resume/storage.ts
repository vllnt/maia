import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { UPDATE_HOLD_REASON } from "../../hold/index.js";
import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { refuseResumedTurnWakes } from "../parent-wake/storage/index.js";
import { sessionRuntimePolicy } from "../runtime/index.js";

import { resumeNote, type ResumeStop, type UncertainAction } from "./note.js";
import type { AutoResumeOutcome, AutoResumeSkip } from "./outcome.js";
import {
  AUTO_RESUME_ACTOR_ID,
  AUTO_RESUME_WINDOW_MILLISECONDS,
  autoResumeCommandId,
  MAX_NOTE_ACTIONS,
  UPDATE_RESTART_WINDOW_MILLISECONDS,
} from "./policy.js";

/**
 * Queues one text turn behind a Session, or first in its queue with `first`,
 * and answers its turn id. Turn storage owns the send, so the Node passes it
 * in. A refusal throws the Node's error.
 */
export type ResumeSender = (resume: {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly first: boolean;
  readonly sessionId: string;
  readonly text: string;
}) => string;

const cutTurnSchema = Schema.Struct({
  commandId: Schema.String,
  /** When the start that found the turn cut settled it. */
  cutAt: Schema.String,
  /** The Session revision when the stop cut the turn. */
  cutRevision: Schema.BigInt,
  /** The turns behind the cut one, all queued: the query drops any other turn. */
  laterTurns: Schema.BigInt,
  sessionId: Schema.String,
  /** The Session revision now. */
  sessionRevision: Schema.BigInt,
  turnId: Schema.String,
});
type CutTurn = typeof cutTurnSchema.Type;
const decodeCutTurns = Schema.decodeUnknownSync(Schema.Array(cutTurnSchema));

const countSchema = Schema.Struct({ value: Schema.Number });
const decodeCount = Schema.decodeUnknownSync(countSchema);

const actionSchema = Schema.Struct({
  kind: Schema.String,
  summary: Schema.String,
});
const decodeActions = Schema.decodeUnknownSync(Schema.Array(actionSchema));

/**
 * The newest turn of a Session that a stop cut: its runtime ended and its
 * outcome is unknown, with the turns queued behind it counted. A turn with a
 * later turn that is not queued is not a candidate.
 */
const CUT_TURNS = `SELECT turn.turn_id AS turnId, turn.session_id AS sessionId,
     turn.command_id AS commandId, turn.updated_at AS cutAt,
     turn.session_revision AS cutRevision, session.revision AS sessionRevision,
     (SELECT count(*) FROM session_turns AS later
       WHERE later.session_id = turn.session_id AND later.sequence > turn.sequence
     ) AS laterTurns
   FROM session_turns AS turn
   JOIN sessions AS session ON session.session_id = turn.session_id
   WHERE turn.state = 'outcome-unknown' AND turn.failure_reason = 'runtime_exited'
     AND NOT EXISTS (
       SELECT 1 FROM session_turns AS later
       WHERE later.session_id = turn.session_id AND later.sequence > turn.sequence
         AND later.state != 'queued'
     )`;

const readCutTurns = (
  database: DatabaseSync,
  where: string,
  ...parameters: readonly string[]
): readonly CutTurn[] => {
  const statement = database.prepare(
    `${CUT_TURNS} AND ${where} ORDER BY turn.sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  return decodeCutTurns(
    statement.all(
      ...parameters,
      sessionRuntimePolicy.maximumSupportedActiveSessions,
    ),
  );
};

/** The turns this start cut: a turn an earlier start cut gets no second try. */
const listCutTurns = (database: DatabaseSync, since: string) =>
  readCutTurns(database, "turn.updated_at >= ?", since);

/**
 * Turns an earlier start cut that still hold an open request: they wait for
 * the person's answer, so this start keeps their requests open too.
 */
const listStillWaiting = (database: DatabaseSync, since: string, now: string) =>
  readCutTurns(
    database,
    `turn.updated_at < ? AND EXISTS (
       SELECT 1 FROM session_approvals AS request
       WHERE request.turn_id = turn.turn_id AND request.status = 'pending'
         AND request.expires_at > ?)`,
    since,
    now,
  );

/**
 * Nobody wrote since the cut when the cut was the Session's last event and no
 * other command, such as an interrupt or a steer, named the turn. After an
 * answer the start's own writes, such as the Session's activation, have moved
 * the revision, so a command that named the turn is the one write that counts; a message
 * sent meanwhile waits in the queue behind the turn.
 */
const writtenSince = (
  database: DatabaseSync,
  cut: CutTurn,
  answered: boolean,
): boolean =>
  (!answered && cut.sessionRevision !== cut.cutRevision) ||
  database
    .prepare(
      `SELECT 1 AS found FROM command_receipts
       WHERE target_type = 'turn' AND target_id = ? AND command_id != ? LIMIT 1`,
    )
    .get(cut.turnId, cut.commandId) !== undefined;

/** The Node cancelled a request on the cut turn, because nobody could answer. */
const cancelledRequest = (database: DatabaseSync, turnId: string): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_approvals
       WHERE turn_id = ? AND status = 'cancelled' LIMIT 1`,
    )
    .get(turnId) !== undefined;

/**
 * The cut turn holds an open request, an approval or a question: the Node
 * keeps it, and the person's answer resumes the Session
 * ({@link resumeWaitingTurn}).
 */
const openRequest = (
  database: DatabaseSync,
  turnId: string,
  now: string,
): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_approvals
       WHERE turn_id = ? AND status = 'pending' AND expires_at > ? LIMIT 1`,
    )
    .get(turnId, now) !== undefined;

/** An orchestrator's Run ledger owns retries of the turns it dispatched. */
const dispatchedByLedger = (database: DatabaseSync, turnId: string): boolean =>
  database
    .prepare(`SELECT 1 AS found FROM run_ledger_dispatches WHERE turn_id = ?`)
    .get(turnId) !== undefined;

const resumesSince = (
  database: DatabaseSync,
  sessionId: string,
  windowStart: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_turns AS turn
         JOIN command_receipts AS receipt ON receipt.command_id = turn.command_id
         WHERE turn.session_id = ? AND receipt.actor_id = ?
           AND receipt.method = 'turn.send' AND turn.created_at > ?`,
      )
      .get(sessionId, AUTO_RESUME_ACTOR_ID, windowStart),
  ).value;

/**
 * An update cut the turn when its drain held the Session's Project after the
 * turn began and released the hold, with the turn still running, within
 * `UPDATE_RESTART_WINDOW_MILLISECONDS` before this start: the drain went ahead with the Session busy and the update
 * restarted the Node. Any other cut is a stop nobody planned.
 */
const stopOf = (
  database: DatabaseSync,
  turnId: string,
  now: string,
): ResumeStop =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns AS turn
       JOIN sessions AS session ON session.session_id = turn.session_id
       JOIN workspaces AS workspace ON workspace.workspace_id = session.workspace_id
       JOIN hold_targets AS target ON target.target_kind = 'project'
         AND target.target_id = workspace.project_id
       JOIN holds AS hold ON hold.hold_id = target.hold_id
       WHERE turn.turn_id = ? AND hold.reason = ? AND hold.running = 'keep'
         AND hold.state = 'released' AND hold.created_at >= turn.created_at
         AND hold.updated_at <= ? AND hold.updated_at >= ?
       LIMIT 1`,
    )
    .get(
      turnId,
      UPDATE_HOLD_REASON,
      now,
      new Date(
        Date.parse(now) - UPDATE_RESTART_WINDOW_MILLISECONDS,
      ).toISOString(),
    ) === undefined
    ? "unplanned"
    : "update";

const RESOLVED_AT = "json_extract(record_json, '$.resolution.resolvedAt')";

/** Approved before the cut: Maia cannot tell whether each one finished. */
const approvedActions = (
  database: DatabaseSync,
  cut: CutTurn,
): readonly UncertainAction[] =>
  decodeActions(
    database
      .prepare(
        `SELECT kind, json_extract(record_json, '$.summary') AS summary
         FROM session_approvals
         WHERE turn_id = ? AND status = 'approved' AND ${RESOLVED_AT} <= ?
         ORDER BY created_at, approval_id LIMIT ?`,
      )
      .all(cut.turnId, cut.cutAt, MAX_NOTE_ACTIONS + 1),
  );

/** Answered by a person after the cut: the worker gets each answer when it asks again. */
const answeredActions = (
  database: DatabaseSync,
  cut: CutTurn,
): readonly UncertainAction[] =>
  decodeActions(
    database
      .prepare(
        `SELECT kind, json_extract(record_json, '$.summary') AS summary
         FROM session_approvals
         WHERE turn_id = ? AND status IN ('approved', 'answered', 'denied')
           AND ${RESOLVED_AT} > ?
         ORDER BY created_at, approval_id LIMIT ?`,
      )
      .all(cut.turnId, cut.cutAt, MAX_NOTE_ACTIONS + 1),
  );

const skipped = (
  cut: CutTurn,
  reason: AutoResumeSkip,
  code?: string,
): Extract<AutoResumeOutcome, { outcome: "skipped" }> => ({
  ...(code === undefined ? {} : { code }),
  outcome: "skipped",
  reason,
  sessionId: cut.sessionId,
  turnId: cut.turnId,
});

/** A turn queued behind the cut one carries the Session on when no note may go first, for the reason the skip gives. */
const queuedBehind = (
  skip: Extract<AutoResumeOutcome, { outcome: "skipped" }>,
): AutoResumeOutcome => ({ ...skip, outcome: "queued_behind" });

type ResumeContext = {
  /** A person's answer resumes, after the start. */
  readonly answered: boolean;
  readonly limit: number;
  readonly now: string;
  readonly send: ResumeSender;
  readonly windowStart: string;
};

/** What leaves the cut turn to a person, or `undefined` when a resume may go ahead. */
const blockedBy = (
  database: DatabaseSync,
  cut: CutTurn,
  answered: boolean,
): AutoResumeSkip | undefined => {
  if (writtenSince(database, cut, answered)) return "written_since";
  if (cancelledRequest(database, cut.turnId)) return "waiting_on_person";
  return dispatchedByLedger(database, cut.turnId)
    ? "ledger_dispatch"
    : undefined;
};

/** The note and the exact Session revision of one resume. */
const resumeRequest = (
  database: DatabaseSync,
  cut: CutTurn,
  { earlier, limit, now }: ResumeContext & { readonly earlier: number },
): Parameters<ResumeSender>[0] => ({
  commandId: autoResumeCommandId(cut.turnId),
  expectedRevision: cut.sessionRevision.toString(),
  // The note runs before a message a person queued behind the cut turn.
  first: cut.laterTurns > 0n,
  sessionId: cut.sessionId,
  text: resumeNote({
    actions: approvedActions(database, cut),
    answered: answeredActions(database, cut),
    limit,
    resumeNumber: earlier + 1,
    stop: stopOf(database, cut.turnId, now),
  }),
});

/**
 * The cap, then an open request. The order keeps a request open for a Session
 * that the answer can resume, and closes it for a Session at its cap.
 */
const heldBack = (
  database: DatabaseSync,
  cut: CutTurn,
  { earlier, limit, now }: { earlier: number; limit: number; now: string },
): AutoResumeSkip | undefined => {
  if (earlier >= limit) return "limit_reached";
  return openRequest(database, cut.turnId, now)
    ? "waiting_on_person"
    : undefined;
};

const resumeOne = (
  database: DatabaseSync,
  cut: CutTurn,
  context: ResumeContext,
): AutoResumeOutcome => {
  const blocked = blockedBy(database, cut, context.answered);
  if (blocked !== undefined) return skipped(cut, blocked);
  const earlier = resumesSince(database, cut.sessionId, context.windowStart);
  const held = heldBack(database, cut, { ...context, earlier });
  if (held !== undefined) return skipped(cut, held);
  try {
    const resumeTurnId = context.send(
      resumeRequest(database, cut, { ...context, earlier }),
    );
    refuseResumedTurnWakes(database, {
      childTurnId: cut.turnId,
      recordedAt: context.now,
    });
    return {
      outcome: "resumed",
      resumeTurnId,
      sessionId: cut.sessionId,
      turnId: cut.turnId,
    };
  } catch (error) {
    // A hold, a limited account or a Session that is not running refuses the
    // send like any other: the Session stays cut for a person to decide.
    if (error instanceof NodeRuntimeError)
      return skipped(cut, "refused", error.code);
    throw error;
  }
};

const contextAt = (
  input: { readonly limit: number; readonly recordedAt: string },
  send: ResumeSender,
  answered = false,
): ResumeContext => ({
  answered,
  limit: input.limit,
  now: input.recordedAt,
  send,
  windowStart: new Date(
    Date.parse(input.recordedAt) - AUTO_RESUME_WINDOW_MILLISECONDS,
  ).toISOString(),
});

const resumeOrQueued = (
  database: DatabaseSync,
  cut: CutTurn,
  context: ResumeContext,
): AutoResumeOutcome => {
  const outcome = resumeOne(database, cut, context);
  return outcome.outcome === "skipped" && cut.laterTurns > 0n
    ? queuedBehind(outcome)
    : outcome;
};

/**
 * Queues a resume note behind each Session whose turn this start cut (turns
 * changed at or after `since`), when nobody wrote since, no request on the
 * turn waits for a person and the Session has had fewer than `limit`
 * automatic resumes in the rolling hour. A turn that waits for a person is
 * skipped with `waiting_on_person`, and so is a turn an earlier start cut that
 * still holds an open request: the start keeps those requests open, and the
 * answer resumes the Session. When a person queued a turn behind the cut one,
 * the note goes first and their message runs after it, unchanged; when no note
 * may go, the message runs as written, and the outcome says so. It refuses a
 * resumed turn's waiting parent wake, so the parent wakes when the note's turn
 * ends. It reads durable state alone, so it needs no surviving helper.
 */
export const queueResumesAfterStop = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly recordedAt: string;
    readonly since: string;
  },
  send: ResumeSender,
): readonly AutoResumeOutcome[] => {
  const context = contextAt(input, send);
  return [
    ...listCutTurns(database, input.since).map((cut) =>
      resumeOrQueued(database, cut, context),
    ),
    ...listStillWaiting(database, input.since, input.recordedAt).map((cut) =>
      cut.laterTurns > 0n
        ? queuedBehind(skipped(cut, "waiting_on_person"))
        : skipped(cut, "waiting_on_person"),
    ),
  ];
};

/**
 * Resumes a Session whose cut turn waited for a person, once the turn's last
 * open request settled: the person answered it, or it expired unanswered, as
 * a request that expired while the Node was down. The same rules and cap as a
 * start, one resume per cut turn, with the answers listed in the note. The
 * worker asks again and gets each stored answer. It answers nothing when the
 * turn is not a cut turn, already resumed, or still has an open request.
 */
export const resumeWaitingTurn = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly recordedAt: string;
    readonly turnId: string;
  },
  send: ResumeSender,
): AutoResumeOutcome | undefined => {
  const [cut] = readCutTurns(database, "turn.turn_id = ?", input.turnId);
  if (cut === undefined) return undefined;
  const resumed = database
    .prepare("SELECT 1 AS found FROM command_receipts WHERE command_id = ?")
    .get(autoResumeCommandId(cut.turnId));
  if (resumed !== undefined) return undefined;
  return resumeOrQueued(database, cut, contextAt(input, send, true));
};
