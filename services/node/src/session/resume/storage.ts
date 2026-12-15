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

/**
 * Puts a cut turn back at the head of its Session's queue as the same turn,
 * with the note in place of its input. Turn storage owns it, so the Node
 * passes it in. A refusal throws the Node's error.
 */
export type CutTurnContinuer = (input: {
  readonly sessionId: string;
  readonly text: string;
  readonly turnId: string;
}) => void;

/** Rewrites the note of a continued turn that still waits in its queue; answers whether it did. */
export type ResumeTextWriter = (input: {
  readonly text: string;
  readonly turnId: string;
}) => boolean;

/** How a resume writes: a cut turn continues as itself; one an older Node settled gets a note turn. */
export type ResumeWriters = {
  readonly continueTurn: CutTurnContinuer;
  readonly rewriteNote: ResumeTextWriter;
  readonly send: ResumeSender;
};

const cutTurnSchema = Schema.Struct({
  commandId: Schema.String,
  /** When the stop cut the turn, as this Node knows it: the start that found it, or the settle of an older Node. */
  cutAt: Schema.String,
  /** The Session revision when the stop cut the turn. */
  cutRevision: Schema.BigInt,
  /** The turns behind the cut one, all queued: the query drops any other turn. */
  laterTurns: Schema.BigInt,
  sessionId: Schema.String,
  /** The Session revision now. */
  sessionRevision: Schema.BigInt,
  /** `dispatching` or `running` when this start found it cut; `queued` once it continues; `outcome-unknown` when an older Node settled it. */
  state: Schema.String,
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

/** A turn an older Node settled as cut: its runtime ended and its outcome is unknown. */
const SETTLED_CUT = `turn.state = 'outcome-unknown' AND turn.failure_reason = 'runtime_exited'`;

/** A cut turn that continues as itself and still waits in its queue. */
const CONTINUED = `turn.state = 'queued' AND turn.resume_text IS NOT NULL`;

/**
 * Turns of a Session that a stop cut, with the turns queued behind each
 * counted. A turn with a later turn that is not queued is not a candidate.
 */
const CUT_TURNS = `SELECT turn.turn_id AS turnId, turn.session_id AS sessionId,
     turn.command_id AS commandId, turn.updated_at AS cutAt, turn.state AS state,
     turn.session_revision AS cutRevision, session.revision AS sessionRevision,
     (SELECT count(*) FROM session_turns AS later
       WHERE later.session_id = turn.session_id AND later.sequence > turn.sequence
     ) AS laterTurns
   FROM session_turns AS turn
   JOIN sessions AS session ON session.session_id = turn.session_id
   WHERE NOT EXISTS (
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

/**
 * The turns the stop before this start cut: they were dispatching or running
 * when their runtime ended with the Node, and nothing has settled them. The
 * stop cut them now, as far as their approvals tell.
 */
const listCutTurns = (database: DatabaseSync, now: string) =>
  readCutTurns(database, "turn.state IN ('dispatching', 'running')").map(
    (cut) => ({ ...cut, cutAt: now }),
  );

/**
 * Turns an earlier start cut that still hold an open request: they wait for
 * the person's answer, so this start keeps their requests open too.
 */
const listStillWaiting = (database: DatabaseSync, now: string) =>
  readCutTurns(
    database,
    `(${SETTLED_CUT} OR ${CONTINUED}) AND EXISTS (
       SELECT 1 FROM session_approvals AS request
       WHERE request.turn_id = turn.turn_id AND request.status = 'pending'
         AND request.expires_at > ?)`,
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
  (!answered &&
    cut.state === "outcome-unknown" &&
    cut.sessionRevision !== cut.cutRevision) ||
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

/** The Session's automatic resumes in the window: cut turns that continued, and note turns an older Node sent. */
const resumesSince = (
  database: DatabaseSync,
  sessionId: string,
  windowStart: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT
           (SELECT count(*) FROM session_turn_resumes
             WHERE session_id = ? AND resumed_at > ?) +
           (SELECT count(*) FROM session_turns AS turn
             JOIN command_receipts AS receipt ON receipt.command_id = turn.command_id
             WHERE turn.session_id = ? AND receipt.actor_id = ?
               AND receipt.method = 'turn.send' AND turn.created_at > ?)
           AS value`,
      )
      .get(
        sessionId,
        windowStart,
        sessionId,
        AUTO_RESUME_ACTOR_ID,
        windowStart,
      ),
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
  /** What cut the turn, when the caller knows; otherwise the Node's last stop tells. */
  readonly stop?: ResumeStop;
  readonly windowStart: string;
  readonly writers: ResumeWriters;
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

/** The note of one resume, the `resumeNumber`th in the rolling hour. */
const noteFor = (
  database: DatabaseSync,
  cut: CutTurn,
  {
    limit,
    now,
    resumeNumber,
    stop,
  }: {
    limit: number;
    now: string;
    resumeNumber: number;
    stop?: ResumeStop;
  },
): string =>
  resumeNote({
    actions: approvedActions(database, cut),
    answered: answeredActions(database, cut),
    limit,
    resumeNumber,
    stop: stop ?? stopOf(database, cut.turnId, now),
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

/**
 * Writes one resume and answers the turn that carries it on: the cut turn
 * itself, which continues; or, for a turn an older Node settled as cut, a
 * note turn ahead of any message queued behind it, whose end wakes a waiting
 * parent instead of the settled turn.
 */
const writeResume = (
  database: DatabaseSync,
  {
    context,
    cut,
    text,
  }: { context: ResumeContext; cut: CutTurn; text: string },
): string => {
  if (cut.state !== "outcome-unknown") {
    context.writers.continueTurn({
      sessionId: cut.sessionId,
      text,
      turnId: cut.turnId,
    });
    return cut.turnId;
  }
  const resumeTurnId = context.writers.send({
    commandId: autoResumeCommandId(cut.turnId),
    expectedRevision: cut.sessionRevision.toString(),
    first: cut.laterTurns > 0n,
    sessionId: cut.sessionId,
    text,
  });
  refuseResumedTurnWakes(database, {
    childTurnId: cut.turnId,
    recordedAt: context.now,
  });
  return resumeTurnId;
};

/**
 * A cut turn whose request waits for a person continues now and waits in its
 * queue, gated like a running turn that asks, until the answer or the expiry
 * rewrites its note. A turn an older Node settled stays settled until then.
 */
const waitForPerson = (
  cut: CutTurn,
  context: ResumeContext,
  text: string,
): AutoResumeOutcome => {
  if (cut.state !== "outcome-unknown")
    context.writers.continueTurn({
      sessionId: cut.sessionId,
      text,
      turnId: cut.turnId,
    });
  return skipped(cut, "waiting_on_person");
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
  if (held === "limit_reached") return skipped(cut, held);
  try {
    const text = noteFor(database, cut, {
      ...context,
      resumeNumber: earlier + 1,
    });
    if (held === "waiting_on_person") return waitForPerson(cut, context, text);
    return {
      outcome: "resumed",
      resumeTurnId: writeResume(database, { context, cut, text }),
      sessionId: cut.sessionId,
      turnId: cut.turnId,
    };
  } catch (error) {
    // A hold, a limited account or a Session that is not running refuses a
    // resume like a send: the Session stays cut for a person to decide.
    if (error instanceof NodeRuntimeError)
      return skipped(cut, "refused", error.code);
    throw error;
  }
};

const contextAt = (
  input: { readonly limit: number; readonly recordedAt: string },
  writers: ResumeWriters,
  answered = false,
): ResumeContext => ({
  answered,
  limit: input.limit,
  now: input.recordedAt,
  windowStart: new Date(
    Date.parse(input.recordedAt) - AUTO_RESUME_WINDOW_MILLISECONDS,
  ).toISOString(),
  writers,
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

const stillWaiting = (cut: CutTurn): AutoResumeOutcome =>
  cut.laterTurns > 0n
    ? queuedBehind(skipped(cut, "waiting_on_person"))
    : skipped(cut, "waiting_on_person");

/**
 * Continues each turn the stop before this start cut, as the same turn first
 * in its Session's queue with a note in place of its input, when nobody named
 * the turn since, the Node cancelled no request on it, no Run ledger
 * dispatched it and the Session has had fewer than `limit` automatic resumes
 * in the rolling hour. A turn whose request waits for a person continues too,
 * but waits in the queue for the answer or the expiry, as `waiting_on_person`;
 * so does a turn an earlier start left waiting, and the start keeps their
 * requests open. A turn it does not continue stays in flight for the start to
 * settle as cut; when a person queued a turn behind it, that message runs as
 * written, and the outcome says so. It reads durable state alone, so it needs
 * no surviving helper.
 */
export const queueResumesAfterStop = (
  database: DatabaseSync,
  input: { readonly limit: number; readonly recordedAt: string },
  writers: ResumeWriters,
): readonly AutoResumeOutcome[] => {
  const context = contextAt(input, writers);
  const waiting = listStillWaiting(database, input.recordedAt).map(
    stillWaiting,
  );
  return [
    ...listCutTurns(database, input.recordedAt).map((cut) =>
      resumeOrQueued(database, cut, context),
    ),
    ...waiting,
  ];
};

/**
 * Continues the in-flight turn of one Session whose agent process ended while
 * the Node runs, under the rules and cap of {@link queueResumesAfterStop},
 * with a note that says the agent's process ended. Call it before the
 * recovery settles the Session's in-flight turns: a turn it does not continue
 * stays in flight for that settle.
 */
export const queueResumesAfterAgentExit = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
  writers: ResumeWriters,
): readonly AutoResumeOutcome[] => {
  const context = {
    ...contextAt(input, writers),
    stop: "agentExited" as const,
  };
  return readCutTurns(
    database,
    "turn.session_id = ? AND turn.state = 'running'",
    input.sessionId,
  ).map((cut) =>
    resumeOrQueued(database, { ...cut, cutAt: input.recordedAt }, context),
  );
};

/**
 * The continued turn whose last open request settled: its note now lists the
 * answers, and the queue runs it. Its resume counted when it continued.
 */
const releaseContinued = (
  database: DatabaseSync,
  cut: CutTurn,
  context: ResumeContext,
): AutoResumeOutcome | undefined => {
  if (openRequest(database, cut.turnId, context.now))
    return skipped(cut, "waiting_on_person");
  const earlier = resumesSince(database, cut.sessionId, context.windowStart);
  const text = noteFor(database, cut, {
    ...context,
    resumeNumber: Math.max(earlier, 1),
  });
  if (!context.writers.rewriteNote({ text, turnId: cut.turnId }))
    return undefined;
  return {
    outcome: "resumed",
    resumeTurnId: cut.turnId,
    sessionId: cut.sessionId,
    turnId: cut.turnId,
  };
};

/**
 * Resumes a Session whose cut turn waited for a person, once the turn's last
 * open request settled: the person answered it, or it expired unanswered, as
 * a request that expired while the Node was down. A continued turn takes the
 * answers into its note and runs. A turn an older Node settled as cut gets a
 * note turn, under the same rules and cap as a start, once. The worker asks
 * again and gets each stored answer. It answers `waiting_on_person` while
 * the turn still has an open request, and nothing when the turn is not a cut
 * turn or this resume already happened.
 */
export const resumeWaitingTurn = (
  database: DatabaseSync,
  input: {
    readonly limit: number;
    readonly recordedAt: string;
    readonly turnId: string;
  },
  writers: ResumeWriters,
): AutoResumeOutcome | undefined => {
  const [cut] = readCutTurns(
    database,
    `(${SETTLED_CUT} OR ${CONTINUED}) AND turn.turn_id = ?`,
    input.turnId,
  );
  if (cut === undefined) return undefined;
  const context = contextAt(input, writers, true);
  if (cut.state === "queued") return releaseContinued(database, cut, context);
  const resumed = database
    .prepare("SELECT 1 AS found FROM command_receipts WHERE command_id = ?")
    .get(autoResumeCommandId(cut.turnId));
  if (resumed !== undefined) return undefined;
  return resumeOrQueued(database, cut, context);
};
