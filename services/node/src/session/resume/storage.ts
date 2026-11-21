import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { sessionRuntimePolicy } from "../runtime/index.js";

import { resumeNote, type UncertainAction } from "./note.js";
import type { AutoResumeOutcome, AutoResumeSkip } from "./outcome.js";
import {
  AUTO_RESUME_ACTOR_ID,
  AUTO_RESUME_WINDOW_MILLISECONDS,
  autoResumeCommandId,
  MAX_NOTE_ACTIONS,
} from "./policy.js";

/**
 * Queues one text turn behind a Session and answers its turn id. Turn storage
 * owns the send, so the Node passes it in. A refusal throws the Node's error.
 */
export type ResumeSender = (resume: {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
  readonly text: string;
}) => string;

const cutTurnSchema = Schema.Struct({
  commandId: Schema.String,
  /** The Session revision when the stop cut the turn. */
  cutRevision: Schema.BigInt,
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
 * The newest turn of each Session that this start cut: its runtime ended and
 * its outcome is unknown. A turn cut by an earlier start, or one with a later
 * turn behind it, is not a candidate.
 */
const listCutTurns = (
  database: DatabaseSync,
  since: string,
): readonly CutTurn[] => {
  const statement = database.prepare(
    `SELECT turn.turn_id AS turnId, turn.session_id AS sessionId,
       turn.command_id AS commandId, turn.session_revision AS cutRevision,
       session.revision AS sessionRevision
     FROM session_turns AS turn
     JOIN sessions AS session ON session.session_id = turn.session_id
     WHERE turn.state = 'outcome-unknown' AND turn.failure_reason = 'runtime_exited'
       AND turn.updated_at >= ?
       AND NOT EXISTS (
         SELECT 1 FROM session_turns AS later
         WHERE later.session_id = turn.session_id AND later.sequence > turn.sequence
       )
     ORDER BY turn.sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  return decodeCutTurns(
    statement.all(since, sessionRuntimePolicy.maximumSupportedActiveSessions),
  );
};

/**
 * Nobody wrote since the cut when the cut was the Session's last event and no
 * other command, such as an interrupt or a steer, named the turn.
 */
const writtenSince = (database: DatabaseSync, cut: CutTurn): boolean =>
  cut.sessionRevision !== cut.cutRevision ||
  database
    .prepare(
      `SELECT 1 AS found FROM command_receipts
       WHERE target_type = 'turn' AND target_id = ? AND command_id != ? LIMIT 1`,
    )
    .get(cut.turnId, cut.commandId) !== undefined;

/**
 * The cut turn still waits for a person when a request on the turn stays
 * pending, or when the Node cancelled the request at this start because
 * nobody could answer.
 */
const waitedOnPerson = (database: DatabaseSync, turnId: string): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_approvals
       WHERE turn_id = ? AND status IN ('pending', 'cancelled') LIMIT 1`,
    )
    .get(turnId) !== undefined;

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

/** Approved actions of the cut turn: Maia cannot tell whether each one finished. */
const approvedActions = (
  database: DatabaseSync,
  turnId: string,
): readonly UncertainAction[] =>
  decodeActions(
    database
      .prepare(
        `SELECT kind, json_extract(record_json, '$.summary') AS summary
         FROM session_approvals WHERE turn_id = ? AND status = 'approved'
         ORDER BY created_at, approval_id LIMIT ?`,
      )
      .all(turnId, MAX_NOTE_ACTIONS + 1),
  );

const skipped = (
  cut: CutTurn,
  reason: AutoResumeSkip,
  code?: string,
): AutoResumeOutcome => ({
  ...(code === undefined ? {} : { code }),
  outcome: "skipped",
  reason,
  sessionId: cut.sessionId,
  turnId: cut.turnId,
});

type ResumeContext = {
  readonly limit: number;
  readonly send: ResumeSender;
  readonly windowStart: string;
};

/** What leaves the cut turn to a person, or `undefined` when a resume may go ahead. */
const blockedBy = (
  database: DatabaseSync,
  cut: CutTurn,
): AutoResumeSkip | undefined => {
  if (writtenSince(database, cut)) return "written_since";
  if (waitedOnPerson(database, cut.turnId)) return "waiting_on_person";
  return dispatchedByLedger(database, cut.turnId)
    ? "ledger_dispatch"
    : undefined;
};

/** The note and the exact Session revision of one resume. */
const resumeRequest = (
  database: DatabaseSync,
  cut: CutTurn,
  { earlier, limit }: { readonly earlier: number; readonly limit: number },
): Parameters<ResumeSender>[0] => ({
  commandId: autoResumeCommandId(cut.turnId),
  expectedRevision: cut.sessionRevision.toString(),
  sessionId: cut.sessionId,
  text: resumeNote({
    actions: approvedActions(database, cut.turnId),
    limit,
    resumeNumber: earlier + 1,
  }),
});

const resumeOne = (
  database: DatabaseSync,
  cut: CutTurn,
  context: ResumeContext,
): AutoResumeOutcome => {
  const blocked = blockedBy(database, cut);
  if (blocked !== undefined) return skipped(cut, blocked);
  const earlier = resumesSince(database, cut.sessionId, context.windowStart);
  if (earlier >= context.limit) return skipped(cut, "limit_reached");
  try {
    const resumeTurnId = context.send(
      resumeRequest(database, cut, {
        earlier,
        limit: context.limit,
      }),
    );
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

/**
 * Queues a resume note behind each Session whose turn this start cut (turns
 * changed at or after `since`), when nobody wrote since, no request waits for a
 * person and the Session has had fewer than `limit` automatic resumes in the
 * rolling hour. It reads durable state alone, so it needs no surviving helper.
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
  const windowStart = new Date(
    Date.parse(input.recordedAt) - AUTO_RESUME_WINDOW_MILLISECONDS,
  ).toISOString();
  return listCutTurns(database, input.since).map((cut) =>
    resumeOne(database, cut, { limit: input.limit, send, windowStart }),
  );
};
